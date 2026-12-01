// relay 接线的整条链路：假的后端一侧（按 Coda 的 acp.mjs 的顺序发 initialize、session/new 或 session/load、session/prompt）
// → 真的接线入口（照清单的 command 起，带 CODA_AGENT_TARGET*）→ 模块（RelayClient）→（用的那台的 createMockCoda 的 openStream
// 接到同进程里另一个 mock 上的 RelayHost）→ 假的真 Agent（fake-acp-agent.mjs，收到的记进 `log`，写出的记进 `log.out`）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { clientCapabilities } from '../../helpers/agent.mjs';
import { createMockCoda } from '../../helpers/mock-coda.mjs';
import { pluginDir } from '../plugin.mjs';
import { HOST, RelayHost } from '../../../plugins/relay/lib/host.mjs';
import { LINKS, RelayClient } from '../../../plugins/relay/lib/client.mjs';
import { INSTRUCTIONS, instructionsBlock } from '../../../plugins/relay/lib/peer.mjs';

const manifest = JSON.parse(readFileSync(join(pluginDir('relay'), 'package.json'), 'utf8'));
const FAKE = fileURLToPath(new URL('./fake-acp-agent.mjs', import.meta.url));
const STUDIO = 'aaaaaaaa-0000-4000-8000-000000000001';
const LOCAL = '/work/app';
// Coda's instructions as a real backend gives them (client-instructions.mjs): none of it goes on.
const CODA = ['# Coda client', '', 'Your replies are shown in Coda, a graphical client on Mac and iPhone, not in a terminal.', '',
  '- For something the user should interact with, write one self-contained HTML file and embed it with this line on its own:',
  'visualize{"path":"/absolute/path/to/sketch.html","title":"Short title"}', '', '# Coda plugins', '', 'Use workflow_run.'].join('\n');
const SYSTEM = { mode: 'append', content: [{ type: 'text', text: CODA }] };
const MCP = [{ name: 'coda', command: '/usr/bin/coda-mcp', args: [], env: [] }];

