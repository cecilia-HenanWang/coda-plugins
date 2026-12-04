// 管理页：目录聚合视图，只用不带 machine 的 watch 读各节点的 model-router/policy@1 记录，等第一次 watch 给完才画第一屏；
// status / models / save 调锚点节点的记录（`{ kind, id: 记录 ID }`）。用假的 window.coda，所有时间都是注入的，没有真实时钟时序。
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { deferred, flush, openPage } from '../view-dom.mjs';
import { leafId, snapshot } from './harness.mjs';

process.env.TZ = 'UTC';
const KIND = 'model-router/policy@1';
const NOW = Date.UTC(2026, 10, 20, 3, 30, 0);
const CHAT = 'openai-completions', RESP = 'openai-responses', ANT = 'anthropic-messages';
const free = members => [{ name: '免费', members }];

// 叶子表：1、2 是 Chat（Mac 本机、rig），3 是 Anthropic（rig，离线），4 是 Responses（Mac）。
const LEAVES = [
  { kind: CHAT, id: leafId(1), name: 'models/s-1', owner: 'o1', location: 'Mac', ref: 'magpie/openai', title: '叶子一', local: true, offline: false, heardAt: null },
  { kind: CHAT, id: leafId(2), name: 'models/s-2', owner: 'o2', location: 'rig', ref: 'magpie/openai', title: '叶子二', local: false, offline: false, heardAt: NOW - 5000 },
  { kind: ANT, id: leafId(3), name: 'models/s-3', owner: 'o2', location: 'rig', ref: 'magpie/anthropic', title: '叶子三', local: false, offline: true, heardAt: NOW - 90_000 },
  { kind: RESP, id: leafId(4), name: 'models/s-4', owner: 'o1', location: 'Mac', ref: 'magpie/responses', title: '叶子四', local: true, offline: false, heardAt: null },
];
const GROUPS = { g: { tiers: free([[1, 'm1'], [2, 'm2']]) } };
// 节点描述 → 目录里的记录条目（页面 watch 到的样子）与它的 status 回答。
const node = (key, name, over = {}) => ({ key, name, local: false, version: [1, 'x'], spec: GROUPS, refreshedAt: NOW - 60_000, cooldowns: 0, leaves: LEAVES, cooldownItems: [], recent: [], ...over });
// version 为 null：还没有策略的节点，记录的 spec 是 `{ version: null, groups: {} }`。
const versionOf = n => (n.version && { generation: n.version[0], editor: n.version[1] });
const entryOf = n => ({ owner: `owner-${n.key}`, location: n.name, local: n.local, id: `rec-${n.key}`, plugin: 'model-router', version: '1',
  spec: n.version ? snapshot(n.version[0], n.version[1], n.spec) : { version: null, groups: {} }, status: { version: versionOf(n), machine: n.name, refreshedAt: n.refreshedAt, cooldowns: n.cooldowns } });
const statusOf = n => ({ version: versionOf(n), groups: { [CHAT]: [], [RESP]: [], [ANT]: [] }, leaves: n.leaves, cooldowns: n.cooldownItems, recent: n.recent });
const refused = (code, text, effects = 'none') => Object.assign(new Error(text), { code, effects });

// window.coda：watch 由测试把现有的记录交完再放行；query / call 按节点答，`down` 里的节点一律连不上；任何带 machine 的读、postMessage 都直接失败。
function fakeCoda(nodes, { answers = {} } = {}) {
  const log = { watches: [], queries: [], calls: [], headers: [] }, down = new Set(), first = deferred();
  const byRef = ref => nodes.find(n => `rec-${n.key}` === ref.id);
  const answer = async (list, ref, operation, input, options) => {
    list.push({ ref, operation, input, options });
    const n = byRef(ref);
    if (!n || down.has(n.key)) throw new Error('没连上');
    const custom = answers[n.key]?.[operation];
    if (custom) return custom(input, n);
    return { status: statusOf(n), models: { ids: [] }, save: { version: { generation: (n.version?.[0] ?? 0) + 1, editor: 'x' } } }[operation];
  };
  const coda = {
    header: async declaration => { log.headers.push(declaration); },
    watch(...args) { log.watches.push(args); log.feed = args[1]; return first.promise; },
    query: (ref, operation, input, options) => answer(log.queries, ref, operation, input, options),
    call: (ref, operation, input, options) => answer(log.calls, ref, operation, input, options),
    postMessage: async () => { throw new Error('页面不该 postMessage'); }, list: async () => { throw new Error('页面不该 list'); }, get: async () => { throw new Error('页面不该 get'); },
  };
  return { coda, log, down, release: () => first.resolve({ dispose() {} }), reject: error => first.reject(error) };
}
async function open(t, nodes, options) {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: NOW });
  t.after(() => mock.timers.reset());
  const host = fakeCoda(nodes, options);
  const page = await openPage(t, 'plugins/model-router/view/app.mjs', host.coda);
  for (const n of nodes) host.log.feed({ type: 'ADDED', id: `rec-${n.key}`, entry: entryOf(n) });
  host.release();
  await flush();
  const view = { page, host, nodes, log: host.log, text: () => page.text() };
  return Object.assign(view, helpers(page));
}
// 页面里的东西：按 aria-label 取输入、按文字取按钮、写入输入框、选下拉。
function helpers(page) {
  const labelled = label => page.all(n => n.attrs?.['aria-label'] === label);
  const buttons = text => page.all(n => n.tag === 'button' && n.textContent === text);
  const settle = async () => { await flush(); };
  return {
    labelled, buttons, settle,
    type: async (node, value) => { node.fire('input', { target: { value } }); await settle(); },
    pick: async (node, value) => { node.fire('change', { target: { value } }); await settle(); },
    tick: async (node, checked) => { node.fire('change', { target: { checked } }); await settle(); },
    click: async node => { node.fire('click'); await settle(); },
    classes: cls => page.all(n => n.attrs?.class === cls),
    box: text => page.all(n => n.attrs?.class === 'check' && n.textContent === text).map(label => label.children[0]),
  };
}
const X = node('x', 'Mac', { local: true, version: [3, 'owner-x'] });
const Y = node('y', 'rig', { version: [3, 'owner-x'], refreshedAt: NOW - 30_000 });
const lastSave = log => log.calls.filter(call => call.operation === 'save').at(-1);

