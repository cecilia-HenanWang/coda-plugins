// lib/queue.mjs：按项目 FIFO 的队列、进程间的目录锁，以及交给回调的锁凭证（不变式 I7 的来源）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { memoryRel, projectDir, safeProjectId, withProjectLock } from '../../../plugins/memory/lib/queue.mjs';

const CHILD = fileURLToPath(new URL('./queue-child.mjs', import.meta.url));
const tmp = t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-queue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('safeProjectId 编码成单层目录名，不会路径穿越也不会撞名', () => {
  assert.equal(safeProjectId('proj_1-a'), 'proj_1-a');
  assert.equal(safeProjectId('../a'), '%2E%2E%2Fa');
  assert.notEqual(safeProjectId('a/b'), safeProjectId('a%2Fb'));
  assert.equal(projectDir('/s', '../../x'), '/s/projects/%2E%2E%2F%2E%2E%2Fx');
  assert.equal(memoryRel('../a'), 'projects/%2E%2E%2Fa/memory');
  assert.equal(join('/s', memoryRel('p')), join(projectDir('/s', 'p'), 'memory'));
  assert.throws(() => safeProjectId(''), /projectId/);
  assert.throws(() => safeProjectId('a'.repeat(201)), /太长/);
});

test('回调收到锁凭证：持锁期间 held 为 true，回调结束后为 false，凭证只读', async t => {
  const stateDir = tmp(t), lockDir = join(projectDir(stateDir, 'p'), '.lock');
  let kept;
  const result = await withProjectLock(stateDir, 'p', async lock => {
    kept = lock;
    assert.equal(lock.held, true);
    assert.equal(existsSync(lockDir), true);
    await delay(5);
    assert.equal(lock.held, true);
    return 'done';
  });
  assert.equal(result, 'done');
  assert.equal(kept.held, false);
  assert.equal(existsSync(lockDir), false);
  // 凭证不能被改回去：过期的凭证再也通不过写函数的断言。
  assert.throws(() => { kept.held = true; }, TypeError);
  assert.equal(kept.held, false);
});

test('回调抛错时凭证同样作废，每次调用拿到的是新的凭证', async t => {
  const stateDir = tmp(t), seen = [];
  await assert.rejects(withProjectLock(stateDir, 'p', async lock => { seen.push(lock); throw new Error('坏了'); }), /坏了/);
  await withProjectLock(stateDir, 'p', lock => { seen.push(lock); assert.equal(seen[0].held, false); assert.equal(lock.held, true); });
  assert.notEqual(seen[0], seen[1]);
  assert.deepEqual(seen.map(lock => lock.held), [false, false]);
});

test('等锁超时的调用没有运行回调，也就拿不到凭证', async t => {
  const stateDir = tmp(t), lock = join(projectDir(stateDir, 'p'), '.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ token: 'old', pid: process.pid, createdAt: Date.now() }));
  let ran = false;
  await assert.rejects(withProjectLock(stateDir, 'p', () => { ran = true; }, { timeoutMs: 100 }), { code: 'lock_timeout' });
  assert.equal(ran, false);
});

test('withProjectLock 同一项目严格 FIFO 且不重叠，出错也放行下一项', async t => {
  const stateDir = tmp(t), events = [];
  const task = (name, ms, fail) => () => withProjectLock(stateDir, 'p', async () => {
    events.push(`start ${name}`);
    await delay(ms);
    events.push(`end ${name}`);
    if (fail) throw new Error(name);
    return name;
  });
  const results = await Promise.allSettled([task('a', 40)(), task('b', 5, true)(), task('c', 20)(), task('d', 0)()]);
  assert.deepEqual(events, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c', 'start d', 'end d']);
  assert.deepEqual(results.map(r => r.value ?? r.reason.message), ['a', 'b', 'c', 'd']);
  assert.equal(results[1].status, 'rejected');
  assert.equal(existsSync(join(projectDir(stateDir, 'p'), '.lock')), false);
});

// 不同项目并行：两边都进了临界区才一起放行；若被串行化，永远凑不齐，测试超时失败。
test('withProjectLock 不同项目互不等待', { timeout: 5000 }, async t => {
  const stateDir = tmp(t);
  let entered = 0, release;
  const both = new Promise(resolve => { release = resolve; });
  await Promise.all(['x', 'y'].map(id => withProjectLock(stateDir, id, async () => {
    if (++entered === 2) release();
    await both;
  })));
  assert.equal(entered, 2);
});

test('withProjectLock 跨进程互斥：几个进程的临界区一个接一个', async t => {
  const stateDir = tmp(t), log = join(stateDir, 'log.txt');
  writeFileSync(log, '');
  const children = Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHILD, stateDir, 'p', log, '60'], { stdio: 'inherit' });
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`子进程退出码 ${code}`))));
  }));
  await Promise.all(children);
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 8);
  for (let i = 0; i < lines.length; i += 2) {
    const [enter, pid] = lines[i].split(' ');
    assert.deepEqual([enter, lines[i + 1]], ['enter', `exit ${pid}`]);
  }
});

const plant = (stateDir, owner) => {
  const lock = join(projectDir(stateDir, 'p'), '.lock');
  mkdirSync(lock, { recursive: true });
  if (owner) writeFileSync(join(lock, 'owner.json'), JSON.stringify({ token: 'old', ...owner }));
  return lock;
};

test('withProjectLock 清理持有者已退出的锁，以及没有有效 pid 且过期的锁', async t => {
  const stateDir = tmp(t);
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  plant(stateDir, { pid: dead, createdAt: Date.now() });
  assert.equal(await withProjectLock(stateDir, 'p', async () => 'dead'), 'dead');
  // 没有 owner.json、pid 不是整数：按目录年龄，没到期不动，到期才清。
  const lock = plant(stateDir, { pid: 'x' });
  await assert.rejects(withProjectLock(stateDir, 'p', async () => {}, { timeoutMs: 150 }), { code: 'lock_timeout' });
  assert.equal(await withProjectLock(stateDir, 'p', async () => 'stale', { staleMs: 50 }), 'stale');
  rmSync(lock, { recursive: true, force: true });
  plant(stateDir);
  assert.equal(await withProjectLock(stateDir, 'p', async () => 'ownerless', { staleMs: 50 }), 'ownerless');
  assert.equal(existsSync(lock), false);
});

test('withProjectLock 不按超时回收仍活着的持有者，等不到就超时', async t => {
  const stateDir = tmp(t), lock = plant(stateDir, { pid: process.pid, createdAt: 0 });
  await assert.rejects(withProjectLock(stateDir, 'p', async () => {}, { timeoutMs: 200, staleMs: 1 }), { code: 'lock_timeout' });
  assert.equal(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')).token, 'old');
});

test('withProjectLock 的锁被当过期清掉后，释放时不删别人新建的锁', async t => {
  const stateDir = tmp(t), lock = join(projectDir(stateDir, 'p'), '.lock');
  await withProjectLock(stateDir, 'p', async () => {
    rmSync(lock, { recursive: true });
    plant(stateDir, { pid: process.pid, createdAt: Date.now(), token: 'someone-else' });
  });
  assert.equal(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')).token, 'someone-else');
});
