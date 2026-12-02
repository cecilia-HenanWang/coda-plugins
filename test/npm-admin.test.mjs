import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  FILES, finish, main, pollStep, preflight, readState, runCli, unpackSecretHandles, verifyBootstrap, writeAbort, writeState,
} from '../scripts/npm-admin.mjs';

const FAKE = fileURLToPath(new URL('./fixtures/fake-npm-admin-cli.mjs', import.meta.url));
const BPMN = fileURLToPath(new URL('../.coda/workflows/npm-admin.bpmn', import.meta.url));
const NAME = '@coda-console/foo';
const REG = ['--registry=https://registry.npmjs.org', '--@coda-console:registry=https://registry.npmjs.org'];
const VERSION_URL = 'https://registry.npmjs.org/@coda-console%2Ffoo/1.2.3';
const temp = () => mkdtempSync(join(tmpdir(), 'npm-admin-test-'));
const notFound = { status: 404 };
const json = data => ({ status: 200, json: async () => data });

// 按地址依次给出响应，用完后一直给最后一个。
function fakeFetch(routes) {
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    const list = routes[url];
    if (!list) return notFound;
    return list.length > 1 ? list.shift() : list[0];
  };
  return { fetch, calls };
}

test('unpackSecretHandles 只放行两个 memory: 句柄，报错不带原值', () => {
  assert.deepEqual(unpackSecretHandles('{"username":"memory:abc/username","password":"memory:abc/password"}'),
    { username: 'memory:abc/username', password: 'memory:abc/password' });
  assert.throws(() => unpackSecretHandles('{"username":"memory:a"}'), /缺少 password/);
  assert.throws(() => unpackSecretHandles('{"username":"","password":"memory:b"}'), /缺少 username/);
  for (const bad of ['hunter2', '/Users/me/.secrets/password', 'secret:once-1', 'memory:', 'memory:a b'])
    assert.throws(() => unpackSecretHandles(JSON.stringify({ username: 'memory:a', password: bad })), error => {
      assert.match(error.message, /password 不是 memory: 句柄/);
      assert.ok(!error.message.includes('hunter2'));
      return true;
    });
  for (const dirty of ['{username:', '', 'null', '["memory:a","memory:b"]'])
    assert.throws(() => unpackSecretHandles(dirty), /不是合法的 JSON|不是对象/);
});

test('unpack-secrets 只把句柄写进 GITHUB_OUTPUT，并记下已有凭据', async t => {
  t.mock.method(console, 'log', () => {});
  const artifacts = temp(), output = join(temp(), 'output');
  writeFileSync(output, '');
  await main(['unpack-secrets'], { CODA_ARTIFACTS: artifacts, GITHUB_OUTPUT: output, SECRETS: '{"username":"memory:x/u","password":"memory:x/p"}' });
  assert.equal(readFileSync(output, 'utf8'), 'username=memory:x/u\npassword=memory:x/p\n');
  assert.equal(readState(join(artifacts, 'npm-admin'), FILES.state).credentials, true);
});