test('第一屏等 watch 给完才画：之前什么都不画、不发任何请求；只用不带 machine 的 watch，给完后一次画出并连锚点', async t => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  t.after(() => mock.timers.reset());
  const host = fakeCoda([X, Y]);
  const page = await openPage(t, 'plugins/model-router/view/app.mjs', host.coda);
  for (const n of [X, Y]) host.log.feed({ type: 'ADDED', id: `rec-${n.key}`, entry: entryOf(n) });
  await flush();
  assert.equal(page.text(), '', '记录一条条到，watch 没给完之前什么都不画');
  assert.deepEqual(host.log.queries, []);
  assert.deepEqual(host.log.watches.map(args => [args[0], args.length]), [[KIND, 2]], '协议名与回调，没有筛选、没有 machine');
  host.release();
  await flush();
  assert.ok(page.text().includes('当前最高策略版本'));
  assert.deepEqual(host.log.headers, [{ text: '模型路由' }]);
  assert.deepEqual(host.log.queries.map(q => [q.ref, q.operation]), [[{ kind: KIND, id: 'rec-x' }, 'status']]);
});

test('读 watch 失败：写出原因，仍画出页面', async t => {
  const host = fakeCoda([]);
  const page = await openPage(t, 'plugins/model-router/view/app.mjs', host.coda);
  host.reject(new Error('没有权限'));
  await flush();
  assert.ok(page.text().includes('读不到记录：没有权限'));
  assert.ok(page.text().includes('没有找到装了模型路由的节点'));
});

test('顶部：最高策略版本与编辑者的机器名；各节点的已应用版本、落后、最近刷新时间与冷却数', async t => {
  const old = node('z', 'phone', { version: [2, 'owner-y'], refreshedAt: NOW - 3_600_000, cooldowns: 4 });
  const v = await open(t, [node('x', 'Mac', { local: true, version: [5, 'owner-y'], cooldowns: 2 }), node('y', 'rig', { version: [5, 'owner-y'], owner: 'y' }), old]);
  assert.equal(v.classes('version')[0].textContent, '当前最高策略版本：第 5 版 · 编辑者 rig');
  const rows = v.classes('node').map(row => row.textContent);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(text => text.includes('落后')), [false, false, true]);
  assert.ok(rows[0].includes('Mac') && rows[0].includes('本机') && rows[0].includes('第 5 版') && rows[0].includes('刷新于 11-20 03:29:00') && rows[0].includes('冷却 2'));
  assert.ok(rows[2].includes('phone') && rows[2].includes('第 2 版') && rows[2].includes('刷新于 11-20 02:30:00') && rows[2].includes('冷却 4'));
});

test('同一 generation 比 editor，editor 认不出机器就写原样；没有任何节点时写空状态', async t => {
  const v = await open(t, [node('x', 'Mac', { local: true, version: [2, 'aaa'] }), node('y', 'rig', { version: [2, 'bbb'] })]);
  assert.equal(v.classes('version')[0].textContent, '当前最高策略版本：第 2 版 · 编辑者 bbb');
  assert.deepEqual(v.classes('node').map(row => row.textContent.includes('落后')), [true, false], '本机排前面；editor 字典序小者落后');
  const none = await open(t, []);
  assert.ok(none.text().includes('没有找到装了模型路由的节点'));
  assert.equal(none.classes('version').length, 0);
  assert.deepEqual(none.log.queries, []);
  assert.ok(none.text().includes('没有节点可连，暂时不能编辑'));
});

