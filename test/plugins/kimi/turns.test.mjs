// The main turns Kimi's ACP does not tell (plugins/kimi/agent/turns.mjs), read from its main wire: its goal is a timer whose
// turns are handled with what they say, a Coda prompt Kimi queued behind one is answered once the turn that runs it ends,
// and what a prompt's turn's steps used (`usage.record`, usage.mjs) is told with its answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kimiSession } from '../../../plugins/kimi/agent/observe.mjs';
import { KimiTurns } from '../../../plugins/kimi/agent/turns.mjs';
import { KimiRelay } from '../../../plugins/kimi/agent/relay.mjs';

const SESSION = 'session-turns';
async function layout(t) {
  const root = await mkdtemp(join(tmpdir(), 'coda-kimi-turns-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'kimi'), cwd = join(root, 'work'), session = join(home, 'sessions', 'workspace', SESSION);
  await mkdir(join(session, 'agents', 'main', 'tasks'), { recursive: true }); await mkdir(cwd, { recursive: true });
  await writeFile(join(home, 'session_index.jsonl'), JSON.stringify({ sessionId: SESSION, sessionDir: session, workDir: cwd }) + '\n');
  await writeFile(join(session, 'state.json'), JSON.stringify({ version: 2, id: SESSION, cwd, agents: { main: {} } }));
  const wire = join(session, 'agents/main/wire.jsonl');
  await writeFile(wire, JSON.stringify({ type: 'metadata', protocol_version: '1.5' }) + '\n');
  const write = (...events) => appendFile(wire, events.map(e => JSON.stringify({ agentId: 'main', ...e }) + '\n').join(''));
  return { home, cwd, write };
}
const GOAL = { kind: 'system_trigger', name: 'goal_continuation' };
const goal = (time, status) => ({ type: 'goal.create', goalId: 'g1', objective: '把对拍差异降到 0\n每轮真实对拍', time, ...(status ? { status } : {}) });
const begin = (turnId, time, origin = GOAL) => [{ type: 'agent.turn.started', turnId, time }, { type: 'turn.prompt', turnId, time, origin }];
const ended = (turnId, time, reason = 'completed') => ({ type: 'turn.ended', turnId, reason, time });
const loop = (turnId, time, event) => ({ type: 'context.append_loop_event', time, event: { turnId: String(turnId), ...event } });
const said = (turnId, time) => [
  loop(turnId, time, { type: 'content.part', uuid: `think-${turnId}`, part: { type: 'think', think: '先看对拍' } }),
  loop(turnId, time, { type: 'tool.call', uuid: `call-${turnId}`, toolCallId: 'tool_a', name: 'Bash', args: { command: 'make eval' } }),
  { type: 'context.append_loop_event', time, event: { type: 'tool.result', parentUuid: `call-${turnId}`, toolCallId: 'tool_a', result: { output: '40/51' } } },
  loop(turnId, time, { type: 'content.part', uuid: `text-${turnId}`, part: { type: 'text', text: `第 ${turnId} 轮完成` } }),
];
// What a message tells, in short: a wait's state, an update's kind and what it names, or an answer's stop.
const brief = m => m.method === '_coda/wait' ? ['wait', m.params.waitId, m.params.state]
  : m.method === 'session/update' ? ['update', m.params.update.sessionUpdate, m.params.update.toolCallId ?? m.params.update.content?.text]
  : 'id' in m ? ['answer', m.id, m.result?.stopReason] : [m.method];
function looker(f, { startedAt = 0 } = {}) {
  const session = kimiSession({ sessionId: SESSION, cwd: f.cwd, env: { KIMI_CODE_HOME: f.home }, version: '2.1.1', startedAt });
  const turns = new KimiTurns({ sessionId: SESSION, startedAt });
  const look = async () => {
    const facts = await session.observe({ signal: new AbortController().signal });
    return (facts ? turns.read(facts.main) : turns.lost());
  };
  return look;
}

test('a goal is a timer: each turn Kimi begins toward it is handled with what it says, until the goal is done', async t => {
  const f = await layout(t), look = looker(f);
  assert.deepEqual(await look(), []);
  await f.write(goal(10));
  const [registered] = await look();
  assert.deepEqual(registered.params, { sessionId: SESSION, waitId: 'g1', state: 'waiting', kind: 'timer', title: '把对拍差异降到 0',
    detail: '目标未完成前，每轮结束后自动继续', recurring: true, stoppable: false });
  await f.write(...begin(1, 11), ...said(1, 12));
  assert.deepEqual((await look()).map(brief), [['wait', 'g1', 'handling'], ['update', 'agent_thought_chunk', '先看对拍'],
    ['update', 'tool_call', '1:tool_a'], ['update', 'tool_call_update', '1:tool_a'], ['update', 'agent_message_chunk', '第 1 轮完成']]);
  // Kimi writes the next turn's start before the end of the one it follows: that end is no layout it does not know.
  await f.write(...begin(2, 20), ended(1, 20));
  assert.deepEqual((await look()).map(brief), [['wait', 'g1', 'waiting'], ['wait', 'g1', 'handling']]);
  await f.write({ type: 'goal.update', goalId: 'g1', status: 'complete', time: 21 });
  assert.deepEqual(await look(), []);
  await f.write(ended(2, 22));
  assert.deepEqual((await look()).map(brief), [['wait', 'g1', 'done']]);
});

test('the first look tells the goal and its turn going, not what was said before it; a turn from before this process is not told', async t => {
  const f = await layout(t);
  await f.write(goal(10), ...begin(1, 11), ...said(1, 12));
  assert.deepEqual((await looker(f)()).map(brief), [['wait', 'g1', 'waiting'], ['wait', 'g1', 'handling']]);
  assert.deepEqual((await looker(f, { startedAt: 15 })()).map(brief), [['wait', 'g1', 'waiting']]);
});

test('a goal paused and resumed is waited on afresh; one cleared or replaced ends, after the turn it is in', async t => {
  const f = await layout(t), look = looker(f);
  await look();
  await f.write(goal(10), { type: 'goal.update', goalId: 'g1', status: 'paused', time: 11 }, { type: 'goal.update', goalId: 'g1', status: 'active', time: 12 });
  assert.deepEqual((await look()).map(brief), [['wait', 'g1', 'waiting'], ['wait', 'g1', 'done'], ['wait', 'g1:2', 'waiting']]);
  await f.write(...begin(1, 13), { type: 'goal.clear', time: 14 }, { type: 'goal.create', goalId: 'g2', objective: '下一个目标', time: 15 });
  assert.deepEqual((await look()).map(brief), [['wait', 'g1:2', 'handling']]);
  await f.write(ended(1, 16));
  assert.deepEqual((await look()).map(brief), [['wait', 'g1:2', 'done'], ['wait', 'g2', 'waiting']]);
});

// The relay over real files, with Kimi's ACP stood in for.
async function relay(t, f) {
  const out = [], told = [];
  const r = new KimiRelay({ say: m => out.push(m), tell: m => told.push(m), env: { KIMI_CODE_HOME: f.home }, startedAt: 0, every: 20, hold: 200 });
  t.after(() => r.close());
  r.fromCoda({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
  r.fromAgent({ jsonrpc: '2.0', id: 0, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'Kimi Code CLI', version: '2.1.1' } } });
  r.fromCoda({ jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: f.cwd, mcpServers: [] } });
  r.fromAgent({ jsonrpc: '2.0', id: 1, result: { sessionId: SESSION } });
  await r.drained(); await r.look();
  const looked = async () => { await r.look({ fresh: true }); await r.drained(); };
  const prompt = id => r.fromCoda({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId: SESSION, prompt: [{ type: 'text', text: '审查' }] } });
  return { r, out, told, looked, prompt };
}

