import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  classifySnapshot, cliAuthId, compileHelper, createRunner, main, observeSafari, openAuthUrl, pressPasskeyContinue,
  pressWebButton, validateNpmAuthUrl, WEB_BUTTONS,
} from '../scripts/npm-browser.mjs';

// 本次 CLI 授权的标识，以及同站点另一个授权（别的窗口或标签页）的标识。
const ID = '0f6e2c1a-8b9d-4e3f-a1b2-c3d4e5f6a7b8', OTHER = '9a8b7c6d-5e4f-4a3b-b2c1-d0e9f8a7b6c5';
const NEXT = `?next=%2Flogin%2Fcli%2F${ID}`;
const HELPER = 'com.apple.AuthenticationServices.Helper';
const secureField = (extra = {}) => ({ role: 'AXTextField', subrole: 'AXSecureTextField', id: 'password', placeholder: null, label: 'Password', enabled: true, ...extra });
const userField = { role: 'AXTextField', subrole: null, id: 'username', placeholder: null, label: 'Username', enabled: true };
const button = title => ({ title, description: null });

function snapshot({ url = `https://www.npmjs.com/login${NEXT}`, web = {}, sheet = null, ...rest } = {}) {
  return {
    axTrusted: true, frontBundle: 'com.apple.Safari', safariRunning: true, windowTitle: 'npm | Sign In', url, webTitle: null,
    web: { embeddedAreas: [], checkboxes: [], textFields: [], buttons: [], ...web }, sheet, helperPids: [], ...rest,
  };
}
const loginPage = (over = {}) => snapshot({ web: { textFields: [userField, secureField()], buttons: [button('Sign In')] }, ...over });
const keyPage = (url = `https://www.npmjs.com/login/webauthn${NEXT}`) =>
  snapshot({ url, web: { buttons: [button('Close notification'), button('Use security key')] } });
const sheet = (over = {}) => ({ sheets: 1, texts: ['通过“Safari”的通行密钥登录“⁦npmjs.com⁩”？'], buttons: ['继续', '取消'], secureFields: [], choiceControls: 0, attachedToWindow: true, ...over });
const passkeyPage = (over = {}, page = {}) => snapshot({ url: `https://www.npmjs.com/login/webauthn${NEXT}`, helperPids: [123], sheet: sheet(over), ...page });
const helperPassword = (extra = {}) => ({ bundleId: HELPER, helperOwned: true, linkedToSafariWindow: true, enabled: true, ...extra });
const state = (value, id = ID) => classifySnapshot(value, id).state;

test('中英文 Cloudflare Turnstile 识别为 cloudflare-turnstile', () => {
  const zh = snapshot({ windowTitle: '请稍候…', web: { embeddedAreas: [{ description: '包含 Cloudflare 安全质询的小组件', title: null, rect: null }] } });
  const en = snapshot({ webTitle: 'Just a moment...', web: { embeddedAreas: [{ description: 'Widget containing a Cloudflare security challenge', title: null, rect: null }] } });
  const box = snapshot({ web: { checkboxes: [{ title: null, description: 'Verify you are human' }] } });
  const boxZh = snapshot({ web: { checkboxes: [{ title: '请验证您是真人', description: null }] } });
  for (const value of [zh, en, box, boxZh]) assert.equal(state(value), 'cloudflare-turnstile');
  assert.equal(state(snapshot({ windowTitle: 'Just a moment...' })), 'unknown');
  assert.equal(state(loginPage({ web: { ...loginPage().web, embeddedAreas: [{ description: 'Cloudflare', title: null, rect: null }] } })), 'unknown');
  assert.equal(state({ ...box, url: 'https://www.npmjs.com.evil.test/' }), 'unknown');
});