test('锚点：优先本机（哪怕版本较低），没有本机取已应用版本最高者，再取最近刷新者', async t => {
  let v = await open(t, [node('y', 'rig', { version: [9, 'owner-x'] }), node('x', 'Mac', { local: true, version: [3, 'owner-x'] })]);
  assert.deepEqual(v.log.queries.map(q => q.ref.id), ['rec-x']);
  assert.ok(v.classes('node').find(row => row.textContent.includes('锚点')).textContent.startsWith('Mac'));
  assert.ok(v.text().includes('锚点：Mac'));
  v = await open(t, [node('x', 'a', { version: [3, 'owner-x'] }), node('y', 'b', { version: [4, 'owner-x'] }), node('z', 'c', { version: [4, 'owner-x'], refreshedAt: NOW - 1000 })]);
  assert.deepEqual(v.log.queries.map(q => q.ref.id), ['rec-z'], '版本最高里最近刷新的');
  assert.deepEqual(v.log.queries[0].options, { timeout: 8000 });
});

test('锚点没回应：自动换下一个候选并提示，换到的那台照常读叶子、编辑与保存；连不上的不再重试', async t => {
  const v = await open(t, [X, Y], { answers: { x: { status: () => { throw new Error('离线'); } } } });
  assert.deepEqual(v.log.queries.map(q => q.ref.id), ['rec-x', 'rec-y']);
  assert.ok(v.text().includes('Mac（离线） 没有回应，已换到 rig'));
  assert.ok(v.classes('node').find(row => row.textContent.includes('锚点')).textContent.startsWith('rig'));
  assert.equal(v.classes('card group').length, 1, '草稿取自 rig 已应用的那一版');
  await v.type(v.labelled('组名')[0], 'g2');
  await v.click(v.buttons('保存')[0]);
  assert.equal(lastSave(v.log).ref.id, 'rec-y');
  assert.equal(v.log.queries.filter(q => q.ref.id === 'rec-x').length, 1);
});

test('全部节点都没回应：写出原因，仍显示记录里的版本；节点又写了记录（活着）就自动重连，也可以手动重试', async t => {
  const v = await open(t, [X, Y]);
  v.host.down.add('x'); v.host.down.add('y');
  await v.click(v.buttons('刷新')[0]);
  assert.ok(v.text().includes('没有能连上的节点，下面显示的是最后一次读到的内容'));
  assert.ok(v.text().includes('也没有别的节点可换'));
  assert.equal(v.classes('card group').length, 1, '草稿还在，仍可编辑');
  v.host.down.clear();
  await v.click(v.buttons('重试连接')[0]);
  assert.ok(v.text().includes('锚点：Mac'));
  assert.ok(!v.text().includes('重试连接'));
  v.host.down.add('x'); v.host.down.add('y');
  await v.click(v.buttons('刷新')[0]);
  v.host.down.delete('y');
  v.log.feed({ type: 'MODIFIED', id: 'rec-y', entry: entryOf(Y) });
  await flush();
  assert.ok(v.text().includes('锚点：rig'), 'rig 又写了记录，被当成活着，重新连上');
});

test('叶子：按机器（location）再按协议分组，标出在线、离线、本机；本机的机器排前面', async t => {
  const v = await open(t, [Y, X]);
  const places = v.classes('card place');
  assert.deepEqual(places.map(place => place.children[0].textContent), ['Mac', 'rig']);
  assert.deepEqual(places.map(place => v.page.all(n => n.attrs?.class === 'secondary small', place).map(n => n.textContent)), [['Chat', 'Responses'], ['Chat', 'Anthropic']]);
  const rows = v.classes('leaf').map(row => row.children[0].children[0].textContent);
  assert.deepEqual(rows, ['叶子一本机在线', '叶子四本机在线', '叶子二在线', '叶子三离线']);
  assert.ok(v.text().includes('来自锚点 rig') || v.text().includes('来自锚点 Mac'));
});

test('空状态：锚点上没有叶子、没有组、没有冷却与路由记录都有提示', async t => {
  const v = await open(t, [node('x', 'Mac', { local: true, spec: {}, leaves: [] })]);
  assert.ok(v.text().includes('锚点上没有物理模型服务'));
  assert.ok(v.text().includes('还没有逻辑模型组'));
  assert.ok(v.text().includes('没有冷却中的叶子或额度池') && v.text().includes('还没有路由记录'));
  assert.equal(v.buttons('添加成员').length, 0);
});

