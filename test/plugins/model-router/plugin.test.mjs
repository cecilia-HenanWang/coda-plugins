// 模块整体：策略同步（watch、落盘、原样复制 version、save）、revision、状态查询与优雅退出，用内存 mock coda 与假 modelServices。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { activate, deactivate } from '../../../plugins/model-router/main.mjs';
import { revisionOf } from '../../../plugins/model-router/lib/policy.mjs';
import { PolicySync } from '../../../plugins/model-router/lib/sync.mjs';
import { MACHINE_ID, createHarness, groups, json, leaf, leafId, settle, snapshot, upstream, waitFor } from './harness.mjs';

const POLICY = 'model-router/policy@1';
const free = members => [{ name: '免费', members }];
const one = { g: { tiers: free([[1, 'm']]) } };

// 起插件；`options` 同 activate 的第二个参数。每个测试自己的状态目录。
async function start(t, { state = mkdtempSync(join(tmpdir(), 'model-router-')), options = {}, cleanup = true, ...harness } = {}) {
  const h = createHarness({ state, ...harness });
  await activate(h.coda, { log: () => {}, refreshMs: 3_600_000, ...options });
  t.after(async () => { await deactivate(); h.host.close(); if (cleanup) rmSync(state, { recursive: true, force: true }); });
  await settle();
  return { ...h, state, policyFile: () => JSON.parse(readFileSync(join(state, 'policy.json'), 'utf8')) };
}

test('启动：向 Coda 登记三个本机逻辑模型服务，地址按各自的基址', async t => {
  const h = await start(t);
  assert.deepEqual(h.services.state.handles.map(({ id, api }) => [id, api]), [['openai', 'openai-completions'], ['responses', 'openai-responses'], ['anthropic', 'anthropic-messages']]);
  const [openai, responses, anthropic] = h.services.state.handles.map(({ url }) => new URL(url));
  assert.equal(openai.hostname, '127.0.0.1');
  assert.equal(openai.pathname, '/openai/v1');
  assert.equal(responses.pathname, '/responses/v1');
  assert.equal(anthropic.pathname, '/anthropic');
  assert.equal(openai.port, responses.port);
  assert.equal(await h.own(), null);   // 还没有策略，不写记录
});

test('旧宿主没有 modelServices：给出清楚的错误', async t => {
  const h = createHarness({ withServices: false });
  t.after(() => h.host.close());
  await assert.rejects(activate(h.coda, { log: () => {} }), /coda\.modelServices/);
  await deactivate();
});

test('同步：看到更高的合法版本就生效、落盘，并把同一个 version 原样抄进本机记录', async t => {
  const h = await start(t);
  const peer = snapshot(5, 'zzz', one);
  h.emit(peer);
  await settle(); await settle();
  assert.deepEqual(h.policyFile(), peer);
  const own = await h.own();
  assert.deepEqual(own.spec, peer);   // 不升 generation，不改 editor
  assert.equal(own.status.machine, 'Mac A');
  assert.deepEqual(own.status.version, peer.version);
  assert.equal(h.counts.puts, 1);
  const status = await h.call('status', {});
  assert.deepEqual(status.version, peer.version);
  assert.deepEqual(status.groups['openai-completions'], ['g']);
});

test('同步：同版本、更低版本与不合法的快照一律忽略，不写记录（不合法的记日志）', async t => {
  const logs = [];
  const h = await start(t, { options: { log: text => logs.push(text) } });
  h.emit(snapshot(5, 'm', one));
  await settle(); await settle();
  const puts = h.counts.puts;
  h.emit(snapshot(5, 'm', { other: { tiers: free([[2, 'x']]) } }));      // 同版本
  h.emit(snapshot(5, 'a', { other: { tiers: free([[2, 'x']]) } }));      // 同代、editor 更小
  h.emit(snapshot(4, 'zzz', { other: { tiers: free([[2, 'x']]) } }));    // 更低
  h.emit({ version: { generation: 9, editor: 'x' }, groups: { '__proto__x': {}, g: 'nope' } });   // 更高但结构非法
  h.emit({ version: { generation: 0, editor: 'x' }, groups: {} });
  h.emit({ groups: {} });
  await settle(); await settle();
  assert.equal(h.counts.puts, puts);
  assert.deepEqual(h.policyFile().groups, groups(one));
  assert.deepEqual((await h.call('status', {})).groups['openai-completions'], ['g']);
  assert.equal(logs.filter(text => /不合规则/.test(text)).length, 3);
});

