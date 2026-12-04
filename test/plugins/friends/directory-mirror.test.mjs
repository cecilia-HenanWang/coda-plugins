// The directory mirror (agent-workspace/directory-mirror.mjs) on plain directories, with or without Git: a manifest
// by content, packages that carry only what changed both ways, candidates kept on conflict, and an apply that is all or nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS, apply, baseline, decode, digestOf, encode, packageFor, readCandidate, receive } from '../../../plugins/friends/agent-workspace/directory-mirror.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');

async function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dir-mirror-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// A file under `root`, its directories made first.
function put(root, path, data = '') {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), data);
}
// Everything of `from` into the empty directory `to`, as a full package.
function ship(from, to) {
  apply(to, decode(packageFor(from, [])), []);
}

test('a plain directory without Git comes through whole: raw bytes, an empty directory, the exec bit, and links that stay inside', async t => {
  const src = await scratch(t), dst = await scratch(t);
  const binary = randomBytes(4096);
  put(src, 'bin.dat', binary);
  put(src, 'run.sh', '#!/bin/sh\necho hi\n');
  chmodSync(join(src, 'run.sh'), 0o755);
  mkdirSync(join(src, 'empty'));
  put(src, 'sub/a.txt', 'a');
  symlinkSync('sub/a.txt', join(src, 'link-in'));
  symlinkSync('sub', join(src, 'dlink'));
  symlinkSync('../bin.dat', join(src, 'sub/up'));

  ship(src, dst);

  assert.deepEqual(baseline(dst), baseline(src));
  assert.deepEqual(readFileSync(join(dst, 'bin.dat')), binary);
  assert.equal(statSync(join(dst, 'run.sh')).mode & 0o100, 0o100);
  assert.equal(statSync(join(dst, 'sub/a.txt')).mode & 0o100, 0);
  assert.ok(statSync(join(dst, 'empty')).isDirectory());
  assert.equal(readlinkSync(join(dst, 'link-in')), 'sub/a.txt');
  assert.equal(readlinkSync(join(dst, 'sub/up')), '../bin.dat');
});

test('a nested working directory is its own root: the directory around it, its repository and its files are not in the manifest', async t => {
  const outer = await scratch(t), inner = join(outer, 'inner');
  mkdirSync(join(outer, '.git'));
  put(outer, '.git/HEAD', 'ref');
  put(outer, 'secret.txt', 'outside');
  put(inner, 'a.txt', 'a');
  put(inner, 'cwd/x.txt', 'x');

  assert.deepEqual(baseline(inner).map(entry => entry.path), ['a.txt', 'cwd', 'cwd/x.txt']);
});

test('a second package carries only what changed: edits, additions, deletions, and type changes both ways', async t => {
  const src = await scratch(t), dst = await scratch(t);
  put(src, 'keep.txt', 'same');
  put(src, 'change.txt', 'before');
  put(src, 'gone.txt', 'bye');
  put(src, 'old/x.txt', 'old');
  put(src, 'swap', 'file for now');
  ship(src, dst);
  const base = baseline(src);

  put(src, 'change.txt', 'after');
  rmSync(join(src, 'gone.txt'));
  rmSync(join(src, 'old'), { recursive: true });
  rmSync(join(src, 'swap'));
  put(src, 'swap/inner.txt', 'now a directory');
  put(src, 'added/new.txt', 'new');

  const pkg = decode(packageFor(src, base));
  assert.deepEqual(pkg.puts.map(entry => entry.path).sort(), ['added', 'added/new.txt', 'change.txt', 'swap', 'swap/inner.txt']);
  assert.deepEqual([...pkg.deletes].sort(), ['gone.txt', 'old', 'old/x.txt']);
  assert.deepEqual(apply(dst, pkg, base), { applied: true, conflicts: [] });
  assert.deepEqual(baseline(dst), baseline(src));
  assert.equal(readFileSync(join(dst, 'change.txt'), 'utf8'), 'after');
});