test('拉取型号：叶子上点「拉取型号」调锚点的 models，列出型号；成员行共用这份结果，点选即填，输入文字筛选', async t => {
  const answers = { x: { models: ({ leafId: id }) => ({ ids: id === leafId(1) ? ['gpt-5', 'gpt-5-mini', 'o3'] : [] }) } };
  const v = await open(t, [X], { answers });
  await v.click(v.buttons('拉取型号')[0]);   // 叶子区的第二个按钮前是成员行的；先点成员行的是第 0 个
  const call = v.log.queries.find(q => q.operation === 'models');
  assert.deepEqual([call.ref, call.input, call.options], [{ kind: KIND, id: 'rec-x' }, { leafId: leafId(1) }, { timeout: 30_000 }]);
  assert.ok(v.text().includes('3 个型号：gpt-5、gpt-5-mini、o3'));
  const model = v.labelled('型号')[0];
  assert.equal(v.classes('chip').length, 0, '成员已有的型号 m1 筛下来没有匹配');
  assert.ok(v.text().includes('没有匹配的型号'));
  await v.type(model, '');
  assert.deepEqual(v.classes('chip').map(chip => chip.textContent), ['gpt-5', 'gpt-5-mini', 'o3']);
  await v.type(model, 'mini');
  assert.deepEqual(v.classes('chip').map(chip => chip.textContent), ['gpt-5-mini']);
  await v.click(v.classes('chip')[0]);
  assert.equal(v.labelled('型号')[0].attrs.value, 'gpt-5-mini');
  await v.click(v.buttons('保存')[0]);
  assert.equal(lastSave(v.log).input.groups.g.apis[CHAT].tiers[0].members[0].model, 'gpt-5-mini');
});

test('拉取型号失败：写在叶子与成员行上，不影响编辑；换一个叶子的结果互不影响', async t => {
  const answers = { x: { models: () => { throw refused('upstream_failed', '拉不到型号列表：HTTP 500'); } } };
  const v = await open(t, [X], { answers });
  await v.click(v.buttons('拉取型号')[1]);
  assert.equal(v.classes('warn small').length, 2, '叶子区一行、成员行一行');
  assert.ok(v.text().includes('拉不到型号：拉不到型号列表：HTTP 500'));
  assert.equal(v.log.queries.filter(q => q.operation === 'models').length, 1, '不是连不上，不换锚点');
  assert.ok(v.text().includes('锚点：Mac'));
  assert.equal(v.classes('card group').length, 1);
});

test('拉取型号时锚点没回应：换到下一个候选再拉', async t => {
  const answers = { x: { models: () => { throw new Error('超时'); } }, y: { models: () => ({ ids: ['from-rig'] }) } };
  const v = await open(t, [X, Y], { answers });
  await v.click(v.buttons('拉取型号')[0]);
  assert.deepEqual(v.log.queries.filter(q => q.operation === 'models').map(q => q.ref.id), ['rec-x', 'rec-y']);
  await v.type(v.labelled('型号')[0], '');
  assert.deepEqual(v.classes('chip').map(chip => chip.textContent), ['from-rig']);
  assert.ok(v.text().includes('Mac（超时） 没有回应，已换到 rig'));
});

test('编辑组：增、改名、删、标准型号、付费兜底；保存的 groups 与草稿一致，空的 canonicalModel 不写', async t => {
  const v = await open(t, [X]);
  assert.equal(v.buttons('保存')[0].attrs.disabled, '', '没改动时不能保存');
  await v.click(v.buttons('添加组')[0]);
  const names = v.labelled('组名');
  assert.equal(names.length, 2);
  await v.type(names[1], 'smart');
  await v.type(v.labelled('标准型号')[1], 'gpt-5');
  await v.tick(v.box('允许付费兜底')[1], true);
  assert.ok(v.text().includes('有尚未保存的修改'));
  assert.equal(v.buttons('保存')[0].attrs.disabled, undefined);
  await v.click(v.buttons('保存')[0]);
  const { groups, base } = lastSave(v.log).input;
  assert.deepEqual(base, { generation: 3, editor: 'owner-x' });
  assert.deepEqual(Object.keys(groups), ['g', 'smart']);
  assert.deepEqual(groups.smart, { canonicalModel: 'gpt-5', paidFallback: true, apis: {} });
  assert.equal(groups.g.paidFallback, false);
  assert.deepEqual(groups.g, snapshot(1, 'x', GROUPS).groups.g);
  await v.click(v.buttons('删除')[0]);   // 删第一个组
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual(Object.keys(lastSave(v.log).input.groups), ['smart']);
});

