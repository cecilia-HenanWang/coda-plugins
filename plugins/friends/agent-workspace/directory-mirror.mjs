// A project directory for borrowing and lending, as data: a canonical manifest of what is in it (no Git involved), packages of
// what changed between two manifests, and an apply that is all or nothing and refuses when the other side changed the same
// paths. Not wired to any protocol or database yet.
//
// Precondition: one coordinator at a time per root, for the window from the conflict check to the last rename of an apply.
// Nothing here takes a lock; a second writer inside that window is outside what this module handles.
//
// Never read, sent or deleted (isExcluded): version control, dependency and build caches, secrets and local config.
// Entries are regular files (raw bytes, one exec bit), empty directories, and symbolic links whose relative target stays inside
// the tree. Hard links, special files, non-NFC names and names that collide case-insensitively are refused.
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';

export const LIMITS = { entries: 20_000, pathBytes: 4096, pathDepth: 64, file: 16 * 2 ** 20, tree: 64 * 2 ** 20, text: Math.ceil(64 * 2 ** 20 * 4 / 3) + 2 ** 20 };

// Matched on the lower-cased name: on a case-insensitive volume `.ENV` is the `.env` the controller excludes.
const EXCLUDED_NAMES = new Set(['.git', 'node_modules', '.build', 'deriveddata', '.next', '__pycache__', 'settings.local.json']);
const EXCLUDED_NAME_PATTERNS = [/^\.env(\..+)?$/, /\.(pem|key|p12)$/, /^id_(rsa|ed25519|ecdsa)(\.pub)?$/];
export const isExcluded = path => path.toLowerCase() === '.claude/scheduled_tasks.json' || path.split('/').some(segment => {
  const name = segment.toLowerCase();
  return EXCLUDED_NAMES.has(name) || EXCLUDED_NAME_PATTERNS.some(pattern => pattern.test(name));
});

const sha = data => createHash('sha256').update(data).digest('hex');
const isDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const refuse = (path, why) => new Error(`目录镜像：${path}：${why}`);
const depth = path => path.split('/').length;
const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Paths are compared by this key: the same name on a case-insensitive volume is the same entry.
const key = path => path.toLowerCase();
const ancestors = path => {
  const out = [];
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) out.push(path.slice(0, i));
  return out;
};

function checkPath(path) {
  if (typeof path === 'string' && (path.length > LIMITS.pathBytes || Buffer.byteLength(path) > LIMITS.pathBytes)) {
    throw new Error(`目录镜像：路径超过 ${LIMITS.pathBytes} 字节上限`);
  }
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\') || path.includes('\0')
    || path.normalize('NFC') !== path || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw refuse(String(path), '路径必须是相对路径、NFC 规范形式，且不含 . 或 .. 段');
  }
  if (depth(path) >= LIMITS.pathDepth) throw refuse(path, `超过 ${LIMITS.pathDepth} 层路径上限`);
  if (isExcluded(path)) throw refuse(path, '属于排除项，不能进入镜像');
}

// The syntax of a link target only; where it lands is checkLinks' job, since it depends on the other links.
// Target segments are compared by the same key as entries, and every entry name is NFC: a decomposed spelling of a name would
// resolve to the same file on some volumes and to nothing on others, so it is refused rather than normalized.
function checkTarget(path, target) {
  if (typeof target !== 'string' || !target || target.startsWith('/') || target.includes('\\') || target.includes('\0')) {
    throw refuse(path, '符号链接必须是相对路径');
  }
  if (target.normalize('NFC') !== target) throw refuse(path, '符号链接目标须是 NFC 规范形式');
  return target;
}

// Where each link really lands, as the OS resolves it: a component that is a link is replaced by its own target (relative to
// the directory it sits in), and `..` removes the last resolved component. Walking the whole chain, so a `..` after a link
// that goes deeper or shallower than its name is judged by where it lands. Looked up by key, so aliases of case resolve too.
// A component that is excluded is not in the manifest, so where it leads cannot be checked: such a link is refused.
// Each link has one budget of link expansions, shared by all its branches, so shared sub-chains cannot multiply the work.
// Plain segments cost nothing: only an expansion counts.
const LINK_STEPS = 1000;
function checkLinks(entries) {
  const links = new Map(entries.filter(entry => entry.kind === 'link').map(entry => [key(entry.path), entry]));
  let budget = 0;
  const walk = (base, target, owner, hops) => {
    if (hops > 40) throw refuse(owner, '符号链接成环或嵌套过深');
    const out = [...base];
    for (const part of target.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!out.length) throw refuse(owner, '符号链接指向树外');
        out.pop();
        continue;
      }
      if (isExcluded([...out, part].join('/'))) throw refuse(owner, '符号链接经过排除项，无法核实它的落点');
      out.push(part);
      const link = links.get(key(out.join('/')));
      if (link) {
        if (--budget < 0) throw refuse(owner, '符号链接展开超过预算');
        out.splice(0, out.length, ...walk(out.slice(0, -1), link.target, link.path, hops + 1));
      }
    }
    return out;
  };
  for (const link of links.values()) {
    budget = LINK_STEPS;
    if (!walk(link.path.split('/').slice(0, -1), link.target, link.path, 0).length) throw refuse(link.path, '符号链接指向树根');
  }
}