test('preflight：bootstrap 只认本仓公开包；deprecate 校验规则与 registry 现状', async () => {
  const list = () => [{ dir: '/plugins/foo', manifest: { name: NAME, version: '1.2.3' } }];
  const missing = fakeFetch({});
  assert.deepEqual(await preflight({ mode: 'bootstrap', name: NAME }, { fetch: missing.fetch, list }), { needs_write: true, version: '1.2.3', registry: 'missing' });
  assert.deepEqual(missing.calls, [VERSION_URL]);
  await assert.rejects(preflight({ mode: 'bootstrap', name: '@coda-console/nope' }, { fetch: missing.fetch, list }), /不在本仓公开包清单/);
  await assert.rejects(preflight({ mode: 'bootstrap', name: NAME, version: '9.9.9' }, { fetch: missing.fetch, list }), /只能是 .* 1\.2\.3/);
  await assert.rejects(preflight({ mode: 'publish', name: NAME }, { fetch: missing.fetch, list }), /mode 只能是/);

  const live = fakeFetch({ [VERSION_URL]: [json({ version: '1.2.3' })] });
  assert.deepEqual(await preflight({ mode: 'deprecate', name: NAME, version: '1.2.3', message: '请升级' }, { fetch: live.fetch }),
    { needs_write: true, version: '1.2.3', registry: 'published' });
  const done = fakeFetch({ [VERSION_URL]: [json({ version: '1.2.3', deprecated: '请升级' })] });
  assert.deepEqual(await preflight({ mode: 'deprecate', name: NAME, version: '1.2.3', message: ' 请升级 ' }, { fetch: done.fetch }),
    { needs_write: false, version: '1.2.3', registry: 'deprecated' });
  await assert.rejects(preflight({ mode: 'deprecate', name: NAME, version: '1.2.3', message: '请升级' }, { fetch: missing.fetch }), /不存在/);
  for (const [name, version, message, error] of [['foo', '1.2.3', 'm', /package/], [NAME, '^1.2.3', 'm', /semver/], [NAME, '1.2.3+b', 'm', /semver/], [NAME, '1.2.3', '  ', /message/]])
    await assert.rejects(preflight({ mode: 'deprecate', name, version, message }, { fetch: live.fetch }), error);
});

