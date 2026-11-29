import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { encodeLog } from '../../../plugins/memory/lib/optmem.mjs';
import { memoryRel } from '../../../plugins/memory/lib/queue.mjs';
import { activate, deactivate } from '../../../plugins/memory/main.mjs';
import manifest from '../../../plugins/memory/package.json' with { type: 'json' };
import { createMockCoda, TEST_OWNER } from '../../helpers/mock-coda.mjs';
import { recordId } from '../records.mjs';
import { snapshot, temporary } from './helpers.mjs';

const ENGINE = 'memory/engine@1', MACHINE = 'coda/machine@1', THREAD = 'coda/thread@1';
const engine = { kind: ENGINE, id: recordId('memory', ENGINE, 'local') };
const caller = { machine: '本机', parent: { kind: THREAD, id: '会话' } };
const ready = (path, id = '项目') => ({ path, project: { id }, state: 'ready' });
const expectedRecord = (name, projects) => [{ key: 'local', spec: { name, status: '就绪', projects }, status: { ready: true } }];
const inputs = { wake: {}, note: { text: '一条记忆' }, nap: { block: '0-1', summary: '两条摘要' },
  recall: { pattern: '记忆' }, zoom: { block: '0-1' }, forget: { block: '0-1' } };
// 记忆目录设置现在只指向旧版仓内记忆，项目第一次调用时导入：在目录里放一条旧记忆，清掉项目级记忆后再 wake，读到哪条就是哪个目录生效。
const seedLegacy = (h, dir, text) => {
  mkdirSync(join(h.repo, dir), { recursive: true });
  writeFileSync(join(h.repo, dir, 'LOG.txt'), encodeLog(0, '2026-11-29', text));
};
const wakeAfterReset = async h => {
  rmSync(join(h.state, 'projects'), { recursive: true, force: true });
  return (await h.call('wake')).text;
};
const instructions = fileURLToPath(new URL('../../../plugins/memory/scripts/instructions.mjs', import.meta.url));

// 复用仓库的假宿主校验清单中的记录、输入与结果。只补本插件所用的调用方上下文及工作区查询。
function fixture(t, settings = {}) {
  const root = temporary(t), repo = join(root, '仓库'), state = join(root, 'state');
  mkdirSync(repo);
  const host = createMockCoda({
    plugin: { id: 'memory', state, protocols: manifest.contributes.protocols }, settings,
    records: [
      { kind: MACHINE, owner: TEST_OWNER, id: caller.machine, spec: { name: '测试机' } },
      { kind: MACHINE, owner: 'other', id: '异机', spec: { name: '另一台机器' } },
    ],
  });
  const { coda } = host, contexts = new AsyncLocalStorage();
  const register = coda.handle;
  coda.handle = t.mock.fn((kind, op, fn) => register(kind, op, (input, ctx) => fn(input, { ...ctx, ...contexts.getStore() })));
  const workspaces = new Map([[caller.parent.id, ready(repo)]]);
  coda.query = t.mock.fn(async (ref, op) => {
    assert.equal(ref.kind, THREAD);
    assert.equal(op, 'workspace');
    if (!workspaces.has(ref.id)) throw coda.error('not_found', '会话已删除');
    return workspaces.get(ref.id);
  });
  coda.on = t.mock.fn();
  t.mock.method(coda, 'replace');
  t.mock.method(coda, 'watch');
  t.mock.method(coda.settings, 'onChange');
  t.after(async () => { await deactivate(); host.close(); assert.equal(coda.on.mock.callCount(), 0); });
  return {
    coda, repo, root, state, workspaces,
    start: options => activate(coda, options),
    call: (op, input = {}, ctx = { caller }) => contexts.run(ctx, () => host.call(engine, op, input)),
    change: raw => coda.settings.onChange.mock.calls[0].arguments[0](raw),
    renameMachine: name => coda.watch.mock.calls[0].arguments[1]({
      type: 'MODIFIED', entry: { id: caller.machine, local: true, spec: { name } },
    }),
  };
}

