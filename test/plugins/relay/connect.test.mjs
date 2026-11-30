// relay 接通别台：假的后端一侧（按 Coda 的 acp.mjs 的顺序发 initialize、session/new、设模型、session/prompt）→ 入口与模块（RelayClient）
// →（用的那台的 createMockCoda 的 openStream 接到同进程里另一个 mock 上的 RelayHost）→ 假的真 Agent（fake-acp-agent.mjs，收到的都记进文件）。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Duplex } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentProcess, clientCapabilities, schemas } from '../../helpers/agent.mjs';
import { createMockCoda, TEST_OWNER } from '../../helpers/mock-coda.mjs';
import { pluginDir } from '../plugin.mjs';
import { HOST, RelayHost } from '../../../plugins/relay/lib/host.mjs';
import { AGENT, MACHINE, modelValue } from '../../../plugins/relay/lib/catalog.mjs';
import { HANDSHAKE_MS, LINKS, RelayClient } from '../../../plugins/relay/lib/client.mjs';
import { INSTRUCTIONS } from '../../../plugins/relay/lib/peer.mjs';

const manifest = JSON.parse(readFileSync(join(pluginDir('relay'), 'package.json'), 'utf8'));
const FAKE = fileURLToPath(new URL('./fake-acp-agent.mjs', import.meta.url));
const STUDIO = 'aaaaaaaa-0000-4000-8000-000000000001', AIR = 'aaaaaaaa-0000-4000-8000-000000000004';
const machine = (owner, name) => ({ kind: MACHINE, id: owner, owner, location: name, spec: { name }, status: { offline: false } });
const agent = (owner, id, title, models, defaultModel = models[0]?.id ?? '') =>
  ({ kind: AGENT, id: `${owner}-${id}`, owner, spec: { agent: id, title, plugin: id, defaultModel, models, modes: [] } });
// `turbo`: in the record, not an option of the agent's.
const GPT = { id: 'gpt-5', efforts: [{ id: 'low' }, { id: 'high' }], options: [{ id: 'fast', type: 'boolean' }, { id: 'tier', type: 'select', choices: [{ id: 'a' }] }, { id: 'turbo', type: 'boolean' },
  { id: 'speed', type: 'select', choices: [{ id: 'default' }, { id: 'priority' }] }] };
const MINI = { id: 'gpt-5-mini', efforts: [], options: [] }, CTOR = { id: 'constructor', efforts: [], options: [] };
// Air · Kimi comes first in the list: the default.
const records = agents => [
  { kind: MACHINE, id: TEST_OWNER, owner: TEST_OWNER, location: 'Here', spec: { name: 'Here' }, status: { offline: false } },
  machine(STUDIO, 'Studio'), machine(AIR, 'Air'),
  { kind: HOST, id: `host-${STUDIO}`, owner: STUDIO, spec: {} }, { kind: HOST, id: `host-${AIR}`, owner: AIR, spec: {} },
  agent(AIR, 'kimi', 'Kimi', [], 'k2'), agent(STUDIO, 'codex', 'Codex', [GPT, MINI, CTOR]),
  ...agents.map(id => agent(STUDIO, id, id, [GPT, CTOR])),
];
// Coda's instructions as a real backend gives them (client-instructions.mjs): its client section, with how to show images, audio
// and sketches from files and how to use the space, then the plugins', then the records'. None of it goes on.
const SYSTEM = { mode: 'append', content: [{ type: 'text', text: [
  '# Coda client', '', 'Your replies are shown in Coda, a graphical client on Mac and iPhone, not in a terminal.', '',
  '- Replies render as GitHub-flavored Markdown: headings, lists, tables, links, inline code and fenced code blocks with syntax highlighting.',
  '- To show an image file (a screenshot, a rendered chart), put `![short description](/absolute/path/to/image.png)` on its own line.',
  '- To let the user hear a sound or speech, first make an audio file, then put `![short description](/absolute/path/to/voice.m4a)` on its own line.',
  '- For something the user should interact with, write one self-contained HTML file and embed it with this line on its own:',
  'visualize{"path":"/absolute/path/to/sketch.html","title":"Short title"}',
  '- To start a session with an agent the user referred to, pass its address verbatim as `agent` of spawn. Run `coda resources explain <address>`.',
  '', '# Coda plugins', '', 'Use workflow_run.', '', '# Records for plugin tools', '', '| a | b |'].join('\n') }] };
const LOCAL = '/work/app';

