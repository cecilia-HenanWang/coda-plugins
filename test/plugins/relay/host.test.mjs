// relay 的「Agent 所在那台」：记录、out 与 in 两条流，以 mock 的 spawnAgent 起假 Agent（fake-agent.mjs）。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createMockCoda } from '../../helpers/mock-coda.mjs';
import { pluginDir } from '../plugin.mjs';
import { activate, deactivate } from '../../../plugins/relay/main.mjs';
import { greeted, greeting, HOST, KEY, MAX_IN_BYTES } from '../../../plugins/relay/lib/host.mjs';

const manifest = JSON.parse(readFileSync(join(pluginDir('relay'), 'package.json'), 'utf8'));
const FAKE = [process.execPath, fileURLToPath(new URL('./fake-agent.mjs', import.meta.url))];
const RELAY = { plugin: 'relay', machine: 'm-2' };

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor(check, what) {
  for (let i = 0; i < 500; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error(`等不到：${what}`);
}

// 起插件：`agents` 里 `relay` 也给了假 Agent，拒绝它的不是 mock 而是插件。
async function setup(t, { keepAliveMs = 60_000 } = {}) {
  const state = mkdtempSync(join(tmpdir(), 'relay-test-'));
  const host = createMockCoda({ plugin: { id: 'relay', state, protocols: manifest.contributes.protocols }, agents: { fake: FAKE, silent: [...FAKE, '--silent'], relay: FAKE } });
  await activate(host.coda, { keepAliveMs });
  // Readers of out left unread (a test that failed halfway) are let go first: an agent whose output nobody reads never ends.
  t.after(async () => {
    await Promise.all([...readers].map(reader => reader.cancel().catch(() => {})));
    readers.clear();
    await deactivate(); host.close(); rmSync(state, { recursive: true, force: true });
  });
  const [record] = await host.coda.list(HOST, { scope: 'local' }), to = { kind: HOST, id: record.id };
  const out = (session, { agent = 'fake', caller = RELAY, signal } = {}) =>
    host.stream(to, 'out', new Request(`http://stream/?session=${encodeURIComponent(session)}&agent=${encodeURIComponent(agent)}`, { signal }), { caller });
  const write = (session, messages, { caller = RELAY } = {}) =>
    send(session, messages.map(m => `${JSON.stringify(m)}\n`).join(''), { caller });
  const send = (session, body, { caller = RELAY, signal } = {}) =>
    host.stream(to, 'in', new Request(`http://stream/?session=${encodeURIComponent(session)}`, { method: 'POST', body, duplex: 'half', signal }), { caller });
  return { host, state, record, out, write, send, dir: session => realpathSync(join(state, 'sessions', session)) };
}

// 读 out 的响应体：`greeting` 是第一行（relay 的问候，先读掉），`raw()` 读一块（结束为 null），`next()` 读问候之后的下一条非空行
// （JSON，结束为 null），`chunks` 是读到的每一块。
const readers = new Set();
function reading(response) {
  const reader = response.body.getReader(), decoder = new TextDecoder(), chunks = [];
  readers.add(reader);
  let buffer = '';
  const raw = async () => {
    const { value, done } = await reader.read();
    if (done) return null;
    const text = decoder.decode(value, { stream: true });
    chunks.push(text);
    return text;
  };
  const line = async () => {
    for (;;) {
      const at = buffer.indexOf('\n');
      if (at >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (line) return JSON.parse(line);
        continue;
      }
      const text = await raw();
      if (text === null) return null;
      buffer += text;
    }
  };
  const greeting = line();
  return { raw, next: async () => { await greeting; return line(); }, chunks, greeting };
}

test('each machine holds one relay/host@1 record of its own, key host', async t => {
  const { record } = await setup(t);
  assert.equal(record.key, KEY);
  assert.equal(record.local, true);
  assert.deepEqual(record.spec, {});
});

test('the agent\'s lines come in the order it writes them, each before the next is written; each write to in is answered on out', { timeout: 10_000 }, async t => {
  const { out, write } = await setup(t);
  const response = await out('s1');
  assert.equal(response.status, 200);
  const lines = reading(response);
  assert.equal((await lines.next()).method, 'hello');

  for (const id of ['1', '2', '3']) {
    // The next request goes only once the last answer is here: nothing is held back on the way.
    assert.equal((await write('s1', [{ id, method: 'ping', params: { id } }])).status, 204);
    assert.deepEqual(await lines.next(), { jsonrpc: '2.0', id, result: { method: 'ping', params: { id } } });
  }

  // The agent writes the next step only once the last one is acknowledged, and it is acknowledged only once it is here:
  // a step held back on the way would never be followed by the next.
  await write('s1', [{ id: 'steps', method: 'steps', params: { count: 3 } }]);
  const events = [];
  for (let i = 0; i < 3; i++) {
    const step = await lines.next();
    events.push(`got ${step.params.i}`);
    await write('s1', [{ method: 'ack' }]);
    events.push(`ack ${step.params.i}`);
  }
  assert.deepEqual(events, ['got 0', 'ack 0', 'got 1', 'ack 1', 'got 2', 'ack 2']);
  assert.equal((await lines.next()).id, 'steps');

  await write('s1', [{ id: 'x', method: 'ping' }, { id: 'y', method: 'ping' }]);
  assert.deepEqual([(await lines.next()).id, (await lines.next()).id], ['x', 'y']);
});

test('the agent runs in sessions/<session>/; opening out again for the session ends the first agent and starts one in the same directory', async t => {
  const { out, write, dir } = await setup(t);
  const first = reading(await out('again-1'));
  const hello = (await first.next()).params;
  assert.equal(hello.cwd, dir('again-1'));

  const second = reading(await out('again-1'));
  const next = (await second.next()).params;
  assert.equal(next.cwd, hello.cwd);
  assert.notEqual(next.pid, hello.pid);
  assert.equal(alive(hello.pid), false);
  assert.equal(await first.next(), null);
  // in goes to the new one.
  await write('again-1', [{ id: 'n', method: 'ping' }]);
  assert.equal((await second.next()).id, 'n');
});

test('out answers with relay\'s greeting, naming the session\'s directory, as soon as the agent is up, long before the keep-alive interval', { timeout: 10_000 }, async t => {
  const { out, write, dir } = await setup(t, { keepAliveMs: 60_000 });
  const lines = reading(await out('mute', { agent: 'silent' }));
  // Not JSON-RPC: told apart from the agent's lines; the first chunk, whole.
  assert.deepEqual(await lines.greeting, { relay: { cwd: dir('mute') } });
  assert.equal(lines.chunks[0], greeting(dir('mute')));
  assert.equal(greeted(lines.chunks[0].trim()), dir('mute'));
  assert.equal(greeted('{"jsonrpc":"2.0","method":"hello"}'), null);
  // The agent is up: in takes it.
  await write('mute', [{ id: 'm', method: 'ping' }]);
  assert.equal((await lines.next()).id, 'm');
});

test('with no bytes for the interval out writes an empty line, never in the middle of a line', async t => {
  const { out, write } = await setup(t, { keepAliveMs: 20 });
  const lines = reading(await out('quiet'));
  assert.equal((await lines.next()).method, 'hello');
  assert.equal(await lines.raw(), '\n');
  assert.equal(await lines.raw(), '\n');

  await write('quiet', [{ id: 'p', method: 'partial', params: { ms: 150 } }]);
  let text = '';
  while (!text.includes('\n')) {
    const chunk = await lines.raw();
    if (text || chunk !== '\n') text += chunk;
  }
  assert.equal(text.indexOf('\n'), text.length - 1, JSON.stringify(lines.chunks));
  assert.deepEqual(JSON.parse(text), { jsonrpc: '2.0', id: 'p', result: { partial: true } });
});

test('the agent ends when the reader of out leaves, and in finds no agent then', async t => {
  const { out, write } = await setup(t);
  const leaving = new AbortController();
  const { pid } = (await reading(await out('gone', { signal: leaving.signal })).next()).params;
  assert.equal(alive(pid), true);
  leaving.abort();
  await waitFor(() => !alive(pid), '假 Agent 结束');
  await waitFor(() => write('gone', [{ id: 'z', method: 'ping' }]).then(() => false, error => error.code === 'not_found'), 'in 拒绝');
});

test('an agent that closes its stdout is ended; opening the session again starts a new one only once the old one has exited', async t => {
  const { host, out, write } = await setup(t);
  // The first agent counts as exited (its `exited`) only when the test says so, whatever its real process does.
  const signals = [], spawn = host.coda.spawnAgent;
  let exit;
  host.coda.spawnAgent = async (agent, options) => {
    signals.push(options.signal);
    const child = await spawn(agent, options);
    return signals.length > 1 ? child : { ...child, exited: new Promise(resolve => { exit = resolve; }) };
  };
  const first = reading(await out('closes'));
  const { pid } = (await first.next()).params;
  await write('closes', [{ method: 'close-stdout' }]);
  assert.equal(await first.next(), null);
  assert.equal(signals[0].aborted, true, 'relay 要结束关了标准输出的 Agent');

  // The handler runs up to its first await before `out` returns, and nothing before spawnAgent is asynchronous but the
  // wait for the old agent: one that does not wait has called spawnAgent a second time by now.
  const opening = out('closes');
  assert.equal(signals.length, 1, '旧的还没退出就起了第二个');
  exit({ code: null, signal: 'SIGTERM' });
  const next = (await reading(await opening).next()).params;
  assert.equal(signals.length, 2);
  assert.notEqual(next.pid, pid);
});

test('out ends when the agent exits; its stderr goes to the log, not to out', async t => {
  const logged = t.mock.method(console, 'error', () => {});
  const { out, write } = await setup(t);
  const lines = reading(await out('exits'));
  assert.equal((await lines.next()).method, 'hello');
  await write('exits', [{ id: 'e', method: 'stderr', params: { text: 'oops-from-agent' } }]);
  assert.equal((await lines.next()).id, 'e');
  await waitFor(() => logged.mock.calls.some(call => String(call.arguments[0]).includes('oops-from-agent')), '标准错误记进日志');

  await write('exits', [{ method: 'exit' }]);
  assert.equal(await lines.next(), null);
  assert.ok(!lines.chunks.join('').split('\n').includes('oops-from-agent'));
  await assert.rejects(write('exits', [{ id: 'z', method: 'ping' }]), { code: 'not_found', effects: 'none' });
});

test('refused: a caller that is not relay, a bad session key, the agent relay, in to a session with no agent, an agent not installed', async t => {
  const { out, write } = await setup(t);
  for (const caller of [{ plugin: 'other', machine: 'm-2' }, { local: true }, { device: 'd-1', role: 'client' }]) {
    await assert.rejects(out('s', { caller }), { code: 'forbidden', effects: 'none' });
    await assert.rejects(write('s', [{}], { caller }), { code: 'forbidden', effects: 'none' });
  }
  for (const session of ['', '..', '../x', 'a/b', 'a.b', 'x'.repeat(65), 'Abc', 'S1']) {
    await assert.rejects(out(session), { code: 'invalid_input' }, session);
    await assert.rejects(write(session, [{}]), { code: 'invalid_input' }, session);
  }
  await assert.rejects(out('s', { agent: 'relay' }), { code: 'invalid_input', effects: 'none' });
  await assert.rejects(write('nobody', [{}]), { code: 'not_found', effects: 'none' });
  await assert.rejects(out('s', { agent: 'not-installed' }), { code: 'not_found' });
  // No agent was left behind for the refused ones.
  await assert.rejects(write('s', [{}]), { code: 'not_found' });

  const long = 'x'.repeat(64);
  assert.equal((await reading(await out(long)).next()).method, 'hello');
});

test('an in cut off halfway writes nothing; the next whole line is all the agent gets', async t => {
  const { out, write, send } = await setup(t);
  const lines = reading(await out('cut'));
  assert.equal((await lines.next()).method, 'hello');
  const half = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0","id":"half","met')); },
    pull(controller) { controller.error(new Error('连接断了')); },
  });
  await assert.rejects(send('cut', half), { code: 'interrupted', effects: 'none' });
  await write('cut', [{ id: 'whole', method: 'ping' }]);
  assert.deepEqual(await lines.next(), { jsonrpc: '2.0', id: 'whole', result: { method: 'ping', params: {} } });

  await assert.rejects(send('cut', 'x'.repeat(MAX_IN_BYTES + 1)), { code: 'too_large', effects: 'none' });
  await write('cut', [{ id: 'after', method: 'ping' }]);
  assert.equal((await lines.next()).id, 'after');
});