test('编辑 tier：在三个协议下各自提供、添加、改名、改费用层与本机优先、上下移、删除、不再提供', async t => {
  const v = await open(t, [X]);
  const titles = () => v.page.all(n => n.tag === 'h3' && ['Chat', 'Responses', 'Anthropic'].some(label => n.children[0] === label)).map(n => n.textContent);
  assert.deepEqual(titles(), ['Chat添加 tier不再提供', 'Responses未提供提供此协议', 'Anthropic未提供提供此协议']);
  await v.click(v.buttons('提供此协议')[1]);   // Anthropic
  assert.ok(v.text().includes('还没有 tier'));
  await v.click(v.buttons('添加 tier')[1]);
  await v.click(v.buttons('添加 tier')[0]);   // Chat 再加一个
  await v.type(v.labelled('tier 名称')[1], '付费一');
  await v.type(v.labelled('tier 名称')[2], '兜底');
  await v.pick(v.labelled('费用层')[1], 'paid');
  await v.tick(v.box('本机优先')[1], false);
  await v.click(v.labelled('上移')[3]);   // 上移的顺序：0 免费，1、2 它的成员，3 付费一
  await v.click(v.buttons('保存')[0]);
  let { groups } = lastSave(v.log).input;
  assert.deepEqual(Object.keys(groups.g.apis), [CHAT, ANT], '没提供的协议不写');
  assert.deepEqual(groups.g.apis[CHAT].tiers.map(tier => [tier.name, tier.cost, tier.preferLocal, tier.members.length]), [['付费一', 'paid', false, 0], ['免费', 'free', undefined, 2]], '没动过的 preferLocal 保持缺省');
  assert.deepEqual(groups.g.apis[ANT].tiers.map(tier => [tier.name, tier.cost, tier.preferLocal]), [['兜底', 'free', true]]);
  await v.click(v.labelled('下移')[0]);   // 付费一在最前，下移到免费之后
  await v.click(v.labelled('删除')[4]);   // 删除的顺序：0 组，1 免费，2、3 它的成员，4 付费一，5 Anthropic 的兜底
  await v.click(v.buttons('不再提供')[1]);
  ({ groups } = (await v.click(v.buttons('保存')[0]), lastSave(v.log).input));
  assert.deepEqual(Object.keys(groups.g.apis), [CHAT]);
  assert.deepEqual(groups.g.apis[CHAT].tiers.map(tier => tier.name), ['免费']);
});

test('编辑成员：只能选 kind 与协议一致的叶子，上下移、启用与停用、pool、删除；没有叶子时不能添加', async t => {
  const v = await open(t, [X]);
  const options = select => select.children.map(option => option.textContent);
  assert.deepEqual(options(v.labelled('叶子')[0]), ['Mac · 叶子一', 'rig · 叶子二'], '只有 Chat 的叶子');
  await v.click(v.buttons('添加成员')[0]);
  assert.equal(v.labelled('叶子').length, 3);
  assert.equal(v.labelled('叶子')[2].children.find(option => option.attrs.selected !== undefined).attrs.value, leafId(1), '新成员默认第一个同协议的叶子');
  await v.pick(v.labelled('叶子')[2], leafId(2));
  await v.type(v.labelled('型号')[2], 'm3');
  await v.type(v.labelled('额度池')[2], 'shared');
  await v.tick(v.box('启用')[0], false);
  await v.click(v.labelled('上移')[3]);   // tier 的上移是第 0 个；成员 m3 是第 3 个
  await v.click(v.labelled('下移')[1]);   // 第 0 个成员（m1，已停用）下移
  await v.click(v.buttons('保存')[0]);
  let members = lastSave(v.log).input.groups.g.apis[CHAT].tiers[0].members;
  assert.deepEqual(members.map(m => [m.model, m.leafId === leafId(1) ? 1 : 2, m.pool, m.enabled]), [['m3', 2, 'shared', true], ['m1', 1, undefined, false], ['m2', 2, undefined, true]]);
  await v.click(v.labelled('删除')[3]);   // 0 组，1 tier，2～4 三个成员
  await v.click(v.buttons('保存')[0]);
  members = lastSave(v.log).input.groups.g.apis[CHAT].tiers[0].members;
  assert.deepEqual(members.map(m => m.model), ['m3', 'm2']);
  const none = await open(t, [node('x', 'Mac', { local: true, leaves: LEAVES.filter(leaf => leaf.kind !== CHAT) })]);
  assert.equal(none.buttons('添加成员')[0].attrs.disabled, '');
  assert.ok(none.text().includes('没有这个协议的叶子，加不了成员'));
});

// 一台能变的节点：改它的版本与快照后再 feed，页面看到的记录与它的 status 一起变。
const mutable = (key, name, over) => ({ ...node(key, name, over) });
const publish = (v, n, version, spec) => { n.version = version; n.spec = spec; v.log.feed({ type: 'MODIFIED', id: `rec-${n.key}`, entry: entryOf(n) }); };

test('保存：带加载时的版本作 base；成功提示新版本，再保存的 base 是新版本；没改动时不能保存', async t => {
  const v = await open(t, [mutable('x', 'Mac', { local: true, version: [3, 'owner-x'] })], { answers: { x: { save: () => ({ version: { generation: 4, editor: 'owner-x' } }) } } });
  await v.type(v.labelled('组名')[0], 'g1');
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual(lastSave(v.log).input.base, { generation: 3, editor: 'owner-x' });
  assert.deepEqual(lastSave(v.log).options, { timeout: 30_000 });
  assert.ok(v.text().includes('已保存，新版本是第 4 版'));
  assert.ok(!v.text().includes('有尚未保存的修改'));
  assert.equal(v.buttons('保存')[0].attrs.disabled, '');
  await v.type(v.labelled('组名')[0], 'g2');
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual(lastSave(v.log).input.base, { generation: 4, editor: 'owner-x' });
  assert.equal(v.log.calls.length, 2);
});