test('a prompt Kimi queued behind a goal turn is answered once the turn that runs it ends, after what that turn said', async t => {
  const f = await layout(t);
  const { r, out, looked, prompt } = await relay(t, f);
  const now = Date.now();
  await f.write(goal(now - 10), ...begin(1, now - 5));
  await looked();
  prompt(2);
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.equal(out.some(m => m.id === 2), false);
  const ran = Date.now() + 1;
  await f.write(...begin(2, ran, { kind: 'user' }), ended(1, ran), loop(2, ran, { type: 'content.part', uuid: 'reply', part: { type: 'text', text: '审查通过' } }),
    ended(2, ran + 1), ...begin(3, ran + 1));
  await looked();
  const since = out.findIndex(m => m.method === '_coda/wait' && m.params.state === 'handling') + 1;
  assert.deepEqual(out.slice(since).map(brief), [['wait', 'g1', 'waiting'], ['update', 'agent_message_chunk', '审查通过'], ['answer', 2, 'end_turn'],
    ['wait', 'g1', 'handling']]);
});

test('a prompt Kimi spoke in, or one it answered with nothing going, is passed on at once; stopping a held one answers it', async t => {
  const f = await layout(t);
  const { r, out, told, looked, prompt } = await relay(t, f);
  prompt(2);
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(brief(out.at(-1)), ['answer', 2, 'end_turn']);
  await f.write(goal(Date.now()), ...begin(1, Date.now()));
  await looked();
  prompt(3);
  r.fromAgent({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: SESSION, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '好' } } } });
  r.fromAgent({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(brief(out.at(-1)), ['answer', 3, 'end_turn']);
  prompt(4);
  r.fromAgent({ jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.equal(out.some(m => m.id === 4), false);
  r.fromCoda({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: SESSION } });
  await r.drained();
  assert.deepEqual([told.at(-1).method, brief(out.at(-1))], ['session/cancel', ['answer', 4, 'cancelled']]);
});

// Kimi's ACP answers a prompt whose turn failed with `end_turn`; the failure is in the turn's end on its wire.
const QUOTA = { code: 'provider.api_error', name: 'APIProviderQuotaExhaustedError', retryable: false,
  message: "429 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends." };
// The real turn.ended error of a five-hour quota used up (a wire.jsonl sample): no quota error name, a 403 provider.auth_error.
const REAL = { code: 'provider.auth_error', name: 'APIStatusError', details: { statusCode: 403 },
  message: "403 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends." };
const failed = (turnId, time, error) => ({ type: 'turn.ended', turnId, reason: 'failed', error, time });

test('a prompt whose turn failed is answered with that failure, quota exhaustion classified; one that completed is not', async t => {
  const f = await layout(t);
  const { r, out, prompt } = await relay(t, f);
  const answer = async (id, end) => {
    prompt(id);
    const ran = Date.now();
    await f.write(...begin(id, ran, { kind: 'user' }), end(id, ran));
    r.fromAgent({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    await r.drained();
    return out.at(-1);
  };
  assert.deepEqual(await answer(2, (id, time) => failed(id, time, QUOTA)), { jsonrpc: '2.0', id: 2,
    error: { code: -32603, message: QUOTA.message, data: { _meta: { coda: { failure: { kind: 'quota_exhausted' } } } } } });
  assert.deepEqual(await answer(7, (id, time) => failed(id, time, REAL)), { jsonrpc: '2.0', id: 7,
    error: { code: -32603, message: REAL.message, data: { _meta: { coda: { failure: { kind: 'quota_exhausted' } } } } } });
  assert.deepEqual(await answer(3, (id, time) => failed(id, time, { code: 'provider.api_error', message: '500 internal error' })),
    { jsonrpc: '2.0', id: 3, error: { code: -32603, message: '500 internal error' } });
  assert.deepEqual(await answer(6, (id, time) => failed(id, time, { code: 'provider.overloaded', name: 'APIProviderOverloadedError', message: '529 overloaded', details: { statusCode: 529 } })),
    { jsonrpc: '2.0', id: 6, error: { code: -32603, message: '529 overloaded', data: { _meta: { coda: { failure: { kind: 'service_unavailable', input: 'accepted' } } } } } });
  assert.deepEqual(await answer(4, (id, time) => ended(id, time)), { jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } });
  // Kimi answers a filtered response as `refusal` itself.
  assert.deepEqual(await answer(5, (id, time) => failed(id, time, { code: 'provider.filtered', message: 'filtered' })),
    { jsonrpc: '2.0', id: 5, result: { stopReason: 'end_turn' } });
});

// Kimi's ACP rejects a prompt whose turn ended on `auth.login_required` with -32000 (the handshake's "not signed in").
test('a -32000 to a prompt whose turn ended on a lost login is an execution failure, auth_required; any other -32000 is left alone', async t => {
  const f = await layout(t);
  const { r, out, prompt } = await relay(t, f);
  const reject = async (id, end, message = 'Authentication required: whatever Kimi said') => {
    prompt(id);
    const ran = Date.now();
    await f.write(...begin(id, ran, { kind: 'user' }), ...(end ? [end(id, ran)] : []));
    r.fromAgent({ jsonrpc: '2.0', id, error: { code: -32000, message } });
    await r.drained();
    return out.at(-1);
  };
  const login = 'OAuth provider "kimi-code" requires login before it can be used.';
  assert.deepEqual(await reject(2, (id, time) => failed(id, time, { code: 'auth.login_required', name: 'KimiError', message: login })),
    { jsonrpc: '2.0', id: 2, error: { code: -32603, message: login, data: { _meta: { coda: { failure: { kind: 'auth_required', login: 'Kimi Code OAuth' } } } } } });
  // A provider's own auth error, a turn that did not fail, and a prompt rejected before any turn began stay as Kimi said.
  for (const [id, end] of [[3, (id, time) => failed(id, time, { code: 'provider.auth_error', name: 'APIStatusError', message: '401 Invalid API key' })],
    [4, (id, time) => ended(id, time)], [5, null]])
    assert.deepEqual(await reject(id, end), { jsonrpc: '2.0', id, error: { code: -32000, message: 'Authentication required: whatever Kimi said' } });
});

test('a prompt held behind a goal turn is answered with the failure of the turn that ran it', async t => {
  const f = await layout(t);
  const { r, out, looked, prompt } = await relay(t, f);
  const now = Date.now();
  await f.write(goal(now - 10), ...begin(1, now - 5));
  await looked();
  prompt(2);
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.equal(out.some(m => m.id === 2), false);
  const ran = Date.now() + 1;
  await f.write(...begin(2, ran, { kind: 'user' }), ended(1, ran), failed(2, ran + 1, REAL));
  await looked();
  assert.deepEqual(out.at(-1), { jsonrpc: '2.0', id: 2,
    error: { code: -32603, message: REAL.message, data: { _meta: { coda: { failure: { kind: 'quota_exhausted' } } } } } });
});

test('a goal Kimi paused after a turn failed ends failed with the reason; one whose next turn completed ends done', async t => {
  const f = await layout(t), look = looker(f);
  await look();
  await f.write(goal(10), ...begin(1, 11), failed(1, 12, QUOTA),
    { type: 'goal.update', goalId: 'g1', status: 'paused', reason: `Paused after provider API error: ${QUOTA.message}`, time: 13 });
  const told = await look();
  assert.deepEqual(told.map(brief), [['wait', 'g1', 'waiting'], ['wait', 'g1', 'handling'], ['wait', 'g1', 'waiting'], ['wait', 'g1', 'failed']]);
  assert.deepEqual(told.at(-1).params, { sessionId: SESSION, waitId: 'g1', state: 'failed', title: '额度不足', detail: QUOTA.message });
  await f.write({ type: 'goal.update', goalId: 'g1', status: 'active', time: 20 }, ...begin(2, 21), ...begin(3, 22),
    failed(2, 22, { message: '500 internal error' }), ended(3, 24), { type: 'goal.update', goalId: 'g1', status: 'complete', time: 25 });
  assert.deepEqual((await look()).map(brief), [['wait', 'g1:2', 'waiting'], ['wait', 'g1:2', 'handling'], ['wait', 'g1:2', 'waiting'],
    ['wait', 'g1:2', 'handling'], ['wait', 'g1:2', 'waiting'], ['wait', 'g1:2', 'done']]);
  // The real five-hour sample, a 403 provider.auth_error, fails the goal as quota too.
  await f.write(goal(26), ...begin(5, 27), failed(5, 28, REAL), { type: 'goal.update', goalId: 'g1', status: 'paused', time: 29 });
  assert.deepEqual((await look()).at(-1).params, { sessionId: SESSION, waitId: 'g1', state: 'failed', title: '额度不足', detail: REAL.message });
  // A Coda prompt's turn that failed while the goal waited pauses it too.
  await f.write({ type: 'goal.create', goalId: 'g2', objective: '下一个目标', time: 30 }, ...begin(4, 31, { kind: 'user' }), failed(4, 32, QUOTA),
    { type: 'goal.update', goalId: 'g2', status: 'paused', time: 33 });
  const paused = await look();
  assert.deepEqual(paused.map(brief), [['wait', 'g2', 'waiting'], ['wait', 'g2', 'failed']]);
  assert.deepEqual(paused.at(-1).params, { sessionId: SESSION, waitId: 'g2', state: 'failed', title: '额度不足', detail: QUOTA.message });
});

test('the main agent compacting its context is told as it begins and ends, under one id, once each; only what the wire adds after the first look', async t => {
  const f = await layout(t), look = looker(f);
  const compaction = ({ params: { update } }) => [update.sessionUpdate, update.status, update.error];
  await f.write({ type: 'full_compaction.begin', source: 'auto', time: 5 });
  assert.deepEqual(await look(), [], 'a compaction from before the first look is not told');
  await f.write({ type: 'full_compaction.begin', source: 'auto', time: 10 });
  const [began] = await look();
  assert.deepEqual(compaction(began), ['compaction_update', 'in_progress', null]);
  assert.deepEqual(await look(), []);
  await f.write({ type: 'context.apply_compaction', summary: '交接摘要', time: 11 }, { type: 'full_compaction.complete', time: 12 });
  const [done] = await look();
  assert.deepEqual(compaction(done), ['compaction_update', 'completed', null]);
  assert.equal(done.params.update.compactionId, began.params.update.compactionId);
  assert.deepEqual(await look(), []);
  // A cancelled one fails, under an id of its own; an end whose begin was not seen is told alone.
  await f.write({ type: 'full_compaction.begin', source: 'manual', time: 20 }, { type: 'full_compaction.cancel', time: 21 });
  const [again, cancelled] = await look();
  assert.deepEqual([compaction(again), compaction(cancelled)], [['compaction_update', 'in_progress', null], ['compaction_update', 'failed', '压缩已取消']]);
  assert.equal(again.params.update.compactionId, cancelled.params.update.compactionId);
  assert.notEqual(again.params.update.compactionId, began.params.update.compactionId);
  await f.write({ type: 'full_compaction.complete', time: 30 });
  assert.deepEqual((await look()).map(compaction), [['compaction_update', 'completed', null]]);
  // A subagent's compaction is its own: the main wire's records are the main agent's.
  await f.write({ type: 'full_compaction.begin', agentId: 'agent-1', source: 'auto', time: 40 });
  assert.deepEqual(await look(), []);
});

test('a compaction going when the files stop reading as understood ends failed', () => {
  const turns = new KimiTurns({ sessionId: SESSION });
  turns.read([{ type: 'compaction', phase: 'begin', time: 1 }]);
  assert.deepEqual(turns.lost().map(m => m.params.update.status), ['failed']);
  assert.deepEqual(turns.lost(), []);
});

// A step's usage as the main wire records it: `usage.record`, of the turn it is written in (it names none), each field a
// non-negative safe integer as the record says it.
const used = (time, usage, more = {}) => [{ type: 'usage.record', usage, usageScope: 'turn', time, ...more }];

test('an answer says what its turn\'s steps used, summed over them; the same numbers in step.end are not counted again', async t => {
  const f = await layout(t);
  const { r, out, prompt } = await relay(t, f);
  prompt(2);
  const ran = Date.now();
  const first = { inputOther: 100, output: 20, inputCacheRead: 300, inputCacheCreation: 5 };
  const second = { inputOther: 50, output: 10, inputCacheRead: 30, inputCacheCreation: 0 };
  await f.write(...begin(2, ran, { kind: 'user' }),
    ...used(ran, first), loop(2, ran, { type: 'step.end', step: 1, usage: first }),
    ...used(ran, second), loop(2, ran, { type: 'step.end', step: 2, usage: second }),
    ended(2, ran + 1));
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(out.at(-1).result, { stopReason: 'end_turn',
    usage: { totalTokens: 515, inputTokens: 150, outputTokens: 30, cachedReadTokens: 330, cachedWriteTokens: 5 } });
});

test('a prompt queued behind a goal turn is answered with what the turn that ran it used, not the goal\'s', async t => {
  const f = await layout(t);
  const { r, out, looked, prompt } = await relay(t, f);
  const now = Date.now();
  await f.write(goal(now - 10), ...begin(1, now - 5));
  await looked();
  // The goal turn's own usage belongs to no prompt of Coda's.
  await f.write(...used(now, { inputOther: 999, output: 99, inputCacheRead: 99, inputCacheCreation: 9 }));
  prompt(2);
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.equal(out.some(m => m.id === 2), false);
  const ran = Date.now() + 1;
  await f.write(...begin(2, ran, { kind: 'user' }), ended(1, ran),
    ...used(ran, { inputOther: 40, output: 4, inputCacheRead: 0, inputCacheCreation: 0 }), ended(2, ran + 1));
  await looked();
  assert.deepEqual(out.find(m => m.id === 2).result, { stopReason: 'end_turn',
    usage: { totalTokens: 44, inputTokens: 40, outputTokens: 4, cachedReadTokens: 0, cachedWriteTokens: 0 } });
});

test('an answer that already says its own usage is passed on as it is', async t => {
  const f = await layout(t);
  const { r, out, prompt } = await relay(t, f);
  prompt(2);
  const ran = Date.now(), said = { totalTokens: 7, inputTokens: 3, outputTokens: 4 };
  await f.write(...begin(2, ran, { kind: 'user' }), ...used(ran, { inputOther: 500, output: 50, inputCacheRead: 5, inputCacheCreation: 0 }), ended(2, ran + 1));
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: said } });
  await r.drained();
  assert.deepEqual(out.at(-1).result, { stopReason: 'end_turn', usage: said });
});

