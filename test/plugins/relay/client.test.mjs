// relay 的「用的那台」：Agent `relay` 的入口（照清单的 command 起）经 Unix socket 连上模块，假的后端一侧按 Coda 的 acp.mjs 的顺序
// 发 initialize、session/new、设模型、session/prompt；空间目录里的记录由 createMockCoda 给出。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentCapabilitiesProblem } from '@coda-console/protocol/agent';
import { AgentProcess, clientCapabilities, schemas } from '../../helpers/agent.mjs';
import { createMockCoda, TEST_OWNER } from '../../helpers/mock-coda.mjs';
import { pluginDir } from '../plugin.mjs';
import { activate, deactivate } from '../../../plugins/relay/main.mjs';
import { HOST } from '../../../plugins/relay/lib/host.mjs';
import { AGENT, MACHINE, modelValue, parseModel } from '../../../plugins/relay/lib/catalog.mjs';
import { ADDRESS, RelayClient } from '../../../plugins/relay/lib/client.mjs';

const manifest = JSON.parse(readFileSync(join(pluginDir('relay'), 'package.json'), 'utf8'));
const [agentEntry] = manifest.contributes.agents;
const ENTRY = join(pluginDir('relay'), 'agent', 'entry.mjs');

// 别台：Studio、Air 在线且装了 relay；Mini 装了但离线；Rig 在线但没装 relay。
const STUDIO = 'aaaaaaaa-0000-4000-8000-000000000001', MINI = 'aaaaaaaa-0000-4000-8000-000000000002';
const RIG = 'aaaaaaaa-0000-4000-8000-000000000003', AIR = 'aaaaaaaa-0000-4000-8000-000000000004';
const SLASHED = 'models/team/group/ds-flash';
const machine = (owner, name, offline = false) => ({ kind: MACHINE, id: owner, owner, location: name, spec: { name }, status: { offline } });
const host = owner => ({ kind: HOST, id: `host-${owner}`, owner, spec: {} });
const agent = (owner, id, title, models, defaultModel = models[0]?.id ?? '') =>
  ({ kind: AGENT, id: `${owner}-${id}`, owner, spec: { agent: id, title, plugin: id, defaultModel, models, modes: [] } });
const plain = id => ({ id, efforts: [], options: [] });
const GPT = { id: 'gpt-5', name: 'GPT-5', efforts: [{ id: 'low' }, { id: 'high', name: 'High' }], options: [{ id: 'fast', name: 'Fast', type: 'boolean' }] };
const FLASH = { id: SLASHED, name: 'DS Flash', group: 'DeepSeek', efforts: [], options: [{ id: 'tier', type: 'select', choices: [{ id: 'a' }, { id: 'b', name: 'B' }] }] };
const RECORDS = [
  { kind: MACHINE, id: TEST_OWNER, owner: TEST_OWNER, location: 'Here', spec: { name: 'Here' }, status: { offline: false } },
  machine(STUDIO, 'Studio'), machine(MINI, 'Mini', true), machine(RIG, 'Rig'), machine(AIR, 'Air'),
  host(STUDIO), host(MINI), host(AIR),
  agent(TEST_OWNER, 'claude', 'Claude', [plain('opus')]),
  // 取值超过 200 个字符的那个模型不列。
  agent(STUDIO, 'codex', 'Codex', [GPT, FLASH, plain('x'.repeat(200))]),
  agent(STUDIO, 'relay', '别台的 Agent', [plain('m')]),
  agent(MINI, 'claude', 'Claude', [plain('opus')]),
  agent(RIG, 'claude', 'Claude', [plain('opus')]),
  // 还没探测过：有 defaultModel 的只列它，没有的不列。
  agent(AIR, 'kimi', 'Kimi', [], 'k2'),
  agent(AIR, 'grok', 'Grok', [], ''),
];
const own = { value: '', name: 'Agent 默认', _meta: { coda: { default: true } } };