// `flags`：假 Agent codex 的参数；`session`：codex 与 claude 都回答这个会话 ID；`offline`：那台离线，打开它的流都失败。
async function setup(t, { flags = [], session, offline = false } = {}) {
  const state = mkdtempSync(join(tmpdir(), 'relay-use-')), there = mkdtempSync(join(tmpdir(), 'relay-there-')), log = join(there, 'agent.log');
  const hostCoda = createMockCoda({ plugin: { id: 'relay', state: there, protocols: manifest.contributes.protocols },
    agents: { codex: [process.execPath, FAKE, '--log', log, ...flags, ...(session ? ['--session', session] : [])],
      claude: [process.execPath, FAKE, '--log', `${log}.claude`, ...(session ? ['--session', session] : [])] } });
  // Each agent the host starts, to wait on its end.
  const spawned = [], spawn_ = hostCoda.coda.spawnAgent;
  hostCoda.coda.spawnAgent = async (...args) => { const child = await spawn_(...args); spawned.push(child); return child; };
  const host = new RelayHost(hostCoda.coda, { keepAliveMs: 60_000 });
  await host.start();
  const [own] = await hostCoda.coda.list(HOST, { scope: 'local' }), caller = { plugin: 'relay', machine: 'here' };
  const opened = [];
  const openStream = async (record, name, { search = '', body, signal } = {}) => {
    if (offline) throw Object.assign(new Error('那台机器离线'), { code: 'peer_offline', effects: 'none' });
    assert.deepEqual(record, { kind: HOST, id: own.id });
    if (name === 'out') opened.push(search);
    return hostCoda.stream(record, name, name === 'out' ? new Request(`http://stream/${search}`, { signal })
      : new Request(`http://stream/${search}`, { method: 'POST', body, duplex: 'half', signal }), { caller });
  };
  const userCoda = createMockCoda({ plugin: { id: 'relay', state, protocols: manifest.contributes.protocols }, openStream });
  const client = new RelayClient(userCoda.coda);
  await client.start();
  const children = [];
  t.after(async () => {
    for (const child of children) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    await client.stop(); await host.stop(); userCoda.close(); hostCoda.close();
    rmSync(state, { recursive: true, force: true }); rmSync(there, { recursive: true, force: true });
  });
  // The backend's side: the entrance started as Coda starts it. `lines` is every line it wrote, as written; `messages` the requests
  // and notifications among them; `request` resolves with the answer and its raw line.
  const backend = ({ machine = STUDIO, agent = 'codex' } = {}) => {
    const child = spawn('/bin/sh', ['-c', manifest.contributes.agentEntrances[0].command], { cwd: state, detached: true,
      env: { ...process.env, CODA_NODE: process.execPath, CODA_PLUGIN_PATH: pluginDir('relay'), CODA_PLUGIN_STATE: state,
        CODA_AGENT_TARGET: 'bbbbbbbb-0000-4000-8000-000000000001', CODA_AGENT_TARGET_MACHINE: machine, CODA_AGENT_TARGET_AGENT: agent,
        CODA_AGENT_TARGET_VIA_KIND: HOST, CODA_AGENT_TARGET_VIA_ID: own.id } });
    children.push(child);
    const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
    const lines = [], messages = [], pending = new Map(), watchers = [];
    let next = 0;
    createInterface({ input: child.stdout }).on('line', line => {
      if (!line.trim()) return;
      lines.push(line);
      const message = JSON.parse(line);
      if ('id' in message && !('method' in message)) { pending.get(message.id)?.({ ...message, line }); return; }
      messages.push(message);
      for (const watcher of watchers.filter(one => one.predicate(message))) watcher.resolve(message);
    });
    const write = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    const request = (method, params) => new Promise(resolve => { const id = next++; pending.set(id, resolve); write({ id, method, params }); });
    const saw = predicate => new Promise(resolve => { const found = messages.find(predicate); if (found) resolve(found); else watchers.push({ predicate, resolve }); });
    return { child, exited, lines, messages, request, saw, notify: (method, params) => write({ method, params }),
      initialize: () => request('initialize', { protocolVersion: 1, clientCapabilities: clientCapabilities() }) };
  };
  const received = (agent = 'codex') => readFileSync(agent === 'codex' ? log : `${log}.${agent}`, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const wrote = () => readFileSync(`${log}.out`, 'utf8').split('\n').filter(Boolean);
  return { backend, received, wrote, spawned, opened, there: key => realpathSync(join(there, 'sessions', key)),
    link: (id, machine = STUDIO, agent = 'codex') => join(state, LINKS, `${createHash('sha256').update(JSON.stringify([machine, agent, id])).digest('hex')}.json`) };
}
// A session opened as Coda opens one for an agent elsewhere: what it gives a local agent, MCP servers, extra directories and its instructions.
const open = async b => {
  await b.initialize();
  return b.request('session/new', { cwd: LOCAL, mcpServers: MCP, additionalDirectories: ['/skills'], systemPrompt: SYSTEM });
};
const updates = (messages, kind) => messages.filter(m => m.method === 'session/update' && m.params.update.sessionUpdate === kind);

test('initialize is the agent\'s own answer, byte for byte; session/new answers its session ID, opened in that machine\'s directory with no MCP servers and only relay\'s instructions', async t => {
  const { backend, received, wrote, opened, there, link } = await setup(t);
  const b = backend();
  const init = await b.initialize();
  assert.equal(init.line, wrote()[0]);
  const created = await b.request('session/new', { cwd: LOCAL, mcpServers: MCP, additionalDirectories: ['/skills'], systemPrompt: SYSTEM });
  assert.equal(created.line, wrote()[1]);
  assert.match(created.result.sessionId, /^peer-\d+$/);
  // The other machine's session key: one per entrance, lowercase.
  assert.equal(opened.length, 1);
  const [, key] = opened[0].match(/^\?session=([a-z0-9_-]{1,64})&agent=codex$/);
  const got = received();
  assert.deepEqual(got.map(m => m.method), ['initialize', 'session/new']);
  assert.deepEqual(got[1].params, { cwd: there(key), mcpServers: [], systemPrompt: { mode: 'append', content: [{ type: 'text', text: INSTRUCTIONS }] } });
  assert.deepEqual(JSON.parse(readFileSync(link(created.result.sessionId), 'utf8')), { machine: STUDIO, agent: 'codex', cwd: there(key) });
});

test('an agent that takes no instructions in session/new: the block Coda puts before the first non-command prompt is relay\'s, and only that one', async t => {
  const { backend, received } = await setup(t, { flags: ['--no-system-prompt'] });
  const b = backend();
  await b.initialize();
  const { result: { sessionId } } = await b.request('session/new', { cwd: LOCAL, mcpServers: MCP });
  const prompt = blocks => b.request('session/prompt', { sessionId, prompt: blocks });
  await prompt([{ type: 'text', text: '/compact' }]);
  await prompt([instructionsBlock(CODA), { type: 'text', text: 'hi' }]);
  await prompt([{ type: 'text', text: 'again' }]);
  const got = received();
  assert.equal(got.find(m => m.method === 'session/new').params.systemPrompt, undefined);
  assert.deepEqual(got.filter(m => m.method === 'session/prompt').map(m => m.params.prompt),
    [[{ type: 'text', text: '/compact' }], [instructionsBlock(INSTRUCTIONS), { type: 'text', text: 'hi' }], [{ type: 'text', text: 'again' }]]);
  assert.ok(!JSON.stringify(got).includes('# Coda plugins'));
});

test('a first message of the user\'s own that starts with the instructions tag goes as it is: to an agent that takes instructions, and to one that does not when it is not a whole block', async t => {
  const own = [{ type: 'text', text: '<coda-session-instructions>\nmine' }];
  for (const flags of [[], ['--no-system-prompt']]) {
    const { backend, received } = await setup(t, { flags });
    const b = backend();
    await b.initialize();
    const { result: { sessionId } } = await b.request('session/new', { cwd: LOCAL, mcpServers: [] });
    await b.request('session/prompt', { sessionId, prompt: own });
    assert.deepEqual(received().find(m => m.method === 'session/prompt').params.prompt, own, flags.join(' '));
  }
});

test('a turn: updates written in pieces reach the backend in order, with the agent\'s own session ID', async t => {
  const { backend } = await setup(t);
  const b = backend();
  const { result: { sessionId } } = await open(b);
  assert.equal((await b.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'chunks' }] })).result.stopReason, 'end_turn');
  const chunks = updates(b.messages, 'agent_message_chunk');
  assert.deepEqual(chunks.map(m => m.params.update.content.text), ['part 0', 'part 1', 'part 2']);
  assert.ok(chunks.every(m => m.params.sessionId === sessionId));
});

