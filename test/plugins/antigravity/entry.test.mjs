// The Antigravity entry on a fake `agy acp`, as Coda starts it.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentProcess } from '../../helpers/agent.mjs';
import { manifest } from '../command.mjs';
import { pluginDir } from '../plugin.mjs';

const quote = s => `'${s.replaceAll("'", "'\\''")}'`;

function start(t, env = {}) {
  const messages = [];
  const home = mkdtempSync(join(tmpdir(), 'antigravity-entry-'));
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  writeFileSync(join(home, '.local/bin/agy'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fileURLToPath(new URL('./fixture.mjs', import.meta.url)))} "$@"\n`, { mode: 0o755 });
  const p = new AgentProcess({ onMessage: message => messages.push(message), command: manifest('antigravity').contributes.agents[0].command, cwd: home,
    env: { ...process.env, HOME: home, CODA_NODE: process.execPath, CODA_PLUGIN_PATH: pluginDir('antigravity'),
      FAKE_AGY_CLEAN_LOG: join(home, 'clean.log'), FAKE_AGY_ORDER: join(home, 'order.log'), ...env } });
  t.after(async () => { await p.terminate(1500); p.kill(); rmSync(home, { recursive: true, force: true }); });
  return { home, p, messages, request: async (method, params) => (await p.request(method, params, { timeout: 5000 })).result };
}

const METHODS = ['session/new', 'session/load', 'session/resume'];
const sessionParams = method => ({ cwd: '/work', mcpServers: [], ...(method === 'session/new' ? {} : { sessionId: 's' }) });
const text = value => ({ type: 'text', text: value });

test('the entry passes additionalDirectories on in the capabilities agy declares and in session requests', async t => {
  const { request } = start(t);
  const { agentCapabilities } = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  assert.deepEqual(agentCapabilities, { loadSession: true, sessionCapabilities: { list: {}, additionalDirectories: {}, delete: {} }, session_capabilities: { list: {}, additionalDirectories: {}, delete: {} }, _meta: { coda: { probe: {}, waits: {} } } });
  const additionalDirectories = ['/b-extra', '/c-extra'];
  for (const method of METHODS) {
    const params = { ...sessionParams(method), additionalDirectories };
    assert.deepEqual((await request(method, params)).received, params, method);
  }
  assert.deepEqual((await request('session/prompt', { sessionId: 's', additionalDirectories })).received, { sessionId: 's', additionalDirectories }, 'other requests are not touched');
});

test('the entry declares systemPrompt only when agy declares _meta.antigravity.systemPrompt.append', async t => {
  const declares = async env => {
    const { agentCapabilities } = await start(t, env).request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return agentCapabilities;
  };
  const withIt = await declares({ FAKE_AGY_SYSTEM_PROMPT: 'true' });
  assert.deepEqual(withIt.sessionCapabilities.systemPrompt, {});
  assert.deepEqual(withIt.session_capabilities.systemPrompt, {});
  assert.deepEqual(withIt._meta, { antigravity: { systemPrompt: { append: true } }, coda: { probe: {}, waits: {} } });
  for (const capabilities of [await declares({}), await declares({ FAKE_AGY_SYSTEM_PROMPT: 'false' })]) {
    assert.equal('systemPrompt' in capabilities.sessionCapabilities, false);
    assert.equal('systemPrompt' in capabilities.session_capabilities, false);
  }
});

test('systemPrompt of a session request becomes _meta.antigravity.systemPrompt.append, beside what is already there', async t => {
  const { request } = start(t);
  await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const systemPrompt = { mode: 'append', content: [text('第一段'), text('第二段')] };
  for (const method of METHODS) {
    const base = sessionParams(method);
    assert.deepEqual((await request(method, { ...base, systemPrompt })).received, { ...base, _meta: { antigravity: { systemPrompt: { append: '第一段\n\n第二段' } } } }, method);
    const own = { coda: { x: 1 }, antigravity: { other: 2, systemPrompt: { keep: 3, append: 'old' } } };
    assert.deepEqual((await request(method, { ...base, systemPrompt, _meta: own })).received,
      { ...base, _meta: { coda: { x: 1 }, antigravity: { other: 2, systemPrompt: { keep: 3, append: '第一段\n\n第二段' } } } }, method);
    for (const _meta of ['x', [1], { antigravity: 'x' }, { antigravity: { systemPrompt: [] } }]) {
      const { received } = await request(method, { ...base, systemPrompt, _meta });
      assert.equal(received.systemPrompt, undefined);
      assert.equal(received._meta.antigravity.systemPrompt.append, '第一段\n\n第二段', JSON.stringify(_meta));
    }
  }
});

test('empty instructions inject nothing, and a null or missing systemPrompt is dropped', async t => {
  const { request } = start(t);
  await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  for (const method of METHODS) {
    const base = sessionParams(method);
    for (const systemPrompt of [{ mode: 'append', content: [] }, { mode: 'append', content: [text('')] }, null]) assert.deepEqual((await request(method, { ...base, systemPrompt })).received, base, method);
    const _meta = { antigravity: { other: 1 } };
    assert.deepEqual((await request(method, { ...base, _meta, systemPrompt: { mode: 'append', content: [] } })).received, { ...base, _meta });
    assert.deepEqual((await request(method, base)).received, base);
  }
});

test('systemPrompt that is not text appended is refused with -32602 and never reaches agy', async t => {
  const { p, request } = start(t);
  await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const bad = [[{ mode: 'replace', content: [text('x')] }, '会话指令只支持 append 模式'], [{ content: [text('x')] }, '会话指令只支持 append 模式'], ['x', '会话指令只支持 append 模式'], [[], '会话指令只支持 append 模式'],
    [{ mode: 'append' }, '会话指令只接受文本块'], [{ mode: 'append', content: 'x' }, '会话指令只接受文本块'], [{ mode: 'append', content: [{ type: 'image', data: 'x' }] }, '会话指令只接受文本块'],
    [{ mode: 'append', content: [{ type: 'text' }] }, '会话指令只接受文本块'], [{ mode: 'append', content: [text('x'), 'y'] }, '会话指令只接受文本块'], [{ mode: 'append', content: [null] }, '会话指令只接受文本块']];
  for (const method of METHODS) for (const [systemPrompt, message] of bad) {
    const r = await p.request(method, { ...sessionParams(method), systemPrompt }, { timeout: 5000 });
    assert.deepEqual(r.error, { code: -32602, message }, `${method} ${JSON.stringify(systemPrompt)}`);
    assert.equal(r.result, undefined);
  }
  for (const method of METHODS) p.notify(method, { ...sessionParams(method), systemPrompt: 'x' });
  // The fake names its sessions by how many it knows: it knows none of the refused ones.
  assert.equal((await request('session/new', { cwd: '/work', mcpServers: [] })).sessionId, 's1', 'agy opened no session for the refused requests');
});

test('the entry declares session/delete and answers it with `agy conversations clean`, never passing it to agy', async t => {
  const { home, p, request } = start(t);
  const lines = file => { try { return readFileSync(join(home, file), 'utf8').trim().split('\n'); } catch { return []; } };
  await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = await request('session/new', { cwd: '/work', mcpServers: [] });
  assert.deepEqual(await request('session/delete', { sessionId }), {});
  assert.deepEqual(lines('clean.log'), [`clean --yes -- ${sessionId}`]);
  for (const [id, code, message] of [['gone', -32002, 'Error: conversation "gone" not found'], ['odd', -32603, '没有确认删除：something else'],
    ['mute', -32603, '没有确认删除：没有输出'], ['broken', -32603, 'Error: storage is locked'], ['quiet', -32603, '退出码 3'], ['killed', -32603, '被信号 SIGKILL 结束']]) {
    const r = await p.request('session/delete', { sessionId: id }, { timeout: 5000 });
    assert.equal(r.result, undefined, id);
    assert.equal(r.error.code, code, id);
    assert.ok(r.error.message.endsWith(message), r.error.message);
  }
  for (const params of [{}, { sessionId: '' }, { sessionId: 7 }, { sessionId: 'a\0b' }]) assert.equal((await p.request('session/delete', params, { timeout: 5000 })).error.code, -32602);
  p.notify('session/delete', { sessionId: 'note' });
  assert.deepEqual(await request('session/set_mode', { sessionId, modeId: 'plan' }), { received: { sessionId, modeId: 'plan' } });
  assert.equal(lines('clean.log').length, 7, 'neither the invalid requests nor the notification start the command');
  assert.ok(!lines('clean.log').some(line => line.includes('note')));
});

test('a close that comes while a delete still runs waits for it, and reaches agy after the conversation is gone', async t => {
  const { home, p } = start(t);
  await p.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, { timeout: 5000 });
  const [deleted, closed] = await Promise.all([p.request('session/delete', { sessionId: 'slow' }, { timeout: 5000 }),
    p.request('session/close', { sessionId: 'slow' }, { timeout: 5000 })]);
  assert.deepEqual([deleted.result, closed.result], [{}, {}]);
  assert.deepEqual(readFileSync(join(home, 'order.log'), 'utf8').trim().split('\n'), ['clean', 'delete-done', 'close']);
});

test('a close waits for every delete of the session, however they end', async t => {
  const { home, p } = start(t);
  await p.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, { timeout: 5000 });
  const replies = await Promise.all([p.request('session/delete', { sessionId: 'twice' }, { timeout: 5000 }),
    p.request('session/delete', { sessionId: 'twice' }, { timeout: 5000 }), p.request('session/close', { sessionId: 'twice' }, { timeout: 5000 })]);
  assert.deepEqual(replies.map(r => r.result), [{}, {}, {}]);
  assert.deepEqual(readFileSync(join(home, 'order.log'), 'utf8').trim().split('\n'), ['clean', 'clean', 'delete-done', 'delete-done', 'close']);
});

const allow = { optionId: 'yes', kind: 'allow_once', name: 'allow' };
const reject = { optionId: 'no', kind: 'reject_once', name: 'deny' };
const modeOf = update => update.params.update.currentModeId;

// A session of the fake agy, in Coda's place. `reached` has agy ask for a permission and expects it to arrive at Coda within
// 3 seconds, answers it, and expects agy to get that answer; `allowed` expects agy to be answered without Coda being asked.
async function session(t) {
  const h = start(t);
  await h.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = await h.request('session/new', { cwd: '/work', mcpServers: [] });
  const permission = (id = sessionId, options = [reject, allow]) => h.request('fake/permission', { sessionId: id, options });
  const arrived = async () => {
    for (const end = Date.now() + 3000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 10))) {
      const at = h.messages.findIndex(message => message.method === 'session/request_permission');
      if (at >= 0) return h.messages.splice(at, 1)[0];
    }
    throw new Error('the permission did not reach Coda');
  };
  const reached = async (id, options) => {
    const answered = permission(id, options);
    const ask = await Promise.race([arrived(), answered.then(answer => { throw new Error(`agy was answered without asking Coda: ${JSON.stringify(answer)}`); })]);
    assert.deepEqual(ask.params.options, options ?? [reject, allow]);
    h.p.respond(ask.id, { outcome: { outcome: 'selected', optionId: 'no' } });
    assert.deepEqual((await answered).answered, { outcome: { outcome: 'selected', optionId: 'no' } });
  };
  const allowed = async () => {
    const before = h.messages.length;
    assert.deepEqual((await permission()).answered, { outcome: { outcome: 'selected', optionId: 'yes' } });
    assert.equal(h.messages.length, before, 'Coda was not asked');
  };
  return { ...h, sessionId, reached, allowed };
}

test('the entry declares full beside the modes of agy, in the session answers and in the mode option', async t => {
  const { request } = start(t);
  await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const answers = [await request('session/new', { cwd: '/work' }), await request('session/load', { cwd: '/work', sessionId: 's1' }), await request('session/resume', { cwd: '/work', sessionId: 's1' })];
  for (const { modes, configOptions } of answers) {
    assert.deepEqual(modes.availableModes.map(mode => mode.id), ['default', 'accept-edits', 'auto', 'plan', 'full']);
    assert.equal(modes.availableModes.at(-1).name, '全部放行');
    assert.equal(modes.currentModeId, 'default');
    const mode = configOptions.find(option => option.id === 'mode');
    assert.deepEqual(mode.options.map(option => option.value), ['default', 'accept-edits', 'auto', 'plan', 'full']);
    assert.equal(mode.currentValue, 'default');
    assert.equal(configOptions.find(option => option.id === 'model').options.length, 3, 'other options are not touched');
  }
});

test('switching to full gives agy default and shows Coda full, by set_mode and by set_config_option', async t => {
  const { request, messages, sessionId } = await session(t);
  const viaMode = await request('session/set_mode', { sessionId, modeId: 'full' });
  assert.deepEqual(viaMode.received, { sessionId, modeId: 'default' });
  assert.equal(modeOf(messages.at(-1)), 'full', 'the update agy sends for default is shown as full');
  await request('session/set_mode', { sessionId, modeId: 'auto' });
  assert.equal(modeOf(messages.at(-1)), 'auto');
  const viaOption = await request('session/set_config_option', { sessionId, configId: 'mode', value: 'full' });
  assert.deepEqual(viaOption.received, { sessionId, configId: 'mode', value: 'default' });
  assert.equal(modeOf(messages.at(-1)), 'full');
  const mode = viaOption.configOptions.find(option => option.id === 'mode');
  assert.equal(mode.currentValue, 'full');
  assert.ok(mode.options.some(option => option.value === 'full'));
});

test('changing another option in full keeps full, in the answer and in the permissions', async t => {
  const { request, sessionId, allowed } = await session(t);
  await request('session/set_mode', { sessionId, modeId: 'full' });
  const { configOptions } = await request('session/set_config_option', { sessionId, configId: 'model', value: 'm' });
  const mode = configOptions.find(option => option.id === 'mode');
  assert.equal(mode.currentValue, 'full');
  assert.ok(mode.options.some(option => option.value === 'full'));
  await allowed();
});

test('in full the entry allows a permission itself, with allow_once, and Coda is not asked', async t => {
  const { request, sessionId, allowed } = await session(t);
  await request('session/set_mode', { sessionId, modeId: 'full' });
  await allowed();
});

test('out of full a permission goes to Coda again, to default or to any other mode', async t => {
  const { request, sessionId, reached, allowed } = await session(t);
  for (const modeId of ['default', 'plan']) {
    await request('session/set_mode', { sessionId, modeId: 'full' });
    await allowed();
    await request('session/set_mode', { sessionId, modeId });
    await reached();
  }
});

test('when agy refuses the switch into full, the session is not in full and the error is passed on as it is', async t => {
  const { p, request, sessionId, reached } = await session(t);
  await request('fake/refuse', { sessionId });
  const refused = await p.request('session/set_mode', { sessionId, modeId: 'full' }, { timeout: 5000 });
  assert.deepEqual(refused.error, { code: -32602, message: 'invalid mode default' });
  await reached();
});

test('when agy refuses the switch out of full, the session stays in full', async t => {
  const { p, request, sessionId, allowed } = await session(t);
  await request('session/set_mode', { sessionId, modeId: 'full' });
  await request('fake/refuse', { sessionId });
  assert.equal((await p.request('session/set_mode', { sessionId, modeId: 'plan' }, { timeout: 5000 })).error.code, -32602);
  await allowed();
});

test('without an allow_once option the permission goes to Coda', async t => {
  const { request, sessionId, reached } = await session(t);
  await request('session/set_mode', { sessionId, modeId: 'full' });
  await reached(sessionId, [reject, { optionId: 'always', kind: 'allow_always', name: 'always' }]);
});

test('a mode agy announces itself other than default takes the session out of full', async t => {
  const { request, messages, sessionId, reached } = await session(t);
  await request('session/set_mode', { sessionId, modeId: 'full' });
  await request('fake/mode', { sessionId, modeId: 'plan' });
  assert.equal(modeOf(messages.at(-1)), 'plan');
  await reached();
});

test('full of one session does not reach another', async t => {
  const { request, messages, sessionId, reached, allowed } = await session(t);
  const other = (await request('session/new', { cwd: '/work' })).sessionId;
  await request('session/set_mode', { sessionId, modeId: 'full' });
  await request('session/set_mode', { sessionId: other, modeId: 'plan' });
  assert.deepEqual([messages.at(-1).params.sessionId, modeOf(messages.at(-1))], [other, 'plan'], 'the update of the other session is not rewritten');
  await reached(other);
  await allowed();
});

test('the entry ends on SIGTERM', async t => {
  const { p, request } = start(t);
  await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const started = Date.now();
  process.kill(p.pid, 'SIGTERM');
  assert.equal((await p.exited).code, 0);
  assert.ok(Date.now() - started < 2000);
});

// The entry's answer comes on its stdout and its log on its stderr: which of the two reaches the test first is not fixed.
function stderrHas(p, line) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { p.child.stderr.off('data', look); reject(new Error(`stderr never had ${line}: ${p.stderr}`)); }, 3000);
    const look = () => { if (p.stderr.includes(line)) { clearTimeout(timer); p.child.stderr.off('data', look); resolve(); } };
    p.child.stderr.on('data', look);
    look();
  });
}

test('the retry notice of agy does not reach Coda, the answer around it does, and the entry says it on its stderr', async t => {
  const { p, request, messages, sessionId } = await session(t);
  const text = update => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: update } });
  const notice = '\n⚠ API error (attempt 1): request failed: stream idle timeout (5m0s): context deadline exceeded\n';
  const updates = [text(notice), { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: notice } }, text(`答案\n${notice}`), text('后续正文')];
  await request('fake/updates', { sessionId, updates });
  const arrived = messages.filter(message => message.method === 'session/update').map(message => message.params.update);
  assert.deepEqual(arrived.filter(update => update.sessionUpdate !== 'current_mode_update'), updates.slice(1));
  await stderrHas(p, `agy 重试模型请求，提示不转给 Coda：${notice.trim()}`);
});
