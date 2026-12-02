// 本机分享给群的附件：`<dir>/blobs/<sha256>`（文件 0600）存正文，`<dir>/index.json`（临时文件 + rename 原子替换）记每个摘要授权给哪些
// `(群, 本人登记时的任期 termHash)`；目录 0700。只有授权给某群本人当前任期的摘要才能经该群下载：持有摘要本身不授予跨群下载权，
// 退群再重入（新任期）后旧任期的授权也不再生效。索引的读改写一个接一个。
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { invalidInput } from './envelope.mjs';
import { isGroupId } from './group-events.mjs';

export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/, MAX_LABEL = 256;
// 附件摘要与任期 termHash 都是 64 位小写十六进制。
export const isSha256 = value => typeof value === 'string' && SHA256.test(value);
const granted = (entry, group, termHash) => entry.grants.some(one => one.group === group && one.termHash === termHash);

const label = (value, what) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value || value.length > MAX_LABEL) throw invalidInput(`${what}须为 1 到 ${MAX_LABEL} 个字符`);
  return value;
};

/** `dir`：friend-chat 私有数据目录下的附件子目录。 */
export function createGroupAttachments(dir) {
  const blobs = join(dir, 'blobs'), indexPath = join(dir, 'index.json');
  let queue = Promise.resolve();
  const serial = run => {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  };
  async function readIndex() {
    try { return JSON.parse(await readFile(indexPath, 'utf8')).blobs; } catch (e) { if (e?.code === 'ENOENT') return {}; throw e; }
  }
  async function atomicWrite(path, data) {
    const temp = join(dir, `.tmp-${randomUUID()}`);
    try {
      await writeFile(temp, data, { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, path);
    } catch (e) { await rm(temp, { force: true }); throw e; }
  }
  const writeIndex = index => atomicWrite(indexPath, JSON.stringify({ v: 1, blobs: index }));
  async function exists(path) {
    try { return (await stat(path)).isFile(); } catch (e) { if (e?.code === 'ENOENT') return false; throw e; }
  }

  return {
    /** 登记一个分享给 `group` 本人当前任期 `termHash` 的附件（1 字节到 16 MiB），给 `{ sha256, size, name?, mime? }`。 */
    register({ group, termHash, bytes, name, mime } = {}) {
      if (!isGroupId(group) || !isSha256(termHash)) return Promise.reject(invalidInput('群 ID 或任期不合法'));
      if (!(bytes instanceof Uint8Array)) return Promise.reject(invalidInput('附件须为二进制'));
      if (bytes.length < 1 || bytes.length > MAX_ATTACHMENT_BYTES) return Promise.reject(invalidInput(`附件须为 1 字节到 ${MAX_ATTACHMENT_BYTES} 字节`));
      let labels;
      try { labels = { name: label(name, '附件名'), mime: label(mime, 'MIME 类型') }; } catch (e) { return Promise.reject(e); }
      const sha256 = createHash('sha256').update(bytes).digest('hex'), size = bytes.length;
      return serial(async () => {
        await mkdir(blobs, { recursive: true, mode: 0o700 });
        await chmod(dir, 0o700);
        await chmod(blobs, 0o700);
        const path = join(blobs, sha256);
        if (!(await exists(path))) await atomicWrite(path, bytes);
        const index = await readIndex(), old = index[sha256];
        const entry = { size, grants: [...(old?.grants ?? []).filter(one => one.group !== group || one.termHash !== termHash), { group, termHash }], ...(labels.name ? { name: labels.name } : old?.name ? { name: old.name } : {}),
          ...(labels.mime ? { mime: labels.mime } : old?.mime ? { mime: old.mime } : {}) };
        await writeIndex({ ...index, [sha256]: entry });
        return { sha256, size, ...(entry.name ? { name: entry.name } : {}), ...(entry.mime ? { mime: entry.mime } : {}) };
      });
    },

    /**
     * 授权给 `group` 本人当前任期 `termHash` 的附件：`{ size, sha256, createReadStream() }`；摘要不合法、不存在或没授权给这个群的
     * 这一任期给 null。
     */
    async openForGroup({ group, termHash, sha256 } = {}) {
      if (!isGroupId(group) || !isSha256(termHash) || !isSha256(sha256)) return null;
      const entry = (await serial(readIndex))[sha256];
      if (!entry || !granted(entry, group, termHash)) return null;
      const path = join(blobs, sha256);
      let info;
      try { info = await stat(path); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
      if (!info.isFile() || info.size !== entry.size) return null;
      return { size: entry.size, sha256, createReadStream: () => createReadStream(path) };
    },

    /** 本机退群：撤销各附件对 `group` 各任期的授权，不再属于任何群的附件一并删掉。 */
    revokeGroup(group) {
      if (!isGroupId(group)) return Promise.reject(invalidInput('群 ID 不合法'));
      return serial(async () => {
        const index = await readIndex(), next = {}, orphans = [];
        let changed = false;
        for (const [sha256, entry] of Object.entries(index)) {
          const grants = entry.grants.filter(one => one.group !== group);
          changed ||= grants.length !== entry.grants.length;
          if (grants.length) next[sha256] = { ...entry, grants };
          else orphans.push(sha256);
        }
        if (!changed) return;
        await writeIndex(next);
        for (const sha256 of orphans) await rm(join(blobs, sha256), { force: true });
      });
    },
  };
}
