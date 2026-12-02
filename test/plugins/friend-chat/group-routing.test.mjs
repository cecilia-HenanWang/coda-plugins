// 群内多跳隧道的纯路由（group-routing.mjs）、本机群附件存储（group-attachments.mjs），以及 group-tunnel.mjs 在假宿主上的选路换路与附件收发。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { after, before, test } from 'node:test';
import { MAX_ATTACHMENT_BYTES, createGroupAttachments } from '../../../plugins/friend-chat/lib/group-attachments.mjs';
import { GROUP_NEIGHBORS_KIND, deriveGroupId } from '../../../plugins/friend-chat/lib/group-events.mjs';
import { buildGroupGraph, edgeKey, findShortestGroupRoute, isReroutableTunnelError } from '../../../plugins/friend-chat/lib/group-routing.mjs';
import { createGroupTunnels } from '../../../plugins/friend-chat/lib/group-tunnel.mjs';
import { createGroupViewBridge } from '../../../plugins/friend-chat/lib/group-view-bridge.mjs';
import { GROUP, NONCE, key } from './group-fixtures.mjs';
import { groupNetwork, invite, until } from './group-network-host.mjs';

const GROUP2 = deriveGroupId(key(0x0b), key(0xb1), NONCE);
const TERM = '1'.repeat(64), OLD_TERM = '2'.repeat(64), NEW_TERM = '3'.repeat(64);
// 名字 → 钉死的 { author, machine }；作者的字典序就是名字表里的顺序。
const NAMES = ['S', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'T'];
const N = Object.fromEntries(NAMES.map((name, i) => [name, { author: key(0x10 + i), machine: key(0x90 + i) }]));
const names = route => route?.map(node => NAMES.find(name => N[name].author === node.author));

/** 群状态：`peers` 是 名字 → 它当前快照里列出的邻居名；`members` 覆写成员字段，`records` 覆写快照字段。 */
function groupState(peers, { members = {}, records = {} } = {}) {
  const all = [...new Set([...Object.keys(peers), ...Object.values(peers).flat()])];
  return {
    members: all.map(name => ({ ...N[name], active: true, termHash: TERM, ...members[name] })),
    neighbors: Object.fromEntries(Object.entries(peers).map(([name, list]) => [N[name].author, {
      author: N[name].author, kind: GROUP_NEIGHBORS_KIND, id: `${GROUP}/neighbors`, cert: { key: N[name].machine },
      body: { v: 1, group: GROUP, type: 'neighbors', termHash: TERM, seq: 1, peers: list.map(one => N[one].author) }, ...records[name] }])),
  };
}
const friend = (name, extra) => ({ node: `link:${name}`, author: N[name].author, machine: N[name].machine, bound: true, certified: true, ...extra });
const graphOf = (peers, { friends = ['A', 'B', 'C', 'T'].map(name => friend(name)), blocked = new Set(), ...options } = {}) =>
  buildGroupGraph({ groupState: groupState(peers, options), selfAuthor: N.S.author, selfMachine: N.S.machine, friends, blocked });
const edgesOf = graph => [...graph.adjacency].flatMap(([u, list]) => list.filter(v => u < v).map(v => names([{ author: u }, { author: v }]).join('-'))).sort();
const routeOf = (graph, target, options) => names(findShortestGroupRoute({ graph, selfAuthor: N.S.author, targetAuthor: N[target].author, ...options })?.fullRoute);