test('overlapping ins are written in the order they came in, not the order their bodies finished; a failed one gives way', { timeout: 10_000 }, async t => {
  const { out, write, send } = await setup(t);
  const lines = reading(await out('overlap'));
  assert.equal((await lines.next()).method, 'hello');
  const text = message => new TextEncoder().encode(`${JSON.stringify(message)}\n`);
  const initialize = text({ id: 'init', method: 'initialize' });
  let resume;
  const paused = new ReadableStream({
    async start(controller) {
      controller.enqueue(initialize.slice(0, 10));
      await new Promise(resolve => { resume = resolve; });
      controller.enqueue(initialize.slice(10));
      controller.close();
    },
  });
  const first = send('overlap', paused);
  const broken = send('overlap', new ReadableStream({ pull(controller) { controller.error(new Error('连接断了')); } }));
  const second = write('overlap', [{ id: 'note', method: 'notify' }]);
  // The broken one fails at once, without waiting for its turn, and writes nothing.
  await assert.rejects(broken, { code: 'interrupted', effects: 'none' });
  // The second is whole long before the first; it still waits for it.
  await new Promise(resolve => setTimeout(resolve, 100));
  resume();
  assert.equal((await first).status, 204);
  assert.equal((await second).status, 204);
  assert.deepEqual([(await lines.next()).id, (await lines.next()).id], ['init', 'note']);
});

