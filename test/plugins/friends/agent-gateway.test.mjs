// 好友借给本机的 Agent 的借用端（lib/agent-gateway.mjs），连着出借端（lib/agent-lending.mjs）整段跑：持有机 H 把 Claude 借给好友机器 B、C，D 也是 H 的好友但没受授。
// 每台各一个测试宿主、各一个真实的社交网关（签名、撤回、翻页读取都经它）；Accord 是几台共用的替身网络：发布按（作者, kind, id）存最新一版，
// 读的时候给出全部记录连同受众（不替读的一方筛受众，筛选由被测代码做）。好友流（coda/accord@1 的 friend）的替身按后缀里的通道找到那台，
// 以宿主核过的好友身份（ctx.caller.friend）开那台记录的流，拒绝照它的码抛回；H 上 Coda 出借端那一半（lend 下开 coda/agent@1 的四条流、forget）是替身。
// 本机组件调用时宿主给的 caller（查询 `{ machine, parent: 网关记录 }`、开流 `{ machine }`）是照 Coda 主仓 protocols/calls.mjs 的拼法手写的，
// 后端真实怎样拼、会话配置组件怎样读目录与开流，只能在主仓验。
import { TEST_OWNER, createMockCoda } from '../../helpers/mock-coda.mjs';
import { ZYV, titleOf } from '../../helpers/accord-keys.mjs';
import assert from 'node:assert/strict';
import { AGENT_GATEWAY_PROTOCOL } from '@coda-console/protocol/protocol';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GATEWAY, MAX_TARGETS, createAgentGateway, targetId } from '../../../plugins/friends/lib/agent-gateway.mjs';
import { AGENT, BRIDGE, createLending } from '../../../plugins/friends/lib/agent-lending.mjs';
import { createGateway } from '../../../plugins/friends/lib/gateway.mjs';
import { KIND_AGENTS, agentsRecord } from '../../../plugins/friends/lib/rpc-format.mjs';
import { createRpcStore } from '../../../plugins/friends/lib/rpc-store.mjs';