test('npm 登录页要求唯一用户名框、密码框与 Sign In', () => {
  assert.equal(state(loginPage()), 'npm-login');
  assert.equal(state(loginPage({ url: `https://www.npmjs.com/login?next=/login/cli/${ID}` })), 'npm-login');
  const twoSignIn = loginPage();
  twoSignIn.web.buttons.push({ title: null, description: 'Sign In' });
  assert.equal(state(twoSignIn), 'unknown');
  assert.equal(state(snapshot({ web: { textFields: [userField], buttons: [button('Sign In')] } })), 'unknown');
  assert.equal(state(snapshot({ web: { textFields: [userField, secureField({ id: 'a' }), secureField({ id: 'b' })], buttons: [button('Sign In')] } })), 'unknown');
  assert.equal(state(snapshot({ url: `https://www.npmjs.com/${NEXT}`, web: { textFields: [userField, secureField()], buttons: [button('Sign In')] } })), 'unknown');
});

test('npm 安全密钥页覆盖 /login/webauthn 与 /auth/cli/', () => {
  assert.equal(state(keyPage()), 'npm-security-key');
  assert.equal(state(keyPage(`https://www.npmjs.com/auth/cli/${ID}`)), 'npm-security-key');
  assert.equal(state(keyPage(`https://www.npmjs.com/login/cli/${ID}`)), 'unknown');
  const two = keyPage();
  two.web.buttons.push(button('Use security key'));
  assert.equal(state(two), 'unknown');
  assert.equal(state(snapshot({ url: `https://www.npmjs.com/login/webauthn${NEXT}` })), 'unknown');
});

test('带 U+2066/U+2069 的 Passkey 确认弹窗识别为 passkey-confirm', () => {
  assert.equal(state(passkeyPage()), 'passkey-confirm');
  assert.equal(state(passkeyPage({ texts: ['Do you want to sign in to “⁦npmjs.com⁩” with your passkey?'], buttons: ['Continue', 'Cancel'] })), 'passkey-confirm');
  assert.equal(state(passkeyPage({ texts: ['通过“Safari”的通行密钥登录“npmjs.com”。'] })), 'passkey-confirm');
});

test('仿冒域名、歧义与缺失条件的 Passkey 弹窗都是 unknown', () => {
  for (const site of ['evil-npmjs.com', 'npmjs.com.attacker.test', 'www.npmjs.com', 'npmjs.co']) {
    assert.equal(state(passkeyPage({ texts: [`通过“Safari”的通行密钥登录“⁦${site}⁩”？`] })), 'unknown', site);
  }
  assert.equal(state(passkeyPage({ texts: ['通过“npmjs.com”的通行密钥登录“evil.test”？'] })), 'unknown');
  assert.equal(state(passkeyPage({ texts: [] })), 'unknown');
  assert.equal(state(passkeyPage({ texts: ['npmjs.com'] })), 'unknown');
  assert.equal(state(passkeyPage({ buttons: ['取消', '使用其他设备'] })), 'unknown');
  assert.equal(state(passkeyPage({ buttons: ['继续', '继续'] })), 'unknown');
  assert.equal(state(passkeyPage({ choiceControls: 2 })), 'unknown');
  assert.equal(state(passkeyPage({ sheets: 2 })), 'unknown');
  assert.equal(state(passkeyPage({ attachedToWindow: false })), 'unknown');
  assert.equal(state(passkeyPage({ attachedToWindow: undefined })), 'unknown');
  assert.equal(state(passkeyPage({}, { helperPids: [] })), 'unknown');
  assert.equal(state(passkeyPage({}, { url: 'https://evil.test/' })), 'unknown');
});

test('Passkey 弹窗按登录站点位置取域名：凭据名是 npmjs.com 也不能顶替站点', () => {
  const text = texts => state(passkeyPage({ texts }));
  assert.equal(text(['通过“\u2066npmjs.com\u2069”的通行密钥登录“\u2066npmjs.com\u2069”？']), 'passkey-confirm');
  assert.equal(text(['通过“npmjs.com”的通行密钥登录“”？']), 'unknown');
  assert.equal(text(['通过“npmjs.com”的通行密钥登录“evil.test”？']), 'unknown');
  assert.equal(text(['通过“npmjs.com”的通行密钥登录“npmjs.com”？', '登录“evil.test”']), 'unknown');
  assert.equal(text(['Sign in to “” with your passkey “npmjs.com”?']), 'unknown');
  assert.equal(text(['Sign in to “evil.test” with your passkey “npmjs.com”?']), 'unknown');
  assert.equal(text(['Sign in to "npmjs.com@localhost"']), 'unknown');
  assert.equal(text(['Sign in to "npmjs.com/path"']), 'unknown');
  assert.equal(text(['Sign in to npmjs.com@localhost with your passkey?']), 'unknown');
  assert.equal(text(['Sign in to npmjs.com/path']), 'unknown');
  assert.equal(text(['Sign in to npmjs.com?']), 'passkey-confirm');
  assert.equal(text(['Do you want to sign in to “npmjs.com” with your passkey?']), 'passkey-confirm');
});