// `flags`：Agent ID → 假 Agent 的参数（每个都还记日志；null 是目录里有、那台却没装的）。`offline`：打开这些记录的流时那台离线。
// `stale`：这些记录的 out 是旧版的 relay（先写一个空行，再等）；`mute`：这些记录的 out 一直不回答（`wire.muted` 在开流时兑现，中止了记 `wire.muteLeft`）。`hold(kind)`：用的那台列这类记录时挂住，返回 `{ reached, release }`；`release(error)` 之后列这类记录都以它失败。
// 握手的期限由测试按：`wire.expire()`。`restart()`：模块停掉（入口随之断开）再起一代，同一个状态目录。
async function setup(t, { flags = {}, offline = new Set(), stale = new Set(), mute = new Set() } = {}) {
  const state = mkdtempSync(join(tmpdir(), 'relay-use-')), there = mkdtempSync(join(tmpdir(), 'relay-there-')), log = join(there, 'agent.log');
  const argv = extra => [process.execPath, FAKE, '--log', log, ...extra];
  const hostCoda = createMockCoda({ plugin: { id: 'relay', state: there, protocols: manifest.contributes.protocols },
    agents: { kimi: argv([]), codex: argv([]), ...Object.fromEntries(Object.entries(flags).filter(([, extra]) => extra).map(([id, extra]) => [id, argv(extra)])) } });
  // Each agent the host starts, to wait on its end.
  const spawned = [], spawn = hostCoda.coda.spawnAgent;
  hostCoda.coda.spawnAgent = async (...args) => { const child = await spawn(...args); spawned.push(child); return child; };
  const host = new RelayHost(hostCoda.coda, { keepAliveMs: 60_000 });
  await host.start();
  const [own] = await hostCoda.coda.list(HOST, { scope: 'local' }), caller = { plugin: 'relay', machine: TEST_OWNER };
  // What went to the other machine, and how many ins were under way at most; `inFails` makes the next in fail; `delivered(text)`
  // settles once an in whose body has `text` was written.
  const wire = { opened: [], ins: [], flying: 0, most: 0, inFails: false, watchers: [] };
  wire.muted = new Promise(resolve => { wire.mutedNow = resolve; });
  wire.delivered = text => new Promise(resolve => wire.watchers.push({ text, resolve }));
  const openStream = async (record, name, { search = '', body, signal } = {}) => {
    if (offline.has(record.id)) throw Object.assign(new Error('那台机器离线'), { code: 'peer_offline', effects: 'none' });
    if (name === 'out') {
      wire.opened.push({ record: record.id, search });
      if (mute.has(record.id)) return new Promise((_, reject) => {
        signal.addEventListener('abort', () => { wire.muteLeft = true; reject(signal.reason); }, { once: true });
        wire.mutedNow();
      });
      if (stale.has(record.id)) return new Response(new ReadableStream({ start: c => c.enqueue(new TextEncoder().encode('\n')), cancel: () => { wire.staleLeft = true; } }));
      return hostCoda.stream({ kind: HOST, id: own.id }, 'out', new Request(`http://stream/${search}`, { signal }), { caller });
    }
    wire.flying++; wire.most = Math.max(wire.most, wire.flying);
    try {
      // A turn of the event loop on the way: two ins sent together would both be under way.
      await new Promise(resolve => setImmediate(resolve));
      if (wire.inFails) throw Object.assign(new Error('转发中断'), { code: 'interrupted', effects: 'unknown' });
      const answer = await hostCoda.stream({ kind: HOST, id: own.id }, 'in', new Request(`http://stream/${search}`, { method: 'POST', body, duplex: 'half', signal }), { caller });
      wire.ins.push(body);
      for (const watcher of wire.watchers.filter(one => body.includes(one.text))) watcher.resolve();
      return answer;
    } finally { wire.flying--; }
  };
  const userCoda = createMockCoda({ plugin: { id: 'relay', state, protocols: manifest.contributes.protocols }, records: records(Object.keys(flags)), openStream });
  const list = userCoda.coda.list, held = new Map();
  userCoda.coda.list = async (kind, filter) => {
    const gate = held.get(kind);
    if (gate) { gate.reached(); const error = await gate.open; if (error) throw error; }
    return list(kind, filter);
  };
  const hold = kind => {
    const gate = {}, reached = new Promise(resolve => { gate.reached = resolve; });
    gate.open = new Promise(resolve => { gate.release = resolve; });
    held.set(kind, gate);
    return { reached, release: gate.release };
  };
  const sockets = [];
  const generation = async () => {
    const next = new RelayClient(userCoda.coda, { deadline: expire => { wire.expire = expire; return () => { wire.expire = null; }; } });
    await next.start();
    next.server.on('connection', socket => sockets.push(socket));
    return next;
  };
  let client = await generation();
  const restart = async () => { await client.stop(); client = await generation(); };
  const agents = [];
  t.after(async () => {
    for (const p of agents) { p.kill(); await p.exited; }
    await client.stop(); await host.stop(); userCoda.close(); hostCoda.close();
    rmSync(state, { recursive: true, force: true }); rmSync(there, { recursive: true, force: true });
  });
  // The backend's side: the entry started as Coda starts it; `updates` and `requests` what came from the agent, in order.
  // `answer(request)` answers its requests (none by default); `saw(predicate)` settles once a message like that has come.
  // `load`: a session ID to take up as Coda does after its process went (initialize, then session/load); `loading` is its answer, not waited for.
  const backend = async ({ answer = () => {}, load } = {}) => {
    const messages = [], watchers = [];
    const p = new AgentProcess({ command: manifest.contributes.agents[0].command, cwd: state,
      env: { ...process.env, CODA_NODE: process.execPath, CODA_PLUGIN_PATH: pluginDir('relay'), CODA_PLUGIN_STATE: state },
      onMessage: message => {
        messages.push(message);
        if ('id' in message) answer(message, p);
        for (const watcher of watchers.filter(one => one.predicate(message))) watcher.resolve(message);
      } });
    agents.push(p);
    const init = { protocolVersion: 1, clientCapabilities: clientCapabilities() };
    await p.request('initialize', init);
    const loading = load && p.request('session/load', { cwd: LOCAL, mcpServers: [], systemPrompt: SYSTEM, sessionId: load });
    const sessionId = load ?? (await p.request('session/new', { cwd: LOCAL, mcpServers: [], systemPrompt: SYSTEM })).result.sessionId;
    const saw = predicate => new Promise(resolve => {
      const found = messages.find(predicate);
      if (found) resolve(found); else watchers.push({ predicate, resolve });
    });
    return { p, init, sessionId, messages, saw, loading, socket: sockets.at(-1),
      set: (configId, value) => p.request('session/set_config_option', { sessionId, configId, value }),
      prompt: (text, blocks = [{ type: 'text', text }]) => p.request('session/prompt', { sessionId, prompt: blocks }),
      cancel: () => p.notify('session/cancel', { sessionId }) };
  };
  const received = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { wire, backend, received, spawned, host, hold, client, restart, offline, peers: join(there, 'peer-sessions'),
    link: id => join(state, LINKS, `${id}.json`), there: dir => realpathSync(join(there, 'sessions', dir)) };
}
const updates = (messages, kind) => messages.filter(m => m.method === 'session/update' && m.params.update.sessionUpdate === kind);
const waitingSaid = m => m.method === 'session/update' && m.params.update.content?.text === 'waiting';