test('a turn from before the relay (a restart, a resume) counts for no answer: only what a prompt\'s own turn used is told', async t => {
  const f = await layout(t);
  await f.write(...begin(1, 10, { kind: 'user' }), ...used(11, { inputOther: 999, output: 99, inputCacheRead: 99, inputCacheCreation: 9 }), ended(1, 12));
  const { r, out, prompt } = await relay(t, f);
  prompt(2);
  const ran = Date.now();
  await f.write(...begin(2, ran, { kind: 'user' }), ...used(ran, { inputOther: 10, output: 1, inputCacheRead: 2, inputCacheCreation: 0 }), ended(2, ran + 1));
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(out.at(-1).result, { stopReason: 'end_turn',
    usage: { totalTokens: 13, inputTokens: 10, outputTokens: 1, cachedReadTokens: 2, cachedWriteTokens: 0 } });
});

test('a prompt queued onto a turn already going is answered with what the turn that ran it used, not that going one\'s', async t => {
  const f = await layout(t);
  // A user turn from before the relay, still going as the first look finds it.
  await f.write(...begin(1, 10, { kind: 'user' }));
  const { r, out, looked, prompt } = await relay(t, f);
  const now = Date.now();
  await f.write(...used(now, { inputOther: 999, output: 99, inputCacheRead: 99, inputCacheCreation: 9 }));
  prompt(2);
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.equal(out.some(m => m.id === 2), false);
  const ran = Date.now() + 1;
  await f.write(ended(1, ran), ...begin(2, ran, { kind: 'user' }),
    ...used(ran, { inputOther: 10, output: 1, inputCacheRead: 2, inputCacheCreation: 0 }), ended(2, ran + 1));
  await looked();
  assert.deepEqual(out.find(m => m.id === 2).result, { stopReason: 'end_turn',
    usage: { totalTokens: 13, inputTokens: 10, outputTokens: 1, cachedReadTokens: 2, cachedWriteTokens: 0 } });
});