test('建图：只认双向邻居；单边公布、旧任期快照、错机器签的快照不建边；拉黑、退群、机器公钥不合法的成员不进图', () => {
  const graph = graphOf({ S: ['A', 'B'], A: ['S', 'B', 'C'], B: ['S'], C: ['A', 'D'], D: ['C', 'E'], E: ['D'] });
  // A 列了 B、B 没列 A：不建边。
  assert.deepEqual(edgesOf(graph), ['A-C', 'C-D', 'D-E', 'S-A', 'S-B']);
  assert.deepEqual(graph.self, N.S);

  // C 的快照是旧任期的；D 的快照不是它钉死的机器签的：都当没有快照。
  const stale = graphOf({ S: ['A'], A: ['S', 'C'], C: ['A', 'D'], D: ['C'] }, { records: { C: { body: { termHash: OLD_TERM, peers: [N.A.author, N.D.author] } }, D: { cert: { key: key(0xee) } } } });
  assert.deepEqual(edgesOf(stale), ['S-A']);

  // C 被拉黑个人公钥、D 被拉黑机器钥匙、E 已退群、F 的机器公钥不合法：都不进图，连带的边也没有。
  const peers = { S: ['A'], A: ['S', 'C', 'D', 'E', 'F'], C: ['A'], D: ['A'], E: ['A'], F: ['A'] };
  const pruned = graphOf(peers, { blocked: new Set([N.C.author, N.D.machine]), members: { E: { active: false }, F: { machine: 'nope' } } });
  assert.deepEqual([...pruned.nodes.keys()].map(author => names([{ author }])[0]).sort(), ['A', 'S']);
  assert.deepEqual(edgesOf(pruned), ['S-A']);

  // 同一作者换了机器：群里钉死的是新机器，旧机器签的快照不认。
  const moved = graphOf({ S: ['A'], A: ['S', 'B'], B: ['A'] }, { members: { B: { machine: key(0xfe) } } });
  assert.deepEqual(edgesOf(moved), ['S-A']);
  // 本机不是活跃成员（或机器不是群里钉死的那台）：没有 self，到不了任何人。
  assert.equal(graphOf({ S: ['A'], A: ['S'] }, { members: { S: { active: false } } }).self, null);
  assert.equal(buildGroupGraph({ groupState: groupState({ S: ['A'], A: ['S'] }), selfAuthor: N.S.author, selfMachine: key(0xfe), friends: [friend('A')] }).self, null);
});

test('第一跳：须是实际绑定的直连好友；对方 24h 证书过期照样能当中继，冲突、换了机器、拉黑或不是好友的不行', () => {
  const peers = { S: ['A', 'B', 'C', 'D'], A: ['S'], B: ['S'], C: ['S'], D: ['S'] };
  const friends = [
    // A：证书过期（bound: false），绑定作者照给。
    friend('A', { bound: false }),
    // B：绑定冲突。
    friend('B', { conflict: true }),
    // C：好友表里是另一台机器。
    friend('C', { machine: key(0xfd) }),
    // D：只给 bindingAuthor。
    { node: 'link:D', bindingAuthor: N.D.author, author: null, machine: N.D.machine, bound: false },
  ];
  assert.deepEqual(edgesOf(graphOf(peers, { friends })), ['S-A', 'S-D']);
  // 好友条目的机器钥匙被拉黑：不当第一跳。
  assert.deepEqual(edgesOf(graphOf(peers, { friends, blocked: new Set([key(0xfd), N.D.machine]) })), ['S-A']);
  // 不是好友：互为邻居也不连。
  assert.deepEqual(edgesOf(graphOf(peers, { friends: [] })), []);
  // 非本机的边不看本机好友表。
  assert.deepEqual(edgesOf(graphOf({ S: ['A'], A: ['S', 'E'], E: ['A'] }, { friends: [friend('A')] })), ['A-E', 'S-A']);
});

