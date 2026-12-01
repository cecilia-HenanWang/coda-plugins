// This machine's side of `feishu-cli`: the module's private socket (lib/ipc.mjs, started by main.mjs) and the wrapper on the
// session's PATH (scripts/cli.mjs, lib/cli-runner.mjs): what it refuses, what it runs with no lease, and how it runs the native
// CLI — a stand-in script here that writes down the HOME, the Feishu variables, the directory and the arguments it got — with
// an empty HOME of its own and the lease's credentials, passing its exit and its signal through. No network, no real feishu-cli.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMockCoda } from '../../helpers/mock-coda.mjs';
import { manifest, pluginEnv } from '../command.mjs';
import { pluginDir } from '../plugin.mjs';
import { activate, deactivate } from '../../../plugins/feishu/main.mjs';
import { recordKey } from '../../../plugins/feishu/lib/config.mjs';
import { classify, parseArgs, resolveAccount } from '../../../plugins/feishu/lib/cli-runner.mjs';
import { ADDRESS, AccountIpcServer, ipcRequest } from '../../../plugins/feishu/lib/ipc.mjs';
import { KIND, MAX_LINE, said } from '../../../plugins/feishu/lib/wire.mjs';
import { writeToken } from '../../../plugins/feishu/lib/store.mjs';

const SECRET = 'app-secret-value', ACCESS = 'u-access-token';
const LEASE = { account: 'work', accessToken: ACCESS, expiresAt: Date.parse('2030-01-01T02:00:00Z'), baseUrl: 'https://open.larksuite.com', appId: 'cli_a',
  appSecret: SECRET, userName: '张三', host: 'mac-host' };
const STATUS = { account: 'work', host: 'mac-host', local: false, site: 'https://open.feishu.cn', state: 'ready', userName: '张三', online: true, expiresAt: LEASE.expiresAt };