test('a conflict on the controller refuses the whole batch, leaves the controller as it was, and keeps the candidate for later', async t => {
  const main = await scratch(t), mirror = await scratch(t), candidates = join(await scratch(t), 'candidates');
  put(main, 'a.txt', 'a');
  put(main, 'b.txt', 'b');
  ship(main, mirror);
  const base = baseline(main);
  put(mirror, 'a.txt', 'a from mirror');
  put(mirror, 'b.txt', 'b from mirror');
  put(mirror, 'd.txt', 'd');
  put(main, 'a.txt', 'a changed on controller');
  const text = packageFor(mirror, base);

  const refused = receive(main, candidates, text, base);

  assert.equal(refused.applied, false);
  assert.deepEqual(refused.conflicts, ['a.txt']);
  assert.equal(readFileSync(join(main, 'a.txt'), 'utf8'), 'a changed on controller');
  assert.equal(readFileSync(join(main, 'b.txt'), 'utf8'), 'b');
  assert.equal(existsSync(join(main, 'd.txt')), false);
  assert.equal(readCandidate(candidates, refused.candidate), text);

  put(main, 'a.txt', 'a');
  const accepted = receive(main, candidates, text, base);
  assert.deepEqual(accepted, { applied: true, conflicts: [], candidate: refused.candidate });
  assert.equal(readFileSync(join(main, 'b.txt'), 'utf8'), 'b from mirror');
  assert.equal(readFileSync(join(main, 'd.txt'), 'utf8'), 'd');
  assert.deepEqual(readdirSync(candidates), []);
});

test('excluded items on the controller stay where they are, and a package deleting a shared file does not touch them', async t => {
  const main = await scratch(t), mirror = await scratch(t);
  put(main, 'keep.txt', 'shared');
  put(main, '.env', 'SECRET=1');
  put(main, 'id_ed25519', 'key');
  put(main, 'node_modules/pkg/x.js', 'dep');
  put(main, '.git/HEAD', 'ref');
  put(main, '.claude/settings.local.json', '{}');
  ship(main, mirror);
  const base = baseline(main);
  // The directory holding only the excluded settings file is in the manifest; the file itself is not.
  assert.deepEqual(base.map(entry => entry.path), ['.claude', 'keep.txt']);

  rmSync(join(mirror, 'keep.txt'));
  const result = receive(main, await scratch(t), packageFor(mirror, base), base);

  assert.equal(result.applied, true);
  assert.equal(existsSync(join(main, 'keep.txt')), false);
  assert.equal(readFileSync(join(main, '.env'), 'utf8'), 'SECRET=1');
  assert.equal(readFileSync(join(main, 'id_ed25519'), 'utf8'), 'key');
  assert.equal(readFileSync(join(main, 'node_modules/pkg/x.js'), 'utf8'), 'dep');
  assert.equal(readFileSync(join(main, '.git/HEAD'), 'utf8'), 'ref');
  assert.equal(readFileSync(join(main, '.claude/settings.local.json'), 'utf8'), '{}');
});

test('a package that fails part way leaves the controller unchanged, with no leftover staging directory, and keeps its candidate', async t => {
  const main = await scratch(t), candidates = join(await scratch(t), 'candidates');
  const work = join(main, 'project');
  mkdirSync(work);
  put(work, 'a.txt', 'a');
  put(work, 'd/f.txt', 'f');
  put(work, 'd/.env', 'SECRET=1');
  const base = baseline(work);
  // The package deletes a.txt, then d/f.txt, then d: d still holds .env (excluded, so not in the baseline), so its removal fails.
  const text = encode({ base: digestOf(base), puts: [], deletes: ['a.txt', 'd/f.txt', 'd'] });

  assert.throws(() => receive(work, candidates, text, base), /排除项/);

  assert.equal(readFileSync(join(work, 'a.txt'), 'utf8'), 'a');
  assert.equal(readFileSync(join(work, 'd/f.txt'), 'utf8'), 'f');
  assert.equal(readFileSync(join(work, 'd/.env'), 'utf8'), 'SECRET=1');
  assert.deepEqual(readdirSync(main), ['project']);
  assert.equal(readdirSync(candidates).length, 1);
});

test('a Git-less tree with links, hard links, special files, non-NFC names, or a link escaping it is refused, with the reason', async t => {
  const cases = [
    ['hard link', root => { put(root, 'a.txt', 'a'); linkSync(join(root, 'a.txt'), join(root, 'b.txt')); }, /硬链接/],
    ['fifo', root => execFileSync('mkfifo', [join(root, 'pipe')]), /特殊文件/],
    ['absolute link', root => symlinkSync('/etc/hosts', join(root, 'hosts')), /符号链接必须是相对路径/],
    ['escaping link', root => { put(root, 'sub/x.txt', 'x'); symlinkSync('../../outside', join(root, 'sub/out')); }, /符号链接指向树外/],
    ['decomposed name', root => put(root, 'café.txt', 'x'), /NFC/],
  ];
  for (const [name, setup, reason] of cases) {
    const root = await scratch(t);
    setup(root);
    assert.throws(() => baseline(root), reason, name);
  }
});