test('确定性 BFS：最短路优先、直连优先、同长按作者字典序；至多 6 条边，7 条边不可达', () => {
  const diamond = graphOf({ S: ['B', 'A'], A: ['S', 'T'], B: ['S', 'T'], T: ['A', 'B'] });
  assert.deepEqual(routeOf(diamond, 'T'), ['S', 'A', 'T']);
  const found = findShortestGroupRoute({ graph: diamond, selfAuthor: N.S.author, targetAuthor: N.T.author });
  assert.deepEqual(found.route, [N.A, N.T]);
  assert.deepEqual(found.fullRoute, [N.S, N.A, N.T]);
  // 直连 1 跳优先于经 A。
  assert.deepEqual(routeOf(graphOf({ S: ['A', 'T'], A: ['S', 'T'], T: ['A', 'S'] }), 'T'), ['S', 'T']);
  // 短路优先于字典序小的长路：S-A-C-T 与 S-B-T。
  assert.deepEqual(routeOf(graphOf({ S: ['A', 'B'], A: ['S', 'C'], C: ['A', 'T'], B: ['S', 'T'], T: ['B', 'C'] }), 'T'), ['S', 'B', 'T']);

  // 一条链 S-A-B-C-D-E-F-G：到 F 是 6 条边，到 G 是 7 条边。
  const line = ['S', 'A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const chain = graphOf(Object.fromEntries(line.map((name, i) => [name, [line[i - 1], line[i + 1]].filter(Boolean)])));
  assert.deepEqual(routeOf(chain, 'F'), ['S', 'A', 'B', 'C', 'D', 'E', 'F']);
  assert.equal(routeOf(chain, 'G'), undefined);
  assert.equal(routeOf(chain, 'C', { maxEdges: 2 }), undefined);
  // 到自己、到不在图里的：null。
  assert.equal(findShortestGroupRoute({ graph: chain, selfAuthor: N.S.author, targetAuthor: N.S.author }), null);
  assert.equal(findShortestGroupRoute({ graph: chain, selfAuthor: N.S.author, targetAuthor: N.H.author }), null);
});

test('排除断边后重选下一条路；可换路与不可换路的错误', () => {
  const graph = graphOf({ S: ['A', 'B'], A: ['S', 'T'], B: ['S', 'T'], T: ['A', 'B'] });
  assert.deepEqual(routeOf(graph, 'T', { excludedEdges: new Set([edgeKey(N.T.author, N.A.author)]) }), ['S', 'B', 'T']);
  assert.equal(routeOf(graph, 'T', { excludedEdges: new Set([edgeKey(N.A.author, N.T.author), edgeKey(N.S.author, N.B.author)]) }), undefined);
  for (const code of ['next_unavailable', 'opening_timeout', 'hop_error', 'busy']) {
    assert.equal(isReroutableTunnelError({ code, effects: 'none' }), true, code);
    // 没明确 effects: 'none'（目标可能已被触发）的一律不换路。
    for (const effects of ['unknown', 'some', undefined]) assert.equal(isReroutableTunnelError({ code, effects }), false, `${code} ${effects}`);
  }
  for (const code of ['denied', 'blocked', 'endpoint_unavailable', 'invalid_opening', 'no_cert', 'aborted', 'forbidden', undefined]) assert.equal(isReroutableTunnelError({ code, effects: 'none' }), false, code);
  assert.equal(isReroutableTunnelError(null), false);
});

let dir;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'friend-chat-routing-')); });
after(() => rm(dir, { recursive: true, force: true }));