async function until(check, what) {
  for (let i = 0; i < 400; i++) { const value = check(); if (value) return value; await delay(25); }
  throw new Error(`等不到 ${what}`);
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// 假 npm 是一个可执行的 sh 包装（PTY 里经 script 启动），假 publish-npm.mjs 直接用 node 跑。
function cliHarness(scenario) {
  const artifacts = temp(), dir = join(artifacts, 'npm-admin'), tmpRoot = temp(), bin = temp(), log = join(bin, 'calls.log');
  writeFileSync(log, '');
  const npm = join(bin, 'npm');
  writeFileSync(npm, `#!/bin/sh\nexec '${process.execPath}' '${FAKE}' npm "$@"\n`);
  chmodSync(npm, 0o755);
  const options = {
    dir, tmpRoot, npm, publish: [process.execPath, FAKE, 'publish'], watchMs: 25, killGrace: 1000,
    env: { ...process.env, FAKE_LOG: log, FAKE_SCENARIO: scenario },
  };
  const calls = () => readFileSync(log, 'utf8').trim().split('\n');
  const leaked = () => readdirSync(artifacts, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && readFileSync(join(entry.parentPath, entry.name), 'utf8').includes('npm_FAKETOKEN')).map(entry => entry.name);
  // PTY 挂断后子进程由 SIGHUP 结束，给它一点时间被回收。
  const dead = () => until(() => !alive(Number(readFileSync(`${log}.pid`, 'utf8'))), '子进程退出');
  return { artifacts, dir, tmpRoot, log, options, calls, leaked, dead };
}

test('假写操作守 npm otplease 的 TTY 契约：没有 PTY 就以 EOTP 失败、不给授权链接', () => {
  const log = join(temp(), 'calls.log');
  const result = spawnSync(process.execPath, [FAKE, 'publish', '--bootstrap'], { encoding: 'utf8', env: { ...process.env, FAKE_LOG: log } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EOTP/);
  assert.doesNotMatch(result.stdout, /Authenticate your account at/);
  assert.match(readFileSync(log, 'utf8'), /tty=false/);
});

test('run-cli 在同一隔离 npmrc 下登录、写操作，记下两条授权链接，最后 logout 并删掉临时目录', async () => {
  const h = cliHarness('ok');
  const running = runCli({ mode: 'bootstrap', name: NAME }, h.options);
  const login = await until(() => readState(h.dir, FILES.auth), 'auth-url.json');
  assert.deepEqual(login, { seq: 1, url: 'https://www.npmjs.com/login?next=/login/cli/login-1', phase: 'login' });
  writeFileSync(`${h.log}.release`, '');
  const result = await running;
  assert.deepEqual(result, { ok: true, exitCode: 0, error: null, phase: 'bootstrap' });
  assert.deepEqual(readState(h.dir, FILES.done), result);
  assert.deepEqual(readState(h.dir, FILES.auth), { seq: 2, url: 'https://www.npmjs.com/auth/cli/write-1', phase: 'write' });
  const [loginCall, publishCall, logoutCall] = h.calls();
  const npmrc = /--userconfig=(\S+)/.exec(loginCall)[1];
  assert.equal(loginCall, `login --auth-type=web --browser=false ${REG.join(' ')} --userconfig=${npmrc}`);
  assert.equal(publishCall, `publish --bootstrap --package ${NAME} userconfig=${npmrc} browser=false tty=true`, '写操作在真 PTY 里跑');
  assert.equal(logoutCall, `logout ${npmrc}`);
  assert.ok(!npmrc.startsWith(h.artifacts));
  assert.deepEqual(readdirSync(h.tmpRoot), [], '临时 npmrc 目录已删除');
  assert.deepEqual(h.leaked(), []);
});

test('注销较慢时 cli-done.json 先写出：浏览器分支照常结束，滞后的 browser-abort.json 也不改成失败', async () => {
  const h = cliHarness('slow');
  const running = runCli({ mode: 'deprecate', name: NAME, version: '1.2.3', message: 'm' }, h.options);
  await until(() => readState(h.dir, FILES.auth), 'auth-url.json');
  writeFileSync(`${h.log}.release`, '');
  const done = await until(() => readState(h.dir, FILES.done), 'cli-done.json');
  assert.deepEqual(done, { ok: true, exitCode: 0, error: null, phase: 'deprecate' });
  assert.equal(readdirSync(h.tmpRoot).length, 1, 'logout 还没结束，临时目录还在');

  // 浏览器分支已点过安全密钥、页面停在无法识别：远超 30 秒宽限也是 done，不是 abort。
  writeState(h.dir, FILES.state, { startedAt: 0, steps: 1, seq: 2, credentials: false, acted: true, asks: {} });
  let time = 0;
  const browser = { observe: async () => ({ state: 'unknown', reason: '结果页' }), open: async () => assert.fail('不重开链接') };
  assert.deepEqual(await pollStep({ dir: h.dir, browser, now: () => time, sleep: async ms => { time += 60_000 + ms; } }), { action: 'done', reason: 'npm CLI 已结束' });
  assert.equal(readState(h.dir, FILES.abort), null);

  writeAbort(h.dir, '滞后的宽限到期');
  assert.deepEqual(finish(h.dir), done);

  writeFileSync(`${h.log}.logout`, '');
  assert.deepEqual(await running, done);
  assert.match(h.calls().at(-1), /^logout /);
  assert.deepEqual(readdirSync(h.tmpRoot), [], 'logout 之后临时目录已删除');
});

test('run-cli 拒绝不是 www.npmjs.com 的授权链接', async () => {
  const h = cliHarness('evil');
  const result = await runCli({ mode: 'deprecate', name: NAME, version: '1.2.3', message: 'm' }, h.options);
  assert.equal(result.ok, false);
  assert.match(result.error, /授权链接不可信：地址主机必须是 www\.npmjs\.com/);
  assert.equal(readState(h.dir, FILES.auth), null);
  await h.dead();
  assert.match(h.calls().at(-1), /^logout /);
  assert.deepEqual(readdirSync(h.tmpRoot), []);
});

test('run-cli 见到 browser-abort.json 立即结束子进程、logout 并清理，不泄漏 token', async () => {
  const h = cliHarness('hang');
  const running = runCli({ mode: 'bootstrap', name: NAME }, h.options);
  await until(() => readState(h.dir, FILES.auth), 'auth-url.json');
  writeAbort(h.dir, '用户拒绝人机验证');
  const result = await running;
  assert.equal(result.ok, false);
  assert.equal(result.phase, 'login');
  assert.match(result.error, /浏览器侧中止：用户拒绝人机验证/);
  assert.deepEqual(readState(h.dir, FILES.done), result);
  await h.dead();
  assert.deepEqual(h.calls().map(line => line.split(' ')[0]), ['login', 'logout']);
  assert.deepEqual(readdirSync(h.tmpRoot), []);
  assert.deepEqual(h.leaked(), []);
});

test('run-cli 收到中止信号（SIGTERM）同样结束子进程并清理', async () => {
  const h = cliHarness('hang');
  const controller = new AbortController();
  const running = runCli({ mode: 'bootstrap', name: NAME }, { ...h.options, signal: controller.signal });
  await until(() => readState(h.dir, FILES.auth), 'auth-url.json');
  controller.abort(new Error('收到 SIGTERM，已停止'));
  assert.match((await running).error, /SIGTERM/);
  await h.dead();
  assert.deepEqual(readdirSync(h.tmpRoot), []);
});

// 假观测器：按顺序给出页面状态，用完后一直给最后一个；假时钟让 sleep 立即返回。
function pollHarness(pages, { onSleep } = {}) {
  const dir = join(temp(), 'npm-admin'), calls = [];
  let time = 0;
  const browser = {
    open: async url => { calls.push(['open', url]); },
    observe: async () => {
      const page = pages.length > 1 ? pages.shift() : pages[0];
      if (page instanceof Error) throw page;
      return { state: page, reason: `页面 ${page}` };
    },
    press: async button => { calls.push(['press', button]); },
    continuePasskey: async () => { calls.push(['continue']); },
  };
  const poll = () => pollStep({ dir, browser, now: () => time, sleep: async ms => { time += ms; onSleep?.(time); } });
  const auth = seq => writeState(dir, FILES.auth, { seq, url: `https://www.npmjs.com/login?next=/login/cli/${seq}`, phase: 'login' });
  return { dir, calls, poll, auth };
}

test('poll-step：Cloudflare 质询交给 verify-human', async () => {
  const h = pollHarness(['cloudflare-turnstile']);
  h.auth(1);
  assert.deepEqual(await h.poll(), { action: 'verify_human', reason: '页面 cloudflare-turnstile' });
  assert.deepEqual(h.calls, [['open', 'https://www.npmjs.com/login?next=/login/cli/1']]);
  assert.equal(readState(h.dir, FILES.state).seq, 1);
});

test('poll-step：首次登录要凭据，同一链接再回登录页放弃，新链接复用句柄', async () => {
  const h = pollHarness(['npm-login']);
  h.auth(1);
  assert.equal((await h.poll()).action, 'need_credentials');
  const again = await h.poll();
  assert.equal(again.action, 'abort');
  assert.match(readState(h.dir, FILES.abort).reason, /用户名或密码/);

  const second = pollHarness(['npm-login']);
  second.auth(1);
  assert.equal((await second.poll()).action, 'need_credentials');
  writeState(second.dir, FILES.state, { ...readState(second.dir, FILES.state), credentials: true });
  second.auth(2);
  assert.equal((await second.poll()).action, 'fill_login');
  assert.equal(second.calls.filter(([verb]) => verb === 'open').length, 2);
  assert.equal(readState(second.dir, FILES.abort), null);
});

test('poll-step：自己点安全密钥与 Passkey 继续，密码框就绪时交给系统代填', async () => {
  const h = pollHarness(['npm-security-key', 'passkey-confirm', 'passkey-password-ready']);
  h.auth(1);
  assert.equal((await h.poll()).action, 'system_auth');
  assert.deepEqual(h.calls.slice(1), [['press', 'Use security key'], ['continue']]);
});

test('poll-step：cli-done 出现就结束；动手后页面未知时宽限内 CLI 结束或给出新链接都照常推进', async () => {
  const done = pollHarness(['unknown']);
  writeState(done.dir, FILES.done, { ok: true, exitCode: 0, error: null, phase: 'deprecate' });
  assert.equal((await done.poll()).action, 'done');

  // 安全密钥在 t=3s 点下，t=6s 起页面无法识别，动手后宽限 30 秒；CLI 在 t≈20s 结束。
  let h;
  h = pollHarness(['npm-security-key', 'unknown'], { onSleep: time => {
    if (time > 20_000) writeState(h.dir, FILES.done, { ok: true, exitCode: 0, error: null, phase: 'bootstrap' });
  } });
  h.auth(1);
  assert.equal((await h.poll()).action, 'done');
  assert.equal(readState(h.dir, FILES.abort), null);

  // 宽限内来了写操作的新链接：打开它，从新链接的页面继续。
  let next;
  next = pollHarness(['npm-security-key', 'unknown', 'unknown', 'unknown', 'cloudflare-turnstile'], { onSleep: time => { if (time > 6_500) next.auth(2); } });
  next.auth(1);
  assert.equal((await next.poll()).action, 'verify_human');
  assert.equal(readState(next.dir, FILES.state).seq, 2);
});

test('poll-step：动手后页面持续无法识别超过有界宽限就写 browser-abort.json', async () => {
  const h = pollHarness(['npm-security-key', 'unknown']);
  h.auth(1);
  assert.equal((await h.poll()).action, 'abort');
  assert.match(readState(h.dir, FILES.abort).reason, /授权动作后 30 秒内 CLI 既没有结束也没有给出新链接/);
});

test('poll-step：未知页面过了宽限、总时限到或观测出错都写 browser-abort.json', async () => {
  const unknown = pollHarness(['unknown']);
  unknown.auth(1);
  assert.equal((await unknown.poll()).action, 'abort');
  assert.match(readState(unknown.dir, FILES.abort).reason, /Safari 页面无法识别：页面 unknown/);

  const idle = pollHarness(['unknown']);
  assert.equal((await idle.poll()).action, 'abort');
  assert.match(readState(idle.dir, FILES.abort).reason, /超过 45 分钟/);

  const broken = pollHarness([new Error('没有辅助功能权限')]);
  broken.auth(1);
  assert.equal((await broken.poll()).action, 'abort');
  assert.match(readState(broken.dir, FILES.abort).reason, /没有辅助功能权限/);
});

const TARBALL = 'https://registry.npmjs.org/@coda-console/foo/-/foo-1.2.3.tgz';
const BYTES = Buffer.from('fake tarball');
const ready = (shasum = createHash('sha1').update(BYTES).digest('hex')) =>
  json({ version: '1.2.3', dist: { tarball: TARBALL, shasum, attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } } });
const tarball = { status: 200, arrayBuffer: async () => BYTES };

const HEAD = 'a'.repeat(40);
// 假 gh：run list 依次给出列表；workflow run 只给文本（新版带运行地址，旧版只有一句已创建）。
function fakeGh(lists, dispatched = '✓ Created workflow_dispatch event for publish.yml at main\n') {
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args.slice(0, 3).join(' '));
    if (args[0] === 'api') return { status: 0, stdout: `${HEAD}\n` };
    if (args[0] === 'run' && args[1] === 'list') return { status: 0, stdout: JSON.stringify(lists.length > 1 ? lists.shift() : lists[0]) };
    if (args[0] === 'workflow') return { status: 0, stdout: dispatched };
    return { status: 0, stdout: '' };
  };
  return { run, calls };
}