test('扫描不完整的快照一律 unknown', () => {
  for (const value of [loginPage(), passkeyPage(), keyPage()]) {
    const result = classifySnapshot({ ...value, incomplete: true, incompleteReason: '达到节点数上限' });
    assert.equal(result.state, 'unknown');
    assert.match(result.reason, /不完整.*达到节点数上限/);
  }
  assert.equal(state({ ...loginPage(), incomplete: false, incompleteReason: null }), 'npm-login');
});

test('只有归属 Helper 且父链连回 Safari 窗口的唯一密码框才是 passkey-password-ready', () => {
  const ready = secureFields => passkeyPage({ secureFields });
  assert.equal(state(ready([helperPassword()])), 'passkey-password-ready');
  assert.equal(state(ready([helperPassword({ bundleId: 'com.apple.Safari', helperOwned: false })])), 'unknown');
  assert.equal(state(ready([helperPassword({ linkedToSafariWindow: false })])), 'unknown');
  assert.equal(state(ready([helperPassword(), helperPassword()])), 'unknown');
  assert.equal(state(ready([helperPassword({ enabled: false })])), 'unknown');
  assert.equal(state(ready([helperPassword(), helperPassword({ bundleId: 'com.apple.Safari', helperOwned: false })])), 'unknown');
  assert.equal(state(passkeyPage({ secureFields: [helperPassword()] }, { helperPids: [] })), 'unknown');
  // 网页伪造的密码框只出现在网页里，没有 Sheet：既不是 passkey 状态，也不是已知登录页
  const fake = snapshot({ url: `https://www.npmjs.com/login/webauthn${NEXT}`, helperPids: [123], web: { textFields: [secureField()], buttons: [] } });
  assert.equal(state(fake), 'unknown');
});

test('passkey-password-ready：密码框属于 Helper 但弹窗文案明确登录别的站点时 unknown；无站点文案或明确是 npmjs.com 照常放行', () => {
  const ready = texts => passkeyPage({ texts, secureFields: [helperPassword()] });
  assert.equal(state(ready(['通过“Safari”的通行密钥登录“example.org”？'])), 'unknown');
  assert.equal(state(ready(['Sign in to “⁦example.org⁩” with your passkey?'])), 'unknown');
  assert.match(classifySnapshot(ready(['Sign in to example.org?']), ID).reason, /example\.org/);
  assert.equal(state(ready(['通过“Safari”的通行密钥登录“npmjs.com”？'])), 'passkey-password-ready');
  assert.equal(state(ready(['leavan@example.com', '请输入密码'])), 'passkey-password-ready', '真机密码框页只显示账号、不重复域名');
  assert.equal(state(ready([])), 'passkey-password-ready');
});

test('非 Safari、HTTP、其他域名与异常快照都是 unknown 并带中文原因', () => {
  const cases = [
    loginPage({ frontBundle: 'com.google.Chrome' }),
    loginPage({ url: 'http://www.npmjs.com/login' }),
    loginPage({ url: 'https://evil-npmjs.com/login' }),
    loginPage({ url: 'https://npmjs.com/login' }),
    loginPage({ url: 'https://user:pw@www.npmjs.com/login' }),
    loginPage({ url: 'https://www.npmjs.com.evil.test/login' }),
    loginPage({ url: null }),
    loginPage({ axTrusted: false }),
    null,
  ];
  for (const value of cases) {
    const result = classifySnapshot(value);
    assert.equal(result.state, 'unknown');
    assert.match(result.reason, /[一-鿿]/);
  }
});