test('names that differ only in case cannot both be in a manifest', async t => {
  const root = await scratch(t);
  put(root, 'probe', 'x');
  if (existsSync(join(root, 'PROBE'))) {
    t.skip('文件系统大小写不敏感，无法在磁盘上造出大小写相撞；由包校验（下一条）覆盖');
    return;
  }
  put(root, 'Readme.md', 'a');
  put(root, 'readme.md', 'b');
  assert.throws(() => baseline(root), /相撞/);
});

test('a package is refused when it is cut short, its digest or content is wrong, or it exceeds a limit', () => {
  const good = encode({ base: digestOf([]), puts: [{ path: 'a.txt', kind: 'file', exec: false, size: 1, sha256: sha('a'), data: Buffer.from('a') }], deletes: [] });
  assert.doesNotThrow(() => decode(good));
  assert.throws(() => decode(good.slice(0, -5)), /完整的 JSON/);

  const body = JSON.parse(good);
  assert.throws(() => decode(JSON.stringify({ ...body, digest: '0'.repeat(64) })), /摘要不符/);

  const tampered = structuredClone(body);
  tampered.puts[0].content = Buffer.from('b').toString('base64');
  assert.throws(() => decode(JSON.stringify(tampered)), /内容与声明的大小或摘要不符/);

  assert.throws(() => decode('x'.repeat(LIMITS.text + 1)), /超过/);
  const many = Array.from({ length: LIMITS.entries + 1 }, (_, index) => `f${index}`);
  assert.throws(() => decode(JSON.stringify({ v: 1, base: digestOf([]), digest: '0'.repeat(64), puts: [], deletes: many })), /条目超过/);
});

test('a package is refused for unsafe paths, links that leave the tree, excluded paths, and parent-child or case collisions', () => {
  const dirs = paths => encode({ base: digestOf([]), puts: paths.map(path => ({ path, kind: 'dir' })), deletes: [] });
  for (const path of ['../x', '/abs', 'a//b', 'a/./b', 'a\\b', 'x/../y', '.git/config', 'café']) {
    assert.throws(() => decode(dirs([path])), /目录镜像/, path);
  }
  assert.throws(() => decode(dirs(['.env'])), /排除项/);
  assert.throws(() => decode(dirs(['Dup', 'dup'])), /相撞/);
  assert.throws(() => decode(encode({ base: digestOf([]), puts: [{ path: 'l', kind: 'link', target: '/etc' }], deletes: [] })), /相对路径/);

  const file = { path: 'a', kind: 'file', exec: false, size: 1, sha256: sha('a'), data: Buffer.from('a') };
  assert.throws(() => decode(encode({ base: digestOf([]), puts: [file, { path: 'a/b', kind: 'dir' }], deletes: [] })), /父路径在包里是文件/);
  assert.throws(() => decode(encode({ base: digestOf([]), puts: [{ path: 'x/y', kind: 'dir' }], deletes: ['x'] })), /父路径被删除/);
});

test('a link whose target passes through another link is judged where it really lands: a chain that leaves the tree is refused', async t => {
  const root = await scratch(t);
  put(root, 'a/b/c/keep.txt', 'k');
  // a/b/c/L is a link to a, so a/b/c/L/../../../x resolves to the parent of the tree; no link's own target leaves it.
  symlinkSync('../..', join(root, 'a/b/c/L'));
  symlinkSync('a/b/c/L/../../../x', join(root, 't'));
  assert.throws(() => baseline(root), /指向树外/);
});

test('a link reached through a differently-cased alias of another link is resolved as that link', async t => {
  const root = await scratch(t);
  mkdirSync(join(root, 'sub'));
  symlinkSync('sub', join(root, 'd'));
  symlinkSync('D/../../out', join(root, 'x'));
  assert.throws(() => baseline(root), /指向树外/);
});

test('a link that leaves the tree through another link is refused when a package adds it', async t => {
  const root = await scratch(t);
  const pkg = decode(encode({ base: digestOf([]), puts: [{ path: 'sub', kind: 'dir' }, { path: 'sub/l', kind: 'link', target: '../../x' }], deletes: [] }));
  assert.throws(() => apply(root, pkg, []), /指向树外/);
  assert.equal(existsSync(join(root, 'sub')), false);
});