test('a prompt whose turn failed is answered with that failure, no usage invented', async t => {
  const f = await layout(t);
  const { r, out, prompt } = await relay(t, f);
  prompt(2);
  const ran = Date.now();
  await f.write(...begin(2, ran, { kind: 'user' }), ...used(ran, { inputOther: 500, output: 50, inputCacheRead: 5, inputCacheCreation: 0 }), failed(2, ran + 1, QUOTA));
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(out.at(-1), { jsonrpc: '2.0', id: 2,
    error: { code: -32603, message: QUOTA.message, data: { _meta: { coda: { failure: { kind: 'quota_exhausted' } } } } } });
});

test('a usage record that says nothing readable is no record; one that says part of it says that part alone; other scopes, agents and turns are not this turn\'s', async t => {
  const f = await layout(t);
  const { r, out, prompt } = await relay(t, f);
  prompt(2);
  const ran = Date.now();
  await f.write(...begin(2, ran, { kind: 'user' }),
    { type: 'usage.record', usage: 'not a record', usageScope: 'turn', time: ran },
    ...used(ran, { inputOther: -1, output: 2.5, inputCacheRead: 'x', inputCacheCreation: 1 }),
    ...used(ran, { inputOther: 700, output: 0, inputCacheRead: 0, inputCacheCreation: 0 }, { usageScope: 'session' }),
    ...used(ran, { inputOther: 800, output: 0, inputCacheRead: 0, inputCacheCreation: 0 }, { agentId: 'agent-1' }),
    ...used(ran, { inputOther: 10, output: 2, inputCacheRead: 1, inputCacheCreation: 0 }),
    ended(2, ran + 1),
    ...used(ran + 2, { inputOther: 900, output: 0, inputCacheRead: 0, inputCacheCreation: 0 }));
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(out.at(-1).result, { stopReason: 'end_turn',
    usage: { totalTokens: 14, inputTokens: 10, outputTokens: 2, cachedReadTokens: 1, cachedWriteTokens: 1 } });
});

