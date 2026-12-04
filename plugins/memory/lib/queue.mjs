// 按项目串行：进程内严格 FIFO 的 Promise 队列，加进程间的目录锁。
// 同一台机器上的多个会话、多个插件进程因此不会同时改同一个研究仓的记忆文件：日志的编号在锁内分配，不撞号、不错位。
// 锁目录在插件状态目录里（<stateDir>/projects/<项目>/.lock），不在研究仓里；这个文件只碰锁目录。
// 项目的记忆也在同一个项目目录下（<stateDir>/projects/<项目>/memory/），读写它的是 store.mjs，这里只给出它相对状态目录的写法。
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fail } from './definitions.mjs';

// 项目 id 编码成单层目录名：字母、数字、下划线、连字符原样保留，其余字符转 %XX（%XX 的 % 不在保留集里，所以不会撞名）；
// 「.」也被转码，路径穿越进不来。
export function safeProjectId(projectId) {
  if (typeof projectId !== 'string' || !projectId) throw new Error(`projectId 必须是非空字符串：${JSON.stringify(projectId)}`);
  const safe = [...Buffer.from(projectId, 'utf8')].map(byte => {
    const char = String.fromCharCode(byte);
    return /[A-Za-z0-9_-]/.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }).join('');
  if (safe.length > 200) throw new Error(`projectId 太长：${projectId.length} 个字符`);
  return safe;
}

// 项目的状态目录：锁在这里，记忆在其下的 memory/（memoryRel 是它相对状态目录的写法，供 openStore 用）。
export const projectDir = (stateDir, projectId) => join(stateDir, 'projects', safeProjectId(projectId));
export const memoryRel = projectId => `projects/${safeProjectId(projectId)}/memory`;

const alive = pid => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
};
async function readOwner(lockDir) {
  try { return JSON.parse(await readFile(join(lockDir, 'owner.json'), 'utf8')); } catch { return null; }
}

// 只在持有者进程确已退出（ESRCH）时才算过期：持有者还活着就一直等，绝不中途抢锁。
// 没有可用 pid 的锁（持有者刚 mkdir 还没写完，或 owner.json 坏了）才按目录的年龄判断。
async function isStale(lockDir, staleMs) {
  const owner = await readOwner(lockDir);
  if (Number.isInteger(owner?.pid) && owner.pid > 0) return !alive(owner.pid);
  const info = await stat(lockDir).catch(() => null);
  return !!info && Date.now() - info.mtimeMs > staleMs;
}

// 把过期的锁挪走再删。挪走之后核对挪走的确是刚判过期的那一把：别的等待者可能已经清掉它并建了新锁，
// 这时把新锁放回去，不能误删。
async function reap(lockDir, staleMs) {
  const before = await readOwner(lockDir);
  if (!await isStale(lockDir, staleMs)) return;
  const moved = `${lockDir}.stale-${randomBytes(4).toString('hex')}`;
  try { await rename(lockDir, moved); } catch { return; }
  const owner = await readOwner(moved);
  if (owner?.token === before?.token) { await rm(moved, { recursive: true, force: true }); return; }
  await rename(moved, lockDir).catch(() => rm(moved, { recursive: true, force: true }));
}

async function acquire(dir, { staleMs, timeoutMs }) {
  const lockDir = join(dir, '.lock'), token = randomBytes(8).toString('hex'), deadline = Date.now() + timeoutMs;
  await mkdir(dir, { recursive: true });
  for (let wait = 20; ; wait = Math.min(wait * 1.5, 250)) {
    try {
      await mkdir(lockDir);
      await writeFile(join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }));
      return { lockDir, token };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    await reap(lockDir, staleMs);
    if (Date.now() > deadline) throw fail('lock_timeout', `等待项目锁超时：${lockDir}`);
    await delay(wait);
  }
}

// 锁已被别人当过期清掉并重建时，不删别人的。
async function release({ lockDir, token }) {
  if ((await readOwner(lockDir))?.token === token) await rm(lockDir, { recursive: true, force: true });
}

const tails = new Map();

/**
 * 锁凭证：证明调用方此刻持有这个项目的锁。held 只读，持锁期间为 true，回调结束（成功或抛错）后、目录锁释放之前变成 false。
 * 存储层的写函数第一行断言 lock?.held（不变式 I7），所以写路径只能从 withProjectLock 的回调里走。
 * 凭证只在回调运行期间有效：不要存起来留到回调之后用，也不要自己造一个。
 * @typedef {{readonly held: boolean}} ProjectLock
 */

/**
 * 同一项目的 fn 一个接一个跑（FIFO，成功或抛错都放行下一个），并持有跨进程的目录锁；fn 收到锁凭证。
 * 返回 fn 的结果；fn 抛什么这里就抛什么。等锁超过 timeoutMs 抛 lock_timeout（fn 没有运行）。
 * @template R
 * @param {string} stateDir   插件状态目录
 * @param {string} projectId  项目 ID
 * @param {(lock: ProjectLock) => R | Promise<R>} fn
 * @param {{staleMs?: number, timeoutMs?: number}} [options]  staleMs：没有可用 pid 的锁多久算过期；timeoutMs：最多等多久
 * @returns {Promise<R>}
 */
export async function withProjectLock(stateDir, projectId, fn, { staleMs = 10_000, timeoutMs = 10 * 60_000 } = {}) {
  const dir = projectDir(stateDir, projectId), key = resolve(dir);
  const run = (tails.get(key) ?? Promise.resolve()).then(async () => {
    const owned = await acquire(dir, { staleMs, timeoutMs });
    let held = true;
    const lock = Object.freeze({ get held() { return held; } });
    // 先作废凭证再放锁：任何时刻都不存在「锁已放开而凭证仍有效」。
    try { return await fn(lock); } finally { held = false; await release(owned); }
  });
  const tail = run.catch(() => {});
  tails.set(key, tail);
  tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return run;
}