test('附件存储：只授权给登记的群与任期，跨群、别的任期不可读；退群撤销后不可读并删掉无主正文；空的、超过 16 MiB 的、非二进制的拒收', async () => {
  const base = join(dir, 'store'), store = createGroupAttachments(base), bytes = Buffer.from('hello group');
  const saved = await store.register({ group: GROUP, termHash: TERM, bytes, name: 'a.txt', mime: 'text/plain' });
  assert.deepEqual(saved, { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, name: 'a.txt', mime: 'text/plain' });
  assert.equal((await stat(base)).mode & 0o777, 0o700);
  assert.equal((await stat(join(base, 'blobs'))).mode & 0o777, 0o700);
  assert.equal((await stat(join(base, 'blobs', saved.sha256))).mode & 0o777, 0o600);
  assert.equal((await stat(join(base, 'index.json'))).mode & 0o777, 0o600);

  const opened = await store.openForGroup({ group: GROUP, termHash: TERM, sha256: saved.sha256 });
  assert.deepEqual([opened.size, opened.sha256], [bytes.length, saved.sha256]);
  const chunks = [];
  for await (const chunk of opened.createReadStream()) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), bytes);
  // 持有摘要不授予别的群下载权，也不授予同群别的任期（退群再重入）；摘要不合法也是 null。
  assert.equal(await store.openForGroup({ group: GROUP2, termHash: TERM, sha256: saved.sha256 }), null);
  assert.equal(await store.openForGroup({ group: GROUP, termHash: NEW_TERM, sha256: saved.sha256 }), null);
  assert.equal(await store.openForGroup({ group: GROUP, termHash: TERM, sha256: saved.sha256.toUpperCase() }), null);
  assert.equal(await store.openForGroup({ group: GROUP, termHash: TERM, sha256: 'f'.repeat(64) }), null);

  // 同一附件也分享给 G2：G1 退群后 G2 照样能读、正文留着；G2 也退群就删掉。
  await store.register({ group: GROUP2, termHash: TERM, bytes });
  await store.revokeGroup(GROUP);
  assert.equal(await store.openForGroup({ group: GROUP, termHash: TERM, sha256: saved.sha256 }), null);
  assert.ok(await store.openForGroup({ group: GROUP2, termHash: TERM, sha256: saved.sha256 }));
  await store.revokeGroup(GROUP2);
  assert.equal(await store.openForGroup({ group: GROUP2, termHash: TERM, sha256: saved.sha256 }), null);
  assert.deepEqual(await readdir(join(base, 'blobs')), []);

  const refuse = input => assert.rejects(store.register(input), { code: 'invalid_input' });
  await refuse({ group: GROUP, termHash: TERM, bytes: Buffer.alloc(0) });
  await refuse({ group: GROUP, termHash: TERM, bytes: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1) });
  await refuse({ group: GROUP, termHash: TERM, bytes: 'text' });
  await refuse({ group: 'nope', termHash: TERM, bytes });
  await refuse({ group: GROUP, bytes });
  assert.equal((await store.register({ group: GROUP, termHash: TERM, bytes: Buffer.alloc(MAX_ATTACHMENT_BYTES, 1) })).size, MAX_ATTACHMENT_BYTES);
});

// ---- group-tunnel.mjs 在假宿主上：S 拨 T，图同上面的菱形 ----
const codaError = (code, message, effects = 'none') => Object.assign(new Error(message), { code, effects });
function tunnelSide(group, peers, { attachments, openTunnel } = {}) {
  const side = { opened: [] };
  side.coda = {
    error: codaError,
    async openTunnel(options) { side.opened.push(options); return openTunnel(options); },
    async serveTunnel(handlers) { side.handlers = handlers; return { dispose: async () => {} }; },
  };
  side.tunnels = createGroupTunnels(side.coda, {
    snapshot: async () => ({ selfAuthor: N.S.author, selfMachine: N.S.machine, friends: ['A', 'B', 'T'].map(name => friend(name)), blocked: new Set(), groupState: groupState(peers) }),
    attachments,
  });
  return side;
}

test('群内拨号：可换路的失败按 err.edge 排除断边重选，不可换路的立即抛出；无路可达给 no_route', async () => {
  const peers = { S: ['A', 'B'], A: ['S', 'T'], B: ['S', 'T'], T: ['A', 'B'] }, endpoint = { plugin: 'friend-chat', name: 'attachment' };
  const fails = [Object.assign(codaError('next_unavailable', 'A 到 T 断了'), { edge: 1 })];
  const one = tunnelSide(GROUP, peers, { openTunnel: async () => { if (fails.length) throw fails.shift(); return 'stream'; } });
  assert.equal(await one.tunnels.openGroupTunnel({ group: GROUP, targetAuthor: N.T.author, endpoint }), 'stream');
  assert.deepEqual(one.opened.map(options => [names(options.route), options.policy, options.context]), [[['A', 'T'], 'friend-chat', GROUP], [['B', 'T'], 'friend-chat', GROUP]]);

  const denied = tunnelSide(GROUP, peers, { openTunnel: async () => { throw codaError('denied', '不放行'); } });
  await assert.rejects(denied.tunnels.openGroupTunnel({ group: GROUP, targetAuthor: N.T.author, endpoint }), { code: 'denied' });
  assert.equal(denied.opened.length, 1);

  // 每次都断在 edge 0：两条路的第一跳都排除后无路可走。
  const down = tunnelSide(GROUP, peers, { openTunnel: async () => { throw Object.assign(codaError('hop_error', '断了'), { edge: 0 }); } });
  await assert.rejects(down.tunnels.openGroupTunnel({ group: GROUP, targetAuthor: N.T.author, endpoint }), { code: 'no_route' });
  assert.equal(down.opened.length, 2);

  // 直连不带 policy；对方不是群成员：invalid_state，不拨。
  const direct = tunnelSide(GROUP, { S: ['T'], T: ['S'] }, { openTunnel: async () => 'stream' });
  await direct.tunnels.openGroupTunnel({ group: GROUP, targetAuthor: N.T.author, endpoint });
  assert.equal(Object.hasOwn(direct.opened[0], 'policy'), false);
  await assert.rejects(direct.tunnels.openGroupTunnel({ group: GROUP, targetAuthor: N.H.author, endpoint }), { code: 'invalid_state' });
});