function checkLimits(root, entries) {
  const bytes = entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
  if (entries.length > LIMITS.entries || bytes > LIMITS.tree) throw refuse(root, '应用后超出条目数或容量上限，整批不应用');
}

// The manifest entry a path is compared by: what the entry is, never its bytes.
const canonical = entry => entry.kind === 'file' ? { path: entry.path, kind: entry.kind, exec: entry.exec, size: entry.size, sha256: entry.sha256 }
  : entry.kind === 'link' ? { path: entry.path, kind: entry.kind, target: entry.target } : { path: entry.path, kind: entry.kind };
const same = (a, b) => (!a || !b ? a === b : JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)));

// Walks the tree with lstat: links are recorded, never followed. File entries keep their bytes in `data`.
function scan(root) {
  if (!lstatSync(root).isDirectory()) throw refuse(root, '不是目录');
  const entries = [], folded = new Map();
  let bytes = 0;
  const add = entry => {
    entries.push(entry);
    bytes += entry.size ?? 0;
    if (entries.length > LIMITS.entries || bytes > LIMITS.tree) throw refuse(root, '超出条目数或容量上限');
  };
  const visit = rel => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const path = rel ? `${rel}/${name}` : name;
      if (isExcluded(path)) continue;
      checkPath(path);
      if (folded.has(key(path))) throw refuse(path, `与 ${folded.get(key(path))} 大小写或归一化后相撞`);
      folded.set(key(path), path);
      const abs = join(root, path), stat = lstatSync(abs);
      if (stat.isDirectory()) {
        add({ path, kind: 'dir' });
        visit(path);
      } else if (stat.isSymbolicLink()) {
        add({ path, kind: 'link', target: checkTarget(path, readlinkSync(abs)) });
      } else if (stat.isFile()) {
        if (stat.nlink > 1) throw refuse(path, '硬链接不能进入镜像');
        if (stat.size > LIMITS.file) throw refuse(path, `超过单文件 ${LIMITS.file} 字节上限`);
        const data = readFileSync(abs);
        add({ path, kind: 'file', exec: (stat.mode & 0o100) !== 0, size: data.length, sha256: sha(data), data });
      } else {
        throw refuse(path, '特殊文件不能进入镜像');
      }
    }
  };
  visit('');
  checkLinks(entries);
  return entries.sort((a, b) => byPath(a.path, b.path));
}

export function digestOf(entries) {
  return sha(JSON.stringify(entries.map(canonical)));
}

// The baseline of a root: its manifest, without bytes.
export function baseline(root) {
  return scan(root).map(canonical);
}

// Changes from `base` (a baseline) to what `root` holds now, as a package text.
export function packageFor(root, base) {
  const next = scan(root);
  const before = new Map(base.map(entry => [entry.path, entry]));
  const after = new Set(next.map(entry => entry.path));
  return encode({
    base: digestOf(base),
    puts: next.filter(entry => !same(before.get(entry.path), entry)),
    deletes: base.filter(entry => !after.has(entry.path)).map(entry => entry.path),
  });
}

// `puts` are entries (file entries carry `data`); `deletes` are paths. The digest covers the manifest part of the package,
// and each file's bytes are covered by the size and sha256 declared in its entry.
export function encode({ base, puts, deletes }) {
  const digest = sha(JSON.stringify([base, puts.map(canonical), deletes]));
  return JSON.stringify({
    v: 1,
    digest,
    base,
    puts: puts.map(entry => (entry.kind === 'file' ? { ...canonical(entry), content: entry.data.toString('base64') } : canonical(entry))),
    deletes,
  });
}