const tracked = new Set();
async function setup(t, { records = RECORDS, state = mkdtempSync(join(tmpdir(), 'relay-client-')) } = {}) {
  const coda = createMockCoda({ plugin: { id: 'relay', state, protocols: manifest.contributes.protocols }, records });
  await activate(coda.coda);
  t.after(async () => {
    for (const p of tracked) { p.kill(); await p.exited; }
    tracked.clear();
    await deactivate(); coda.close(); rmSync(state, { recursive: true, force: true });
  });
  return { coda, state };
}
// 照 Coda 那样起入口：`sh -c` 清单的 command，插件进程的那组环境变量。
function start(state) {
  const p = new AgentProcess({ command: agentEntry.command, cwd: state,
    env: { ...process.env, CODA_NODE: process.execPath, CODA_PLUGIN_PATH: pluginDir('relay'), CODA_PLUGIN_STATE: state } });
  tracked.add(p);
  return p;
}
async function initialized(state) {
  const p = start(state), { result } = await p.request('initialize', { protocolVersion: 1, clientCapabilities: clientCapabilities() });
  return { p, init: result };
}
const choices = option => option.options.flatMap(group => group.options);
const byId = (result, id) => result.configOptions.find(option => option.id === id);
function valid(schema, value) {
  const parsed = schema.safeParse(value);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  return parsed.data;
}

test('the manifest declares the agent relay, started by the plugin\'s entry, with no approval modes', () => {
  assert.equal(agentEntry.id, 'relay');
  assert.equal(agentEntry.displayName, '别台的 Agent');
  assert.deepEqual(agentEntry.modes, { manual: null, auto: null, full: null });
  assert.deepEqual(manifest.uses['coda/agent@1'], ['read']);
  assert.deepEqual(manifest.uses['coda/machine@1'], ['read']);
  assert.ok(manifest.files.includes('agent'));
});

test('the entry passes bytes both ways unchanged, and exits non-zero with a reason once the module\'s end closes', async t => {
  const state = mkdtempSync(join(tmpdir(), 'relay-entry-')), dir = mkdtempSync(join(tmpdir(), 're-'));
  const socket = join(dir, 's'), server = createServer();
  await new Promise(resolve => server.listen(socket, resolve));
  writeFileSync(join(state, ADDRESS), socket);
  t.after(() => { server.close(); rmSync(state, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); });
  const child = spawn(process.execPath, [ENTRY], { env: { ...process.env, CODA_PLUGIN_STATE: state } });
  // Closed: exited, and its stderr read to the end.
  const closed = once(child, 'close'), stderr = [];
  child.stderr.on('data', chunk => stderr.push(chunk));
  const [connection] = await once(server, 'connection');

  // Not lines, not text: a half line, a NUL, bytes that are not UTF-8.
  const up = Buffer.from([0, 1, 0xff, 0xfe, 13, 10, ...Buffer.from('{"half":')]);
  const down = Buffer.from([0xc3, 0x28, 10, 0, ...Buffer.from('tail-no-newline')]);
  // However the bytes come in chunks: done once all of them are here.
  const collect = (stream, size) => new Promise(resolve => {
    const got = [];
    stream.on('data', function take(chunk) {
      got.push(chunk);
      if (Buffer.concat(got).length >= size) { stream.off('data', take); resolve(Buffer.concat(got)); }
    });
  });
  child.stdin.write(up);
  assert.deepEqual(await collect(connection, up.length), up);
  connection.write(down);
  assert.deepEqual(await collect(child.stdout, down.length), down);

  connection.destroy();
  const [code] = await closed;
  assert.notEqual(code, 0);
  assert.match(Buffer.concat(stderr).toString(), /relay：与 relay 模块的连接断了/);
});