test('同代时 editor 字典序大者胜', async t => {
  const h = await start(t);
  h.emit(snapshot(5, 'b', one));
  h.emit(snapshot(5, 'c', { c: { tiers: free([[2, 'x']]) } }));
  await settle(); await settle();
  assert.deepEqual((await h.call('status', {})).version, { generation: 5, editor: 'c' });
});

test('重启：从 policy.json 恢复并写回本机记录；损坏的 policy.json 忽略', async t => {
  const state = mkdtempSync(join(tmpdir(), 'model-router-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const saved = snapshot(7, 'm', one);
  writeFileSync(join(state, 'policy.json'), JSON.stringify(saved));
  const h = await start(t, { state, cleanup: false });
  assert.deepEqual((await h.call('status', {})).version, saved.version);
  assert.deepEqual((await h.own()).spec, saved);
  assert.equal(h.services.state.handles[0].revision, revisionOf(saved, 'openai-completions'));
  await deactivate();
  writeFileSync(join(state, 'policy.json'), '{ not json');
  const logs = [];
  const broken = createHarness({ state });
  t.after(() => broken.host.close());
  await activate(broken.coda, { log: text => logs.push(text), refreshMs: 3_600_000 });
  await settle();
  assert.equal((await broken.call('status', {})).version, null);
  assert.ok(logs.some(text => /policy\.json 损坏/.test(text)));
  await deactivate();
  writeFileSync(join(state, 'policy.json'), JSON.stringify({ version: { generation: 1, editor: 'a' }, groups: { g: 1 } }));
  const invalid = createHarness({ state });
  t.after(() => invalid.host.close());
  await activate(invalid.coda, { log: () => {}, refreshMs: 3_600_000 });
  assert.equal((await invalid.call('status', {})).version, null);
});

test('save：generation 取见过的最大值加一，editor 是本机机器 ID，写本机记录并落盘', async t => {
  const h = await start(t);
  h.emit(snapshot(5, 'other', one));
  h.emit({ version: { generation: 8, editor: 'x' }, groups: { bad: 1 } });   // 非法、不生效，但见过它的 generation
  await settle(); await settle();
  const { version } = await h.call('save', { groups: groups({ n: { tiers: free([[3, 'k']]) } }), base: { generation: 5, editor: 'other' } });
  assert.deepEqual(version, { generation: 9, editor: MACHINE_ID });
  assert.deepEqual(h.policyFile().version, version);
  const own = await h.own();
  assert.deepEqual(own.spec.version, version);
  assert.deepEqual(Object.keys(own.spec.groups), ['n']);
  assert.deepEqual((await h.call('status', {})).groups['openai-completions'], ['n']);
});

test('save：base 与本机已应用的版本不符返回 conflict；没有策略时 base 为 null 才对；groups 为空合法', async t => {
  const h = await start(t);
  await assert.rejects(h.call('save', { groups: {}, base: { generation: 1, editor: 'x' } }), { code: 'conflict' });
  assert.deepEqual((await h.call('save', { groups: groups(one), base: null })).version, { generation: 1, editor: MACHINE_ID });
  await assert.rejects(h.call('save', { groups: {}, base: null }), { code: 'conflict' });
  await assert.rejects(h.call('save', { groups: {}, base: { generation: 1, editor: 'x' } }), { code: 'conflict' });
  assert.deepEqual((await h.call('save', { groups: {}, base: { generation: 1, editor: MACHINE_ID } })).version, { generation: 2, editor: MACHINE_ID });
  assert.deepEqual((await h.own()).spec.groups, {});
  assert.deepEqual((await h.call('save', { groups: groups(one) })).version, { generation: 3, editor: MACHINE_ID });   // 不给 base 不检查
  await assert.rejects(h.call('save', { groups: { __proto__x: 1 } }), { code: 'invalid_input' });
  await assert.rejects(h.call('save', { groups: { 'bad name': { paidFallback: false, apis: {} } } }), { code: 'invalid_input' });
  assert.equal((await h.call('status', {})).version.generation, 3);
});

test('save 等到落盘与本机记录都完成：落盘失败以错误返回，并说明已生效但退回旧策略的风险', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'model-router-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'state-is-a-file');
  writeFileSync(file, '');   // 状态目录的位置是个文件：policy.json 写不下
  const h = await start(t, { state: file, cleanup: false });
  await assert.rejects(h.call('save', { groups: groups(one) }), error => {
    assert.equal(error.code, 'write_failed');
    assert.equal(error.effects, 'some');
    assert.match(error.message, /已在本机内存生效/);
    assert.match(error.message, /policy\.json 没写下/);
    assert.doesNotMatch(error.message, /没写进本机记录/);
    return true;
  });
  assert.deepEqual((await h.call('status', {})).version, { generation: 1, editor: MACHINE_ID });
  assert.deepEqual((await h.own()).spec.version, { generation: 1, editor: MACHINE_ID });   // 记录已写
});

test('save 等到落盘与本机记录都完成：写记录被拒以错误返回，后台重试补上', async t => {
  const h = createHarness({ state: mkdtempSync(join(tmpdir(), 'model-router-')) });
  const sync = new PolicySync(h.coda, { log: () => {}, refreshMs: 3_600_000 });
  await sync.start();
  t.after(async () => { await sync.stop(); h.host.close(); rmSync(h.host.coda.plugin.state, { recursive: true, force: true }); });
  h.fail.put = true;
  await assert.rejects(sync.save({ groups: groups(one) }), error => {
    assert.equal(error.code, 'write_failed');
    assert.equal(error.effects, 'some');
    assert.match(error.message, /没写进本机记录/);
    assert.doesNotMatch(error.message, /policy\.json 没写下/);
    return true;
  });
  assert.equal(sync.applied.version.generation, 1);   // 内存已生效、policy.json 已落盘
  assert.deepEqual(JSON.parse(readFileSync(join(h.host.coda.plugin.state, 'policy.json'), 'utf8')).version, sync.applied.version);
  assert.equal(await h.own(), null);
  h.fail.put = false;
  await sync.refresh();   // 定时刷新重试写记录
  assert.deepEqual((await h.own()).spec.version, { generation: 1, editor: MACHINE_ID });
  await sync.refresh();
  assert.equal(h.counts.puts, 2);
});

test('save 读不到机器 ID 时拒绝，不用别的东西冒充 editor', async t => {
  const h = await start(t, { machine: null });
  await assert.rejects(h.call('save', { groups: {} }), { code: 'unavailable' });
});

test('同步写入有节流：策略变了立即写，摘要不变不写，冷却数变了只在定时刷新时写一次', async t => {
  const h = createHarness({ state: mkdtempSync(join(tmpdir(), 'model-router-')) });
  let cooldowns = 0;
  const clock = { t: 5_000_000 };
  const sync = new PolicySync(h.coda, { now: () => clock.t, log: () => {}, refreshMs: 3_600_000, summary: () => ({ cooldowns }) });
  await sync.start();
  t.after(async () => { await sync.stop(); h.host.close(); rmSync(h.host.coda.plugin.state, { recursive: true, force: true }); });
  await settle();
  assert.equal(h.counts.puts, 0);   // 还没有策略，不写
  h.emit(snapshot(5, 'p', one));
  await sync.writing;
  assert.equal(h.counts.puts, 1);   // 策略变了：立即写（自己的回声同版本，被忽略）
  await settle();
  assert.equal(h.counts.puts, 1);
  clock.t += 120_000;
  await sync.refresh();
  assert.equal(h.counts.puts, 1);   // 摘要没变：不写，时间再久也不写
  cooldowns = 3;
  assert.equal(h.counts.puts, 1);   // 冷却变化本身不触发写
  await sync.refresh();
  assert.equal(h.counts.puts, 2);
  const own = await h.own();
  assert.equal(own.status.cooldowns, 3);
  assert.equal(own.status.refreshedAt, clock.t);
  assert.deepEqual(own.spec.version, { generation: 5, editor: 'p' });
  await sync.refresh();
  assert.equal(h.counts.puts, 2);
});

test('revision：只在一个接口下的组名集合变化时更新，成员、tier 变化不触发', async t => {
  const h = await start(t);
  const [openai, responses, anthropic] = h.services.state.handles;
  const initial = [openai.revision, responses.revision, anthropic.revision];
  assert.equal(new Set(initial).size, 1);   // 都是空集合
  await h.call('save', { groups: groups({ g: { tiers: free([[1, 'm']]) } }) });
  assert.equal(openai.updates.length, 1);
  assert.notEqual(openai.revision, initial[0]);
  assert.equal(responses.updates.length + anthropic.updates.length, 0);
  // 只改成员与 tier：不触发
  await h.call('save', { groups: groups({ g: { paidFallback: true, tiers: [{ name: 'x', members: [[2, 'other'], [3, 'y']] }, { name: 'p', cost: 'paid', members: [[4, 'z']] }] } }) });
  assert.equal(openai.updates.length, 1);
  // 别台来的新策略多了一个 anthropic 组：只有 anthropic 的更新
  h.emit(snapshot(50, 'z', { g: { tiers: free([[1, 'm']]) }, c: { api: 'anthropic-messages', tiers: free([[5, 'k']]) } }));
  await settle();
  assert.equal(anthropic.updates.length, 1);
  assert.equal(openai.updates.length, 1);
  assert.equal(responses.updates.length, 0);
  // 删光：openai 与 anthropic 的集合变回空
  await h.call('save', { groups: {} });
  assert.equal(openai.updates.length, 2);
  assert.equal(anthropic.updates.length, 2);
  assert.equal(openai.revision, initial[0]);
});

test('物理叶子表：启动拉一次，onPhysicalChanged 重新拉，并发变化合并', async t => {
  const first = [leaf(1, 'http://127.0.0.1:1/v1')];
  const h = await start(t, { leaves: first });
  assert.equal(h.services.state.listCalls, 1);
  assert.deepEqual((await h.call('status', {})).leaves.map(({ id }) => id), [leafId(1)]);
  let release;
  h.services.state.gate = new Promise(resolve => { release = resolve; });
  h.services.state.leaves = [leaf(2, 'http://127.0.0.1:1/v1'), leaf(3, 'http://127.0.0.1:1/v1')];
  for (let i = 0; i < 5; i++) h.services.change();
  release();
  await waitFor(async () => (await h.call('status', {})).leaves.length === 2, '叶子表更新');
  assert.ok(h.services.state.listCalls <= 3);
  const { leaves } = await h.call('status', {});
  assert.equal('url' in leaves[0], false);   // 状态查询不含叶子的地址
});

test('先订阅 onPhysicalChanged 再首次拉取：拉取途中的变化不丢', async t => {
  const h = createHarness({ state: mkdtempSync(join(tmpdir(), 'model-router-')), leaves: [leaf(1, 'http://127.0.0.1:1/v1')] });
  t.after(async () => { await deactivate(); h.host.close(); rmSync(h.host.coda.plugin.state, { recursive: true, force: true }); });
  let release;
  h.services.state.gate = new Promise(resolve => { release = resolve; });
  const started = activate(h.coda, { log: () => {}, refreshMs: 3_600_000 });
  await waitFor(() => h.services.state.listCalls === 1, '首次拉取开始');
  assert.equal(h.services.state.listeners.size, 1);   // 拉取还没完成，订阅已经在了
  h.services.change([leaf(2, 'http://127.0.0.1:1/v1')]);   // 拉取途中变了：首次拉到的是过时的叶子表
  release();
  await started;
  await waitFor(async () => (await h.call('status', {})).leaves.map(({ id }) => id).join() === leafId(2), '叶子表追上变化');
});

test('状态查询：版本、组名、冷却与最近的路由记录，不含请求内容', async t => {
  const failing = await upstream(json(500, { private: 'upstream-body' })), good = await upstream(json(200, { ok: true }));
  t.after(() => Promise.all([failing.close(), good.close()]));
  const h = await start(t, { leaves: [leaf(1, `${failing.url}/v1`), leaf(2, `${good.url}/v1`)] });
  await h.call('save', { groups: groups({ g: { tiers: free([[1, 'm1'], [2, 'm2']]) } }) });
  const port = new URL(h.services.state.handles[0].url).port;
  const response = await fetch(`http://127.0.0.1:${port}/openai/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'g', messages: [{ role: 'user', content: 'private prompt' }] }) });
  assert.equal(response.status, 200);
  const status = await h.call('status', {});
  assert.equal(status.recent.length, 1);
  assert.deepEqual([status.recent[0].group, status.recent[0].leafId, status.recent[0].model, status.recent[0].tier, status.recent[0].cost, status.recent[0].status, status.recent[0].switched],
    ['g', leafId(2), 'm2', '免费', 'free', 200, true]);
  assert.deepEqual(status.cooldowns.map(({ scope, key }) => [scope, key]), [['leaf', leafId(1)]]);
  assert.doesNotMatch(JSON.stringify(status), /private prompt|upstream-body/);
});

test('deactivate：释放全部资源（登记的服务、订阅、监听端口、进行中的上游请求），可重复调用', async t => {
  let upstreamClosed = false;
  const up = await upstream((req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: 1\n\n'); res.on('close', () => { upstreamClosed = true; }); });
  t.after(() => up.close());
  const h = await start(t, { leaves: [leaf(1, `${up.url}/v1`)] });
  await h.call('save', { groups: groups(one) });
  const port = new URL(h.services.state.handles[0].url).port;
  const response = await fetch(`http://127.0.0.1:${port}/openai/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'g' }) });
  await response.body.getReader().read();
  assert.equal(h.services.state.listeners.size, 1);
  assert.equal(h.watchers.size, 1);
  await deactivate();
  assert.deepEqual(h.services.state.handles.map(({ disposed }) => disposed), [true, true, true]);
  assert.equal(h.services.state.listeners.size, 0);
  assert.equal(h.watchers.size, 0);
  await waitFor(() => upstreamClosed, '进行中的上游请求被销毁');
  await assert.rejects(fetch(`http://127.0.0.1:${port}/openai/v1/models`));
  h.emit(snapshot(99, 'z', { late: { tiers: free([[1, 'm']]) } }));   // 退出后看到的记录不再生效
  await settle();
  assert.equal(h.counts.puts, 1);
  await deactivate();
  await deactivate();
});

test('重新 activate 先收掉上一次的资源', async t => {
  const h = await start(t);
  const again = createHarness({ state: h.state });
  t.after(() => again.host.close());
  await activate(again.coda, { log: () => {}, refreshMs: 3_600_000 });
  assert.deepEqual(h.services.state.handles.map(({ disposed }) => disposed), [true, true, true]);
  assert.equal(h.services.state.listeners.size, 0);
});