test('保存冲突：提示「策略已被别处更新」，草稿不丢；点「重新加载」放弃修改、换成锚点最新的一版，之后的保存以新版本作 base', async t => {
  const x = mutable('x', 'Mac', { local: true, version: [3, 'owner-x'] });
  const v = await open(t, [x], { answers: { x: { save: () => { throw refused('conflict', '本机的策略已经变了，请刷新后重试'); } } } });
  await v.type(v.labelled('组名')[0], 'mine');
  await v.click(v.buttons('保存')[0]);
  assert.ok(v.text().includes('策略已被别处更新，你的修改没有保存'));
  assert.equal(v.labelled('组名')[0].attrs.value, 'mine', '不静默覆盖，也不丢草稿');
  assert.equal(v.buttons('放弃修改并重新加载').length, 1);
  publish(v, x, [4, 'owner-y'], { other: { tiers: free([[2, 'm9']]) } });
  await flush();
  assert.equal(v.labelled('组名')[0].attrs.value, 'mine', '记录变了也不动在编辑的草稿');
  await v.click(v.buttons('放弃修改并重新加载')[0]);
  assert.equal(v.labelled('组名')[0].attrs.value, 'other');
  assert.ok(!v.text().includes('策略已被别处更新'));
  assert.ok(!v.text().includes('有尚未保存的修改'));
  v.host.log.calls.length = 0;
  await v.type(v.labelled('组名')[0], 'other2');
  v.nodes[0].version = [5, 'owner-x'];
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual(lastSave(v.log).input.base, { generation: 4, editor: 'owner-y' });
});

test('校验：页面用 lib/policy.mjs 的规则，不通过就不发请求，错误原样展示；节点回的 invalid_input、write_failed 也原样展示', async t => {
  const answers = { x: { save: () => { throw refused('invalid_input', 'groups.g.apis.openai-completions.tiers[0].members[0].leafId 须为 UUID'); } } };
  const v = await open(t, [X], { answers });
  await v.type(v.labelled('组名')[0], 'bad name');
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual(v.log.calls, []);
  assert.match(v.classes('warn').map(n => n.textContent).join('|'), /不能保存：组名 "bad name" 不合规则/);
  await v.type(v.labelled('组名')[0], 'g');
  await v.click(v.buttons('添加组')[0]);
  await v.type(v.labelled('组名')[1], 'g');
  await v.click(v.buttons('保存')[0]);
  assert.ok(v.text().includes('不能保存：组名重复："g"'));
  await v.type(v.labelled('组名')[1], 'h');
  await v.click(v.buttons('提供此协议')[2]);   // g 的 Responses、Anthropic 在前，h 的 Chat 是第 2 个
  await v.click(v.buttons('添加 tier')[1]);
  await v.click(v.buttons('保存')[0]);
  assert.match(v.text(), /不能保存：groups\.h\.apis\.openai-completions\.tiers\[0\]\.name 须为非空字符串/);
  assert.deepEqual(v.log.calls, []);
  await v.type(v.labelled('tier 名称')[1], '免费');
  await v.click(v.buttons('保存')[0]);
  assert.equal(v.log.calls.length, 1, '本地校验通过才发给节点');
  assert.ok(v.text().includes('保存失败：groups.g.apis.openai-completions.tiers[0].members[0].leafId 须为 UUID'));
  v.host.log.calls.length = 0;
  const half = await open(t, [X], { answers: { x: { save: () => { throw refused('write_failed', '新策略 4 已在本机内存生效，但 policy.json 没写下', 'some'); } } } });
  await half.type(half.labelled('组名')[0], 'g3');
  await half.click(half.buttons('保存')[0]);
  assert.ok(half.text().includes('保存失败：新策略 4 已在本机内存生效，但 policy.json 没写下'));
  assert.equal(half.log.calls.length, 1);
});

test('超过记录大小上限也在本地拦下（validateSnapshot 的字节上限）', async t => {
  const huge = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`g${i}`, { tiers: [{ name: '免费', members: Array.from({ length: 64 }, (_, j) => [1, `${'m'.repeat(60)}${i}-${j}`]) }] }]));
  const v = await open(t, [node('x', 'Mac', { local: true, spec: huge })]);
  await v.type(v.labelled('组名')[0], 'g0-renamed');
  await v.click(v.buttons('保存')[0]);
  assert.match(v.text(), /不能保存：快照序列化后超过 \d+ 字节/);
  assert.deepEqual(v.log.calls, []);
});