test('verify-bootstrap：复用进行中的 publish.yml，容忍传播延迟，核对 SHA-1 与 provenance 后试装', async t => {
  t.mock.method(console, 'log', () => {});
  const { fetch, calls } = fakeFetch({ [VERSION_URL]: [notFound, notFound, json({ version: '1.2.3', dist: { tarball: TARBALL, shasum: 'x' } }), ready()], [TARBALL]: [tarball] });
  const gh = fakeGh([[{ databaseId: 7, status: 'in_progress', event: 'push', headSha: HEAD }]]);
  const installed = [];
  await verifyBootstrap({ name: NAME, version: '1.2.3' }, { fetch, run: gh.run, sleep: async () => {}, install: async (...args) => installed.push(args) });
  assert.deepEqual(gh.calls, ['api repos/coda-console/coda-plugins/commits/main --jq', 'run list --repo', 'run watch 7']);
  assert.equal(calls.filter(url => url === VERSION_URL).length, 4);
  assert.deepEqual(installed, [[NAME, '1.2.3']]);
});

test('verify-bootstrap：没有进行中的运行就新触发 publish.yml，gh 只回一句文本时从列表找新运行', async t => {
  t.mock.method(console, 'log', () => {});
  const { fetch } = fakeFetch({ [VERSION_URL]: [notFound, ready()], [TARBALL]: [tarball] });
  const old = { databaseId: 5, status: 'completed', event: 'push', headSha: HEAD };
  const gh = fakeGh([[old], [old], [old, { databaseId: 9, status: 'queued', event: 'workflow_dispatch', headSha: HEAD }]]);
  await verifyBootstrap({ name: NAME, version: '1.2.3' }, { fetch, run: gh.run, sleep: async () => {}, install: async () => {} });
  assert.deepEqual(gh.calls, ['api repos/coda-console/coda-plugins/commits/main --jq', 'run list --repo', 'workflow run publish.yml', 'run list --repo', 'run list --repo', 'run watch 9']);
});