test('发布一条就绪的本机记录，登记清单中的六个处理函数', async t => {
  const h = fixture(t);
  await h.start();
  assert.deepEqual(h.coda.replace.mock.calls.map(call => call.arguments), [[ENGINE, expectedRecord('测试机', 0)]]);
  const [record] = await h.coda.list(ENGINE);
  assert.equal(record.id, engine.id);
  assert.equal(record.local, true);
  assert.deepEqual(h.coda.handle.mock.calls.map(call => call.arguments.slice(0, 2)), Object.keys(inputs).map(op => [ENGINE, op]));
  const [kind, , filter] = h.coda.watch.mock.calls[0].arguments;
  assert.equal(kind, MACHINE);
  assert.deepEqual(filter, { scope: 'local' });
  await h.call('wake');
  await h.call('wake');
  assert.deepEqual(h.coda.replace.mock.calls.map(call => call.arguments[1]), [expectedRecord('测试机', 0), expectedRecord('测试机', 1)]);
  assert.equal((await h.coda.list(ENGINE)).length, 1);
});

test('跨机、缺少 caller 或机器号的六种操作全部 forbidden，不查询工作区也不改文件', async t => {
  const h = fixture(t);
  await h.start();
  writeFileSync(join(h.repo, '研究笔记'), '原有资料');
  const before = snapshot(h.root);
  const contexts = [{}, { caller: null }, { caller: { parent: caller.parent } },
    ...['异机', undefined, null, ''].map(machine => ({ caller: { ...caller, machine } }))];
  for (const ctx of contexts) {
    for (const [op, input] of [...Object.entries(inputs), ['nap', {}]]) {
      await assert.rejects(h.call(op, input, ctx), { code: 'forbidden', effects: 'none' });
    }
  }
  assert.equal(h.coda.query.mock.callCount(), 0);
  assert.equal(h.coda.replace.mock.callCount(), 1);
  assert.deepEqual(snapshot(h.root), before);
});

test('机器监听还未给出 ID 时只查询本机记录，无法确认本机号就拒绝', async t => {
  const h = fixture(t);
  h.coda.watch.mock.mockImplementationOnce(async () => ({ dispose() {} }));
  const list = t.mock.method(h.coda, 'list');
  await h.start();
  assert.equal((await h.call('wake')).total, 0);
  assert.deepEqual(list.mock.calls[0].arguments, [MACHINE, { scope: 'local' }]);
  await assert.rejects(h.call('wake', {}, { caller: { ...caller, machine: '异机' } }), { code: 'forbidden' });
  list.mock.mockImplementationOnce(async () => []);
  await assert.rejects(h.call('wake'), { code: 'forbidden' });
  list.mock.mockImplementationOnce(async () => { throw new Error('宿主读取失败'); });
  await assert.rejects(h.call('wake'), { code: 'forbidden' });
  assert.equal(h.coda.query.mock.callCount(), 1);
});

test('缺失或已删除的会话报 no_session，查询失败与检出目录未就绪报 workspace_unavailable', async t => {
  const h = fixture(t);
  await h.start();
  const before = snapshot(h.root);
  for (const parent of [undefined, {}, { kind: THREAD, id: '' }, { kind: 'coda/workflow@1', id: '流程' }]) {
    await assert.rejects(h.call('note', inputs.note, { caller: { ...caller, parent } }), { code: 'no_session', effects: 'none' });
  }
  assert.equal(h.coda.query.mock.callCount(), 0);
  await assert.rejects(h.call('note', inputs.note, { caller: { ...caller, parent: { kind: THREAD, id: '已删除' } } }), { code: 'no_session' });
  for (const workspace of [null, {}, { ...ready(h.repo), state: 'preparing' }, ready(''), ready('相对路径'), ready(h.repo, ''), { state: 'ready', path: h.repo }]) {
    h.workspaces.set(caller.parent.id, workspace);
    await assert.rejects(h.call('note', inputs.note), { code: 'workspace_unavailable', effects: 'none' });
  }
  h.coda.query.mock.mockImplementationOnce(async () => { throw new Error('读取超时'); });
  await assert.rejects(h.call('wake'), { code: 'workspace_unavailable', message: /读取超时/ });
  assert.equal(h.coda.replace.mock.callCount(), 1);
  assert.deepEqual(snapshot(h.root), before);
});