test('cliAuthId 取路径 /auth/cli/<id>、/login/cli/<id> 或 next 解码后的 /login/cli/<id>', () => {
  for (const url of [`https://www.npmjs.com/auth/cli/${ID}`, `https://www.npmjs.com/login/cli/${ID}`, `https://www.npmjs.com/login${NEXT}`,
    `https://www.npmjs.com/login?next=/login/cli/${ID}`, `https://www.npmjs.com/login/webauthn${NEXT}&x=1`, `https://www.npmjs.com:443/auth/cli/${ID}/`])
    assert.equal(cliAuthId(url), ID, url);
  for (const url of ['https://www.npmjs.com/login', 'https://www.npmjs.com/auth/cli/', `https://www.npmjs.com/auth/cli/${ID}/x`, `https://www.npmjs.com/login?next=https://evil.test/login/cli/${ID}`,
    `https://www.npmjs.com/x/login/cli/${ID}`, `https://evil.test/auth/cli/${ID}`, `http://www.npmjs.com/auth/cli/${ID}`, `https://www.npmjs.com/auth/cli/${ID}%2Fx`, null])
    assert.equal(cliAuthId(url), null, String(url));
});

test('同站点双窗口：焦点切到另一个 npm 登录页或另一个授权标识时一律 unknown，不点继续、不进系统密码', async () => {
  const other = `https://www.npmjs.com/login/webauthn?next=%2Flogin%2Fcli%2F${OTHER}`;
  for (const url of [other, `https://www.npmjs.com/auth/cli/${OTHER}`, 'https://www.npmjs.com/login', 'https://www.npmjs.com/login/webauthn']) {
    assert.equal(state(passkeyPage({}, { url })), 'unknown', url);
    assert.equal(state(passkeyPage({ secureFields: [helperPassword()] }, { url })), 'unknown', url);
    assert.equal(state(loginPage({ url })), 'unknown', url);
    assert.equal(state(keyPage(url)), 'unknown', url);
  }
  assert.match(classifySnapshot(passkeyPage({}, { url: other }), ID).reason, /不属于本次 CLI 授权/);
  for (const id of [undefined, '', null]) assert.equal(classifySnapshot(passkeyPage(), id).state, 'unknown');
  assert.equal(state(passkeyPage({}, { url: other }), OTHER), 'passkey-confirm', '对那个授权自己而言它是已知页面');

  const log = [];
  await assert.rejects(pressPasskeyContinue(fakeRunner(passkeyPage({}, { url: other }), log), ID), /当前状态是 unknown，不点击继续：.*不属于本次 CLI 授权/);
  await assert.rejects(pressWebButton('Use security key', fakeRunner(keyPage(other), log), ID), /unknown/);
  await assert.rejects(pressWebButton('Sign In', fakeRunner(loginPage({ url: 'https://www.npmjs.com/login' }), log), ID), /unknown/);
  assert.deepEqual(log, Array(3).fill(['safari-ax', 'snapshot']), '只观测，没有点击');
});

test('validateNpmAuthUrl 只放行 https://www.npmjs.com', () => {
  assert.equal(validateNpmAuthUrl('https://www.npmjs.com/login?next=%2Flogin%2Fcli%2Fx'), 'https://www.npmjs.com/login?next=%2Flogin%2Fcli%2Fx');
  assert.equal(validateNpmAuthUrl('https://www.npmjs.com:443/auth/cli/x'), 'https://www.npmjs.com/auth/cli/x');
  for (const bad of ['http://www.npmjs.com/login', 'https://npmjs.com/login', 'https://registry.npmjs.org/', 'https://user:pw@www.npmjs.com/',
    'https://www.npmjs.com@evil.test/', 'https://www.npmjs.com.evil.test/', 'https://www.npmjs.com:8443/', 'javascript:alert(1)', 'not a url', '', undefined]) {
    assert.throws(() => validateNpmAuthUrl(bad), undefined, String(bad));
  }
});