test('群内拨号：可换路的 hop_error 但 effects 不是 none（目标可能已被触发）：只拨 1 次，原样抛出，不换路', async () => {
  const peers = { S: ['A', 'B'], A: ['S', 'T'], B: ['S', 'T'], T: ['A', 'B'] }, endpoint = { plugin: 'friend-chat', name: 'attachment' };
  const error = Object.assign(codaError('hop_error', 'A 到 T 断了', 'unknown'), { edge: 1 });
  const side = tunnelSide(GROUP, peers, { openTunnel: async () => { throw error; } });
  await assert.rejects(side.tunnels.openGroupTunnel({ group: GROUP, targetAuthor: N.T.author, endpoint }), thrown => thrown === error);
  assert.deepEqual(side.opened.map(options => names(options.route)), [['A', 'T']]);
});

test('中继放行与附件端点：在籍且前后跳是双向邻接的好友才放行并交出任期信号；附件按群授权、完整收下，退群（任期结束）即不放行', async () => {
  const peers = { S: ['A', 'T'], A: ['S', 'T'], T: ['A', 'S'] };
  const attachments = createGroupAttachments(join(dir, 'tunnel')), bytes = Buffer.alloc(200_000, 7);
  const { sha256 } = await attachments.register({ group: GROUP, termHash: TERM, bytes });
  // S 是服务端（附件在 S），也被问是否中继 A→S→T。
  const server = tunnelSide(GROUP, peers, { attachments });
  await server.tunnels.serve();
  const opening = { tunnelId: 't1', policy: 'friend-chat', context: GROUP, source: N.A, target: N.T, prevHop: N.A, nextHop: N.T, route: [N.A, N.S, N.T], hopIndex: 1,
    endpoint: { plugin: 'friend-chat', name: 'attachment' } };
  const signal = new AbortController().signal;
  // 还没有任期控制器：不放行。
  assert.equal(await server.handlers.relay(opening, { signal }), false);
  server.tunnels.setTerms(new Map([[GROUP, TERM]]));
  const decision = await server.handlers.relay(opening, { signal });
  assert.equal(decision.allow, true);
  for (const bad of [{ policy: 'other' }, { context: GROUP2 }, { hopIndex: 0 }, { target: { ...N.T, machine: key(0xfe) } }, { nextHop: N.H }]) {
    assert.equal(await server.handlers.relay({ ...opening, ...bad }, { signal }), false, JSON.stringify(Object.keys(bad)));
  }
  const peer = { author: N.T.author, machine: N.T.machine, endpoint: 'attachment', context: GROUP, tunnelId: 't2' };
  const { authorize, handle } = server.handlers.endpoints.attachment;
  assert.equal(await authorize(peer, { signal }), true);
  assert.equal(await authorize({ ...peer, context: GROUP2 }, { signal }), false);
  assert.equal(await authorize({ ...peer, machine: key(0xfe) }, { signal }), false);

  // T 经直连隧道向 S 取附件：端点那头接 handle。
  const client = tunnelSide(GROUP, { S: ['T'], T: ['S'] }, {
    openTunnel: async () => {
      const [mine, theirs] = duplexPair();
      handle(peer, theirs, { signal });
      return mine;
    },
  });
  // 客户端的图以 S 为本机：这里只借它的拨号，目标随便指一个群友（T）。
  const fetched = await client.tunnels.fetchGroupAttachment({ group: GROUP, fromAuthor: N.T.author, sha256 });
  assert.deepEqual([fetched.size, fetched.sha256, fetched.bytes.equals(bytes)], [bytes.length, sha256, true]);
  await assert.rejects(client.tunnels.fetchGroupAttachment({ group: GROUP, fromAuthor: N.T.author, sha256: 'a'.repeat(64) }), { code: 'not_found' });

  // 退群：任期信号 abort，中继不再放行，端点不再授权。
  server.tunnels.endGroup(GROUP);
  assert.equal(decision.signal.aborted, true);
  assert.equal(await server.handlers.relay(opening, { signal }), false);
  assert.equal(await authorize(peer, { signal }), false);
  // 重新入群（新任期）：旧任期登记的附件即使授权没撤掉也不可再读。
  server.tunnels.setTerms(new Map([[GROUP, NEW_TERM]]));
  assert.equal(await authorize(peer, { signal }), true);
  await assert.rejects(client.tunnels.fetchGroupAttachment({ group: GROUP, fromAuthor: N.T.author, sha256 }), { code: 'not_found' });
});