test('without the module\'s address the entry exits non-zero, saying why', async t => {
  const state = mkdtempSync(join(tmpdir(), 'relay-entry-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const child = spawn(process.execPath, [ENTRY], { env: { ...process.env, CODA_PLUGIN_STATE: state } });
  const stderr = [];
  child.stderr.on('data', chunk => stderr.push(chunk));
  const [code] = await once(child, 'close');
  assert.equal(code, 1);
  assert.match(Buffer.concat(stderr).toString(), /relay：找不到 relay 模块的地址/);
});

test('the entry reaches the module from a state directory whose path is too long for a socket; it exits non-zero as the module stops', async t => {
  const base = mkdtempSync(join(tmpdir(), 'relay-long-')), state = join(base, 'a'.repeat(100), 'b'.repeat(100));
  mkdirSync(state, { recursive: true });
  assert.ok(Buffer.byteLength(join(state, 'agent.sock')) > 104);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  await setup(t, { state });
  const { p, init } = await initialized(state);
  assert.equal(init.protocolVersion, 1);
  const closed = once(p.child, 'close');
  await deactivate();
  const [code] = await closed;
  assert.notEqual(code, 0);
  assert.match(p.lastWords(), /relay：与 relay 模块的连接断了/);
});

test('a module stopping removes only its own socket: an entry started after it reaches the next one', async t => {
  const state = mkdtempSync(join(tmpdir(), 'relay-gen-')), coda = createMockCoda({ plugin: { id: 'relay', state } });
  const first = new RelayClient(coda.coda), second = new RelayClient(coda.coda);
  t.after(async () => { for (const p of tracked) { p.kill(); await p.exited; } tracked.clear(); await first.stop(); await second.stop(); coda.close(); rmSync(state, { recursive: true, force: true }); });
  await first.start();
  await second.start();
  assert.notEqual(first.socket, second.socket);
  await first.stop();
  const { init } = await initialized(state);
  assert.equal(init.protocolVersion, 1);
});

test('initialize answers a fixed, minimal set of capabilities: probes, session instructions, no images, no resuming', async t => {
  const { state } = await setup(t);
  const { init } = await initialized(state);
  valid(schemas.zInitializeResponse, init);
  assert.equal(agentCapabilitiesProblem(init.agentCapabilities._meta), null);
  assert.deepEqual(init.agentCapabilities, { loadSession: false, sessionCapabilities: { systemPrompt: {} }, _meta: { coda: { probe: {} } } });
});

test('session/new lists the agents of other machines that are online and have relay, grouped as "machine · agent"', async t => {
  const { state } = await setup(t);
  const { p } = await initialized(state);
  const { result } = await p.request('session/new', { cwd: state, mcpServers: [] });
  const parsed = valid(schemas.zNewSessionResponse, result);
  assert.equal(parsed.configOptions.length, result.configOptions.length);
  assert.match(result.sessionId, /^[a-z0-9_-]{1,64}$/);

  const model = byId(result, 'model');
  assert.equal(model.category, 'model');
  assert.deepEqual(model.options.map(group => group.name), ['Air · Kimi', 'Studio · Codex']);
  assert.deepEqual(model.options.map(group => group.options.map(one => one.value)),
    [[modelValue(AIR, 'kimi', 'k2')], [modelValue(STUDIO, 'codex', 'gpt-5'), modelValue(STUDIO, 'codex', SLASHED)]]);
  assert.deepEqual(model.options[1].options[1], { value: modelValue(STUDIO, 'codex', SLASHED), name: 'DS Flash', description: 'DeepSeek' });
  // The first of the list; Kimi's has no efforts or options known.
  assert.equal(model.currentValue, modelValue(AIR, 'kimi', 'k2'));
  assert.deepEqual(result.configOptions.map(option => option.id), ['model']);
  // Neither this machine's, nor Mini's (offline), Rig's (no relay), relay itself or Air's Grok (no models, no default).
  assert.deepEqual(new Set(choices(model).map(one => parseModel(one.value).machine)), new Set([AIR, STUDIO]));
  assert.ok(choices(model).every(one => one.value.length <= 200));
});

test('model values split back into machine, agent and the other side\'s model, a model ID with slashes too', () => {
  assert.deepEqual(parseModel(modelValue(STUDIO, 'codex', SLASHED)), { machine: STUDIO, agent: 'codex', model: SLASHED });
  assert.deepEqual(parseModel(modelValue(AIR, 'kimi', 'k2')), { machine: AIR, agent: 'kimi', model: 'k2' });
});

test('a probe: session/new marked as one answers the same; each model switched to answers its own efforts and options', async t => {
  const { state } = await setup(t);
  const { p } = await initialized(state);
  const { result } = await p.request('session/new', { cwd: state, mcpServers: [], _meta: { coda: { probe: true } } });
  const values = choices(byId(result, 'model')).map(one => one.value);
  const seen = {};
  for (const value of values) {
    const { result: set } = await p.request('session/set_config_option', { sessionId: result.sessionId, configId: 'model', value });
    valid(schemas.zSetSessionConfigOptionResponse, set);
    assert.equal(byId(set, 'model').currentValue, value);
    seen[parseModel(value).model] = set.configOptions.slice(1);
  }
  assert.deepEqual(seen, {
    k2: [],
    'gpt-5': [
      { id: 'effort', name: '推理强度', category: 'thought_level', type: 'select', currentValue: '',
        options: [own, { value: 'low', name: 'low' }, { value: 'high', name: 'High' }] },
      { id: 'option:fast', name: 'Fast', type: 'boolean', currentValue: false }],
    [SLASHED]: [{ id: 'option:tier', name: 'tier', type: 'select', currentValue: '', options: [own, { value: 'a', name: 'a' }, { value: 'b', name: 'B' }] }],
  });
  // Coda puts an effort back to the agent's own default (its placeholder) after a probe sets a model: taken.
  await p.request('session/set_config_option', { sessionId: result.sessionId, configId: 'model', value: modelValue(STUDIO, 'codex', 'gpt-5') });
  const back = await p.request('session/set_config_option', { sessionId: result.sessionId, configId: 'effort', value: '' });
  assert.equal(byId(back.result, 'effort').currentValue, '');
  // A probe takes no prompt.
  const prompt = await p.request('session/prompt', { sessionId: result.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  assert.equal(prompt.error.code, -32602);
  const malformed = await p.request('session/new', { cwd: state, mcpServers: [], _meta: { coda: { probe: false } } });
  assert.equal(malformed.error.code, -32602);
});

test('a session keeps the model, effort and options set; a new model starts from its own defaults', async t => {
  const { state } = await setup(t);
  const { p } = await initialized(state);
  const { result: { sessionId } } = await p.request('session/new', { cwd: state, mcpServers: [] });
  const set = async (configId, value) => (await p.request('session/set_config_option', { sessionId, configId, value }));
  const gpt = modelValue(STUDIO, 'codex', 'gpt-5'), flash = modelValue(STUDIO, 'codex', SLASHED);

  assert.equal(byId((await set('model', flash)).result, 'option:tier').currentValue, '');
  assert.equal(byId((await set('option:tier', 'b')).result, 'option:tier').currentValue, 'b');
  assert.equal((await set('option:tier', 'c')).error.code, -32602);
  // Not an option of this model.
  assert.equal((await set('option:fast', true)).error.code, -32602);

  let options = (await set('model', gpt)).result;
  assert.equal(byId(options, 'effort').currentValue, '');
  assert.equal(byId(options, 'option:fast').currentValue, false);
  assert.equal(byId((await set('effort', 'high')).result, 'effort').currentValue, 'high');
  options = (await set('option:fast', true)).result;
  assert.equal(byId(options, 'model').currentValue, gpt);
  assert.equal(byId(options, 'effort').currentValue, 'high');
  assert.equal(byId(options, 'option:fast').currentValue, true);
  assert.equal((await set('option:fast', 'yes')).error.code, -32602);
  assert.equal((await set('model', modelValue(MINI, 'claude', 'opus'))).error.code, -32602);
  assert.equal((await p.request('session/set_config_option', { sessionId: 'nope', configId: 'model', value: gpt })).error.code, -32002);
});

test('session/prompt fails plainly as not yet connected; session/cancel is taken without an answer', async t => {
  const { state } = await setup(t);
  const { p } = await initialized(state);
  const { result: { sessionId } } = await p.request('session/new', { cwd: state, mcpServers: [] });
  await p.request('session/set_config_option', { sessionId, configId: 'model', value: modelValue(STUDIO, 'codex', 'gpt-5') });
  p.notify('session/cancel', { sessionId });
  const { error, result } = await p.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  assert.equal(result, undefined);
  assert.match(error.message, /还没接通/);
  // Answers keep coming: nothing was answered to the cancel, in between.
  assert.equal((await p.request('session/new', { cwd: state, mcpServers: [] })).result.configOptions.length, 1);
});

test('with nothing to list, session/new fails with the reason, and the manifest\'s setup hint says what is needed', async t => {
  const records = RECORDS.filter(record => ![STUDIO, AIR].includes(record.owner));
  const { state } = await setup(t, { records });
  const { p } = await initialized(state);
  for (const meta of [{}, { _meta: { coda: { probe: true } } }]) {
    const { error } = await p.request('session/new', { cwd: state, mcpServers: [], ...meta });
    assert.equal(error.code, -32002);
    assert.match(error.message, /空间里没有能借用的 Agent/);
  }
  assert.match(agentEntry.setupHint, /在线、也装了 relay/);
});

// Codex's speed as its record has it, whose「标准」is the value `default`; and ordinary options that happen to be called
// `model` and `effort`, beside the model's own efforts.
const CODEX = { id: 'gpt-5', efforts: [{ id: 'low' }, { id: 'high' }], options: [
  { id: 'service-tier', name: '速度', type: 'select', choices: [{ id: 'default', name: '标准' }, { id: 'priority', name: '加速' }] },
  { id: 'model', name: '子模型', type: 'select', choices: [{ id: 'x' }] },
  { id: 'effort', name: '额外', type: 'boolean' }] };
const CLASHING = [machine(STUDIO, 'Studio'), host(STUDIO), agent(STUDIO, 'codex', 'Codex', [CODEX])];

test('the agent\'s own default never clashes with a real value, nor an ordinary option\'s ID with model or effort', async t => {
  const { state } = await setup(t, { records: CLASHING });
  const { p } = await initialized(state);
  const { result } = await p.request('session/new', { cwd: state, mcpServers: [] });
  const set = async (configId, value) => (await p.request('session/set_config_option', { sessionId: result.sessionId, configId, value })).result;
  valid(schemas.zNewSessionResponse, result);
  assert.deepEqual(result.configOptions.map(option => option.id), ['model', 'effort', 'option:service-tier', 'option:model', 'option:effort']);
  // 「标准」and「Agent 默认」both there, told apart by value; what Coda lists (all but the marked default) keeps「标准」.
  const speed = byId(result, 'option:service-tier');
  assert.deepEqual(speed.options, [own, { value: 'default', name: '标准' }, { value: 'priority', name: '加速' }]);
  assert.deepEqual(speed.options.filter(one => !one._meta?.coda?.default).map(one => one.name), ['标准', '加速']);
  assert.equal(speed.currentValue, '');

  assert.equal(byId(await set('option:service-tier', 'priority'), 'option:service-tier').currentValue, 'priority');
  // Back to「标准」is a choice of it, not the choice taken off.
  assert.equal(byId(await set('option:service-tier', 'default'), 'option:service-tier').currentValue, 'default');
  assert.equal(byId(await set('option:service-tier', ''), 'option:service-tier').currentValue, '');

  let options = await set('option:model', 'x');
  assert.equal(byId(options, 'option:model').currentValue, 'x');
  assert.equal(byId(options, 'model').currentValue, modelValue(STUDIO, 'codex', 'gpt-5'));
  options = await set('option:effort', true);
  assert.equal(byId(options, 'option:effort').currentValue, true);
  assert.equal(byId(options, 'effort').currentValue, '');
  options = await set('effort', 'high');
  assert.equal(byId(options, 'effort').currentValue, 'high');
  assert.equal(byId(options, 'option:effort').currentValue, true);
});

test('what a session keeps for the next step names the other side\'s own option IDs and values', async t => {
  const state = mkdtempSync(join(tmpdir(), 'relay-kept-')), coda = createMockCoda({ plugin: { id: 'relay', state }, records: CLASHING });
  t.after(() => { coda.close(); rmSync(state, { recursive: true, force: true }); });
  const client = new RelayClient(coda.coda), link = { init: null, sessions: new Map() };
  const { sessionId } = await client.open(link, { cwd: state, mcpServers: [] });
  const session = link.sessions.get(sessionId);
  for (const [configId, value] of [['option:service-tier', 'default'], ['option:model', 'x'], ['option:effort', false], ['effort', 'low']])
    client.set(session, { sessionId, configId, value });
  assert.deepEqual(session.chosen, { effort: 'low', options: { 'service-tier': 'default', model: 'x', effort: false } });
  client.set(session, { sessionId, configId: 'option:service-tier', value: '' });
  assert.deepEqual(session.chosen.options, { model: 'x', effort: false });
});

test('an ordinary option whose ID with the prefix is over Coda\'s 100 characters is not listed; the rest are', async t => {
  const fits = 'y'.repeat(100 - 'option:'.length), over = 'z'.repeat(101 - 'option:'.length);
  const model = { id: 'gpt-5', efforts: [], options: [{ id: 'fast', type: 'boolean' }, { id: over, type: 'boolean' }, { id: fits, type: 'boolean' }] };
  const { state } = await setup(t, { records: [machine(STUDIO, 'Studio'), host(STUDIO), agent(STUDIO, 'codex', 'Codex', [model])] });
  const { p } = await initialized(state);
  const { result } = await p.request('session/new', { cwd: state, mcpServers: [] });
  const set = async (configId, value) => p.request('session/set_config_option', { sessionId: result.sessionId, configId, value });
  assert.deepEqual(result.configOptions.map(option => option.id), ['model', 'option:fast', `option:${fits}`]);
  assert.equal(byId((await set(`option:${fits}`, true)).result, `option:${fits}`).currentValue, true);
  assert.equal(byId((await set('option:fast', true)).result, 'option:fast').currentValue, true);
  assert.equal((await set(`option:${over}`, true)).error.code, -32602);
});