function fakeRunner(snap, log = []) {
  return async (command, args) => {
    log.push([command, ...args]);
    if (command === 'open') return { status: 0, stdout: '', stderr: '' };
    if (args[0] === 'snapshot') return { status: 0, stdout: JSON.stringify(snap), stderr: '' };
    return { status: 0, stdout: JSON.stringify({ ok: true, pressed: args[0] === 'press-web-button' ? args[1] : '继续' }), stderr: '' };
  };
}

test('操作接口：观测、打开地址与只点白名单按钮', async () => {
  const log = [];
  assert.deepEqual(await openAuthUrl('https://www.npmjs.com/auth/cli/x', fakeRunner(null, log)), { ok: true, url: 'https://www.npmjs.com/auth/cli/x' });
  assert.deepEqual(log, [['open', '-b', 'com.apple.Safari', 'https://www.npmjs.com/auth/cli/x']]);
  await assert.rejects(openAuthUrl('http://www.npmjs.com/', fakeRunner(null, log)));
  assert.equal(log.length, 1);

  const observed = await observeSafari(fakeRunner(loginPage()), ID);
  assert.equal(observed.state, 'npm-login');
  assert.equal(observed.snapshot.url, `https://www.npmjs.com/login${NEXT}`);

  assert.deepEqual(WEB_BUTTONS, ['Sign In', 'Use security key']);
  const pressed = [];
  assert.deepEqual(await pressWebButton('Sign In', fakeRunner(loginPage(), pressed), ID), { ok: true, pressed: 'Sign In' });
  assert.deepEqual(pressed.at(-1), ['safari-ax', 'press-web-button', 'Sign In', ID], 'safari-ax 点击时再核一次授权标识');
  assert.deepEqual(await pressWebButton('Use security key', fakeRunner(keyPage()), ID), { ok: true, pressed: 'Use security key' });
  assert.deepEqual(await pressPasskeyContinue(fakeRunner(passkeyPage(), pressed), ID), { ok: true, pressed: '继续' });
  assert.deepEqual(pressed.at(-1), ['safari-ax', 'press-passkey-continue', ID]);
});

test('白名单拒绝任意按钮名与 Turnstile 复选框，且不会调用任何 runner', async () => {
  const log = [];
  for (const name of ['Verify you are human', '请验证您是真人', 'Sign in', 'sign in', 'Cancel', '', undefined]) {
    await assert.rejects(pressWebButton(name, fakeRunner(loginPage(), log), ID), /只允许点击/);
  }
  assert.deepEqual(log, []);
  const turnstile = snapshot({ web: { checkboxes: [{ title: null, description: 'Verify you are human' }], buttons: [button('Sign In')] } });
  await assert.rejects(pressWebButton('Sign In', fakeRunner(turnstile, log), ID), /cloudflare-turnstile/);
  await assert.rejects(pressWebButton('Use security key', fakeRunner(loginPage(), log), ID), /npm-login/);
  await assert.rejects(pressPasskeyContinue(fakeRunner(passkeyPage({ texts: ['登录“evil-npmjs.com”？'] }), log), ID), /unknown/);
  assert.ok(log.every(entry => entry[1] === 'snapshot'));
});

test('runner 失败与非 JSON 输出会明确报错', async () => {
  const failing = async () => ({ status: 1, stdout: JSON.stringify({ ok: false, reason: '前台应用不是 Safari' }), stderr: '' });
  await assert.rejects(observeSafari(failing), /前台应用不是 Safari/);
  await assert.rejects(observeSafari(async () => ({ status: 0, stdout: 'x', stderr: '' })), /不是 JSON/);
  await assert.rejects(openAuthUrl('https://www.npmjs.com/', async () => ({ status: 1, stdout: '', stderr: 'boom' })), /boom/);
});