test('session/cancel reaches the agent and the turn ends cancelled', async t => {
  const { backend, received } = await setup(t);
  const b = backend();
  const { result: { sessionId } } = await open(b);
  const turn = b.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'wait' }] });
  await b.saw(m => m.method === 'session/update' && m.params.update.content?.text === 'waiting');
  b.notify('session/cancel', { sessionId });
  assert.deepEqual((await turn).result, { stopReason: 'cancelled' });
  assert.ok(received().some(m => m.method === 'session/cancel' && m.params.sessionId === sessionId));
});

test('the paths of tool steps and diffs come back under the local directory; the text does not change', async t => {
  const { backend, opened, there } = await setup(t);
  const b = backend();
  const { result: { sessionId } } = await open(b);
  await b.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'tools' }] });
  const remote = there(opened[0].match(/session=([^&]+)/)[1]);
  const [call] = updates(b.messages, 'tool_call'), [after] = updates(b.messages, 'tool_call_update');
  assert.deepEqual(call.params.update.locations, [{ path: `${LOCAL}/src/a.js`, line: 3 }, { path: '/etc/hosts' }]);
  assert.deepEqual(call.params.update.rawInput, { file_path: `${LOCAL}/src/a.js`, command: `cat ${remote}/src/a.js`, list: [LOCAL, `${remote}x`] });
  assert.deepEqual(call.params.update.content, [{ type: 'diff', path: `${LOCAL}/src/a.js`, oldText: 'a', newText: 'b' },
    { type: 'content', content: { type: 'text', text: `${remote}/src/a.js` } }]);
  assert.deepEqual(after.params.update.rawOutput, { written: `${LOCAL}/src/a.js` });
  assert.equal(updates(b.messages, 'agent_message_chunk').at(-1).params.update.content.text, `改好了 ${remote}/src/a.js`);
});