// A first prompt of this process that ran and ended before the first look read the wire: the first look tells its
// turn's start, end and usage after its snapshot (the answer that follows is answered with them), while the wire's
// turns from before this process are told by nothing.
test('the first look counts what this process\'s prompt used though its turn ran before the look read the wire; an earlier process\'s turn counts for no answer', async t => {
  const f = await layout(t);
  // An earlier process's turn, then this process's first prompt, both already on the wire as it is first read.
  await f.write(...begin(1, 10, { kind: 'user' }), ...used(11, { inputOther: 999, output: 99, inputCacheRead: 99, inputCacheCreation: 9 }), ended(1, 12),
    ...begin(2, 20, { kind: 'user' }), ...used(21, { inputOther: 10, output: 1, inputCacheRead: 2, inputCacheCreation: 0 }), ended(2, 22));
  const startedAt = 15;
  const session = kimiSession({ sessionId: SESSION, cwd: f.cwd, env: { KIMI_CODE_HOME: f.home }, version: '2.1.1', startedAt });
  const turns = new KimiTurns({ sessionId: SESSION, startedAt });
  const facts = await session.observe({ signal: new AbortController().signal });
  assert.equal(turns.read(facts.main).length, 0);
  assert.deepEqual(turns.take(18), { inputTokens: 10, outputTokens: 1, cachedReadTokens: 2, cachedWriteTokens: 0 });
  assert.equal(turns.take(18), null);
  // The same wire read by a process that started before either turn: both turns are its own, and its latest prompt's
  // answer says what that prompt's turn used.
  const turns2 = new KimiTurns({ sessionId: SESSION, startedAt: 5 });
  turns2.read((await kimiSession({ sessionId: SESSION, cwd: f.cwd, env: { KIMI_CODE_HOME: f.home }, version: '2.1.1', startedAt: 5 })
    .observe({ signal: new AbortController().signal })).main);
  assert.deepEqual(turns2.take(19), { inputTokens: 10, outputTokens: 1, cachedReadTokens: 2, cachedWriteTokens: 0 });
});