test('引擎：退群立即断掉旧任期在服务的端点流；退群并重新入群后旧任期的附件不可再读（撤销授权落盘失败也一样）', async t => {
  const net = groupNetwork(t);
  const [a, b] = await Promise.all(['A', 'B'].map(name => net.node(name)));
  net.befriend(a, b);
  const { group } = await a.engine.createGroup({ title: '附件' });
  await invite(a, b, group);
  const { sha256 } = await b.engine.registerGroupAttachment({ group, bytes: Buffer.from('旧任期的附件') });
  const peer = { author: a.root, machine: a.machine, endpoint: 'attachment', context: group, tunnelId: 't' }, signal = new AbortController().signal;
  const { authorize, handle } = b.tunnel.endpoints.attachment;
  // A 向 B 要附件，给响应头。
  async function ask() {
    const [mine, theirs] = duplexPair(), served = handle(peer, theirs, { signal }), chunks = [];
    mine.end(`${JSON.stringify({ v: 1, sha256 })}\n`);
    for await (const chunk of mine) chunks.push(chunk);
    await served;
    const text = Buffer.concat(chunks).toString('utf8');
    return JSON.parse(text.slice(0, text.indexOf('\n')));
  }
  await until(() => authorize(peer, { signal }), 'B 的任期控制器就绪');
  assert.equal((await ask()).ok, true);

  // 一条还在读请求的端点流：B 一退群就被销毁。附件目录只读，让撤销授权写不进去。
  const [, open] = duplexPair(), serving = handle(peer, open, { signal }), attachmentsDir = join(b.dir, 'group-attachments');
  await chmod(attachmentsDir, 0o500);
  try {
    await b.engine.leaveGroup(group);
    assert.equal(open.destroyed, true);
    await serving;
    await until(async () => !(await a.engine.getGroup(group)).members.some(member => member.author === b.root), 'A 看到 B 退群');
  } finally { await chmod(attachmentsDir, 0o700); }

  await invite(a, b, group);
  await until(() => authorize(peer, { signal }), 'B 重入后的任期控制器就绪');
  assert.deepEqual(await ask(), { ok: false, code: 'not_found', message: '附件不存在或未授权给本群' });
});

test('页面桥接：恰好 16 MiB 的 base64 附件照常登记（不爆正则栈）；长度不是 4 的倍数、解码超过 16 MiB 的拒收', async () => {
  const received = [];
  const bridge = createGroupViewBridge({ error: codaError }, { registerGroupAttachment: async ({ bytes }) => { received.push(bytes.length); return { size: bytes.length }; } });
  const data = Buffer.alloc(MAX_ATTACHMENT_BYTES, 0xab).toString('base64');
  assert.deepEqual(await bridge.registerGroupAttachment({ group: GROUP, data }), { size: MAX_ATTACHMENT_BYTES });
  assert.deepEqual(received, [MAX_ATTACHMENT_BYTES]);
  for (const bad of [data.slice(1), Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString('base64'), 'ab=c', '']) {
    await assert.rejects(bridge.registerGroupAttachment({ group: GROUP, data: bad }), { code: 'invalid_input' });
  }
  assert.equal(received.length, 1);
});