test('a session that never set anything connects to the default on its first prompt; the handshake goes in order, with the other side\'s directory, no MCP servers, only relay\'s instructions', async t => {
  const { wire, backend, received, there } = await setup(t);
  const { p, init, sessionId } = await backend();
  const { result } = await p.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  assert.deepEqual(result, { stopReason: 'end_turn' });
  assert.deepEqual(wire.opened, [{ record: `host-${AIR}`, search: `?session=${sessionId}&agent=kimi` }]);
  const got = received();
  assert.deepEqual(got.map(m => m.method), ['initialize', 'session/new', 'session/set_config_option', 'session/prompt']);
  assert.deepEqual(got[0].params, init);
  assert.deepEqual(got[1].params, { cwd: there(sessionId), mcpServers: [], systemPrompt: { mode: 'append', content: [{ type: 'text', text: INSTRUCTIONS }] } });
  assert.doesNotMatch(INSTRUCTIONS, /visualize\{|\/absolute\/path|spawn|coda resources/);
  const peer = got[2].params.sessionId;
  assert.match(peer, /^peer-/);
  assert.deepEqual(got[2].params, { sessionId: peer, configId: 'model', value: 'k2' });
  assert.deepEqual(got[3].params, { sessionId: peer, prompt: [{ type: 'text', text: 'hi' }] });
  // The module's own requests are not the backend's, and their answers never reached it.
  assert.ok(got.slice(0, 3).every(m => String(m.id).startsWith('relay-')));
});

test('a model, effort and options set before connecting are what the agent is set to, each as it declares them', async t => {
  const { wire, backend, received } = await setup(t);
  const { set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  await set('effort', 'high');
  await set('option:fast', 'on');
  // Choosing does not connect.
  assert.deepEqual(wire.opened, []);
  assert.equal((await prompt('hi')).result.stopReason, 'end_turn');
  assert.equal(wire.opened[0].record, `host-${STUDIO}`);
  assert.match(wire.opened[0].search, /&agent=codex$/);
  assert.deepEqual(received().filter(m => m.method === 'session/set_config_option').map(({ params: { configId, type, value } }) => ({ configId, type, value })),
    [{ configId: 'model', type: undefined, value: 'gpt-5' }, { configId: 'reasoning', type: undefined, value: 'high' }, { configId: 'fast', type: 'boolean', value: true }]);
});

test('an agent with only the legacy model list is set with session/set_model; one that takes no instructions gets them in its first non-command prompt', async t => {
  const { backend, received } = await setup(t, { flags: { old: ['--legacy-models', '--no-system-prompt'] } });
  const { set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'old', 'gpt-5'));
  await prompt('/compact');
  await prompt('hi');
  await prompt('again');
  const got = received();
  assert.equal(got.find(m => m.method === 'session/new').params.systemPrompt, undefined);
  assert.deepEqual(got.find(m => m.method === 'session/set_model').params.modelId, 'gpt-5');
  const prompts = got.filter(m => m.method === 'session/prompt').map(m => m.params.prompt);
  assert.deepEqual(prompts[0], [{ type: 'text', text: '/compact' }]);
  assert.equal(prompts[1].length, 2);
  assert.ok(prompts[1][0].text.startsWith('<coda-session-instructions>\n'));
  assert.ok(prompts[1][0].text.endsWith(`\n\n${INSTRUCTIONS}\n</coda-session-instructions>\n`));
  assert.deepEqual(prompts[2], [{ type: 'text', text: 'again' }]);
});

test('a turn: updates written in pieces reach the backend in order with its session ID; all it sends reaches the agent with the other\'s', async t => {
  const { backend, received } = await setup(t);
  const { sessionId, messages, prompt } = await backend();
  assert.equal((await prompt('chunks')).result.stopReason, 'end_turn');
  const chunks = updates(messages, 'agent_message_chunk');
  assert.deepEqual(chunks.map(m => m.params.update.content.text), ['part 0', 'part 1', 'part 2']);
  assert.ok(chunks.every(m => m.params.sessionId === sessionId));
  const sent = received().filter(m => m.params?.sessionId !== undefined);
  assert.ok(sent.length >= 2 && sent.every(m => m.params.sessionId.startsWith('peer-')), JSON.stringify(sent));
});

test('the paths of tool steps and diffs come back under the local directory; the text does not change', async t => {
  const { backend, there } = await setup(t);
  const { sessionId, messages, prompt } = await backend();
  await prompt('tools');
  const remote = there(sessionId);
  const [call] = updates(messages, 'tool_call'), [after] = updates(messages, 'tool_call_update');
  assert.deepEqual(call.params.update.locations, [{ path: `${LOCAL}/src/a.js`, line: 3 }, { path: '/etc/hosts' }]);
  assert.deepEqual(call.params.update.rawInput, { file_path: `${LOCAL}/src/a.js`, command: `cat ${remote}/src/a.js`, list: [LOCAL, `${remote}x`] });
  assert.deepEqual(call.params.update.content, [{ type: 'diff', path: `${LOCAL}/src/a.js`, oldText: 'a', newText: 'b' },
    { type: 'content', content: { type: 'text', text: `${remote}/src/a.js` } }]);
  assert.deepEqual(after.params.update.rawOutput, { written: `${LOCAL}/src/a.js` });
  assert.equal(updates(messages, 'agent_message_chunk').at(-1).params.update.content.text, `改好了 ${remote}/src/a.js`);
});

test('an approval goes to the backend with its ID and the local session, and its answer back to the agent', async t => {
  const { backend, received } = await setup(t);
  const { sessionId, messages, prompt } = await backend({ answer: (request, p) => p.respond(request.id, { outcome: { outcome: 'selected', optionId: 'allow' } }) });
  assert.equal((await prompt('permission')).result.stopReason, 'end_turn');
  const [asked] = messages.filter(m => m.method === 'session/request_permission');
  assert.equal(asked.id, 'perm-0');
  assert.equal(asked.params.sessionId, sessionId);
  assert.equal(asked.params.toolCall.locations[0].path, `${LOCAL}/a.txt`);
  assert.equal(updates(messages, 'agent_message_chunk').at(-1).params.update.content.text, 'outcome {"outcome":"selected","optionId":"allow"}');
  assert.deepEqual(received().find(m => m.id === 'perm-0').result, { outcome: { outcome: 'selected', optionId: 'allow' } });
});

test('what goes up goes one in at a time, the next only once the last is answered', async t => {
  const { wire, backend } = await setup(t);
  const { messages, prompt } = await backend({ answer: (request, p) => p.respond(request.id, { outcome: { outcome: 'cancelled' } }) });
  assert.equal((await prompt('permissions')).result.stopReason, 'end_turn');
  assert.equal(messages.filter(m => m.method === 'session/request_permission').length, 3);
  assert.equal(wire.ins.length, 7);
  assert.equal(wire.most, 1);
});

test('a stop in a turn goes to the agent; a stop while connecting gives the connection up, and nothing more is sent', async t => {
  const { wire, backend, received, spawned } = await setup(t, { flags: { slow: ['--hold', 'initialize'] } });
  const first = await backend();
  const turn = first.prompt('wait');
  await first.saw(waitingSaid);
  first.cancel();
  assert.deepEqual((await turn).result, { stopReason: 'cancelled' });
  assert.ok(received().some(m => m.method === 'session/cancel' && m.params.sessionId.startsWith('peer-')));

  const second = await backend();
  await second.set('model', modelValue(STUDIO, 'slow', 'gpt-5'));
  const sent = wire.ins.length, connecting = second.prompt('hi');
  await wire.delivered('"initialize"');
  second.cancel();
  assert.deepEqual((await connecting).result, { stopReason: 'cancelled' });
  await spawned.at(-1).exited;
  assert.deepEqual(wire.ins.slice(sent).map(body => JSON.parse(body).method), ['initialize']);
  // The session is still there, not connected: choosing is answered here.
  assert.equal((await second.set('effort', 'low')).result.configOptions.find(o => o.id === 'effort').currentValue, 'low');
});

test('connected, another model of the same agent goes to it; another machine or agent is refused; the echo is relay\'s grouped list and IDs', async t => {
  const { backend, received } = await setup(t);
  const { messages, set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  await prompt('hi');
  const switched = (await set('model', modelValue(STUDIO, 'codex', 'gpt-5-mini'))).result;
  valid(schemas.zSetSessionConfigOptionResponse, switched);
  const model = switched.configOptions[0];
  assert.equal(model.currentValue, modelValue(STUDIO, 'codex', 'gpt-5-mini'));
  assert.deepEqual(model.options.map(group => group.name), ['Air · Kimi', 'Studio · Codex']);
  assert.equal(received().at(-1).params.value, 'gpt-5-mini');
  const refused = await set('model', modelValue(AIR, 'kimi', 'k2'));
  assert.match(refused.error.message, /新开会话/);
  const effort = (await set('effort', 'low')).result.configOptions.find(o => o.id === 'effort');
  assert.equal(effort.currentValue, 'low');
  assert.deepEqual(received().at(-1).params, { sessionId: received().at(-1).params.sessionId, configId: 'reasoning', value: 'low' });

  await prompt('config');
  const [echoed] = updates(messages, 'config_option_update');
  const options = echoed.params.update.configOptions;
  assert.deepEqual(options.map(o => o.id), ['model', 'effort', 'option:fast', 'option:tier']);
  assert.equal(options[0].currentValue, modelValue(STUDIO, 'codex', 'gpt-5-mini'));
  assert.ok(options[0].options.every(group => Array.isArray(group.options)));
  assert.deepEqual(options[1].options.map(o => o.value), ['', 'low', 'medium', 'high']);
  // The agent's own default is relay's「Agent 默认」.
  assert.deepEqual([options[3].currentValue, options[3].options.map(o => o.value)], ['', ['', 'a']]);
  valid(schemas.zSessionNotification, echoed.params);
});

test('usage comes back as the agent said it, with the other side\'s model ID as asked where it named none', async t => {
  const { backend } = await setup(t);
  const { set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  assert.deepEqual((await prompt('usage')).result.usage, { inputTokens: 10, outputTokens: 5, asked: 'gpt-5' });
  assert.deepEqual((await prompt('asked')).result.usage, { inputTokens: 1, asked: 'own-id' });
  assert.equal((await prompt('hi')).result.usage, undefined);
});

test('out ending: the turn waiting gets an error, the entry exits non-zero', async t => {
  const { backend, spawned } = await setup(t);
  const { p, prompt } = await backend();
  const { error } = await prompt('exit');
  assert.match(error.message, /断了/);
  assert.notEqual((await p.exited).code, 0);
  await spawned[0].exited;
});

test('an in failing: the turn waiting gets an error, the agent is ended, the entry exits non-zero', async t => {
  const { wire, backend, spawned, host } = await setup(t);
  const { p, saw, prompt, cancel } = await backend();
  const turn = prompt('wait');
  await saw(waitingSaid);
  wire.inFails = true;
  cancel();
  assert.match((await turn).error.message, /写给对方的 Agent 失败/);
  assert.notEqual((await p.exited).code, 0);
  await spawned[0].exited;
  assert.equal(host.sessions.size, 0);
});

test('the entry going first ends the other side\'s agent', async t => {
  const { backend, spawned } = await setup(t);
  const { p, saw, prompt } = await backend();
  prompt('wait').catch(() => {});
  await saw(waitingSaid);
  p.kill();
  await spawned[0].exited;
});

test('a step of the handshake refused, or a choice the agent does not have, breaks the connection with the reason', async t => {
  const { backend, spawned } = await setup(t, { flags: { picky: ['--refuse', 'session/new'], plain: [] } });
  const first = await backend();
  await first.set('model', modelValue(STUDIO, 'picky', 'gpt-5'));
  assert.match((await first.prompt('hi')).error.message, /握手没成：对方的 Agent 拒绝了 session\/new/);
  assert.notEqual((await first.p.exited).code, 0);
  await spawned[0].exited;

  const second = await backend();
  await second.set('model', modelValue(STUDIO, 'plain', 'gpt-5'));
  await second.set('option:fast', 'on');
  await second.set('option:turbo', 'on');
  assert.match((await second.prompt('hi')).error.message, /握手没成：对方的 Agent 没有「turbo」这一项/);
  assert.notEqual((await second.p.exited).code, 0);
  await spawned[1].exited;
});

// Before (1): all the user had chosen was stored as soon as the agent's session/new was done, so every load set `turbo` again and failed.
// Before (2): the confirmed were stored only once the whole handshake was done, so after `turbo` failed fast=on and its original were not
// on disk: the agent restored fast on, it showed as「Agent 默认」, and clearing it answered success with the agent left as it was.
test('what the agent confirmed in the handshake is stored item by item with its original, one it refuses is not: a load is not stopped by it, and clearing what was confirmed puts the agent back', async t => {
  const { backend, received, spawned, link } = await setup(t, { flags: { plain: ['--restore'] } });
  const first = await backend();
  await first.set('model', modelValue(STUDIO, 'plain', 'gpt-5'));
  await first.set('option:fast', 'on');
  await first.set('option:turbo', 'on');
  assert.match((await first.prompt('hi')).error.message, /握手没成：对方的 Agent 没有「turbo」这一项/);
  assert.notEqual((await first.p.exited).code, 0);
  await spawned[0].exited;
  const stored = JSON.parse(readFileSync(link(first.sessionId), 'utf8'));
  assert.deepEqual([stored.model, stored.effort, stored.options, stored.natives],
    ['gpt-5', undefined, { fast: true }, [['gpt-5-mini', [['model', 'gpt-5-mini']]], ['gpt-5', [['fast', false]]]]]);

  const loaded = received().length, second = await backend({ load: first.sessionId });
  const { result } = await second.loading;
  const shown = list => list.find(o => o.id === 'option:fast').currentValue;
  assert.ok(!result.configOptions.some(o => o.id === 'option:turbo'));
  assert.equal(shown(result.configOptions), 'on');
  // Restored as confirmed: nothing set again, turbo least of all.
  assert.ok(!received().slice(loaded).some(m => m.method === 'session/set_config_option'));
  assert.equal(shown((await second.set('option:fast', '')).result.configOptions), '');
  assert.deepEqual(received().slice(loaded).filter(m => m.method === 'session/set_config_option').map(m => [m.params.configId, m.params.value]), [['fast', false]]);
  assert.equal((await second.prompt('again')).result.stopReason, 'end_turn');
});

// Before: a switch not chosen showed as off, so the backend, sending only what differs from what is shown, never sent off.
test('a switch is「Agent 默认」, on or off: off chosen on an agent whose switch is on sets it off; not chosen, nothing is set; on and then back to the default puts it back', async t => {
  const { backend, received } = await setup(t, { flags: { lit: ['--fast'] } });
  const fastSets = () => received().filter(m => m.params?.configId === 'fast').map(m => [m.params.type, m.params.value]);
  const shown = result => result.configOptions.find(o => o.id === 'option:fast');
  const off = await backend();
  const listed = shown((await off.set('model', modelValue(STUDIO, 'lit', 'gpt-5'))).result);
  assert.deepEqual([listed.type, listed.currentValue, listed.options.map(o => o.value)], ['select', '', ['', 'on', 'off']]);
  await off.set('option:fast', 'off');
  await off.prompt('hi');
  assert.deepEqual(fastSets(), [['boolean', false]]);

  const untouched = await backend();
  await untouched.set('model', modelValue(STUDIO, 'lit', 'gpt-5'));
  await untouched.prompt('config');
  assert.deepEqual(fastSets(), [['boolean', false]]);
  // The agent's switch is on, and shown as the agent's own, not as a choice.
  assert.equal(shown(updates(untouched.messages, 'config_option_update')[0].params.update).currentValue, '');

  const back = await backend();
  await back.set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  await back.prompt('hi');
  assert.equal(shown((await back.set('option:fast', 'on')).result).currentValue, 'on');
  assert.equal(shown((await back.set('option:fast', '')).result).currentValue, '');
  assert.deepEqual(fastSets(), [['boolean', false], ['boolean', true], ['boolean', false]]);
});

test('the machine offline, or the agent not there: the prompt fails with the reason, and the session goes on', async t => {
  const { backend } = await setup(t, { offline: new Set([`host-${AIR}`]), flags: { ghost: null } });
  const { set, prompt } = await backend();
  assert.match((await prompt('hi')).error.message, /连不上「Air · Kimi」：那台机器离线/);
  await set('model', modelValue(STUDIO, 'ghost', 'gpt-5'));
  assert.match((await prompt('hi')).error.message, /连不上「Studio · ghost」：没有 Agent ghost/);
  await set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  assert.equal((await prompt('hi')).result.stopReason, 'end_turn');
});

test('a stop that comes in the same batch as the first prompt, still queued, ends that turn as stopped: out never opened, nothing sent', async t => {
  const { wire, client } = await setup(t);
  // The module's side of an entry's connection, driven straight: what is pushed comes as one data callback.
  const said = [], waiters = [];
  const connection = new Duplex({ read() {}, write(chunk, encoding, done) {
    for (const line of chunk.toString().split('\n').filter(Boolean)) { said.push(JSON.parse(line)); waiters.splice(0).forEach(wake => wake()); }
    done();
  } });
  t.after(() => connection.destroy());
  client.serve(connection);
  const push = (...messages) => connection.push(messages.map(m => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''));
  const answer = async id => { while (!said.some(m => m.id === id)) await new Promise(wake => waiters.push(wake)); return said.find(m => m.id === id); };
  push({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }, { id: 2, method: 'session/new', params: { cwd: LOCAL, mcpServers: [] } });
  const { sessionId } = (await answer(2)).result;
  push({ id: 3, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'hi' }] } }, { method: 'session/cancel', params: { sessionId } });
  assert.deepEqual((await answer(3)).result, { stopReason: 'cancelled' });
  assert.deepEqual([wire.opened, wire.ins], [[], []]);
});