function checkTree(puts, deletes) {
  const kinds = new Map(puts.map(entry => [entry.path, entry.kind])), deleted = new Set(deletes), seen = new Map(), spelled = new Map();
  for (const path of [...puts.map(entry => entry.path), ...deletes]) {
    if (seen.has(key(path))) throw refuse(path, `与 ${seen.get(key(path))} 重复或大小写归一化后相撞`);
    seen.set(key(path), path);
    // One spelling per key across the whole package, ancestors included: `D/a` and `d/b` name one directory two ways.
    for (const name of [path, ...ancestors(path)]) {
      if (spelled.has(key(name)) && spelled.get(key(name)) !== name) throw refuse(path, `与 ${spelled.get(key(name))} 大小写归一化后相撞`);
      spelled.set(key(name), name);
    }
    for (const parent of ancestors(path)) {
      if (kinds.has(path) && kinds.has(parent) && kinds.get(parent) !== 'dir') throw refuse(path, '父路径在包里是文件或链接，不能再放子条目');
      if (kinds.has(path) && deleted.has(parent)) throw refuse(path, '父路径被删除，不能再放子条目');
    }
  }
}

function decodeEntry(raw) {
  const { path, kind } = raw ?? {};
  checkPath(path);
  if (kind === 'dir') return { path, kind };
  if (kind === 'link') return { path, kind, target: checkTarget(path, raw.target) };
  if (kind !== 'file' || typeof raw.exec !== 'boolean' || !Number.isSafeInteger(raw.size) || raw.size < 0 || raw.size > LIMITS.file
    || !isDigest(raw.sha256) || typeof raw.content !== 'string') {
    throw refuse(path, '条目类型或字段不合法');
  }
  const data = Buffer.from(raw.content, 'base64');
  if (data.toString('base64') !== raw.content || data.length !== raw.size || sha(data) !== raw.sha256) {
    throw refuse(path, '内容与声明的大小或摘要不符');
  }
  return { path, kind, exec: raw.exec, size: raw.size, sha256: raw.sha256, data };
}

// Parses and checks a package text before anything touches a root. Throws on any refusal.
export function decode(text) {
  if (typeof text !== 'string' || text.length > LIMITS.text) throw new Error(`目录镜像：包超过 ${LIMITS.text} 字节上限`);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('目录镜像：包不是完整的 JSON（可能被截断）');
  }
  if (body?.v !== 1 || !isDigest(body.base) || !isDigest(body.digest) || !Array.isArray(body.puts) || !Array.isArray(body.deletes)) {
    throw new Error('目录镜像：包格式不对');
  }
  if (body.puts.length + body.deletes.length > LIMITS.entries) throw new Error(`目录镜像：条目超过 ${LIMITS.entries} 条上限`);
  const puts = body.puts.map(decodeEntry);
  const deletes = body.deletes.map(path => (checkPath(path), path));
  checkTree(puts, deletes);
  if (puts.reduce((sum, entry) => sum + (entry.size ?? 0), 0) > LIMITS.tree) throw new Error(`目录镜像：包内容超过 ${LIMITS.tree} 字节上限`);
  if (sha(JSON.stringify([body.base, puts.map(canonical), deletes])) !== body.digest) throw new Error('目录镜像：包摘要不符，内容被改动或损坏');
  return { base: body.base, puts, deletes };
}