test('verify-bootstrap：旧 headSha 上进行中的运行不复用；gh workflow run 给出运行地址时直接用它的 ID', async t => {
  t.mock.method(console, 'log', () => {});
  const { fetch } = fakeFetch({ [VERSION_URL]: [notFound, ready()], [TARBALL]: [tarball] });
  const stale = { databaseId: 7, status: 'in_progress', event: 'push', headSha: 'b'.repeat(40) };
  const gh = fakeGh([[stale]], 'https://github.com/coda-console/coda-plugins/actions/runs/4242\n');
  await verifyBootstrap({ name: NAME, version: '1.2.3' }, { fetch, run: gh.run, sleep: async () => assert.fail('有运行地址就不必等列表'), install: async () => {} });
  assert.deepEqual(gh.calls, ['api repos/coda-console/coda-plugins/commits/main --jq', 'run list --repo', 'workflow run publish.yml', 'run watch 4242']);
});

test('verify-bootstrap：tarball 摘要与 dist.shasum 不符时报错，不试装', async () => {
  const { fetch } = fakeFetch({ [VERSION_URL]: [ready('0'.repeat(40))], [TARBALL]: [tarball] });
  const gh = fakeGh([[]]);
  let installed = false;
  await assert.rejects(verifyBootstrap({ name: NAME, version: '1.2.3' }, { fetch, run: gh.run, sleep: async () => {}, install: async () => { installed = true; } }), /SHA-1 .* 不符/);
  assert.deepEqual(gh.calls, [], '已上线时不碰 publish.yml');
  assert.equal(installed, false);
});

test('npm-admin.bpmn 只运行已合并提交，只调专用能力，不调 operate-desktop', () => {
  const bpmn = readFileSync(BPMN, 'utf8');
  assert.match(bpmn, /coda:mergedOnly="true"/);
  for (const element of ['verify-human', 'secret-request', 'secret-fill']) assert.match(bpmn, new RegExp(`calledElement="${element}"`));
  assert.doesNotMatch(bpmn, /operate-desktop/);
  assert.ok(existsSync(FAKE));
});