// Without the stop taking effect at once, the turn would wait for the query, released only after it: the limit makes that a failure.
test('a stop while the directory is being read ends the turn at once, before the answer is back; once it is, nothing is opened', { timeout: 10_000 }, async t => {
  const { wire, backend, hold } = await setup(t);
  const { prompt, cancel } = await backend();
  const listing = hold(HOST), turn = prompt('hi');
  await listing.reached;
  cancel();
  assert.deepEqual((await turn).result, { stopReason: 'cancelled' });
  listing.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(wire.opened, []);
});

test('an out that never answers: once the deadline, counted from opening it, is up, the turn fails with the reason and out is let go', async t => {
  const { wire, backend } = await setup(t, { mute: new Set([`host-${AIR}`]) });
  const { prompt } = await backend();
  const turn = prompt('hi');
  await wire.muted;
  wire.expire();
  assert.match((await turn).error.message, new RegExp(`连不上「Air · Kimi」：连接与握手 ${HANDSHAKE_MS / 1000} 秒还没做完`));
  assert.equal(wire.muteLeft, true);
});

test('setting an option never chosen nor written on this model to「Agent 默认」, as it already shows, does nothing and succeeds', async t => {
  const { backend, received } = await setup(t);
  const { set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  await prompt('hi');
  const { result } = await set('option:speed', '');
  assert.equal(result.configOptions.find(o => o.id === 'option:speed').currentValue, '');
  assert.ok(!received().some(m => m.params?.configId === 'speed'));
});

test('what an option was before it was set is kept per session, a model called constructor too', async t => {
  const { backend, received } = await setup(t, { flags: { quick: ['--speed', 'priority'] } });
  const first = await backend(), second = await backend();
  await first.set('model', modelValue(STUDIO, 'codex', 'constructor'));
  await second.set('model', modelValue(STUDIO, 'quick', 'constructor'));
  await first.prompt('hi');
  await second.prompt('hi');
  await first.set('option:speed', 'priority');
  await second.set('option:speed', 'default');
  for (const one of [first, second]) assert.equal((await one.set('option:speed', '')).result.configOptions.find(o => o.id === 'option:speed').currentValue, '');
  const speeds = {};
  for (const { params } of received().filter(m => m.params?.configId === 'speed')) (speeds[params.sessionId] ??= []).push(params.value);
  assert.deepEqual(Object.values(speeds), [['priority', 'default'], ['default', 'priority']]);
});

test('the entry going while the directory is being read: once the answer is back, nothing is opened', async t => {
  const { wire, backend, hold } = await setup(t);
  const { p, socket, prompt } = await backend();
  const listing = hold(HOST);
  prompt('hi').catch(() => {});
  await listing.reached;
  const closed = once(socket, 'close');
  p.kill();
  await closed;
  listing.release();
  // What the answer starts runs in this turn of the event loop.
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(wire.opened, []);
});

test('an out whose first line is not relay\'s greeting (an older relay there) breaks the connection, saying the versions differ', async t => {
  const { wire, backend } = await setup(t, { stale: new Set([`host-${AIR}`]) });
  const { p, prompt } = await backend();
  assert.match((await prompt('hi')).error.message, /两台的 relay 版本对不上/);
  assert.notEqual((await p.exited).code, 0);
  assert.equal(wire.staleLeft, true);
});

test('an agent that is up but never finishes the handshake: once the deadline is up, the connection is broken', async t => {
  const { wire, backend, spawned } = await setup(t, { flags: { slow: ['--hold', 'initialize'] } });
  const { p, set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'slow', 'gpt-5'));
  const turn = prompt('hi');
  await wire.delivered('"initialize"');
  wire.expire();
  assert.match((await turn).error.message, new RegExp(`连接与握手 ${HANDSHAKE_MS / 1000} 秒还没做完`));
  assert.notEqual((await p.exited).code, 0);
  await spawned[0].exited;
});