test('an in cancelled while it waits its turn writes nothing and holds up neither the one before nor the one after', { timeout: 10_000 }, async t => {
  const { out, write, send } = await setup(t);
  const lines = reading(await out('cancel'));
  assert.equal((await lines.next()).method, 'hello');
  const initialize = new TextEncoder().encode(`${JSON.stringify({ id: 'init', method: 'initialize' })}\n`);
  let resume;
  const paused = new ReadableStream({
    async start(controller) {
      controller.enqueue(initialize.slice(0, 10));
      await new Promise(resolve => { resume = resolve; });
      controller.enqueue(initialize.slice(10));
      controller.close();
    },
  });
  const first = send('cancel', paused);
  const leaving = new AbortController();
  const second = send('cancel', `${JSON.stringify({ id: 'twice', method: 'ping' })}\n`, { signal: leaving.signal });
  // Its body is all in memory, whole within a few microtasks: one turn of the event loop and it is waiting behind the first.
  await new Promise(resolve => setImmediate(resolve));
  leaving.abort();
  const third = write('cancel', [{ id: 'after', method: 'ping' }]);
  resume();
  assert.equal((await first).status, 204);
  await assert.rejects(second, { code: 'cancelled', effects: 'none' });
  assert.equal((await third).status, 204);
  assert.deepEqual([(await lines.next()).id, (await lines.next()).id], ['init', 'after']);
});