test('a new entrance takes the session up with session/load in that machine\'s first directory; what it replays comes under the local directory', async t => {
  const { backend, received, spawned, opened, there } = await setup(t);
  const first = backend();
  const { result: { sessionId } } = await open(first);
  await first.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  const dir = there(opened[0].match(/session=([^&]+)/)[1]);
  // Coda closes the entrance: the agent over there ends with it.
  first.child.stdin.end();
  assert.equal(await first.exited, 0);
  await spawned[0].exited;

  const second = backend();
  await second.initialize();
  const loaded = await second.request('session/load', { sessionId, cwd: LOCAL, mcpServers: MCP, additionalDirectories: ['/skills'], systemPrompt: SYSTEM });
  assert.ok(loaded.result, JSON.stringify(loaded));
  assert.equal(opened.length, 2);
  assert.notEqual(opened[1], opened[0]);
  assert.deepEqual(received().filter(m => m.method === 'session/load').map(m => m.params),
    [{ sessionId, cwd: dir, mcpServers: [], systemPrompt: { mode: 'append', content: [{ type: 'text', text: INSTRUCTIONS }] } }]);
  assert.deepEqual(updates(second.messages, 'tool_call').map(m => m.params.update.locations), [[{ path: `${LOCAL}/a.txt` }]]);
  assert.equal((await second.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'again' }] })).result.stopReason, 'end_turn');
});

test('two targets answering the same session ID each keep their own record: each takes its session up in its own directory', async t => {
  const { backend, received, spawned, opened, there, link } = await setup(t, { session: 'same' });
  const dirs = [];
  for (const agent of ['codex', 'claude']) {
    const b = backend({ agent });
    assert.equal((await open(b)).result.sessionId, 'same');
    dirs.push(there(opened.at(-1).match(/session=([^&]+)/)[1]));
    b.child.stdin.end();
    assert.equal(await b.exited, 0);
    await spawned.at(-1).exited;
  }
  for (const [i, agent] of ['codex', 'claude'].entries()) {
    const b = backend({ agent });
    await b.initialize();
    const loaded = await b.request('session/load', { sessionId: 'same', cwd: LOCAL, mcpServers: [] });
    assert.ok(loaded.result, JSON.stringify(loaded));
    assert.equal(received(agent).find(m => m.method === 'session/load').params.cwd, dirs[i]);
  }
  assert.equal(JSON.parse(readFileSync(link('same'), 'utf8')).cwd, dirs[0]);
  assert.equal(JSON.parse(readFileSync(link('same', STUDIO, 'claude'), 'utf8')).cwd, dirs[1]);
});

test('session/load of a session with no record here, or with one only for another target, is refused here and never sent over', async t => {
  const { backend, received } = await setup(t);
  const unknown = backend();
  await unknown.initialize();
  const { error } = await unknown.request('session/load', { sessionId: 'peer-1', cwd: LOCAL, mcpServers: [] });
  assert.match(error.message, /这个会话在本机没有接线记录/);

  const { result: { sessionId } } = await unknown.request('session/new', { cwd: LOCAL, mcpServers: [] });
  const other = backend({ agent: 'claude' });
  const elsewhere = backend({ machine: 'aaaaaaaa-0000-4000-8000-000000000009' });
  for (const b of [other, elsewhere]) {
    await b.initialize();
    const { error } = await b.request('session/load', { sessionId, cwd: LOCAL, mcpServers: [] });
    assert.match(error.message, /这个会话在本机没有接线记录/);
  }
  assert.equal(received().filter(m => m.method === 'session/load').length, 0);
});

test('that machine out of reach: initialize is answered with an error naming it, and the entrance exits non-zero', async t => {
  const { backend } = await setup(t, { offline: true });
  const b = backend();
  const { error } = await b.initialize();
  assert.match(error.message, new RegExp(`连不上 ${STUDIO} 上的 codex：那台机器离线`));
  assert.notEqual(await b.exited, 0);
});