test('an option cleared goes back on the agent to what it was on that model before it was first set, and only then is cleared here', async t => {
  const { backend, received } = await setup(t);
  const { set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'codex', 'gpt-5-mini'));
  await prompt('hi');
  // Speed is there only with gpt-5: unknown when the session opened.
  const speed = result => result.configOptions.find(o => o.id === 'option:speed');
  assert.equal(speed((await set('model', modelValue(STUDIO, 'codex', 'gpt-5'))).result).currentValue, '');
  assert.equal(speed((await set('option:speed', 'priority')).result).currentValue, 'priority');
  assert.equal(speed((await set('option:speed', '')).result).currentValue, '');
  assert.deepEqual(received().filter(m => m.method === 'session/set_config_option' && m.params.configId === 'speed').map(m => m.params.value), ['priority', 'default']);
});

// Recovery. `chatted`: a turn with the default agent, then the entry gone and the other side's agent ended; the session as the backend keeps it.
async function chatted({ backend, spawned, received }, text = 'hi') {
  const first = await backend();
  assert.equal((await first.prompt(text)).result.stopReason, 'end_turn');
  const peer = received().find(m => m.method === 'session/prompt').params.sessionId;
  first.p.kill();
  await spawned.at(-1).exited;
  return { ...first, peer };
}
const newSessions = received => received().filter(m => m.method === 'session/new').length;