test('保存时锚点连不上（确认什么也没写）：换下一个候选重试并提示；结果不明的（超时）不换、不重发，原样告诉人', async t => {
  const down = () => { throw refused('unavailable', '节点离线', 'none'); };
  let v = await open(t, [X, Y], { answers: { x: { save: down } } });
  await v.type(v.labelled('组名')[0], 'g2');
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual(v.log.calls.map(call => call.ref.id), ['rec-x', 'rec-y']);
  assert.ok(v.text().includes('已保存') && v.text().includes('Mac（节点离线） 没有回应，已换到 rig'));
  v = await open(t, [X, Y], { answers: { x: { save: () => { throw refused('timeout', '等不到回答', 'unknown'); } } } });
  await v.type(v.labelled('组名')[0], 'g2');
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual(v.log.calls.map(call => call.ref.id), ['rec-x'], '不重发');
  assert.ok(v.text().includes('保存结果未知，请刷新确认') && v.text().includes('等不到回答'));
  assert.ok(v.text().includes('Mac（等不到回答） 没有回应，已换到 rig'));
  assert.ok(v.text().includes('锚点：rig'), '那个节点被标为连不上，锚点换到下一个可达的');
  assert.equal(v.labelled('组名')[0].attrs.value, 'g2', '草稿留着');
  assert.ok(v.text().includes('有尚未保存的修改'));
  await v.click(v.buttons('刷新')[0]);
  await v.click(v.buttons('拉取型号')[0]);
  assert.deepEqual([...new Set(v.log.queries.slice(1).map(q => q.ref.id))], ['rec-y'], '之后的 status、models 都不再找原节点');
  assert.equal(v.log.calls.length, 1);
});

test('保存进行中又改了草稿：成功只清掉已提交的那一版，新的修改仍是未保存，再保存带新版本作 base', async t => {
  const reply = deferred();
  const v = await open(t, [X], { answers: { x: { save: () => reply.promise } } });
  await v.type(v.labelled('组名')[0], 'A');
  await v.click(v.buttons('保存')[0]);
  assert.equal(v.buttons('保存中…')[0].attrs.disabled, '');
  await v.type(v.labelled('组名')[0], 'B');
  assert.deepEqual(Object.keys(v.log.calls[0].input.groups), ['A']);
  reply.resolve({ version: { generation: 4, editor: 'owner-x' } });
  await flush();
  assert.ok(v.text().includes('已保存，新版本是第 4 版；保存期间又有新的修改，还没保存'));
  assert.ok(v.text().includes('有尚未保存的修改'));
  assert.equal(v.buttons('保存')[0].attrs.disabled, undefined);
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual([Object.keys(lastSave(v.log).input.groups), lastSave(v.log).input.base], [['B'], { generation: 4, editor: 'owner-x' }]);
  assert.ok(!v.text().includes('有尚未保存的修改'));
});

test('全新空间（节点的记录是 version 为 null 的空策略）：页面照样连上它作锚点，空草稿加 base: null 保存第一份策略', async t => {
  const fresh = node('x', 'Mac', { local: true, version: null, spec: {} });
  const v = await open(t, [fresh, node('y', 'rig', { version: null, spec: {}, refreshedAt: NOW - 1000 })]);
  assert.deepEqual(v.log.queries.map(q => [q.ref.id, q.operation]), [['rec-x', 'status']]);
  assert.equal(v.classes('version').length, 0);
  assert.deepEqual(v.classes('node').map(row => [row.textContent.includes('还没有策略'), row.textContent.includes('落后')]), [[true, false], [true, false]]);
  assert.ok(v.text().includes('还没有逻辑模型组'));
  await v.click(v.buttons('添加组')[0]);
  await v.type(v.labelled('组名')[0], 'first');
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual([lastSave(v.log).ref.id, lastSave(v.log).input], ['rec-x', { groups: { first: { paidFallback: false, apis: {} } }, base: null }]);
  assert.ok(v.text().includes('已保存，新版本是第 1 版'));
});

test('已有策略的空间里，还没有策略的节点显示为落后，锚点仍优先本机', async t => {
  const v = await open(t, [node('x', 'Mac', { local: true, version: null, spec: {} }), Y]);
  assert.deepEqual(v.classes('node').map(row => row.textContent.includes('落后')), [true, false]);
  assert.equal(v.classes('version')[0].textContent, '当前最高策略版本：第 3 版 · 编辑者 Mac');
  assert.deepEqual(v.log.queries.map(q => q.ref.id), ['rec-x']);
  assert.equal(v.classes('card group').length, 0, '本机还没有策略：草稿是空的');
});

test('记录变化只重画顶部：正在编辑的草稿、输入框与拉到的型号不受影响', async t => {
  const v = await open(t, [X, Y]);
  const input = v.labelled('组名')[0];
  await v.type(input, 'typing');
  v.log.feed({ type: 'MODIFIED', id: 'rec-y', entry: entryOf({ ...Y, cooldowns: 7, refreshedAt: NOW }) });
  await flush();
  assert.ok(v.classes('node').some(row => row.textContent.includes('冷却 7')));
  assert.equal(v.labelled('组名')[0], input, '编辑区没有被重画');
  assert.equal(input.attrs.value, 'g', '草稿在对象里，输入框的 value 属性是画出来时的');
  await v.click(v.buttons('保存')[0]);
  assert.ok(Object.hasOwn(lastSave(v.log).input.groups, 'typing'));
  v.log.feed({ type: 'DELETED', id: 'rec-y', entry: entryOf(Y) });
  await flush();
  assert.equal(v.classes('node').length, 1);
});