test('a root given through a symlink is not a directory to mirror, and a link ancestor is not a directory to put under', async t => {
  const root = await scratch(t), alias = join(await scratch(t), 'alias');
  symlinkSync(root, alias);
  assert.throws(() => baseline(alias), /不是目录/);

  mkdirSync(join(root, 'sub'));
  symlinkSync('sub', join(root, 'ln'));
  const base = baseline(root);
  const pkg = decode(encode({ base: digestOf(base), puts: [{ path: 'ln/x', kind: 'file', exec: false, size: 1, sha256: sha('x'), data: Buffer.from('x') }], deletes: [] }));
  assert.throws(() => apply(root, pkg, base), /父路径不是目录/);
  assert.equal(existsSync(join(root, 'sub/x')), false);
});

test('a new name that differs from an existing one only by case conflicts with it, even when the controller has no such name in the baseline', async t => {
  const main = await scratch(t), mirror = await scratch(t), candidates = join(await scratch(t), 'candidates');
  const base = baseline(main);
  put(mirror, 'foo.txt', 'from mirror');
  put(main, 'Foo.txt', 'added on controller');
  const refused = receive(main, candidates, packageFor(mirror, base), base);
  assert.deepEqual(refused, { applied: false, conflicts: ['Foo.txt'], candidate: refused.candidate });
  assert.equal(readFileSync(join(main, 'Foo.txt'), 'utf8'), 'added on controller');
});

test('a rollback moves a removed directory back as it was: the same inode and mode', async t => {
  const root = await scratch(t);
  mkdirSync(join(root, 'a'));
  chmodSync(join(root, 'a'), 0o750);
  put(root, 'z/.env', 'SECRET=1');
  const base = baseline(root);
  const inode = statSync(join(root, 'a')).ino;
  // a is removed first (sorted before z), then z is refused: it still holds the excluded .env.
  const pkg = decode(encode({ base: digestOf(base), puts: [], deletes: ['a', 'z'] }));

  assert.throws(() => apply(root, pkg, base), /排除项/);

  assert.equal(statSync(join(root, 'a')).ino, inode);
  assert.equal(statSync(join(root, 'a')).mode & 0o777, 0o750);
  assert.equal(readFileSync(join(root, 'z/.env'), 'utf8'), 'SECRET=1');
});

test('a link through an excluded entry is refused, since where it leads is not in the manifest', async t => {
  const root = await scratch(t), outside = await scratch(t);
  put(outside, 'file', 'outside');
  symlinkSync(outside, join(root, '.git'));
  symlinkSync('.git/file', join(root, 'link'));
  assert.throws(() => baseline(root), /排除项/);

  rmSync(join(root, '.git'));
  rmSync(join(root, 'link'));
  mkdirSync(join(root, 'node_modules'));
  put(root, 'node_modules/x.js', 'dep');
  symlinkSync('node_modules', join(root, 'm'));
  assert.throws(() => baseline(root), /排除项/);
});

test('a name that differs from a controller name only by case is refused as a conflict, and nothing is written', async t => {
  const main = await scratch(t);
  put(main, 'Foo.txt', 'controller');
  const base = baseline(main);
  const text = encode({ base: digestOf(base), puts: [{ path: 'foo.txt', kind: 'file', exec: false, size: 6, sha256: sha('mirror'), data: Buffer.from('mirror') }], deletes: [] });
  const result = apply(main, decode(text), base);
  assert.deepEqual(result, { applied: false, conflicts: ['Foo.txt'] });
  assert.deepEqual(readdirSync(main), ['Foo.txt']);
  assert.equal(readFileSync(join(main, 'Foo.txt'), 'utf8'), 'controller');
});

test('an excluded name written in another case cannot get past the exclusion', async t => {
  const main = await scratch(t);
  put(main, '.env', 'SECRET=1');
  const base = baseline(main);
  const text = encode({ base: digestOf(base), puts: [{ path: '.ENV', kind: 'file', exec: false, size: 1, sha256: sha('x'), data: Buffer.from('x') }], deletes: [] });
  const candidates = join(await scratch(t), 'candidates');
  assert.throws(() => receive(main, candidates, text, base), /排除项/);
  assert.equal(readFileSync(join(main, '.env'), 'utf8'), 'SECRET=1');
});