test('the entry gone after a turn, a new one loads the session: the agent loads its own in the same directory, the replay comes back converted, the stored choices are set again, and the next turn goes through', async t => {
  const { backend, received, spawned, there, link } = await setup(t);
  const first = await backend();
  await first.set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  await first.set('effort', 'high');
  await first.set('option:fast', 'on');
  await first.prompt('hi');
  const peer = received().find(m => m.method === 'session/prompt').params.sessionId;
  // Changed once connected: what is stored follows.
  await first.set('effort', 'low');
  assert.deepEqual(JSON.parse(readFileSync(link(first.sessionId), 'utf8')),
    { version: 1, machine: STUDIO, agent: 'codex', session: peer, cwd: there(first.sessionId), model: 'gpt-5', effort: 'low', options: { fast: true },
      // What each was on the agent before it was first set, per model (the model itself before it was switched), and the instructions not pending.
      natives: [['gpt-5-mini', [['model', 'gpt-5-mini']]], ['gpt-5', [['reasoning', 'medium'], ['fast', false]]]], pending: false });
  first.p.kill();
  await spawned[0].exited;

  const before = received().length, second = await backend({ load: first.sessionId });
  const { result } = await second.loading;
  valid(schemas.zLoadSessionResponse, result);
  const got = received().slice(before);
  assert.deepEqual(got.map(m => m.method), ['initialize', 'session/load', 'session/set_config_option', 'session/set_config_option', 'session/set_config_option']);
  assert.deepEqual(got[1].params, { sessionId: peer, cwd: there(first.sessionId), mcpServers: [], systemPrompt: { mode: 'append', content: [{ type: 'text', text: INSTRUCTIONS }] } });
  // The agent came back with its own defaults: set again to what is stored.
  assert.deepEqual(got.slice(2).map(m => [m.params.sessionId, m.params.configId, m.params.value]), [[peer, 'model', 'gpt-5'], [peer, 'reasoning', 'low'], [peer, 'fast', true]]);
  const [said] = updates(second.messages, 'user_message_chunk'), [step] = updates(second.messages, 'tool_call');
  assert.deepEqual([said.params.sessionId, said.params.update.content.text], [first.sessionId, 'hi']);
  assert.deepEqual([step.params.sessionId, step.params.update.locations], [first.sessionId, [{ path: `${LOCAL}/a.txt` }]]);
  const options = Object.fromEntries(result.configOptions.map(o => [o.id, o.currentValue]));
  assert.deepEqual([options.model, options.effort, options['option:fast']], [modelValue(STUDIO, 'codex', 'gpt-5'), 'low', 'on']);

  assert.deepEqual((await second.prompt('usage')).result.usage, { inputTokens: 10, outputTokens: 5, asked: 'gpt-5' });
  assert.equal(received().at(-1).params.sessionId, peer);
  assert.equal(newSessions(received), 1);
});

test('out ending mid-way: the entry exits; a new one loads the session and goes on', async t => {
  const { backend, received, spawned } = await setup(t);
  const first = await backend();
  await first.prompt('hi');
  assert.match((await first.prompt('exit')).error.message, /断了/);
  assert.notEqual((await first.p.exited).code, 0);
  await spawned[0].exited;
  const second = await backend({ load: first.sessionId });
  assert.ok((await second.loading).result);
  assert.deepEqual(updates(second.messages, 'user_message_chunk').map(m => m.params.update.content.text), ['hi', 'exit']);
  assert.equal((await second.prompt('again')).result.stopReason, 'end_turn');
  assert.equal(newSessions(received), 1);
});

test('a new generation of the module takes the session up from what is stored', async t => {
  const { backend, received, spawned, restart } = await setup(t);
  const first = await backend();
  await first.prompt('hi');
  const peer = received().find(m => m.method === 'session/prompt').params.sessionId;
  await restart();
  assert.notEqual((await first.p.exited).code, 0);
  await spawned[0].exited;
  const second = await backend({ load: first.sessionId });
  assert.ok((await second.loading).result);
  assert.equal(received().find(m => m.method === 'session/load').params.sessionId, peer);
  assert.equal((await second.prompt('again')).result.stopReason, 'end_turn');
  assert.equal(received().at(-1).params.sessionId, peer);
});