test('锚点的记录没了：换到别的节点；锚点已应用的版本还没同步到页面时不给编辑，记录一到自动载入', async t => {
  const x = mutable('x', 'Mac', { local: true, version: [3, 'owner-x'] });
  const v = await open(t, [x, mutable('y', 'rig', { version: [2, 'owner-x'] })], { answers: { x: { status: () => ({ ...statusOf(x), version: { generation: 4, editor: 'owner-x' } }) } } });
  assert.ok(v.text().includes('还没同步到本页'));
  assert.equal(v.classes('card group').length, 0);
  assert.equal(v.buttons('保存')[0].attrs.disabled, '');
  assert.equal(v.buttons('添加组').length, 0);
  publish(v, x, [4, 'owner-x'], { late: { tiers: free([[1, 'm']]) } });
  await flush();
  assert.equal(v.labelled('组名')[0].attrs.value, 'late');
  assert.ok(!v.text().includes('还没同步到本页'));
  v.log.feed({ type: 'DELETED', id: 'rec-x', entry: entryOf(x) });
  await flush();
  assert.ok(v.text().includes('锚点：rig'));
  assert.equal(v.log.queries.at(-1).ref.id, 'rec-y');
});

test('成员的叶子不在锚点的叶子表里：下拉里写「未知叶子」，不能拉型号', async t => {
  const v = await open(t, [node('x', 'Mac', { local: true, leaves: LEAVES.slice(1) })]);
  const select = v.labelled('叶子')[0];
  assert.equal(select.children.at(-1).textContent, `未知叶子 ${leafId(1).slice(0, 8)}`);
  assert.equal(select.children.at(-1).attrs.selected, '');
  assert.equal(v.page.all(n => n.attrs?.['aria-label'] === '型号')[0] && v.buttons('拉取型号').filter(b => b.attrs.disabled === '').length, 1, '成员行上的拉取按钮是灰的，叶子区的不是');
});

test('诊断：锚点的生效冷却（范围、key、剩余时间、原因）与最近路由记录（时间、组、协议、叶子与型号、费用层、状态码、耗时、切换），并注明是锚点本机的信息', async t => {
  const recent = [
    { at: NOW - 60_000, group: 'g', api: CHAT, leafId: leafId(1), model: 'm1', tier: '免费', cost: 'free', status: 200, ms: 120, switched: false },
    { at: NOW - 5000, group: 'smart', api: ANT, leafId: leafId(3), model: 'claude-x', tier: '付费', cost: 'paid', status: 429, ms: 800, switched: true },
    { at: NOW - 1000, group: 'g', api: RESP, leafId: null, model: null, tier: null, cost: null, status: 503, ms: 3, switched: false },
  ];
  const cooldownItems = [{ scope: 'leaf', key: leafId(2), until: NOW + 125_000, reason: 'HTTP 503' }, { scope: 'pool', key: 'shared', until: NOW + 30_000, reason: 'HTTP 429' }];
  const v = await open(t, [node('x', 'Mac', { local: true, recent, cooldownItems })]);
  const diag = v.classes('diag')[0].textContent;
  assert.ok(diag.includes('这是锚点 Mac 这台机器的本地信息'));
  assert.deepEqual(v.classes('row').map(row => row.textContent), ['叶子 叶子二剩余 2 分 5 秒 · HTTP 503', '额度池 shared剩余 30 秒 · HTTP 429']);
  assert.deepEqual(v.classes('route').map(row => row.textContent), [
    '03:29:59 g · Responses无可用叶子 · 503 · 3 毫秒',
    '03:29:55 smart · Anthropic · 切换过叶子三 · claude-x · 付费（付费） · 429 · 800 毫秒',
    '03:29:00 g · Chat叶子一 · m1 · 免费（免费） · 200 · 120 毫秒',
  ], '最新的在前');
});

test('样式只用宿主主题变量：每个颜色字面量都是 var(--coda-*, 兜底) 里的兜底', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../../plugins/model-router/view/style.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const bare = css.replace(/var\(--coda-[a-z-]+,[^)]*\)/g, '').match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi);
  assert.equal(bare, null, `不经变量的颜色：${bare}`);
  assert.ok(!/color-scheme|prefers-color-scheme/.test(css));
});

test('改到一半锚点换了：草稿与 base 都留着（保存时由新锚点判断冲突）；没改过的草稿则换成新锚点的那一版', async t => {
  const v = await open(t, [X, Y]);
  await v.type(v.labelled('组名')[0], 'typing');
  v.host.down.add('x');
  await v.click(v.buttons('刷新')[0]);
  assert.ok(v.text().includes('锚点：rig'));
  assert.ok(v.text().includes('有尚未保存的修改'));
  await v.click(v.buttons('保存')[0]);
  assert.deepEqual([lastSave(v.log).ref.id, Object.keys(lastSave(v.log).input.groups)], ['rec-y', ['typing']]);
  const clean = await open(t, [X, mutable('y', 'rig', { version: [3, 'owner-x'], spec: { other: { tiers: free([[2, 'm']]) } } })]);
  clean.host.down.add('x');
  await clean.click(clean.buttons('刷新')[0]);
  assert.equal(clean.labelled('组名')[0].attrs.value, 'other');
});