// The relay end to end: the session answers first (the first look begins and is held at a gate, through the session
// injection point), then the prompt, then the wire's telling of its turn — let through only once that write has
// finished, so the first read counts the turn as its own. Nothing fresh is left for a later observe to happen to
// tell instead.
test('a first prompt that ran and ended before the first look read the wire is answered with what it used', async t => {
  const f = await layout(t);
  const out = [];
  let letThrough;
  const gate = new Promise(resolve => { letThrough = resolve; });
  const held = kimiSession({ sessionId: SESSION, cwd: f.cwd, env: { KIMI_CODE_HOME: f.home }, version: '2.1.1', startedAt: 0 });
  const r = new KimiRelay({ say: m => out.push(m), tell: () => {}, env: { KIMI_CODE_HOME: f.home }, startedAt: 0, every: 20, hold: 200,
    session: () => ({ observe: async (...args) => { await gate; return held.observe(...args); }, watch: (...args) => held.watch?.(...args) }) });
  t.after(() => r.close());
  r.fromCoda({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
  r.fromAgent({ jsonrpc: '2.0', id: 0, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'Kimi Code CLI', version: '2.1.1' } } });
  r.fromCoda({ jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: f.cwd, mcpServers: [] } });
  r.fromAgent({ jsonrpc: '2.0', id: 1, result: { sessionId: SESSION } });
  const at = Date.now();
  r.fromCoda({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: SESSION, prompt: [{ type: 'text', text: '查一下' }] } });
  await f.write(...begin(1, at + 5, { kind: 'user' }), ...used(at + 5, { inputOther: 10, output: 2, inputCacheRead: 3, inputCacheCreation: 1 }), ended(1, at + 6));
  letThrough();
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(out.at(-1), { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn',
    usage: { totalTokens: 16, inputTokens: 10, outputTokens: 2, cachedReadTokens: 3, cachedWriteTokens: 1 } } });
});