// Before: answered here as a session just opened, so a probe's ID, or any ID, came back as a session that takes prompts.
test('a load with nothing stored (a probe, an ID never seen, a session that never had a turn) is not found: nothing stands in for it, nothing is opened', async t => {
  const { wire, backend, spawned } = await setup(t);
  const first = await backend();
  const probe = (await first.p.request('session/new', { cwd: LOCAL, mcpServers: [], _meta: { coda: { probe: true } } })).result.sessionId;
  first.p.kill();
  await first.p.exited;
  for (const id of [first.sessionId, probe, '0d2f6c1e-0000-4000-8000-00000000abcd']) {
    const again = await backend({ load: id });
    const { error } = await again.loading;
    assert.equal(error.code, -32002);
    assert.match(error.message, /恢复不了这个会话：没有会话/);
    // Not taken up: the entry lives on, and the session is not there.
    assert.equal((await again.p.request('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'hi' }] })).error.code, -32002);
    again.p.kill();
  }
  assert.deepEqual(wire.opened, []);
  assert.equal(spawned.length, 0);
});

// Before: the stored file and the directory were read together, both waited on: with the query held the answer was held too,
// and with it failing the answer was -32603, so the backend could not tell to open the session again.
test('a load with nothing stored is not found at once, the directory query neither waited on nor able to change the answer', { timeout: 10_000 }, async t => {
  const { backend, hold } = await setup(t);
  const held = hold(MACHINE);
  const waiting = await backend({ load: '0d2f6c1e-0000-4000-8000-00000000abc1' });
  assert.equal((await waiting.loading).error.code, -32002);
  held.release(new Error('目录读不了'));
  const failing = await backend({ load: '0d2f6c1e-0000-4000-8000-00000000abc2' });
  assert.equal((await failing.loading).error.code, -32002);
});

test('a stored file that cannot be read, is broken, or is of an unknown version or field: the load fails with the reason, the file is left as it is, the module goes on', async t => {
  const one = await setup(t);
  const { wire, backend, received, link } = one;
  const first = await chatted(one);
  const stored = JSON.parse(readFileSync(link(first.sessionId), 'utf8'));
  const cases = [['{"version":1,', /认不出/], [JSON.stringify({ ...stored, version: 2 }), /认不出/], [JSON.stringify({ ...stored, agent: '../codex' }), /认不出/],
    [JSON.stringify({ ...stored, natives: { 'gpt-5': {} } }), /认不出/], [null, /读不了/]];
  for (const [text, reason] of cases) {
    rmSync(link(first.sessionId), { recursive: true });
    // `null`: a directory where the file is, which reading fails on.
    if (text === null) mkdirSync(link(first.sessionId)); else writeFileSync(link(first.sessionId), text);
    const opened = wire.opened.length, again = await backend({ load: first.sessionId });
    const { error } = await again.loading;
    assert.match(error.message, new RegExp(`恢复不了这个会话：对应关系的文件${reason.source}`));
    assert.equal(wire.opened.length, opened);
    // Nothing stood in for it: the entry lives on, the session is not there, the file is untouched.
    assert.equal((await again.set('effort', 'low')).error.code, -32002);
    if (text !== null) assert.equal(readFileSync(link(first.sessionId), 'utf8'), text);
    // Another session on the same entry goes on.
    const other = (await again.p.request('session/new', { cwd: LOCAL, mcpServers: [] })).result.sessionId;
    assert.equal((await again.p.request('session/prompt', { sessionId: other, prompt: [{ type: 'text', text: 'hi' }] })).result.stopReason, 'end_turn');
    again.p.kill();
  }
  assert.ok(!received().some(m => m.method === 'session/load'));
});

test('the machine offline: the load fails with the reason, no new session; the entry lives on and a later load takes it up', async t => {
  const one = await setup(t), { backend, received, offline } = one;
  const first = await chatted(one);
  offline.add(`host-${AIR}`);
  const second = await backend({ load: first.sessionId });
  assert.match((await second.loading).error.message, /恢复不了这个会话：连不上「Air · Kimi」：那台机器离线/);
  offline.delete(`host-${AIR}`);
  const { result } = await second.p.request('session/load', { cwd: LOCAL, mcpServers: [], sessionId: first.sessionId });
  assert.ok(result);
  assert.equal(received().find(m => m.method === 'session/load').params.sessionId, first.peer);
  assert.equal((await second.prompt('again')).result.stopReason, 'end_turn');
  assert.equal(newSessions(received), 1);
});

test('the agent there not finding the session: the load fails with its reason, no new session; the entry lives on', async t => {
  const one = await setup(t), { backend, received, spawned, peers } = one;
  const first = await chatted(one);
  rmSync(peers, { recursive: true });
  const second = await backend({ load: first.sessionId });
  const { error } = await second.loading;
  assert.match(error.message, /恢复不了这个会话：和「Air · Kimi」握手没成：对方的 Agent 拒绝了 session\/load：找不到会话/);
  assert.equal(error.code, -32002);
  await spawned[1].exited;
  assert.equal((await second.set('effort', 'low')).error.code, -32002);
  assert.equal(newSessions(received), 1);
});

test('the directory there not the one stored: the load fails with the reason before anything is sent; the entry lives on', async t => {
  const one = await setup(t), { wire, backend, received, spawned, link } = one;
  const first = await chatted(one);
  const stored = JSON.parse(readFileSync(link(first.sessionId), 'utf8'));
  writeFileSync(link(first.sessionId), JSON.stringify({ ...stored, cwd: '/elsewhere' }));
  const sent = wire.ins.length, second = await backend({ load: first.sessionId });
  assert.match((await second.loading).error.message, /会话目录对不上：存的是 \/elsewhere，现在是 /);
  await spawned[1].exited;
  assert.equal(wire.ins.length, sent);
  assert.equal((await second.set('effort', 'low')).error.code, -32002);
  assert.equal(newSessions(received), 1);
});

test('a stop, the deadline, or the entry going while a load is under way: the attempt is given up, the agent there ended, nothing more sent', async t => {
  const one = await setup(t, { flags: { slow: ['--hold', 'session/load'] } }), { wire, backend, spawned } = one;
  const first = await backend();
  await first.set('model', modelValue(STUDIO, 'slow', 'gpt-5'));
  await first.prompt('hi');
  first.p.kill();
  await spawned[0].exited;
  const load = async () => {
    const delivered = wire.delivered('"session/load"'), entry = await backend({ load: first.sessionId });
    await delivered;
    return { entry, sent: wire.ins.length };
  };

  const stopped = await load();
  stopped.entry.cancel();
  assert.match((await stopped.entry.loading).error.message, /恢复不了这个会话：停止了/);
  await spawned[1].exited;
  assert.equal(wire.ins.length, stopped.sent);
  assert.equal((await stopped.entry.set('effort', 'low')).error.code, -32002);

  const late = await load();
  wire.expire();
  assert.match((await late.entry.loading).error.message, new RegExp(`连接与握手 ${HANDSHAKE_MS / 1000} 秒还没做完`));
  await spawned[2].exited;
  assert.equal((await late.entry.set('effort', 'low')).error.code, -32002);

  const gone = await load();
  gone.entry.loading.catch(() => {});
  gone.entry.p.kill();
  await spawned[3].exited;
  assert.equal(wire.ins.length, gone.sent);
});

// Without the stop taking effect from the request's arrival, the load would wait for the query, released only after it: the limit makes that a failure.
test('a stop while a load reads the directory ends it at once, before the answer is back; once it is, nothing is opened nor taken up', { timeout: 10_000 }, async t => {
  const one = await setup(t), { wire, backend, hold } = one;
  const first = await chatted(one);
  const opened = wire.opened.length, listing = hold(MACHINE), second = await backend({ load: first.sessionId });
  await listing.reached;
  second.cancel();
  assert.match((await second.loading).error.message, /恢复不了这个会话：停止了/);
  listing.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(wire.opened.length, opened);
  assert.equal((await second.set('effort', 'low')).error.code, -32002);
});

// Both chosen before connecting: what they were is noted only as the handshake sets them, and stored with it.
test('what an option was before it was first set goes with the session: cleared after a load, the agent goes back to it, not to what it was restored to', async t => {
  const one = await setup(t, { flags: { keeper: ['--restore'] } }), { backend, received, spawned } = one;
  const first = await backend();
  await first.set('model', modelValue(STUDIO, 'keeper', 'gpt-5'));
  await first.set('effort', 'high');
  await first.set('option:speed', 'priority');
  await first.prompt('hi');
  first.p.kill();
  await spawned[0].exited;
  const before = received().length, second = await backend({ load: first.sessionId });
  const options = (await second.loading).result.configOptions, shown = (list, id) => list.find(o => o.id === id).currentValue;
  // Restored as it was: nothing to set again.
  assert.deepEqual([shown(options, 'effort'), shown(options, 'option:speed')], ['high', 'priority']);
  assert.ok(!received().slice(before).some(m => m.method === 'session/set_config_option'));
  assert.equal(shown((await second.set('option:speed', '')).result.configOptions, 'option:speed'), '');
  assert.equal(shown((await second.set('effort', '')).result.configOptions, 'effort'), '');
  assert.deepEqual(received().filter(m => ['speed', 'reasoning'].includes(m.params?.configId)).map(m => [m.params.configId, m.params.value]),
    [['reasoning', 'high'], ['speed', 'priority'], ['speed', 'default'], ['reasoning', 'medium']]);
});

test('a stored record from before the originals were kept: the choice stays, and clearing it says it cannot', async t => {
  const one = await setup(t, { flags: { keeper: ['--restore'] } }), { backend, received, spawned, link } = one;
  const first = await backend();
  await first.set('model', modelValue(STUDIO, 'keeper', 'gpt-5'));
  await first.prompt('hi');
  await first.set('option:speed', 'priority');
  first.p.kill();
  await spawned[0].exited;
  const { natives, pending, ...older } = JSON.parse(readFileSync(link(first.sessionId), 'utf8'));
  writeFileSync(link(first.sessionId), JSON.stringify(older));
  const second = await backend({ load: first.sessionId });
  await second.loading;
  assert.match((await second.set('option:speed', '')).error.message, /不知道对方「Speed」原来的值，设不回 Agent 默认/);
  assert.deepEqual(received().filter(m => m.params?.configId === 'speed').map(m => m.params.value), ['priority']);
  assert.equal(JSON.parse(readFileSync(link(first.sessionId), 'utf8')).options.speed, 'priority');
});

test('set on the agent but not stored: the connection is given up with the reason, so it is not used with a choice already said to have failed', async t => {
  const { backend, spawned, link } = await setup(t);
  const { p, sessionId, set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  await prompt('hi');
  // A directory with something in it where the file is: the rename onto it fails.
  rmSync(link(sessionId));
  mkdirSync(join(link(sessionId), 'x'), { recursive: true });
  assert.match((await set('effort', 'low')).error.message, /和别台 Agent 的连接断了：存不下对应关系/);
  assert.notEqual((await p.exited).code, 0);
  await spawned[0].exited;
});

test('instructions not yet sent go with the session: a command first, then a load, and the first plain prompt still carries them', async t => {
  const { backend, received, spawned } = await setup(t, { flags: { old: ['--no-system-prompt'] } });
  const first = await backend();
  await first.set('model', modelValue(STUDIO, 'old', 'gpt-5'));
  await first.prompt('/compact');
  first.p.kill();
  await spawned[0].exited;
  const second = await backend({ load: first.sessionId });
  await second.loading;
  await second.prompt('hi');
  await second.prompt('again');
  const prompts = received().filter(m => m.method === 'session/prompt').map(m => m.params.prompt);
  assert.equal(prompts.length, 3);
  assert.ok(prompts[1][0].text.startsWith('<coda-session-instructions>\n'));
  assert.deepEqual(prompts[1][1], { type: 'text', text: 'hi' });
  assert.deepEqual(prompts[2], [{ type: 'text', text: 'again' }]);
});

test('the instructions count as sent only once the agent has the prompt: an in that fails leaves them pending, and after a load the first plain prompt carries them', async t => {
  const { wire, backend, received, spawned } = await setup(t, { flags: { old: ['--no-system-prompt'] } });
  const first = await backend();
  await first.set('model', modelValue(STUDIO, 'old', 'gpt-5'));
  await first.prompt('/compact');
  wire.inFails = true;
  assert.match((await first.prompt('hi')).error.message, /写给对方的 Agent 失败/);
  assert.notEqual((await first.p.exited).code, 0);
  await spawned[0].exited;
  wire.inFails = false;
  const second = await backend({ load: first.sessionId });
  await second.loading;
  await second.prompt('again');
  // 'hi' never reached the agent.
  const prompts = received().filter(m => m.method === 'session/prompt').map(m => m.params.prompt);
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1][0].text.startsWith('<coda-session-instructions>\n'));
  assert.deepEqual(prompts[1][1], { type: 'text', text: 'again' });
});

// A stop while the handshake waits on its last write of the record (the second save). `connecting` holds each connection attempt,
// to wait for the one stopped to be over before the next prompt; `release()` lets the held write go on.
function stopAtLastSave(client) {
  const save = client.save.bind(client), connect = client.connect.bind(client), gate = {}, connecting = [];
  gate.reached = new Promise(resolve => { gate.reach = resolve; });
  const open = new Promise(resolve => { gate.release = resolve; });
  let saves = 0;
  client.save = async session => { if (++saves === 2) { gate.reach(); await open; } return save(session); };
  client.connect = (...args) => { const one = connect(...args); connecting.push(one); return one; };
  return { ...gate, settled: () => connecting[0].then(() => {}, () => {}) };
}

// Before: once the write was back the session was marked ready on the connection the stop had closed, so the next prompt was never
// answered (the limit makes that a failure).
test('a stop while the handshake waits on its last write: the turn is stopped, and once the write is back the next prompt connects again and is answered', { timeout: 10_000 }, async t => {
  const { wire, backend, received, client } = await setup(t);
  const held = stopAtLastSave(client);
  const { prompt, cancel } = await backend();
  const turn = prompt('hi');
  await held.reached;
  cancel();
  assert.deepEqual((await turn).result, { stopReason: 'cancelled' });
  held.release();
  await held.settled();
  assert.ok(!received().some(m => m.method === 'session/prompt'));
  assert.equal((await prompt('again')).result.stopReason, 'end_turn');
  assert.equal(wire.opened.length, 2);
  assert.deepEqual(received().filter(m => m.method === 'session/prompt').map(m => m.params.prompt), [[{ type: 'text', text: 'again' }]]);
});

// Before: the same, with the instructions (see above); it went green only because the next prompt came before the write was back.
test('a prompt carrying the instructions stopped just before it goes out: nothing reaches the agent, and the next plain prompt carries them', { timeout: 10_000 }, async t => {
  const { backend, received, client } = await setup(t, { flags: { old: ['--no-system-prompt'] } });
  const held = stopAtLastSave(client);
  const { set, prompt, cancel } = await backend();
  await set('model', modelValue(STUDIO, 'old', 'gpt-5'));
  const turn = prompt('hi');
  await held.reached;
  cancel();
  assert.deepEqual((await turn).result, { stopReason: 'cancelled' });
  held.release();
  await held.settled();
  assert.ok(!received().some(m => m.method === 'session/prompt'));
  await prompt('again');
  const [sent] = received().filter(m => m.method === 'session/prompt').map(m => m.params.prompt);
  assert.ok(sent[0].text.startsWith('<coda-session-instructions>\n'));
  assert.deepEqual(sent[1], { type: 'text', text: 'again' });
});

test('a set without a value is refused as invalid', async t => {
  const { backend, received } = await setup(t);
  const { p, sessionId, set, prompt } = await backend();
  await set('model', modelValue(STUDIO, 'codex', 'gpt-5'));
  assert.equal((await p.request('session/set_config_option', { sessionId, configId: 'effort' })).error.code, -32602);
  await prompt('hi');
  const sets = received().filter(m => m.method === 'session/set_config_option').length;
  assert.equal((await p.request('session/set_config_option', { sessionId, configId: 'option:tier' })).error.code, -32602);
  assert.equal(received().filter(m => m.method === 'session/set_config_option').length, sets);
});

function valid(schema, value) {
  const parsed = schema.safeParse(value);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
}
