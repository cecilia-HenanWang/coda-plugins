// relay 的「用的那台」：清单的接线入口，入口（照清单的 command 起）经 Unix socket 连上模块；接到那台的整条链路见 connect.test.mjs。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentProcess, clientCapabilities } from '../../helpers/agent.mjs';
import { createMockCoda } from '../../helpers/mock-coda.mjs';
import { pluginDir } from '../plugin.mjs';
import { activate, deactivate } from '../../../plugins/relay/main.mjs';
import { HOST } from '../../../plugins/relay/lib/host.mjs';
import { ADDRESS, RelayClient } from '../../../plugins/relay/lib/client.mjs';

const manifest = JSON.parse(readFileSync(join(pluginDir('relay'), 'package.json'), 'utf8'));
const [entrance] = manifest.contributes.agentEntrances;
const ENTRY = join(pluginDir('relay'), 'entrance.mjs');
const MACHINE = 'aaaaaaaa-0000-4000-8000-000000000001';
// 照 Coda 给接线入口的那组变量。
const TARGET = { CODA_AGENT_TARGET: 'bbbbbbbb-0000-4000-8000-000000000001', CODA_AGENT_TARGET_MACHINE: MACHINE, CODA_AGENT_TARGET_AGENT: 'codex',
  CODA_AGENT_TARGET_VIA_KIND: HOST, CODA_AGENT_TARGET_VIA_ID: 'host-1' };

const tracked = new Set();
// 照 Coda 那样起入口：`sh -c` 清单的 command，插件进程的那组环境变量加目标。
function start(state) {
  const p = new AgentProcess({ command: entrance.command, cwd: state,
    env: { ...process.env, ...TARGET, CODA_NODE: process.execPath, CODA_PLUGIN_PATH: pluginDir('relay'), CODA_PLUGIN_STATE: state } });
  tracked.add(p);
  return p;
}
const untrack = async () => { for (const p of tracked) { p.kill(); await p.exited; } tracked.clear(); };

test('the manifest declares a wiring entrance via relay/host@1 and no agent; it needs API Level 33 and reads no agent or machine records', () => {
  assert.equal(manifest.contributes.agents, undefined);
  assert.deepEqual(manifest.contributes.agentEntrances, [{ command: 'exec "$CODA_NODE" "$CODA_PLUGIN_PATH/entrance.mjs"', via: HOST }]);
  assert.equal(manifest.engines.coda, 33);
  assert.equal(manifest.version, '0.5.0');
  assert.deepEqual(manifest.uses, { 'coda/plugin@1': ['spawn-agent'] });
  assert.ok(manifest.files.includes('entrance.mjs'));
  assert.ok(existsSync(ENTRY));
});

test('the entry first sends its target, then passes bytes both ways unchanged, and exits non-zero with a reason once the module\'s end closes', async t => {
  const state = mkdtempSync(join(tmpdir(), 'relay-entry-')), dir = mkdtempSync(join(tmpdir(), 're-'));
  const socket = join(dir, 's'), server = createServer();
  await new Promise(resolve => server.listen(socket, resolve));
  writeFileSync(join(state, ADDRESS), socket);
  t.after(() => { server.close(); rmSync(state, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); });
  const child = spawn(process.execPath, [ENTRY], { env: { ...process.env, ...TARGET, CODA_PLUGIN_STATE: state } });
  // Closed: exited, and its stderr read to the end.
  const closed = once(child, 'close'), stderr = [];
  child.stderr.on('data', chunk => stderr.push(chunk));
  const [connection] = await once(server, 'connection');

  // Not lines, not text: a half line, a NUL, bytes that are not UTF-8.
  const target = Buffer.from(`${JSON.stringify({ relay: { target: TARGET.CODA_AGENT_TARGET, machine: MACHINE, agent: 'codex', via: { kind: HOST, id: 'host-1' } } })}\n`);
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
  const upward = collect(connection, target.length + up.length);
  child.stdin.write(up);
  assert.deepEqual(await upward, Buffer.concat([target, up]));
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

// The module answers it (that machine cannot be reached here: no openStream), so the entry did reach it.
const reached = async state => {
  const p = start(state), { error } = await p.request('initialize', { protocolVersion: 1, clientCapabilities: clientCapabilities() });
  assert.match(error.message, new RegExp(`连不上 ${MACHINE} 上的 codex`));
  return p;
};

test('the entry reaches the module from a state directory whose path is too long for a socket', async t => {
  const base = mkdtempSync(join(tmpdir(), 'relay-long-')), state = join(base, 'a'.repeat(100), 'b'.repeat(100));
  mkdirSync(state, { recursive: true });
  assert.ok(Buffer.byteLength(join(state, 'agent.sock')) > 104);
  const coda = createMockCoda({ plugin: { id: 'relay', state, protocols: manifest.contributes.protocols } });
  await activate(coda.coda);
  t.after(async () => { await untrack(); await deactivate(); coda.close(); rmSync(base, { recursive: true, force: true }); });
  const p = await reached(state);
  assert.notEqual((await p.exited).code, 0);
});

test('a module stopping removes only its own socket: an entry started after it reaches the next one', async t => {
  const state = mkdtempSync(join(tmpdir(), 'relay-gen-')), coda = createMockCoda({ plugin: { id: 'relay', state } });
  const first = new RelayClient(coda.coda), second = new RelayClient(coda.coda);
  t.after(async () => { await untrack(); await first.stop(); await second.stop(); coda.close(); rmSync(state, { recursive: true, force: true }); });
  await first.start();
  await second.start();
  assert.notEqual(first.socket, second.socket);
  await first.stop();
  await reached(state);
});