// What an answer says of its own usage Coda reads as its normalizeTurnUsage does: kept as it is where Coda accepts
// it, told from the wire where Coda drops it. The samples' outcomes are the real normalizer's, cross-checked against
// Coda's own domain/usage.mjs.
test('an answer\'s own usage is kept only where Coda\'s normalizer keeps it; everything it drops is told from the wire', async t => {
  const f = await layout(t);
  const { r, out, prompt } = await relay(t, f);
  const wire = { inputOther: 10, output: 1, inputCacheRead: 2, inputCacheCreation: 0 };
  const told = { stopReason: 'end_turn', usage: { totalTokens: 13, inputTokens: 10, outputTokens: 1, cachedReadTokens: 2, cachedWriteTokens: 0 } };
  const MAX = Number.MAX_SAFE_INTEGER, UUID = '01234567-89ab-cdef-0123-456789abcdef';
  // What Coda drops whole: no count at all, a count that does not read, a breakdown that is present and not a
  // non-empty array of items each naming a model and saying counts of their own, one model's sum past the safe
  // integers, a `service` or `asked` that does not read, thoughts alone.
  for (const [id, said] of [[2, {}], [3, { inputTokens: 'x', outputTokens: -1, cachedReadTokens: 1.5 }],
    [4, { inputTokens: 3, outputTokens: -1 }], [5, { inputTokens: 3, breakdown: [] }],
    [6, { inputTokens: 3, breakdown: null }], [7, { breakdown: 'not a list' }],
    [8, { breakdown: [{ inputTokens: 5 }] }], [9, { breakdown: [{ model: 'x' }] }],
    [10, { breakdown: [{ model: 'x', inputTokens: -1 }] }],
    [11, { breakdown: [{ model: 'x', inputTokens: MAX }, { model: 'x', inputTokens: 1 }] }],
    [12, { breakdown: [{ model: 'x', inputTokens: 5 }, { model: 'y', outputTokens: -1 }] }],
    [13, { breakdown: [{ model: 'x', service: `coda://openai-completions/${UUID}`, inputTokens: 1 }] }],
    [14, { service: `coda://machines/${UUID}`, inputTokens: 3 }], [15, { asked: '', inputTokens: 3 }],
    [16, { thoughtTokens: 5 }], [17, { inputTokens: 3, thoughtTokens: -1 }]]) {
    prompt(id);
    const ran = Date.now();
    await f.write(...begin(id, ran, { kind: 'user' }), ...used(ran, wire), ended(id, ran + 1));
    r.fromAgent({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: said } });
    await r.drained();
    assert.deepEqual(out.at(-1).result, told, `answer ${id}`);
  }
  // What Coda keeps, as it is: counts that read with whatever beside them, thoughts beside counts, and a breakdown —
  // then the top level's own counts are not read at all, one model's entries summed, thoughts stopping at the largest
  // safe integer without dropping the counts.
  for (const [id, said] of [[18, { inputTokens: 3, extra: 'kept' }], [19, { inputTokens: 3, thoughtTokens: 7 }],
    [20, { inputTokens: -1, breakdown: [{ model: 'kimi-code/k3.1-pro', inputTokens: 5, outputTokens: 1 }] }],
    [21, { breakdown: [{ model: 'kimi-code/k3.1-pro', inputTokens: 5, outputTokens: 1 }] }],
    [22, { breakdown: [{ service: `coda://openai-completions/${UUID}`, asked: 'gpt-5', inputTokens: 1 },
      { service: `coda://openai-completions/${UUID}`, asked: 'gpt-5', outputTokens: 2 }] }],
    [23, { breakdown: [{ model: 'x', inputTokens: 1, thoughtTokens: MAX }, { model: 'x', inputTokens: 1, thoughtTokens: MAX }] }],
    [24, { served: 'whatever', inputTokens: 3 }]]) {
    prompt(id);
    const ran = Date.now();
    await f.write(...begin(id, ran, { kind: 'user' }), ...used(ran, wire), ended(id, ran + 1));
    r.fromAgent({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: said } });
    await r.drained();
    assert.deepEqual(out.at(-1).result, { stopReason: 'end_turn', usage: said }, `answer ${id}`);
  }
});