async function root(t) {
  const dir = await mkdtemp(join(tmpdir(), 'coda-feishu-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const mode = path => statSync(path).mode & 0o777;

test('the module opens a 0600 socket named by a 0600 ipc.json, answers lease and status through it, and takes both away on stopping', async t => {
  const dir = await root(t), state = join(dir, 'state');
  await mkdir(state);
  const settings = { 'feishu.host': true, 'feishu.accounts': { work: { appId: 'cli_a' } } };
  writeToken({ alias: 'work', appId: 'cli_a', baseUrl: 'https://open.feishu.cn', accessToken: ACCESS, refreshToken: 'r-x', expiresAt: Date.now() + 3600_000,
    refreshExpiresAt: null, scope: '', user: { name: '张三' }, updatedAt: 0, refreshFailure: null }, state);
  const mock = createMockCoda({ plugin: { id: 'feishu', state, protocols: manifest('feishu').contributes.protocols }, settings });
  await mock.coda.replace(KIND, [{ key: recordKey('work'), spec: { account: 'work', appId: 'cli_a', site: 'https://open.feishu.cn', state: 'ready', userName: '张三', sessionVersion: '', secretVersion: '' } }]);
  await activate(mock.coda, { hub: { readSecrets: async () => ({ work: SECRET }) } });
  t.after(async () => { await deactivate(); mock.close(); });
  const address = join(state, ADDRESS), { socket } = JSON.parse(readFileSync(address, 'utf8'));
  assert.equal(mode(address), 0o600);
  assert.equal(mode(socket), 0o600);
  assert.equal(mode(dirname(socket)), 0o700);
  assert.ok(Buffer.byteLength(socket) < 104, 'short enough for a socket on macOS');
  const lease = await ipcRequest(state, { op: 'lease' });
  assert.deepEqual([lease.account, lease.accessToken, lease.appSecret, lease.host], ['work', ACCESS, SECRET, 'local']);
  const status = await ipcRequest(state, { op: 'status', account: 'work' });
  assert.equal(status.online, true); assert.equal(status.local, true);
  assert.ok(!JSON.stringify(status).includes(ACCESS) && !JSON.stringify(status).includes(SECRET));
  await assert.rejects(ipcRequest(state, { op: 'lease', account: 'ghost' }), error => error.code === 'no_account' && /ghost/.test(error.message));
  await assert.rejects(ipcRequest(state, { op: 'other' }), { code: 'invalid_input' });
  await assert.rejects(ipcRequest(state, { op: 'lease', account: 3 }), { code: 'invalid_input' });
  // A settings change forgets the leases kept.
  await mock.setSettings({ ...settings, 'feishu.host': false });
  await assert.rejects(ipcRequest(state, { op: 'lease', account: 'work' }), { code: 'not_host' });
  await deactivate();
  assert.equal(existsSync(address), false);
  assert.equal(existsSync(dirname(socket)), false);
  await assert.rejects(ipcRequest(state, { op: 'status' }), { code: 'service_down' });
});

test('the socket refuses a line over the limit, and stopping leaves an ipc.json the next generation wrote', async t => {
  const dir = await root(t), state = join(dir, 'state');
  await mkdir(state);
  const server = new AccountIpcServer(state, { lease: async () => LEASE, status: async () => { throw new Error('inner detail'); } });
  await server.start();
  await assert.rejects(ipcRequest(state, { op: 'status' }), error => error.code === 'internal' && !/inner/.test(error.message));
  await assert.rejects(ipcRequest(state, { op: 'lease', pad: 'x'.repeat(MAX_LINE) }), { code: 'too_large' });
  await writeFile(join(state, ADDRESS), JSON.stringify({ socket: '/elsewhere.sock' }));
  await server.stop();
  assert.equal(JSON.parse(readFileSync(join(state, ADDRESS), 'utf8')).socket, '/elsewhere.sock');
});

test('the command line is read past global flags: what keeps credentials of its own is refused, status and local commands are told apart', () => {
  assert.deepEqual(parseArgs(['-o', 'json', '--debug', 'auth', 'status']), { words: ['auth', 'status'], flags: new Map([['-o', 'json'], ['--debug', true]]) });
  assert.deepEqual(parseArgs(['--output=json', '-ojson', 'doc', '--', '-x']).words, ['doc', '-x']);
  const kinds = {
    blocked: [['auth', 'login'], ['-o', 'json', 'auth', 'login'], ['--debug', '--error-format', 'json', 'auth', 'refresh'], ['auth', 'logout'], ['auth', 'token'],
      ['profile'], ['profile', 'list'], ['--format', 'json', 'profile', 'use', 'x'], ['config', 'init'], ['config', 'set', 'a', 'b'], ['config', 'get', 'app_id'],
      ['config', 'get', 'user_access_token'], ['config', 'get', 'app_secret'], ['-o', 'json', 'config', 'get', 'app_secret'], ['config'], ['config', '--help'], ['update'], ['update', '--check'],
      ['--profile', 'x', 'doc', 'get', 'id'], ['doc', 'get', '--profile=x'], ['--user-access-token', 't', 'doc'], ['msg', 'send', '--bot-app-id', 'a'],
      ['--bot-app-secret=s', 'skills', 'list'], ['--config', '/tmp/c.yaml', 'doc'], ['auth', 'login', '--help']],
    status: [['auth', 'status'], ['-o', 'json', 'auth', 'status'], ['--debug', 'auth', 'status', '--json']],
    local: [[], ['-h'], ['--help'], ['help', 'doc'], ['-v'], ['--version'], ['version'], ['skills', 'list'], ['skills', 'read', 'feishu-cli-docs'], ['schema', 'im.message.create'],
      ['completion', 'zsh'], ['doc', 'get', '--help'], ['--debug', 'skills', 'list'], ['doc', 'get', '-h'], ['doc', 'get', '--help=true'], ['-o', 'json', '--help'],
      ['msg', 'send', '--text=x', '--help'], ['doc', 'get', '-ojson', '--help'], ['doc', 'get', '--debug', '--help'], ['doc', 'get', '-o', 'json', '--help'],
      ['msg', 'send', '--help=false', '--help']],
    lease: [['doc', 'get', 'id'], ['-o', 'json', 'msg', 'send'], ['auth', 'check'], ['api', 'GET', '/open-apis/x'],
      // A help flag that is an option's value, said false, or after `--` is the command's own.
      ['msg', 'send', '--text', '--help'], ['msg', 'send', '--text', '-h'], ['msg', 'send', '--help=false'], ['msg', 'send', '-h=false'], ['msg', 'send', '--', '--help'],
      ['doc', 'get', '-o', '--help'], ['--help=false', 'doc', 'get'], ['doc', 'get', 'id', '-v'],
      // Help asked for and taken back later.
      ['msg', 'send', '--help', '--help=false'], ['msg', 'send', '-h', '-h=false'], ['--help', '--help=false', 'msg', 'send'], ['-h', 'msg', 'send', '--help=false']],
  };
  for (const [kind, lines] of Object.entries(kinds)) for (const argv of lines) assert.equal(classify(argv).kind, kind, argv.join(' '));
  assert.equal(classify(['-o', 'json', 'auth', 'status']).json, true);
  assert.equal(classify(['auth', 'status', '--output', 'json']).json, true);
  assert.equal(classify(['auth', 'status']).json, false);
  for (const argv of kinds.blocked) assert.match(classify(argv).message, /Coda/, argv.join(' '));
});

test('the account is CODA_FEISHU_ACCOUNT, else feishu.account of the settings Coda resolved (\'\' when they name none), else left to the module', () => {
  assert.equal(resolveAccount({ CODA_FEISHU_ACCOUNT: ' side ', CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': 'tagged' }) }), 'side');
  assert.equal(resolveAccount({ CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': ' tagged ' }) }), 'tagged');
  assert.equal(resolveAccount({ CODA_FEISHU_ACCOUNT: '  ', CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': '' }) }), '', 'resolved to none: said so');
  assert.equal(resolveAccount({ CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': '  ' }) }), '');
  assert.equal(resolveAccount({ CODA_FEISHU_ACCOUNT: '  ', CODA_PLUGIN_SETTINGS: '{}' }), '', 'settings resolved without it: none, not the machine\'s');
  for (const settings of [undefined, 'not json', '[]', 'null']) assert.equal(resolveAccount({ CODA_PLUGIN_SETTINGS: settings }), undefined, settings);
});

// A machine where feishu-cli runs: its state with a stand-in native CLI, a socket answering as `target` does, and `run(argv)`, the
// wrapper as a session runs it. `target.asked` records what it was asked.
async function machine(t, { target = {}, binary = true } = {}) {
  const dir = await root(t), state = join(dir, 'state'), out = join(dir, 'seen.txt'), cwd = join(dir, 'work dir');
  await mkdir(join(state, 'bin'), { recursive: true }); await mkdir(cwd);
  // A config.yaml of the caller's directory, which the native CLI would read without --config.
  await writeFile(join(cwd, 'config.yaml'), 'app_id: cli_from_cwd\napp_secret: cwd-secret\n');
  if (binary) {
    await writeFile(join(state, 'bin', 'feishu-cli'), `#!/bin/sh
{ printf 'HOME=%s\\n' "$HOME"; printf 'CONFIG_DIR=%s\\n' "$FEISHU_CLI_CONFIG_DIR"; printf 'PWD=%s\\n' "$(pwd)"
  for name in FEISHU_USER_ACCESS_TOKEN FEISHU_APP_ID FEISHU_APP_SECRET FEISHU_BASE_URL FEISHU_PROFILE FEISHU_CONFIG; do eval "printf '%s=%s\\n' $name \\"\\\${$name-unset}\\""; done
  for arg in "$@"; do printf 'ARG=%s\\n' "$arg"; done
  ls -A "$HOME" | sed 's/^/HOME_ENTRY=/'; } > "$FAKE_OUT"
[ -n "$FAKE_SIGNAL" ] && kill -"$FAKE_SIGNAL" $$
exit \${FAKE_EXIT:-0}
`);
    await chmod(join(state, 'bin', 'feishu-cli'), 0o755);
  }
  const asked = [];
  const server = new AccountIpcServer(state, {
    lease: async account => { asked.push(['lease', account]); if (target.lease) return target.lease(account); return LEASE; },
    status: async account => { asked.push(['status', account]); return target.status ? target.status(account) : STATUS; },
  });
  await server.start();
  t.after(() => server.stop());
  const run = (argv, extra = {}) => new Promise((resolve, reject) => {
    const env = pluginEnv('feishu', { CODA_PLUGIN_STATE: state, CODA_PLUGIN_SETTINGS: '{}', FAKE_OUT: out,
      FEISHU_APP_ID: 'caller-app', FEISHU_APP_SECRET: 'caller-secret', FEISHU_PROFILE: 'caller', FEISHU_CONFIG: '/caller', FEISHU_USER_ACCESS_TOKEN: 'caller-token', ...extra });
    const child = spawn(process.execPath, [join(pluginDir('feishu'), 'scripts/cli.mjs'), ...argv], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [], stderr = [];
    child.stdout.on('data', chunk => stdout.push(chunk)); child.stderr.on('data', chunk => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      const seen = existsSync(out) ? Object.groupBy(readFileSync(out, 'utf8').trim().split('\n').map(line => line.split(/=(.*)/s)), ([name]) => name) : null;
      rm(out, { force: true }).then(() => resolve({ code, signal, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(),
        seen: seen && Object.fromEntries(Object.entries(seen).map(([name, list]) => [name, name === 'ARG' || name === 'HOME_ENTRY' ? list.map(([, v]) => v) : list[0][1]])) }));
    });
  });
  return { state, cwd, run, asked };
}

test('a business command runs the native CLI in the caller\'s directory with an empty HOME and config, its own config directory and the lease\'s credentials only', async t => {
  const m = await machine(t);
  const ran = await m.run(['-o', 'json', 'doc', 'get', 'doc id', '--flag=x'], { CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': 'tagged' }), FAKE_EXIT: '7' });
  assert.equal(ran.code, 7, ran.stderr);
  assert.deepEqual(m.asked, [['lease', 'tagged']]);
  const home = join(m.state, 'isolated-home');
  assert.equal(ran.seen.HOME, home); assert.equal(mode(home), 0o700);
  assert.deepEqual(ran.seen.HOME_ENTRY, ['config.yaml'], 'HOME holds only the empty config: no .feishu-cli/token.json');
  const config = join(home, 'config.yaml');
  assert.equal(readFileSync(config, 'utf8'), ''); assert.equal(mode(config), 0o600);
  assert.equal(ran.seen.CONFIG_DIR, join(m.state, 'cli-cache'));
  assert.equal(realpathSync(ran.seen.PWD), realpathSync(m.cwd));
  assert.deepEqual([ran.seen.FEISHU_USER_ACCESS_TOKEN, ran.seen.FEISHU_APP_ID, ran.seen.FEISHU_APP_SECRET, ran.seen.FEISHU_BASE_URL], [ACCESS, 'cli_a', SECRET, 'https://open.larksuite.com']);
  assert.deepEqual([ran.seen.FEISHU_PROFILE, ran.seen.FEISHU_CONFIG], ['unset', 'unset']);
  assert.deepEqual(ran.seen.ARG, ['--config', config, '-o', 'json', 'doc', 'get', 'doc id', '--flag=x'], 'pointed at the empty config, not the directory\'s');
  assert.ok(existsSync(join(m.cwd, 'config.yaml')), 'the caller\'s directory is left as it is');
  assert.ok(!ran.stdout.includes(ACCESS) && !ran.stderr.includes(ACCESS) && !ran.stderr.includes(SECRET));
  // CODA_FEISHU_ACCOUNT comes first; settings that name none, the module is told so; with no settings, the module chooses.
  await m.run(['doc', 'get', 'x'], { CODA_FEISHU_ACCOUNT: 'side', CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': 'tagged' }) });
  await m.run(['doc', 'get', 'x'], { CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': '' }) });
  await m.run(['doc', 'get', 'x'], { CODA_PLUGIN_SETTINGS: undefined });
  assert.deepEqual(m.asked.slice(1), [['lease', 'side'], ['lease', ''], ['lease', undefined]]);
  // A help flag that is an option's value, said false, taken back or after `--` is no help: a lease is asked for.
  for (const argv of [['msg', 'send', '--text', '--help'], ['msg', 'send', '--help=false'], ['msg', 'send', '--', '--help'], ['msg', 'send', '--help', '--help=false'],
    ['--help', '--help=false', 'msg', 'send']]) {
    const ran = await m.run(argv);
    assert.equal(ran.code, 0, ran.stderr); assert.equal(ran.seen.FEISHU_USER_ACCESS_TOKEN, ACCESS, argv.join(' '));
  }
  assert.equal(m.asked.length, 9);
  // Ended by a signal, the wrapper ends by it too.
  const killed = await m.run(['doc', 'get', 'x'], { FAKE_SIGNAL: 'TERM' });
  assert.deepEqual([killed.code, killed.signal], [null, 'SIGTERM']);
});

test('help, versions, skills, schemas and completions run with no lease and none of the caller\'s credentials', async t => {
  const m = await machine(t, { target: { lease: () => { throw said('不该领租约', 'x'); } } });
  for (const argv of [[], ['--help'], ['-v'], ['skills', 'list'], ['skills', 'read', 'feishu-cli-docs'], ['schema'], ['completion', 'zsh'], ['doc', '--help'], ['doc', 'get', '--help']]) {
    const ran = await m.run(argv);
    assert.equal(ran.code, 0, `${argv.join(' ')}: ${ran.stderr}`);
    assert.deepEqual(ran.seen.ARG, ['--config', join(m.state, 'isolated-home', 'config.yaml'), ...argv]);
    assert.equal(ran.seen.HOME, join(m.state, 'isolated-home'));
    for (const name of ['FEISHU_USER_ACCESS_TOKEN', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_BASE_URL', 'FEISHU_PROFILE', 'FEISHU_CONFIG']) assert.equal(ran.seen[name], 'unset', name);
  }
  assert.deepEqual(m.asked, []);
});

test('a refused command, a lease that cannot be had or a native CLI not installed fails with the reason and runs nothing', async t => {
  const m = await machine(t, { target: { lease: () => { throw said('空间里有多个飞书账号（a、b）：请在飞书插件设置「默认账号」（feishu.account）里填要用的别名', 'ambiguous_account'); } } });
  for (const argv of [['-o', 'json', 'auth', 'login'], ['profile', 'list'], ['--profile', 'x', 'doc', 'get'], ['update'], ['config', 'init'],
    ['config', 'get', 'user_access_token'], ['config', 'get', 'app_secret'], ['-o', 'json', 'config', 'get', 'app_id']]) {
    const ran = await m.run(argv);
    assert.equal(ran.code, 1, argv.join(' ')); assert.equal(ran.seen, null, 'the native CLI did not run'); assert.match(ran.stderr, /^feishu-cli：.*Coda/);
  }
  const ambiguous = await m.run(['doc', 'get', 'x']);
  assert.equal(ambiguous.code, 1); assert.equal(ambiguous.seen, null); assert.match(ambiguous.stderr, /多个飞书账号.*feishu\.account/);
  const bare = await machine(t, { binary: false });
  const missing = await bare.run(['doc', 'get', 'x']);
  assert.equal(missing.code, 1); assert.match(missing.stderr, /还没装好原生 feishu-cli/); assert.deepEqual(bare.asked, []);
  assert.deepEqual(m.asked.map(([op]) => op), ['lease']);
});

test('auth status says what Coda routes this directory to, as text or JSON, and never a token or a secret', async t => {
  const m = await machine(t);
  const text = await m.run(['--debug', 'auth', 'status'], { CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': 'work' }) });
  assert.equal(text.code, 0, text.stderr); assert.equal(text.seen, null);
  assert.match(text.stdout, /飞书账号：work/); assert.match(text.stdout, /托管机：mac-host/); assert.match(text.stdout, /登录用户：张三/); assert.match(text.stdout, /站点：飞书/);
  assert.match(text.stdout, /状态：可用/);
  const asJson = await m.run(['-o', 'json', 'auth', 'status']);
  assert.deepEqual(JSON.parse(asJson.stdout), STATUS);
  assert.deepEqual(m.asked, [['status', 'work'], ['status', '']]);
  for (const ran of [text, asJson]) assert.ok(!ran.stdout.includes(ACCESS) && !ran.stdout.includes(SECRET));
  const down = await machine(t, { target: { status: () => ({ ...STATUS, online: false, expiresAt: undefined, error: { code: 'unreachable', message: '飞书托管机「mac-host」暂时连不上（超时）' } }) } });
  const offline = await down.run(['auth', 'status']);
  assert.equal(offline.code, 1); assert.match(offline.stdout, /不可用（飞书托管机「mac-host」暂时连不上/);
  // No module running: said so.
  await rm(join(m.state, ADDRESS));
  const gone = await m.run(['auth', 'status']);
  assert.equal(gone.code, 1); assert.match(gone.stderr, /飞书插件没有运行/);
  assert.deepEqual(readdirSync(m.state), ['bin'], 'status writes nothing here');
});

// `feishu-cli` run as a session runs it, against the module running in this process (so not synchronously).
const cli = (state, argv) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [join(pluginDir('feishu'), 'scripts/cli.mjs'), ...argv],
    { env: pluginEnv('feishu', { CODA_PLUGIN_STATE: state, CODA_PLUGIN_SETTINGS: JSON.stringify({ 'feishu.account': 'work' }) }), stdio: ['ignore', 'pipe', 'pipe'] });
  const out = [], err = [];
  child.stdout.on('data', chunk => out.push(chunk)); child.stderr.on('data', chunk => err.push(chunk));
  child.on('error', reject);
  child.on('close', code => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
});

test('what Feishu wrote in a failed renewal reaches neither the socket, auth status nor the CLI', async t => {
  const MARKER = 'UPSTREAM-MARKER-u-injected-token';
  const dir = await root(t), state = join(dir, 'state');
  await mkdir(join(state, 'bin'), { recursive: true });
  await writeFile(join(state, 'bin', 'feishu-cli'), '#!/bin/sh\nexit 0\n');
  await chmod(join(state, 'bin', 'feishu-cli'), 0o755);
  const settings = { 'feishu.host': true, 'feishu.accounts': { work: { appId: 'cli_a' } } };
  writeToken({ alias: 'work', appId: 'cli_a', baseUrl: 'https://open.feishu.cn', accessToken: ACCESS, refreshToken: 'r-x', expiresAt: Date.now() + 60_000,
    refreshExpiresAt: null, scope: '', user: { name: '张三' }, updatedAt: 0, refreshFailure: null, session: 's1' }, state);
  const mock = createMockCoda({ plugin: { id: 'feishu', state, protocols: manifest('feishu').contributes.protocols }, settings });
  await mock.coda.replace(KIND, [{ key: recordKey('work'), spec: { account: 'work', appId: 'cli_a', site: 'https://open.feishu.cn', state: 'ready', userName: '张三', sessionVersion: 's1', secretVersion: '' } }]);
  const fetch = async () => new Response(JSON.stringify({ code: 99991400, msg: MARKER, error: MARKER, error_description: MARKER }), { status: 400 });
  await activate(mock.coda, { hub: { readSecrets: async () => ({ work: SECRET }), fetch } });
  t.after(async () => { await deactivate(); mock.close(); });
  await assert.rejects(ipcRequest(state, { op: 'lease', account: 'work' }), error => error.code === 'rejected' && /^飞书拒绝/.test(error.message) && !error.message.includes(MARKER));
  const status = await ipcRequest(state, { op: 'status', account: 'work' });
  assert.equal(status.online, false); assert.ok(!JSON.stringify(status).includes(MARKER));
  for (const argv of [['doc', 'get', 'x'], ['auth', 'status'], ['-o', 'json', 'auth', 'status']]) {
    const ran = await cli(state, argv);
    assert.equal(ran.code, 1, argv.join(' '));
    for (const text of [ran.stdout, ran.stderr]) assert.ok(!text.includes(MARKER) && !text.includes(ACCESS) && !text.includes(SECRET), argv.join(' '));
  }
  assert.match((await cli(state, ['doc', 'get', 'x'])).stderr, /^feishu-cli：飞书拒绝为飞书账号「work」续期/);
});
