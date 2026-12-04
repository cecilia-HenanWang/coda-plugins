// Agent 代发好友私信的免确认授权：按 (threadId, recordId) 记在状态目录，换会话、换会话记录、换发件身份或对端公钥都得重新确认。
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILE = 'agent-send-grants.json', MAX_GRANTS = 500;

const fileOf = stateDir => join(stateDir, FILE);
const same = (a, b) => a.threadId === b.threadId && a.recordId === b.recordId;

// 文件不存在或内容损坏都当成空表。
async function load(stateDir) {
  try {
    const { grants } = JSON.parse(await readFile(fileOf(stateDir), 'utf8'));
    return grants.filter(one => [one.threadId, one.recordId, one.senderId, one.peerId].every(text => typeof text === 'string') && Number.isFinite(one.grantedAt));
  } catch { return []; }
}

export async function hasSendGrant(stateDir, { threadId, recordId, senderId, peerId }) {
  return (await load(stateDir)).some(one => same(one, { threadId, recordId }) && one.senderId === senderId && one.peerId === peerId);
}

export async function saveSendGrant(stateDir, { threadId, recordId, senderId, peerId, now }) {
  const grants = [{ threadId, recordId, senderId, peerId, grantedAt: now }, ...(await load(stateDir)).filter(one => !same(one, { threadId, recordId }))];
  grants.sort((a, b) => b.grantedAt - a.grantedAt);
  const tmp = `${fileOf(stateDir)}.${randomUUID()}.tmp`;
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(tmp, JSON.stringify({ grants: grants.slice(0, MAX_GRANTS) }), { mode: 0o600 });
  await rename(tmp, fileOf(stateDir));
}