// The first look's telling keeps the wire's order among this process's turns: a turn ended and the next begun and
// still going (Kimi writes the next turn's start before the end of the one it follows) are told so, and the turn
// still going is not knocked back by the replay of the one before it.
test('the first look tells a goal turn ended and the next going, each once, none knocked back to waiting', async t => {
  const f = await layout(t), look = looker(f);
  await f.write(goal(10), ...begin(1, 11), ...begin(2, 20), ended(1, 21));
  assert.deepEqual((await look()).map(brief), [['wait', 'g1', 'waiting'], ['wait', 'g1', 'handling'],
    ['wait', 'g1', 'waiting'], ['wait', 'g1', 'handling']]);
  assert.deepEqual((await look()).map(brief), []);
});

// A goal that ended before the first look read the wire was never told to Coda: it is not registered now either — no
// wait for it, no turn of its told, no empty background task left behind.
test('a goal ended before the first look read the wire is not registered', async t => {
  const f = await layout(t), look = looker(f);
  await f.write(goal(10), ...begin(1, 11), ended(1, 12), { type: 'goal.update', goalId: 'g1', status: 'complete', time: 13 });
  assert.deepEqual((await look()).map(brief), []);
  assert.deepEqual((await look()).map(brief), []);
});

// Sums stay within what Coda counts: a count or total that left the non-negative safe integers is told not at all.
test('sums that leave the non-negative safe integers are not told at all, not distorted', async t => {
  const f = await layout(t);
  const { r, out, prompt } = await relay(t, f);
  prompt(2);
  let ran = Date.now();
  await f.write(...begin(2, ran, { kind: 'user' }),
    ...used(ran, { inputOther: Number.MAX_SAFE_INTEGER - 1, output: 1, inputCacheRead: 0, inputCacheCreation: 0 }),
    ...used(ran, { inputOther: 5, output: 0, inputCacheRead: 0, inputCacheCreation: 0 }),
    ended(2, ran + 1));
  r.fromAgent({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(out.at(-1).result, { stopReason: 'end_turn' });
  prompt(3);
  ran = Date.now();
  const each = 2 ** 52;
  await f.write(...begin(3, ran, { kind: 'user' }), ...used(ran, { inputOther: each, output: each, inputCacheRead: each, inputCacheCreation: each }), ended(3, ran + 1));
  r.fromAgent({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(out.at(-1).result, { stopReason: 'end_turn' });
  prompt(4);
  ran = Date.now();
  await f.write(...begin(4, ran, { kind: 'user' }),
    ...used(ran, { inputOther: Number.MAX_SAFE_INTEGER, output: 0, inputCacheRead: 0, inputCacheCreation: 0 }), ended(4, ran + 1));
  r.fromAgent({ jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } });
  await r.drained();
  assert.deepEqual(out.at(-1).result, { stopReason: 'end_turn',
    usage: { totalTokens: Number.MAX_SAFE_INTEGER, inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 } });
});
