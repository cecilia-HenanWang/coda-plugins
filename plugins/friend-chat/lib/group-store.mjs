// 群组的追加式持久化：`<stateDir>/roots/<rootHash>/groups/<groupHash>/`（目录 0700、文件 0600）。
// - events.ndjson：每条已验收的永久原件一行，只追加不重写；重启按行重放进状态机，localSeq 与 logSeq 随之确定性恢复。
//   末尾没写完的半截行（无换行，或最后一行解析不了）按它在原始字节里的起点截掉，前面的历史不动；
//   其余每条完整行都必须直接入账，否则报带行号的损坏错误，不静默丢历史。
// - state.json：临时文件 + rename 原子替换的易变状态 `{ v: 1, group, root, neighbors, peerCursors, pendingInvites, headSeq }`。
// 每个群一条串行队列；一批的事件合成一块追加，追加或随后写 state.json 任一步失败，都把 events.ndjson 截回这批之前的长度、
// 丢掉该群的内存状态（下次访问从磁盘重建），调用报错就一定没留下这批的任何事件。待决池只在内存，重启后靠重新同步补回。
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isAuthor } from '@coda-console/protocol/accord';
import { invalidInput } from './envelope.mjs';
import { isGroupId, signerOf } from './group-events.mjs';
import { createGroupState } from './group-state.mjs';

const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 24);
const EVENTS = 'events.ndjson', STATE = 'state.json', NONE = new Set();