test('真实 Git worktree 内走通六工具并校验严格结果，回到主检出后独立读写，项目只计一次', async t => {
  const h = fixture(t), worktree = join(h.root, '工作树');
  execFileSync('git', ['init', '-q', '-b', 'main', h.repo]);
  execFileSync('git', ['-C', h.repo, 'worktree', 'add', '--orphan', '-q', '-b', 'research', worktree]);
  h.workspaces.set(caller.parent.id, { ...ready(worktree), project: { id: '项目', path: h.repo } });
  await h.start();
  assert.equal((await h.call('wake')).total, 0);
  const first = await h.call('note', { text: '缓存选 LRU [docs/a.md]' });
  const second = await h.call('note', { text: '只读缓存 [docs/b.md]' });
  assert.equal(first.id, 0);
  assert.equal(second.id, 1);
  assert.deepEqual(await h.call('nap'), { done: false, nap: second.nap });
  assert.deepEqual(await h.call('nap', { block: second.nap.block, summary: '缓存采用 LRU' }),
    { status: 'saved', done: true, block: '0-1' });
  assert.equal((await h.call('zoom', { block: '0-1' })).text, second.nap.text);
  assert.deepEqual(await h.call('recall', { pattern: 'lru' }), { matches: 1, shown: 1, truncated: false, text: `#0 ${first.date} 缓存选 LRU [docs/a.md]` });
  assert.equal((await h.call('wake')).text, second.nap.text);
  const forgotten = await h.call('forget', { block: '0-1' });
  assert.deepEqual(forgotten, { forgotten: 1, from: '0-1', nap: second.nap });
  // 记忆在插件状态目录里：两个检出目录里都不产生 .memory/。
  assert.equal(existsSync(join(h.state, memoryRel('项目'), 'LOG.txt')), true);
  assert.equal(existsSync(join(worktree, '.memory')), false);
  assert.equal(existsSync(join(h.repo, '.memory')), false);

  for (const [op, input, code] of [
    ['recall', { pattern: '(' }, 'invalid_argument'], ['zoom', { block: '8-9' }, 'out_of_range'],
    ['nap', { block: '0-3', summary: '超前' }, 'wrong_block'], ['forget', { block: '0-1' }, 'not_found'],
  ]) await assert.rejects(h.call(op, input), { code });
  const config = join(h.state, memoryRel('项目'), 'config');
  writeFileSync(config, 'ENTRY_CHARS=561');
  await assert.rejects(h.call('wake'), { code: 'config_invalid', message: /config/ });
  rmSync(config);
  // 回到主检出：同一个项目 ID，读写的是同一份记忆。
  h.workspaces.set(caller.parent.id, ready(h.repo));
  assert.equal((await h.call('wake')).total, 2);
  assert.equal((await h.call('note', { text: '主检出接着写' })).id, 2);
  assert.equal(existsSync(join(h.repo, '.memory')), false);
  assert.equal(h.coda.replace.mock.callCount(), 2);
  assert.deepEqual(h.coda.replace.mock.calls.at(-1).arguments[1], expectedRecord('测试机', 1));
  assert.ok(h.coda.query.mock.calls.every(call => call.arguments[0].id === caller.parent.id && call.arguments[1] === 'workspace'));
});

test('发布在途时合并机器名与项目数的变化，仅重发最终状态', async t => {
  const h = fixture(t);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  h.coda.replace.mock.mockImplementationOnce(async () => { entered.resolve(); await resume.promise; });
  const starting = h.start();
  await entered.promise;
  try {
    h.renameMachine('过渡名');
    await h.call('wake');
    h.renameMachine('最终名');
    assert.equal(h.coda.replace.mock.callCount(), 1);
  } finally { resume.resolve(); }
  await starting;
  const records = h.coda.replace.mock.calls.map(call => call.arguments[1]);
  assert.deepEqual(records, [expectedRecord('测试机', 0), expectedRecord('最终名', 1)]);
});