test('a chain of links that each branch into two others is refused within a fixed budget, not expanded', async t => {
  const root = await scratch(t);
  // Each link resolves the next one twice (back to the root in between), so L0 alone would expand to 2^30 steps.
  for (let i = 0; i < 30; i++) symlinkSync(`L${i + 1}/../L${i + 1}/../z`, join(root, `L${i}`));
  symlinkSync('z', join(root, 'L30'));
  assert.throws(() => baseline(root), /超过预算/);
});

test('a small package applied to a large controller is refused when the whole tree would exceed a limit', async t => {
  const main = await scratch(t);
  for (const name of ['a', 'b', 'c', 'd']) put(main, `${name}.txt`, name);
  const base = baseline(main);
  const saved = { ...LIMITS };
  t.after(() => Object.assign(LIMITS, saved));
  const pkg = decode(encode({ base: digestOf(base), puts: [{ path: 'e.txt', kind: 'file', exec: false, size: 1, sha256: sha('e'), data: Buffer.from('e') }], deletes: [] }));

  LIMITS.entries = base.length;
  assert.throws(() => apply(main, pkg, base), /超出条目数或容量上限/);
  LIMITS.entries = saved.entries;

  LIMITS.tree = 4;
  assert.throws(() => apply(main, pkg, base), /超出条目数或容量上限/);
  LIMITS.tree = saved.tree;

  assert.equal(existsSync(join(main, 'e.txt')), false);
  assert.equal(apply(main, pkg, base).applied, true);
});

test('a package naming one directory in two spellings is refused, whatever the order of its writes', () => {
  const file = (path, data) => ({ path, kind: 'file', exec: false, size: 1, sha256: sha(data), data: Buffer.from(data) });
  assert.throws(() => decode(encode({ base: digestOf([]), puts: [file('D/a', 'a'), file('d/b', 'b')], deletes: [] })), /相撞/);
  assert.throws(() => decode(encode({ base: digestOf([]), puts: [file('d/b', 'b'), file('D/a', 'a')], deletes: [] })), /相撞/);
});

test('a package writing under another spelling of a controller directory is refused as a conflict, and nothing is written', async t => {
  const root = await scratch(t);
  put(root, 'd/keep.txt', 'k');
  const base = baseline(root);
  const pkg = decode(encode({ base: digestOf(base), puts: [{ path: 'D/a', kind: 'file', exec: false, size: 1, sha256: sha('a'), data: Buffer.from('a') }], deletes: [] }));
  assert.deepEqual(apply(root, pkg, base), { applied: false, conflicts: ['d'] });
  assert.deepEqual(readdirSync(root), ['d']);
});

test('a link target spelled in decomposed form is refused, since some volumes read it as the composed name', async t => {
  const root = await scratch(t);
  writeFileSync(join(root, 'café.txt'), 'x');
  symlinkSync('café.txt', join(root, 'l'));
  assert.throws(() => baseline(root), /NFC/);
  rmSync(join(root, 'l'));
  symlinkSync('café.txt', join(root, 'l'));
  assert.equal(baseline(root).find(entry => entry.path === 'l').target, 'café.txt');
});

test('a long relative target with no link in it is not counted against the expansion budget', async t => {
  const root = await scratch(t);
  const target = `${'x/'.repeat(1500)}end.txt`;
  const pkg = decode(encode({ base: digestOf([]), puts: [{ path: 'l', kind: 'link', target }], deletes: [] }));
  try {
    assert.equal(apply(root, pkg, []).applied, true);
  } catch (error) {
    // Some filesystems have a lower limit on the stored link target than the mirror validator.
    assert.equal(error.code, 'ENAMETOOLONG');
    assert.deepEqual(readdirSync(root), []);
    return;
  }
  assert.equal(readlinkSync(join(root, 'l')), target);
});

test('a package made from another baseline is refused before anything is read or changed', async t => {
  const root = await scratch(t);
  put(root, 'a.txt', 'a');
  const pkg = decode(packageFor(root, []));
  assert.throws(() => apply(root, pkg, baseline(root)), /另一份基线/);
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a');
});

test('mirror rejects too long or deep paths in both writes and deletes', () => {
  const base = digestOf([]);
  const long = '汉'.repeat(Math.floor(LIMITS.pathBytes / 3) + 1);
  const deep = 'a/'.repeat(LIMITS.pathDepth) + 'b';
  for (const [path, error] of [[long, /字节上限/], [deep, /层路径上限/]]) {
    assert.throws(() => decode(encode({ base, puts: [{ path, kind: 'dir' }], deletes: [] })), error);
    assert.throws(() => decode(encode({ base, puts: [], deletes: [path] })), error);
  }
});