const corrupt = (line, reason) => new Error(`events.ndjson 第 ${line} 行损坏：${reason}`);
const readOrNull = async path => {
  try { return await readFile(path); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
};

/** 本机 selfRoot 在 stateDir 下的群组存储。同一群的操作按调用顺序串行。 */
export function createGroupStore(stateDir, selfRoot) {
  if (!isAuthor(selfRoot)) throw new TypeError('selfRoot 不是合法的 Accord 公钥');
  const base = join(stateDir, 'roots', digest(selfRoot), 'groups');
  const loaded = new Map(), queues = new Map();
  let counter = 0;
  const dirOf = group => join(base, digest(group));

  function serial(group, run) {
    if (!isGroupId(group)) return Promise.reject(invalidInput('群 ID 不合法'));
    const result = (queues.get(group) ?? Promise.resolve()).then(async () => run(await load(group)));
    queues.set(group, result.catch(() => {}));
    return result;
  }

  async function load(group) {
    if (loaded.has(group)) return loaded.get(group);
    const dir = dirOf(group), path = join(dir, EVENTS), state = createGroupState(group), bytes = await readOrNull(path);
    let size = 0;
    for (let line = 1; bytes && size < bytes.length; line++) {
      const end = bytes.indexOf(0x0a, size);
      if (end < 0) break;
      let record;
      try { record = JSON.parse(bytes.subarray(size, end).toString('utf8')); } catch {
        if (end + 1 < bytes.length) throw corrupt(line, '不是合法 JSON');
        break;
      }
      const { status, reason } = state.accept(record, signerOf(record));
      if (status !== 'accepted') throw corrupt(line, reason ?? status);
      size = end + 1;
    }
    if (bytes && size < bytes.length) await truncate(path, size);
    const saved = JSON.parse((await readOrNull(join(dir, STATE))) ?? 'null');
    for (const record of Object.values(saved?.neighbors ?? {})) state.accept(record, signerOf(record));
    const entry = { state, size, peerCursors: saved?.peerCursors ?? {}, pendingInvites: saved?.pendingInvites ?? {}, headSeq: saved?.headSeq ?? 0 };
    loaded.set(group, entry);
    return entry;
  }

  async function saveState(group, entry) {
    const target = join(dirOf(group), STATE), temporary = `${target}.${process.pid}.${++counter}.tmp`;
    const content = { v: 1, group, root: selfRoot, neighbors: entry.state.neighbors(), peerCursors: entry.peerCursors, pendingInvites: entry.pendingInvites, headSeq: entry.headSeq };
    try {
      await writeFile(temporary, `${JSON.stringify(content)}\n`, { mode: 0o600 });
      await rename(temporary, target);
    } catch (e) { await rm(temporary, { force: true }).catch(() => {}); throw e; }
  }

  // 改动内存后落盘；任何一步失败都把日志截回这批之前、丢掉该群的内存状态再抛出。
  async function persist(group, entry, appended, stateChanged) {
    if (!appended.length && !stateChanged) return;
    const path = join(dirOf(group), EVENTS), before = entry.size;
    try {
      await mkdir(dirOf(group), { recursive: true, mode: 0o700 });
      if (appended.length) {
        const batch = Buffer.from(appended.map(one => `${JSON.stringify(one.record)}\n`).join(''));
        await appendFile(path, batch, { mode: 0o600 });
        entry.size += batch.length;
      }
      if (stateChanged) await saveState(group, entry);
    } catch (e) {
      loaded.delete(group);
      // 截回失败（如日志还不存在）也照样抛原来的错。
      if (appended.length) await truncate(path, before).catch(() => {});
      throw e;
    }
  }

  async function accept(group, entry, items, blocked = NONE) {
    const results = [], appended = [];
    let changed = false;
    for (const { record, signer } of items) {
      const { appended: added, neighbors, ...result } = entry.state.accept(record, signer);
      appended.push(...added);
      changed ||= neighbors;
      // 会话 head 只被作者与签名机器都没被拉黑的新消息推进。
      for (const one of added) {
        const seq = entry.state.localSeqOf(one.hash);
        if (seq > entry.headSeq && !blocked.has(one.record.author) && !blocked.has(signerOf(one.record))) { entry.headSeq = seq; changed = true; }
      }
      results.push(result);
    }
    await persist(group, entry, appended, changed);
    return results;
  }

  return {
    /**
     * 一批已验签的 `{ record, signer }` 依次验收并落盘：各自的 `{ status, reason? }`（status 见 createGroupState）。
     * `blocked`：此刻拉黑的公钥；这批里新入账的 text 只有作者与签名机器都不在其中，才推进会话 head。
     */
    ingest: (group, items, { blocked } = {}) => serial(group, entry => accept(group, entry, items, blocked)),

    /**
     * 非成员推来的入群：`items[0]` 是它的 join，此刻就能入账（见 createGroupState 的 joinable）才把这批依次验收落盘、给各自的结果；
     * 否则什么也不写，给 null。判断与写入在同一个串行里。
     */
    enter: (group, items) => serial(group, entry => (entry.state.joinable(items[0].record, items[0].signer) ? accept(group, entry, items) : null)),

    /** 群的当前概况：`{ title, revision, members, neighbors, conflicts, pending, size, texts }`。 */
    info: group => serial(group, ({ state }) => ({
      title: state.title(), revision: state.profile()?.revision ?? 0, members: state.members(), neighbors: state.neighbors(), conflicts: state.conflicts(),
      pending: state.pendingCount(), size: state.size(), texts: state.textCount(),
    })),

    /** 作者在群里已入账链的最后一条 `{ seq, hash }`，没有为 null。 */
    tip: (group, author) => serial(group, ({ state }) => state.tip(author)),

    /** 作者在群里的当前任期，见 createGroupState 的 term。 */
    term: (group, author) => serial(group, ({ state }) => state.term(author)),

    /** 磁盘上的群 ID：取自 state.json，没有它（如建群落盘了日志、还没写 state.json 就中断）就取 events.ndjson 第一行的群。 */
    async groups() {
      let dirs;
      try { dirs = await readdir(base); } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
      const found = [];
      for (const dir of dirs) {
        let group = JSON.parse((await readOrNull(join(base, dir, STATE))) ?? 'null')?.group;
        if (group === undefined) {
          const bytes = await readOrNull(join(base, dir, EVENTS)), end = bytes?.indexOf(0x0a) ?? -1;
          try { group = end > 0 ? JSON.parse(bytes.subarray(0, end).toString('utf8'))?.body?.group : undefined; } catch {}
        }
        if (isGroupId(group) && digest(group) === dir) found.push(group);
      }
      return found;
    },

    /** 对外同步页，见 createGroupState 的 exportEvents。 */
    exportEvents: (group, options) => serial(group, ({ state }) => state.exportEvents(options)),

    /** coda/session@1 read 的消息页，见 createGroupState 的 readTexts。 */
    readTexts: (group, options) => serial(group, ({ state }) => state.readTexts(options)),

    /** text 事件的 localSeq，见 createGroupState 的 localSeqOf。 */
    localSeq: (group, hash) => serial(group, ({ state }) => state.localSeqOf(hash)),

    /**
     * 会话 head：已发布过的最大消息 localSeq（落盘在 state.json 的 headSeq），没有为 null。只增不减：拉黑隐藏历史发言不让它退，
     * 被拉黑者之后的新消息不让它进（不误触发未读与提醒），其他人的新消息 localSeq 更大、照常推进。
     */
    head: group => serial(group, ({ headSeq }) => (headSeq ? String(headSeq) : null)),

    /** state.json 里给同步用的 `{ peerCursors, pendingInvites }`。 */
    meta: group => serial(group, ({ peerCursors, pendingInvites }) => ({ peerCursors, pendingInvites })),

    /** 替换 `peerCursors` / `pendingInvites`（给了哪个换哪个）并原子落盘。 */
    setMeta: (group, { peerCursors, pendingInvites } = {}) => serial(group, async entry => {
      if (peerCursors !== undefined) entry.peerCursors = peerCursors;
      if (pendingInvites !== undefined) entry.pendingInvites = pendingInvites;
      await persist(group, entry, [], true);
    }),
  };
}