test('宿主按 wake 清单的必填字段传回完整 next 即可读到末页', async t => {
  const h = fixture(t);
  await h.start();
  await h.call('note', { text: '第一页' });
  await h.call('note', { text: '第二页' });
  writeFileSync(join(h.state, memoryRel('项目'), 'config'), 'PART_LINES=1');
  const first = await h.call('wake');
  assert.match(first.next.digest, /^[0-9a-f]{16}$/);
  const operation = manifest.contributes.protocols[0].operations.wake;
  const nextSchema = operation.result.properties.next;
  const continuation = Object.fromEntries(nextSchema.required.map(key => [key, first.next[key]]));
  const last = await h.call('wake', continuation);
  assert.deepEqual(continuation, first.next);
  assert.match(last.text, /^#1 .* 第二页$/);
  assert.equal(last.awake, true);
  assert.match(operation.description, /next 对象原样传回/);
  assert.match(operation.description, /digest/);
  assert.ok(!operation.input.required.includes('digest'));
  for (const schema of [operation.input, nextSchema]) {
    assert.equal(schema.properties.digest.type, 'string');
    assert.equal(schema.properties.digest.pattern, '^[0-9a-f]{16}$');
  }
});

test('登记失败按上限退避，恢复后重置间隔；deactivate 取消重试并释放所有登记', async t => {
  const h = fixture(t), timers = [], errors = t.mock.method(console, 'error', () => {});
  const schedule = (fire, ms) => { const timer = { fire, ms }; timers.push(timer); return timer; };
  const cancel = t.mock.fn();
  const busy = async () => { throw new Error('宿主忙'); };
  const replace = h.coda.replace.mock;
  for (let i = 0; i < 8; i++) replace.mockImplementationOnce(busy, i);
  await h.start({ schedule, cancel });
  h.renameMachine('更新名');
  await h.call('wake');
  for (const [i, ms] of [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000].entries()) {
    assert.equal(timers.length, i + 1);
    assert.equal(timers[i].ms, ms);
    await timers[i].fire();
  }
  assert.equal(errors.mock.callCount(), 8);
  assert.deepEqual(replace.calls.at(-1).arguments[1], expectedRecord('更新名', 1));
  assert.equal((await h.coda.list(ENGINE)).length, 1);

  replace.mockImplementationOnce(busy);
  h.renameMachine('停止前');
  await nextTurn();
  const waiting = timers.at(-1);
  assert.equal(waiting.ms, 5000);
  const registrations = [await h.coda.watch.mock.calls[0].result, h.coda.settings.onChange.mock.calls[0].result,
    ...h.coda.handle.mock.calls.map(call => call.result)];
  const disposals = registrations.map(registration => t.mock.method(registration, 'dispose'));
  await deactivate();
  assert.deepEqual(cancel.mock.calls.map(call => call.arguments), [[waiting]]);
  assert.ok(disposals.every(dispose => dispose.mock.callCount() === 1));
  const before = h.coda.replace.mock.callCount();
  await waiting.fire();
  assert.equal(h.coda.replace.mock.callCount(), before);
  await assert.rejects(h.call('wake'), { code: 'not_found' });
});

test('机器设置原子换名后才生效，失败保留文件与工具旧值，恢复后可继续保存', async t => {
  const h = fixture(t, { 'memory.memoryDir': '旧目录', 'memory.enabled': true, 'memory.wakeLines': 8 });
  for (const dir of ['旧目录', '新目录', '失败目录', '过渡目录', '最后目录']) seedLegacy(h, dir, dir);
  await h.start();
  const file = join(h.state, 'machine-settings.json');
  const disk = () => JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(disk(), { memoryDir: '旧目录' });

  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const rename = fsp.rename;
  let failSave = false;
  const patch = t.mock.method(fsp, 'rename', async (from, to, ...args) => {
    if (to === file) {
      if (failSave) throw Object.assign(new Error('无法替换设置文件'), { code: 'EACCES' });
      entered.resolve(from);
      await resume.promise;
    }
    return rename(from, to, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { patch.mock.restore(); syncBuiltinESMExports(); });
  const saved = h.change({ 'memory.memoryDir': '新目录', 'memory.enabled': false, 'memory.wakeLines': 128 });
  try {
    const temp = await entered.promise;
    assert.equal(dirname(temp), h.state);
    assert.notEqual(temp, file);
    assert.deepEqual(JSON.parse(readFileSync(temp, 'utf8')), { memoryDir: '新目录' });
    assert.deepEqual(disk(), { memoryDir: '旧目录' });
    assert.match(await wakeAfterReset(h), / 旧目录$/);
  } finally { resume.resolve(); }
  await saved;
  assert.deepEqual(disk(), { memoryDir: '新目录' });
  assert.match(await wakeAfterReset(h), / 新目录$/);

  const errors = t.mock.method(console, 'error', () => {});
  failSave = true;
  await h.change({ 'memory.memoryDir': '失败目录' });
  assert.deepEqual(readdirSync(h.state).filter(name => name !== 'projects'), ['machine-settings.json']); // 没有留下临时文件
  assert.deepEqual(disk(), { memoryDir: '新目录' });
  assert.match(errors.mock.calls[0].arguments[0], /保存机器层设置失败/);
  assert.match(await wakeAfterReset(h), / 新目录$/);
  failSave = false;
  await Promise.all([h.change({ 'memory.memoryDir': '过渡目录' }), h.change({ 'memory.memoryDir': '最后目录' })]);
  assert.deepEqual(disk(), { memoryDir: '最后目录' });
  assert.match(await wakeAfterReset(h), / 最后目录$/);
  assert.equal(h.coda.replace.mock.callCount(), 2);
});

test('启动保存失败沿用上次落盘的目录，设置通知早于初始快照时采用通知', async t => {
  const h = fixture(t, { 'memory.memoryDir': '未落盘' });
  for (const dir of ['上次生效', '通知值']) seedLegacy(h, dir, dir);
  mkdirSync(h.state);
  const file = join(h.state, 'machine-settings.json');
  writeFileSync(file, '{"memoryDir":"上次生效"}');
  t.mock.method(console, 'error', () => {});
  const rename = t.mock.method(fsp, 'rename', async () => { throw new Error('替换失败'); });
  syncBuiltinESMExports();
  try { await h.start(); } finally { rename.mock.restore(); syncBuiltinESMExports(); }
  assert.match(await wakeAfterReset(h), / 上次生效$/);
  assert.deepEqual(JSON.parse(readFileSync(file)), { memoryDir: '上次生效' });
  await deactivate();

  const snapshot = Promise.withResolvers();
  t.mock.method(h.coda.settings, 'get', () => snapshot.promise);
  const starting = h.start();
  const notified = h.coda.settings.onChange.mock.calls.at(-1).arguments[0];
  await notified({ 'memory.memoryDir': '通知值' });
  snapshot.resolve({ 'memory.memoryDir': '迟到的快照' });
  await starting;
  assert.deepEqual(JSON.parse(readFileSync(file)), { memoryDir: '通知值' });
  assert.match(await wakeAfterReset(h), / 通知值$/);
});

test('机器目录改写为 notes/memory/ 后，旧仓内记忆仍从该目录导入，仓库里不产生文件，开场指令不再提目录', async t => {
  const h = fixture(t, { 'memory.enabled': false, 'memory.memoryDir': 'notes/memory' });
  seedLegacy(h, 'notes/memory', '仓内出处 [a.md]');
  const seeded = snapshot(h.repo);
  await h.start();
  const original = await h.call('wake');
  assert.match(original.text, /^#0 .* 仓内出处 \[a\.md\]$/);
  assert.equal(existsSync(join(h.state, memoryRel('项目'), 'LOG.txt')), true);
  assert.deepEqual(snapshot(h.repo), seeded);
  await h.change({ 'memory.enabled': false, 'memory.memoryDir': 'notes/memory/' });
  assert.deepEqual(await h.call('wake'), original);
  const directory = { 'memory.enabled': true, 'memory.memoryDir': '目录覆盖' };
  const intro = execFileSync(process.execPath, [instructions], { cwd: h.repo, encoding: 'utf8',
    env: { ...process.env, CODA_PLUGIN_STATE: h.state, CODA_PLUGIN_SETTINGS: JSON.stringify(directory) } });
  assert.match(intro, /本机插件状态目录/);
  assert.doesNotMatch(intro, /目录覆盖|notes\/memory/);
  assert.equal(existsSync(join(h.repo, '目录覆盖')), false);
});

test('deactivate 等待在途设置换名和记录发布完成', async t => {
  const h = fixture(t, { 'memory.memoryDir': '原目录' });
  await h.start();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const publishing = Promise.withResolvers(), published = Promise.withResolvers();
  h.coda.replace.mock.mockImplementationOnce(async () => { publishing.resolve(); await published.promise; });
  h.renameMachine('停用前的名字');
  const rename = fsp.rename;
  const patch = t.mock.method(fsp, 'rename', async (...args) => {
    entered.resolve();
    await resume.promise;
    return rename(...args);
  });
  syncBuiltinESMExports();
  const saving = h.change({ 'memory.memoryDir': '停用前的目录' });
  let stopped = false;
  try {
    await Promise.all([entered.promise, publishing.promise]);
    const stopping = Promise.resolve(deactivate()).then(() => { stopped = true; });
    await nextTurn();
    assert.equal(stopped, false);
    resume.resolve();
    await saving;
    await nextTurn();
    assert.equal(stopped, false);
    published.resolve();
    await stopping;
    assert.deepEqual(JSON.parse(readFileSync(join(h.state, 'machine-settings.json'))), { memoryDir: '停用前的目录' });
  } finally {
    resume.resolve();
    published.resolve();
    await saving;
    patch.mock.restore();
    syncBuiltinESMExports();
  }
});