test('CLI 子命令分派与未知子命令', async () => {
  assert.equal((await main(['observe', ID], fakeRunner(loginPage()))).state, 'npm-login');
  assert.equal((await main(['observe', OTHER], fakeRunner(loginPage()))).state, 'unknown');
  assert.equal((await main(['open', 'https://www.npmjs.com/login'], fakeRunner(null))).ok, true);
  assert.equal((await main(['press-web-button', 'Sign In', ID], fakeRunner(loginPage()))).pressed, 'Sign In');
  assert.equal((await main(['press-passkey-continue', ID], fakeRunner(passkeyPage()))).ok, true);
  for (const argv of [[], ['click'], ['observe'], ['observe', ID, 'x'], ['press-web-button'], ['press-web-button', 'Sign In'], ['open'],
    ['press-passkey-continue'], ['press-passkey-continue', ID, 'x'], ['press-web-button', 'Sign In', ID, 'x']]) {
    await assert.rejects(main(argv, fakeRunner(loginPage())), /用法/);
  }
});

test('compileHelper 与 createRunner：只在 macOS 编译，按源码哈希缓存', async () => {
  await assert.rejects(compileHelper({ platform: 'linux' }), /macOS/);
  const root = mkdtempSync(join(tmpdir(), 'npm-browser-test-'));
  try {
    const calls = [];
    const exec = async (file, args) => {
      calls.push([file, ...args]);
      const out = args.at(-1);
      if (file === '/usr/bin/xcrun') writeFileSync(out, '#!/bin/sh\n', { mode: 0o755 });
      return { status: 0, stdout: '', stderr: '' };
    };
    const first = await compileHelper({ exec, cacheRoot: root, platform: 'darwin' });
    assert.equal(await compileHelper({ exec, cacheRoot: root, platform: 'darwin' }), first);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 5), ['/usr/bin/xcrun', '--sdk', 'macosx', 'swiftc', '-O']);
    const run = [];
    const runner = createRunner({ compile: async () => first, exec: async (file, args) => (run.push([file, ...args]), { status: 0, stdout: '', stderr: '' }) });
    await runner('safari-ax', ['snapshot']);
    await runner('open', ['-b', 'com.apple.Safari', 'https://www.npmjs.com/']);
    assert.deepEqual(run, [[first, 'snapshot'], ['/usr/bin/open', '-b', 'com.apple.Safari', 'https://www.npmjs.com/']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('compileHelper 同进程并发调用：临时文件后缀唯一，只留下一份缓存', async () => {
  const root = mkdtempSync(join(tmpdir(), 'npm-browser-race-'));
  try {
    const temps = [];
    const exec = async (file, args) => {
      temps.push(args.at(-1));
      writeFileSync(args.at(-1), '#!/bin/sh\n', { mode: 0o755 });
      await new Promise(resolve => setTimeout(resolve, 10));
      return { status: 0, stdout: '', stderr: '' };
    };
    const [a, b] = await Promise.all([1, 2].map(() => compileHelper({ exec, cacheRoot: root, platform: 'darwin' })));
    assert.equal(a, b);
    assert.equal(temps.length, 2);
    assert.notEqual(temps[0], temps[1]);
    assert.deepEqual(readdirSync(join(a, '..')), ['safari-ax']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('macOS：safari-ax.swift 能编译，非法子命令与非白名单按钮返回非零且不碰 Safari', { skip: process.platform !== 'darwin' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'npm-browser-swift-'));
  try {
    const helper = await compileHelper({ cacheRoot: root });
    for (const args of [[], ['bogus'], ['snapshot', 'x'], ['press-web-button'], ['press-web-button', 'Verify you are human', ID],
      ['press-web-button', '请验证您是真人', ID], ['press-web-button', 'sign in', ID], ['press-web-button', 'Sign In'], ['press-web-button', 'Sign In', ID, 'x'],
      ['press-web-button', 'Sign In', 'a/b'], ['press-web-button', 'Sign In', ''], ['press-passkey-continue'], ['press-passkey-continue', ID, 'x'], ['press-passkey-continue', '../x']]) {
      const result = spawnSync(helper, args, { encoding: 'utf8' });
      assert.equal(result.status, 2, args.join(' '));
      assert.equal(result.stdout, '');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