// Applies a decoded package to `root`, whose baseline is `base`. Refuses without changing anything when the package was made from
// another baseline, or when a path the package touches (or a path under it, or a parent of a file it adds) differs now from `base`.
// Otherwise every change is made or none is: the changes are parked in a sibling directory until they are all in, and undone on failure.
export function apply(root, pkg, base) {
  if (pkg.base !== digestOf(base)) throw new Error('目录镜像：包基于另一份基线，不能应用');
  const before = new Map(base.map(entry => [key(entry.path), entry]));
  const now = new Map(scan(root).map(entry => [key(entry.path), entry]));
  const touched = new Set([...pkg.puts.map(entry => key(entry.path)), ...pkg.deletes.map(key)]);
  const checked = new Set(touched);
  for (const path of touched) for (const parent of ancestors(path)) checked.add(parent);
  for (const path of [...before.keys(), ...now.keys()]) {
    if ([path, ...ancestors(path)].some(hit => touched.has(hit))) checked.add(path);
  }
  // A name is one entry by its key. Where the package writes a name the controller holds under another spelling (only the case
  // differs), the write would land on a different file on a case-sensitive volume and on the same one elsewhere: refused.
  const named = new Map();
  for (const path of [...pkg.puts.map(entry => entry.path), ...pkg.deletes]) {
    for (const name of [path, ...ancestors(path)]) named.set(key(name), name);
  }
  const aliases = new Set();
  for (const [path, name] of named) {
    for (const map of [before, now]) {
      if (map.has(path) && map.get(path).path !== name) aliases.add(map.get(path).path);
    }
  }
  if (aliases.size) return { applied: false, conflicts: [...aliases].sort(byPath) };
  const conflicts = [...checked].filter(path => !same(before.get(path), now.get(path)))
    .map(path => (now.get(path) ?? before.get(path)).path).sort(byPath);
  if (conflicts.length) return { applied: false, conflicts };
  // The tree as it would be after the package: links and limits are judged on this, before anything is written.
  const after = new Map(now);
  for (const path of touched) after.delete(path);
  for (const entry of pkg.puts) after.set(key(entry.path), entry);
  for (const entry of pkg.puts) {
    for (const parent of ancestors(key(entry.path))) {
      if (after.get(parent)?.kind !== 'dir') throw refuse(entry.path, '父路径不是目录');
    }
  }
  checkLinks([...after.values()]);
  checkLimits(root, [...after.values()]);
  writeAll(root, pkg);
  return { applied: true, conflicts: [] };
}

function writeAll(root, pkg) {
  const stage = mkdtempSync(join(dirname(root), `.${basename(root)}.apply-`));
  const parked = join(stage, 'parked'), undo = [];
  let seq = 0;
  const at = path => join(root, path);
  const lstatOf = path => {
    try {
      return lstatSync(at(path));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  };
  // Removed entries are moved aside, not deleted, so a rollback moves them back as they were (same inode, mode, times).
  // A directory holding anything the manifest does not show (an excluded entry) is never moved.
  const remove = (path, stat) => {
    if (stat.isDirectory() && readdirSync(at(path)).length) throw refuse(path, '目录里还有排除项，不能删除');
    const to = join(parked, String(seq++));
    renameSync(at(path), to);
    undo.push(() => renameSync(to, at(path)));
  };
  try {
    mkdirSync(parked);
    const puts = pkg.puts.map(entry => {
      if (entry.kind !== 'file') return { entry };
      const file = join(stage, `new-${seq++}`);
      writeFileSync(file, entry.data);
      chmodSync(file, entry.exec ? 0o755 : 0o644);
      return { entry, file };
    }).sort((a, b) => depth(a.entry.path) - depth(b.entry.path) || byPath(a.entry.path, b.entry.path));
    for (const path of [...pkg.deletes].sort((a, b) => depth(b) - depth(a) || byPath(a, b))) remove(path, lstatSync(at(path)));
    for (const { entry, file } of puts) {
      const stat = lstatOf(entry.path);
      if (entry.kind === 'dir' && stat?.isDirectory()) continue;
      if (stat) remove(entry.path, stat);
      if (entry.kind === 'dir') {
        mkdirSync(at(entry.path));
        undo.push(() => rmdirSync(at(entry.path)));
      } else if (entry.kind === 'link') {
        symlinkSync(entry.target, at(entry.path));
        undo.push(() => unlinkSync(at(entry.path)));
      } else {
        renameSync(file, at(entry.path));
        undo.push(() => unlinkSync(at(entry.path)));
      }
    }
  } catch (error) {
    for (const step of undo.reverse()) step();
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
  rmSync(stage, { recursive: true, force: true });
}

// Candidates are kept by the digest of their text until they are applied; a conflicting one stays for later.
export function saveCandidate(dir, text) {
  const id = sha(text), file = join(dir, `${id}.json`), tmp = join(dir, `.${id}.${randomUUID()}.tmp`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(tmp, text);
  renameSync(tmp, file);
  return id;
}

export function readCandidate(dir, id) {
  if (!isDigest(id)) throw new Error('目录镜像：候选编号不合法');
  return readFileSync(join(dir, `${id}.json`), 'utf8');
}

export function dropCandidate(dir, id) {
  rmSync(join(dir, `${id}.json`), { force: true });
}

// Receives a package text into `root`: validates it, keeps it as a candidate, applies it, and drops the candidate only once applied.
export function receive(root, candidates, text, base) {
  const pkg = decode(text);
  const candidate = saveCandidate(candidates, text);
  const result = apply(root, pkg, base);
  if (result.applied) dropCandidate(candidates, candidate);
  return { ...result, candidate };
}