const manifest = JSON.parse(await readFile(new URL('../../../plugins/friends/package.json', import.meta.url), 'utf8'));
const ACCORD = 'coda/accord@1';
const key = c => `ed25519:${c.repeat(64)}`;
// 各台的机器钥匙；H 绑了个人身份 ZYV（好友表里它的作者），另几台没绑，作者就是机器钥匙。
const H = key('a'), B = key('b'), C = key('c'), D = key('d'), STRANGER = key('9');
const CLAUDE = 'agent-claude';
const PARTICIPANT = '11111111-1111-4111-8111-111111111111', CONNECTION = '22222222-2222-4222-8222-222222222222', TURN = '33333333-3333-4333-8333-333333333333';
const NOWHERE = '55555555-5555-4555-8555-555555555555';
const SCOPE = 'coda-tailnet/https://controlplane.tailscale.com';
const claudeSpec = () => ({ agent: 'claude-sdk', title: 'Claude', plugin: 'claude', defaultModel: 'opus', models: [{ id: 'opus', name: 'Opus', efforts: [], options: [] }], modes: [{ id: 'default' }], tiers: null });
const fail = (code, message, effects = 'none') => Object.assign(new Error(message), { code, effects });
const until = async (check, what = '条件') => {
  for (let i = 0; i < 400; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error(`等不到：${what}`);
};
const read = async reader => new TextDecoder().decode((await reader.read()).value);
// 各台好友表里的一项：`node` 是通道身份，`peerNode` 是好友详情里那条连接的名字。
const friendOf = (machine, { author = machine, node, peerNode, bound = true } = {}) => ({ node, mode: 'node', scope: SCOPE, author: bound ? author : null, bound, machine: bound ? machine : null, certified: author !== machine, ...(peerNode ? { peerNode } : {}) });

// 几台共用的 Accord：records 是全部已发布的记录（撤回的删掉）；channels 是通道身份 → 那台的测试宿主（好友流按它找）。
function network() {
  return { records: [], channels: new Map() };
}
// 一台的 Accord 替身：本机作者 `me`（没绑个人身份，机器钥匙就是它），好友表 `friends`；本机的发布写进网络，读给出网络里的全部。
function accordOf(net, me, friends) {
  const fake = { friends, listeners: new Set() };
  const entry = () => ({ kind: ACCORD, id: 'local', owner: TEST_OWNER, local: true, spec: { author: me }, status: { friends: structuredClone(fake.friends), certificate: null } });
  Object.assign(fake, {
    get: async () => entry(),
    query: async (ref, operation, input) => {
      assert.deepEqual([ref.kind, operation], [ACCORD, 'records']);
      const rows = net.records.filter(r => r.kind === input.kind && (input.author === undefined || r.author === input.author) && (input.id === undefined || r.id === input.id));
      return { records: structuredClone(rows.map(({ audience, ...rest }) => ({ ...rest, local: rest.author === me, ...(input.includeAudience ? { audience } : {}) }))), truncated: false };
    },
    call: async (ref, operation, input) => {
      assert.deepEqual([ref.kind, operation, input.signer, input.expectAuthor], [ACCORD, 'publish', 'machine', me]);
      const at = net.records.findIndex(r => r.author === me && r.kind === input.kind && r.id === input.id), version = (at < 0 ? 0 : net.records[at].version) + 1;
      if (at >= 0) net.records.splice(at, 1);
      if (input.audience.length) net.records.push({ author: me, kind: input.kind, id: input.id, version, body: structuredClone(input.body), audience: [...input.audience] });
      return { author: me, kind: input.kind, id: input.id, version, audience: input.audience };
    },
    watch: async (_kind, listener) => {
      fake.listeners.add(listener);
      await listener({ type: 'ADDED', id: 'local', entry: entry() });
      return { dispose: () => fake.listeners.delete(listener) };
    },
    // 好友表变了（互认、拉黑、移除）：告诉监听。
    setFriends(next) {
      fake.friends = next;
      for (const listener of fake.listeners) listener({ type: 'MODIFIED', id: 'local', entry: entry() });
    },
  });
  return fake;
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'friends-agent-gateway-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// 持有机 H：真实的出借端，Coda 出借端那一半是替身（开流记下记录、流名、参数、请求体；read 形状的响应体由测试推送）。
async function holder(t, net) {
  const dir = await tempDir(t), store = createRpcStore(dir);
  const accord = accordOf(net, H, [friendOf(B, { node: 'node:nb' }), friendOf(C, { node: 'node:nc' }), friendOf(D, { node: 'node:nd' })]);
  const lend = { opened: [], refuse: null, forgetError: null };
  const host = createMockCoda({ plugin: { id: 'friends', state: dir, protocols: manifest.contributes.protocols } });
  const agents = new Map([[CLAUDE, { kind: AGENT, id: CLAUDE, owner: TEST_OWNER, location: 'local', plugin: 'coda', local: true, spec: claudeSpec(), status: {}, version: '1' }]]);
  const coda = { ...host.coda,
    get: async ref => {
      if (ref.kind === ACCORD) return accord.get();
      if (ref.kind !== AGENT) return host.coda.get(ref);
      if (!agents.has(ref.id)) throw fail('not_found', `没有记录 ${AGENT}/${ref.id}`);
      return structuredClone(agents.get(ref.id));
    },
    list: async (kind, filter) => (kind === AGENT ? [...agents.values()].map(one => structuredClone(one)) : host.coda.list(kind, filter)),
    query: accord.query,
    call: async (ref, operation, input) => {
      if (ref.kind === ACCORD) return accord.call(ref, operation, input);
      assert.deepEqual([ref.kind, operation], [AGENT, 'forget']);
      if (lend.forgetError) throw lend.forgetError;
      return {};
    },
    watch: async (kind, listener, options) => (kind === ACCORD ? accord.watch(kind, listener) : kind === AGENT ? { dispose() {} } : host.coda.watch(kind, listener, options)),
    openStream: async (ref, name, { search, body, headers, signal } = {}) => {
      const call = { ref: structuredClone(ref), name, params: Object.fromEntries(new URLSearchParams(search)), contentType: headers?.['content-type'] };
      lend.opened.push(call);
      if (lend.refuse) throw lend.refuse;
      signal?.addEventListener('abort', () => { call.aborted = true; }, { once: true });
      if (body !== undefined) { call.body = await new Response(body).text(); return new Response(null, { status: 204 }); }
      let controller;
      const stream = new ReadableStream({ start(c) { controller = c; }, cancel() { call.canceled = true; } });
      Object.assign(call, { push: text => controller.enqueue(new TextEncoder().encode(text)), close: () => controller.close(), fail: e => controller.error(e) });
      return new Response(stream, { status: 200, headers: { 'content-type': name === 'acp-out' ? 'application/x-ndjson' : 'application/octet-stream' } });
    } };
  const gw = createGateway(coda, dir);
  await gw.start();
  const lending = createLending(coda, { store, signRpc: gw.signRpc, retractRpc: gw.retractRpc, onAccord: gw.onAccord, onError: () => {} });
  t.after(async () => { lending.stop(); gw.stop(); await host.close(); });
  await lending.start();
  const [bridge] = await host.coda.list(BRIDGE, { scope: 'local' });
  // H 的节点经它的通道身份可拨：来访者是哪台，宿主核过的身份就是哪台。
  net.channels.set('node:nh', { host, machine: H });
  return { host, lending, lend, bridge, accord, self: lending.self };
}

// 借用的一台 `me`：真实的社交网关与借用端网关；它的好友流开到网络里对应通道那台，以宿主核过的好友身份进去。`friends`：这台的好友表。
async function borrower(t, net, me, friends) {
  const accord = accordOf(net, me, friends), opened = [];
  const host = createMockCoda({ plugin: { id: 'friends', state: null, protocols: manifest.contributes.protocols }, protocols: [AGENT_GATEWAY_PROTOCOL] });
  const coda = { ...host.coda, get: async ref => (ref.kind === ACCORD ? accord.get() : host.coda.get(ref)), query: accord.query, call: accord.call,
    watch: async (kind, listener, options) => (kind === ACCORD ? accord.watch(kind, listener) : host.coda.watch(kind, listener, options)),
    openStream: async (ref, name, { suffix, search, body, headers, signal }) => {
      assert.deepEqual([ref, name], [{ kind: ACCORD, id: 'local' }, 'friend']);
      const [channel, scope, kind, id, streams, stream] = suffix.slice(1).split('/').map(decodeURIComponent);
      opened.push({ channel, scope, kind, id, stream, params: Object.fromEntries(new URLSearchParams(search)), contentType: headers?.['content-type'] });
      assert.equal(streams, 'streams');
      const peer = net.channels.get(channel);
      if (!peer || scope !== SCOPE) throw fail('not_found', '没有此刻绑定着的这位好友');
      return peer.host.stream({ kind, id }, stream, new Request(`http://stream${search}`, { method: body ? 'POST' : 'GET', signal, ...(body ? { body, duplex: 'half', headers } : {}) }),
        { caller: { friend: { author: me, machine: me, bindingAuthor: me, channel: `node:${me}`, scope: SCOPE } } });
    } };
  const gw = createGateway(coda, null), logs = [];
  await gw.start();
  const gateway = createAgentGateway(coda, { pages: gw.pages, onAccord: gw.onAccord, pollMs: 10, log: text => logs.push(text) });
  t.after(async () => { gateway.stop(); gw.stop(); await host.close(); });
  await gateway.start();
  const record = async () => (await host.coda.list(GATEWAY, { scope: 'local' }))[0];
  const { id } = await record();
  // 本机 Coda 的会话配置组件：查询带本网关记录作 parent，开流什么也不带（宿主补上本机 ID）。
  const LOCAL_QUERY = { machine: TEST_OWNER, parent: { kind: GATEWAY, id } }, LOCAL_STREAM = { machine: TEST_OWNER };
  const catalog = (caller = LOCAL_QUERY) => host.call({ kind: GATEWAY, id }, 'catalog', {}, { caller });
  const open = (name, params, { body, signal, caller = LOCAL_STREAM } = {}) => host.stream({ kind: GATEWAY, id }, name,
    new Request(`http://stream?${new URLSearchParams(params)}`, { method: body === undefined ? 'GET' : 'POST', signal,
      ...(body === undefined ? {} : { body, duplex: 'half', headers: { 'content-type': 'application/x-ndjson' } }) }), { caller });
  return { host, coda, accord, gateway, opened, logs, id, record, catalog, open, LOCAL_QUERY, LOCAL_STREAM };
}

// H 与 B、C、D 互为好友；H 在 B、C 的好友表里是绑了个人身份 ZYV 的「studio」。
async function setup(t) {
  const net = network(), h = await holder(t, net);
  const fromH = friendOf(H, { author: ZYV, node: 'node:nh', peerNode: 'studio' });
  const [b, c, d] = await Promise.all([B, C, D].map(me => borrower(t, net, me, [fromH])));
  return { net, h, b, c, d, fromH };
}
const targetsOf = async side => (await side.catalog()).targets;

test('the manifest implements the agent gateway and may open friend streams; its record is this machine\'s, with an empty spec and a revision that is no catalog', async t => {
  assert.ok(manifest.contributes.protocolImplementations.includes(GATEWAY));
  assert.ok(manifest.uses[ACCORD].includes('friend-streams'));
  const { b } = await setup(t);
  const record = await b.record();
  assert.deepEqual([record.local, record.key, record.spec, Object.keys(record.status)], [true, 'local', {}, ['catalogRevision']]);
  assert.match(record.status.catalogRevision, /^[0-9a-f]{32}$/);
  assert.deepEqual(await targetsOf(b), []);
});

test('granted, the granted machines\' catalogs list the target with a stable id, the friend\'s name and machine, and the spec as given; an ungranted friend sees nothing; revoked, it goes and the revision changes', async t => {
  const { h, b, c, d } = await setup(t);
  const before = (await b.record()).status.catalogRevision;
  const { grant } = await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  const { grant: theirs } = await h.self['agents.grant']({ machine: C, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1 && (await targetsOf(c)).length === 1, '目录到了 B、C');
  const [target] = await targetsOf(b);
  assert.deepEqual(target, { id: targetId(H, grant), location: `好友 · ${titleOf(ZYV)} · studio`, spec: claudeSpec() });
  assert.match(target.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal((await targetsOf(c))[0].id, targetId(H, theirs));
  assert.notEqual(targetId(H, theirs), target.id);
  const granted = (await b.record()).status.catalogRevision;
  assert.notEqual(granted, before);
  // 再算一遍还是同一个目标、同一个 revision。
  await b.gateway.refresh();
  assert.deepEqual([(await targetsOf(b))[0].id, (await b.record()).status.catalogRevision], [target.id, granted]);
  // D 读得到 H 发给 B、C 的记录，但受众不是它：一个也不列。
  await d.gateway.refresh();
  assert.deepEqual(await targetsOf(d), []);
  // 撤掉给 B 的：B 的目标没了、revision 换了；C 的不动。重新授予是新的授权号、新的目标。
  await h.self['agents.revoke']({ grant });
  await until(async () => (await targetsOf(b)).length === 0, 'B 的目标没了');
  assert.notEqual((await b.record()).status.catalogRevision, granted);
  assert.equal((await targetsOf(c)).length, 1);
  const again = await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1, '重新授予到了 B');
  assert.equal((await targetsOf(b))[0].id, targetId(H, again.grant));
  assert.notEqual(targetId(H, again.grant), target.id);
});

test('only records signed by a friend bound now count: blocking or removing the holder takes its targets away, binding again brings them back', async t => {
  const { h, b, fromH } = await setup(t);
  await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1, '目录到了 B');
  const listed = (await b.record()).status.catalogRevision;
  // 拉黑：通道还在，但不再有机器钥匙、不再算已互认。Accord 的变化通知当场重算。
  b.accord.setFriends([{ ...fromH, bound: false, author: null, machine: null }]);
  await until(async () => (await targetsOf(b)).length === 0, '拉黑后目标没了');
  assert.notEqual((await b.record()).status.catalogRevision, listed);
  b.accord.setFriends([fromH]);
  await until(async () => (await targetsOf(b)).length === 1, '解除后目标回来');
  assert.equal((await b.record()).status.catalogRevision, listed, 'the same catalog is the same revision');
  b.accord.setFriends([]);
  await until(async () => (await targetsOf(b)).length === 0, '移除后目标没了');
});

test('a record that does not verify is left out: another machine\'s audience, a grantee that is not this machine, a holder that is not its signer, one by no friend', async t => {
  const { net, b } = await setup(t);
  const forged = (author, body, audience) => net.records.push({ author, kind: KIND_AGENTS, id: agentsRecord(body).id, version: 1, body, audience });
  const agents = [{ grant: '66666666-6666-4666-8666-666666666666', spec: claudeSpec() }];
  forged(H, { v: 1, holder: H, grantee: C, bridge: 'x', agents }, [B]);
  forged(H, { v: 1, holder: H, grantee: B, bridge: 'x', agents }, [B, C]);
  forged(STRANGER, { v: 1, holder: STRANGER, grantee: B, bridge: 'x', agents }, [B]);
  forged(H, { v: 1, holder: STRANGER, grantee: B, bridge: 'x', agents }, [B]);
  await b.gateway.refresh();
  assert.deepEqual(await targetsOf(b), []);
  // 合格的一条列出来，作对照。
  forged(H, { v: 1, holder: H, grantee: B, bridge: 'x', agents }, [B]);
  await b.gateway.refresh();
  assert.deepEqual((await targetsOf(b)).map(one => one.id), [targetId(H, agents[0].grant)]);
});

test('past 500 targets the rest is cut and said in the log', async t => {
  const { net, b } = await setup(t);
  const agents = Array.from({ length: MAX_TARGETS + 2 }, (_, i) => ({ grant: `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`, spec: claudeSpec() }));
  const body = { v: 1, holder: H, grantee: B, bridge: 'x', agents };
  net.records.push({ author: H, kind: KIND_AGENTS, id: agentsRecord(body).id, version: 1, body, audience: [B] });
  await b.gateway.refresh();
  assert.equal((await targetsOf(b)).length, MAX_TARGETS);
  assert.match(b.logs.at(-1), /502 个，超过上限 500，后 2 个/);
});

test('through the gateway each of the four streams goes over the friend stream to the holder\'s bridge with the right grant and reaches its agent record; bodies go both ways as they are, refusals come back as they are', async t => {
  const { h, b, c } = await setup(t);
  const { grant } = await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await h.self['agents.grant']({ machine: C, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1, '目录到了 B');
  const [{ id: target }] = await targetsOf(b);
  const out = await b.open('acp-out', { target, participant: PARTICIPANT, connection: CONNECTION });
  assert.deepEqual([out.status, out.headers.get('content-type')], [200, 'application/x-ndjson']);
  // B 拨的是 H 的通道与范围、H 的桥记录，查询串没有 target、填的是这份授权的 grant。
  assert.deepEqual(b.opened.at(-1), { channel: 'node:nh', scope: SCOPE, kind: BRIDGE, id: h.bridge.id, stream: 'acp-out', params: { participant: PARTICIPANT, connection: CONNECTION, grant }, contentType: undefined });
  const upstream = h.lend.opened.at(-1);
  assert.deepEqual([upstream.ref, upstream.name, upstream.params], [{ kind: AGENT, id: CLAUDE }, 'acp-out', { participant: PARTICIPANT, connection: CONNECTION, grant }]);
  const reader = out.body.getReader();
  upstream.push('{"cwd":"/w"}\n');
  assert.equal(await read(reader), '{"cwd":"/w"}\n');
  const frame = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n';
  assert.equal((await b.open('acp-in', { target, connection: CONNECTION }, { body: frame })).status, 204);
  assert.deepEqual([b.opened.at(-1).stream, b.opened.at(-1).params, b.opened.at(-1).contentType], ['acp-in', { connection: CONNECTION, grant }, 'application/x-ndjson']);
  assert.deepEqual(h.lend.opened.at(-1), { ref: { kind: AGENT, id: CLAUDE }, name: 'acp-in', params: { connection: CONNECTION, grant }, contentType: 'application/x-ndjson', body: frame });
  upstream.push('{"jsonrpc":"2.0","id":1,"result":{}}\n');
  assert.equal(await read(reader), '{"jsonrpc":"2.0","id":1,"result":{}}\n');
  assert.equal((await b.open('project-in', { target, participant: PARTICIPANT, turn: TURN }, { body: 'bundle-bytes' })).status, 204);
  assert.deepEqual([h.lend.opened.at(-1).name, h.lend.opened.at(-1).params, h.lend.opened.at(-1).body], ['project-in', { participant: PARTICIPANT, turn: TURN, grant }, 'bundle-bytes']);
  const results = await b.open('project-out', { target, participant: PARTICIPANT, turn: TURN });
  const given = h.lend.opened.at(-1);
  assert.deepEqual([given.name, given.params], ['project-out', { participant: PARTICIPANT, turn: TURN, grant }]);
  given.push('result-');
  given.push('bundle');
  given.close();
  assert.equal(await results.text(), 'result-bundle');
  // 出借端的拒绝原样交回：被别的好友占着是 conflict。
  h.lend.refuse = fail('conflict', '这台的 Agent 正借给别人用');
  await assert.rejects(b.open('acp-out', { target, participant: PARTICIPANT, connection: CONNECTION }), { code: 'conflict' });
  h.lend.refuse = null;
  await reader.cancel();
  await until(() => h.lending.streams() === 0, '流都放手');
});

test('cancel and disconnect pass both ways through the gateway: the reader cancelling, the caller leaving, the agent\'s stream breaking', async t => {
  const { h, b } = await setup(t);
  await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1, '目录到了 B');
  const [{ id: target }] = await targetsOf(b), params = { target, participant: PARTICIPANT, connection: CONNECTION };
  const first = (await b.open('acp-out', params)).body.getReader();
  const one = h.lend.opened.at(-1);
  await first.cancel();
  await until(() => one.canceled, '持有机上的流被取消');
  const leaving = new AbortController();
  await b.open('acp-out', params, { signal: leaving.signal });
  const two = h.lend.opened.at(-1);
  leaving.abort();
  await until(() => two.aborted, '持有机上的流被中止');
  const third = (await b.open('acp-out', params)).body.getReader();
  h.lend.opened.at(-1).fail(fail('interrupted', 'Agent 退出了', 'unknown'));
  await assert.rejects(third.read());
  await until(() => h.lending.streams() === 0, '流都放手');
});

test('a target that is not in this catalog — none at all, or another machine\'s — is not_found, and nothing is opened; a grant the caller brings is refused by the parameters', async t => {
  const { h, b, c } = await setup(t);
  await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await h.self['agents.grant']({ machine: C, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1 && (await targetsOf(c)).length === 1, '目录到了 B、C');
  const [{ id: mine }] = await targetsOf(b), [{ id: theirs }] = await targetsOf(c);
  for (const target of [NOWHERE, theirs]) {
    for (const [name, more, body] of [['acp-out', { participant: PARTICIPANT, connection: CONNECTION }], ['acp-in', { connection: CONNECTION }, 'x'],
      ['project-in', { participant: PARTICIPANT, turn: TURN }, 'x'], ['project-out', { participant: PARTICIPANT, turn: TURN }]]) {
      await assert.rejects(b.open(name, { target, ...more }, { body }), error => error.code === 'not_found' && error.effects === 'none', `${target} ${name}`);
    }
  }
  await assert.rejects(b.open('acp-out', { target: mine, participant: PARTICIPANT, connection: CONNECTION, grant: NOWHERE }), { code: 'invalid_input' });
  assert.deepEqual(b.opened, [], 'no friend stream was opened');
  assert.deepEqual(h.lend.opened, [], 'nothing reached the agent record');
});

test('only this machine\'s Coda may call it: a plugin, a client here or a device, another backend, a friend, a session\'s tool, or a query without the gateway as its parent are forbidden, and nothing is opened', async t => {
  const { h, b } = await setup(t);
  await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1, '目录到了 B');
  const [{ id: target }] = await targetsOf(b), OTHER = '0ther000-0000-4000-8000-000000000000';
  const friend = { friend: { author: H, machine: H, bindingAuthor: H, channel: 'node:nh', scope: SCOPE } };
  const queries = [
    { machine: TEST_OWNER, plugin: 'other' },
    { machine: TEST_OWNER, parent: { kind: 'coda/thread@1', id: 't1' } },
    { machine: TEST_OWNER },
    { machine: TEST_OWNER, parent: { kind: GATEWAY, id: 'another' } },
    { machine: OTHER, parent: b.LOCAL_QUERY.parent },
    { machine: TEST_OWNER, parent: b.LOCAL_QUERY.parent, local: true },
    { local: true }, { device: 'phone', role: 'client' }, friend,
  ];
  for (const caller of queries) await assert.rejects(b.catalog(caller), error => error.code === 'forbidden' && error.effects === 'none', JSON.stringify(caller));
  const streams = [
    { machine: TEST_OWNER, plugin: 'other' },
    { machine: TEST_OWNER, plugin: 'other', parent: { kind: 'coda/thread@1', id: 't1' } },
    { machine: TEST_OWNER, local: true },
    { device: 'phone', role: 'client' },
    { device: 'space:n2', role: 'backend', machine: OTHER },
    { machine: OTHER },
    friend,
  ];
  for (const caller of streams) {
    await assert.rejects(b.open('acp-out', { target, participant: PARTICIPANT, connection: CONNECTION }, { caller }), error => error.code === 'forbidden' && error.effects === 'none', JSON.stringify(caller));
    await assert.rejects(b.open('acp-in', { target, connection: CONNECTION }, { caller, body: 'x' }), { code: 'forbidden' });
  }
  assert.deepEqual([b.opened, h.lend.opened], [[], []], 'nothing was opened');
  // 本机 Coda 照常。
  assert.equal((await b.catalog()).targets.length, 1);
});

test('the lending rows say in use while a connection is open on the bridge for that grant and stop saying it as it closes; catalog pending and unfinished cleanup are said with their reasons', async t => {
  const { h, b } = await setup(t);
  const { grant } = await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1, '目录到了 B');
  const row = async () => (await h.self['agents.list']()).grants.find(one => one.grant === grant);
  assert.equal((await row()).inUse, undefined);
  assert.deepEqual(await h.self['agents.targets'](), [{ id: CLAUDE, title: 'Claude' }]);
  const [{ id: target }] = await targetsOf(b);
  const reader = (await b.open('acp-out', { target, participant: PARTICIPANT, connection: CONNECTION })).body.getReader();
  assert.deepEqual([(await row()).status, (await row()).inUse], ['available', true]);
  // 写一条消息不算多一条连接。
  await b.open('acp-in', { target, connection: CONNECTION }, { body: '{}\n' });
  await reader.cancel();
  await until(async () => (await row()).inUse === undefined, '连接关了不再是使用中');
  // 目录发不出去：列出来是待同步与原因。
  const publish = h.accord.call;
  h.accord.call = async () => { throw fail('service_unavailable', 'Accord 暂时不可用'); };
  await h.self['agents.grant']({ machine: C, agent: CLAUDE });
  const pending = (await h.self['agents.list']()).grants.find(one => one.machine === C);
  assert.deepEqual([pending.status, pending.catalogError], ['catalog_pending', 'Accord 暂时不可用']);
  h.accord.call = publish;
  // forget 没做成：撤了的这一行带着清理没完成与原因。
  h.lend.forgetError = fail('service_unavailable', '后端正在停止');
  await h.self['agents.revoke']({ grant });
  const revoked = await row();
  assert.deepEqual([revoked.status, revoked.cleanup], ['revoked', 'incomplete']);
  assert.match(revoked.cleanupError, /后端正在停止/);
});

test('a revision that could not be written is written on a later round, even with the catalog unchanged since', async t => {
  const { h, b } = await setup(t);
  const before = (await b.record()).status.catalogRevision, put = b.coda.put;
  b.coda.put = async () => { throw fail('service_unavailable', '写不进去'); };
  await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await until(() => b.gateway.catalog().targets.length === 1, '目录算出来了');
  await b.gateway.refresh();
  assert.equal((await b.record()).status.catalogRevision, before);
  assert.match(b.logs.at(-1), /网关记录没写进去：写不进去/);
  b.coda.put = put;
  await until(async () => (await b.record()).status.catalogRevision === b.gateway.catalog().revision, '下一轮写进去');
  assert.notEqual(b.gateway.catalog().revision, before);
});

test('a target whose spec does not fit the catalog schema is left out and said in the log with the friend, the grant and what is wrong; the others in the same catalog are listed as ever', async t => {
  const { net, b } = await setup(t);
  const GOOD = '77777777-7777-4777-8777-777777777777', BAD = '88888888-8888-4888-8888-888888888888', ODD = '99999999-9999-4999-8999-999999999999';
  const body = { v: 1, holder: H, grantee: B, bridge: 'x', agents: [{ grant: BAD, spec: { agent: 'claude-sdk', title: 'Claude' } }, { grant: GOOD, spec: claudeSpec() },
    { grant: ODD, spec: { ...claudeSpec(), models: [{ id: 'opus' }] } }] };
  net.records.push({ author: H, kind: KIND_AGENTS, id: agentsRecord(body).id, version: 1, body, audience: [B] });
  await b.gateway.refresh();
  // 经宿主按协议定义校验结果：合规的那个照常列出，整个目录不被拒。
  assert.deepEqual((await targetsOf(b)).map(one => one.id), [targetId(H, GOOD)]);
  const said = b.logs.filter(line => line.includes('不合目录的格式'));
  assert.equal(said.length, 2);
  assert.ok(said[0].includes(titleOf(ZYV)) && said[0].includes(H) && said[0].includes(BAD), said[0]);
  assert.ok(said[1].includes(ODD), said[1]);
  // 不合规的没有去向：拿它的目标开流是 not_found。
  await assert.rejects(b.open('acp-out', { target: targetId(H, BAD), participant: PARTICIPANT, connection: CONNECTION }), { code: 'not_found' });
});

test('reading Accord failing for a moment keeps the catalog, its routes and its revision, says so in the log, and the next round reads again; only no Accord record at all is an empty catalog', async t => {
  const { h, b } = await setup(t);
  await h.self['agents.grant']({ machine: B, agent: CLAUDE });
  await until(async () => (await targetsOf(b)).length === 1, '目录到了 B');
  const [{ id: target }] = await targetsOf(b), revision = (await b.record()).status.catalogRevision, get = b.accord.get;
  b.accord.get = async () => { throw fail('service_unavailable', 'Accord 正在重启'); };
  await b.gateway.refresh();
  assert.deepEqual([(await targetsOf(b)).map(one => one.id), (await b.record()).status.catalogRevision], [[target], revision]);
  assert.match(b.logs.at(-1), /目录没读出来：Accord 正在重启/);
  const reader = (await b.open('acp-out', { target, participant: PARTICIPANT, connection: CONNECTION })).body.getReader();
  h.lend.opened.at(-1).push('{"cwd":"/w"}\n');
  assert.equal(await read(reader), '{"cwd":"/w"}\n');
  assert.equal((await b.open('acp-in', { target, connection: CONNECTION }, { body: '{}\n' })).status, 204);
  assert.equal((await b.open('project-in', { target, participant: PARTICIPANT, turn: TURN }, { body: 'b' })).status, 204);
  const results = await b.open('project-out', { target, participant: PARTICIPANT, turn: TURN });
  h.lend.opened.at(-1).close();
  assert.equal(await results.text(), '');
  await reader.cancel();
  // 确认没有 Accord 记录：空目录，revision 换掉。
  b.accord.get = async () => { throw fail('not_found', '没有记录 coda/accord@1/local'); };
  await b.gateway.refresh();
  assert.deepEqual(await targetsOf(b), []);
  assert.notEqual((await b.record()).status.catalogRevision, revision);
  b.accord.get = get;
  await until(async () => (await targetsOf(b)).length === 1, '回来后再算出来');
});
