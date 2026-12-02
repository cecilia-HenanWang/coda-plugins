#!/usr/bin/env node
// .coda/workflows/npm-admin.bpmn 的各步骤：新包首发（bootstrap）与单版本废弃（deprecate）时在本机登录 npm。
// 两个并行分支只经 $CODA_ARTIFACTS/npm-admin/ 里的非密文状态文件交流：run-cli 跑 npm CLI，写 auth-url.json / cli-done.json；
// poll-step 在 Safari 打开授权链接、观测页面，告诉流程下一步要人机验证、凭据还是系统密码；放弃时写 browser-abort.json，run-cli 随即停下。
// 隔离的 npmrc 与 token 只在 run-cli 的私有临时目录里，用完 logout 并删除。每个子命令的参数取自环境变量：
//   MODE PACKAGE VERSION MESSAGE  preflight | run-cli | verify-bootstrap
//   SECRETS                       unpack-secrets（secret-request 的 secrets JSON 字符串）
//   REASON                        abort-browser
//   poll-step | post-web-login | finish
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createRunner, observeSafari, openAuthUrl, pressPasskeyContinue, pressWebButton, validateNpmAuthUrl } from './npm-browser.mjs';
import { REGISTRY, REGISTRY_FLAGS, REPO, WORKFLOW, deprecateInput, packages, registryVersion, selectPackages } from './publish-npm.mjs';

const PUBLISH = fileURLToPath(new URL('./publish-npm.mjs', import.meta.url));
export const FILES = Object.freeze({ auth: 'auth-url.json', done: 'cli-done.json', abort: 'browser-abort.json', state: 'browser-state.json' });

export function stateDir(artifacts) {
  if (!artifacts) throw new Error('缺少 CODA_ARTIFACTS');
  return join(artifacts, 'npm-admin');
}

export function readState(dir, name) {
  try { return JSON.parse(readFileSync(join(dir, name), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// 先写临时文件再改名，另一个分支读到的总是完整的 JSON。
export function writeState(dir, name, value) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${name}.${randomUUID()}.tmp`);
  writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(temp, join(dir, name));
}

const oneLine = value => String(value ?? '').replace(/\s*[\r\n]+\s*/g, ' ');

function writeOutputs(values, file) {
  if (!file) throw new Error('缺少 GITHUB_OUTPUT');
  appendFileSync(file, Object.entries(values).map(([key, value]) => `${key}=${oneLine(value)}\n`).join(''));
}

// publish-npm.mjs 的单版本文档：404 为 null，其他非 200 报错。
async function versionDoc(name, version, fetch) {
  const data = await registryVersion(name, version, fetch);
  if (data.status === 404) return null;
  if (data.status !== undefined) throw new Error(`读取 ${name}@${version} 失败：registry 返回 ${data.status}`);
  return data;
}

// bootstrap：包须在本仓公开清单里，目标版本就是本仓 package.json 的版本（publish.yml 发的就是它）。
// deprecate：沿用 publish-npm.mjs --deprecate 的输入规则与单版本读取；版本须已在 npm 上，已带同样的废弃说明时不必再写。
export async function preflight({ mode, name, version = '', message = '' }, { fetch = globalThis.fetch, list = packages } = {}) {
  if (mode === 'bootstrap') {
    if (message) throw new Error('bootstrap 不接受 message');
    const [{ manifest }] = selectPackages(list(), name);
    if (version && version !== manifest.version) throw new Error(`bootstrap 的 version 只能是 ${name} 在本仓的版本 ${manifest.version}：${version}`);
    const data = await versionDoc(name, manifest.version, fetch);
    return { needs_write: true, version: manifest.version, registry: data ? 'published' : 'missing' };
  }
  if (mode === 'deprecate') {
    const text = deprecateInput({ name, version, message });
    const data = await versionDoc(name, version, fetch);
    if (data?.version !== version) throw new Error(`${name}@${version} 在 npm 上不存在`);
    const done = data.deprecated === text;
    return { needs_write: !done, version, registry: done ? 'deprecated' : 'published' };
  }
  throw new Error(`mode 只能是 bootstrap 或 deprecate：${mode}`);
}

const HANDLE = /^memory:\S+$/;

// secret-request 的 secrets 是 JSON 字符串；只放行两个 memory: 句柄，报错时不带原值。
export function unpackSecretHandles(text) {
  let secrets;
  try { secrets = JSON.parse(text); } catch { throw new Error('secrets 不是合法的 JSON'); }
  if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) throw new Error('secrets 不是对象');
  const handles = {};
  for (const field of ['username', 'password']) {
    const value = secrets[field];
    if (typeof value !== 'string' || !value) throw new Error(`secrets 缺少 ${field}`);
    if (!HANDLE.test(value)) throw new Error(`secrets.${field} 不是 memory: 句柄`);
    handles[field] = value;
  }
  return handles;
}

// PTY 里行首可能带 script 回显的 ^D 与退格，npm 也会上色：去掉控制符再找标题，标题不要求在行首。
const AUTH_TITLE = /(?:Login at|Authenticate your account at):?\s*(.*)$/;
const CONTROL = /\x1b\[[0-9;?]*[ -\/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]/g;

// npm 打印「<标题>:\n<链接>」；链接也可能和标题同一行。返回是否还在等标题后的链接。
function scanLine(line, pending, onUrl) {
  const text = line.replace(CONTROL, '').trim();
  if (pending) {
    if (!text) return true;
    onUrl(text.split(/\s+/)[0]);
    return false;
  }
  const match = AUTH_TITLE.exec(text);
  if (!match) return false;
  if (!match[1]) return true;
  onUrl(match[1].split(/\s+/)[0]);
  return false;
}

const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;

// npm 只有 stdin 与 stdout 都是 TTY 时才走 otplease 的网页二次验证（npm lib/utils/auth.js），所以登录与写操作放进 script(1) 的真 PTY。
// 子进程在 script 新开的会话里；script 被结束时 PTY 挂断，子进程随之收到 SIGHUP。util-linux 的 script 要 -e 才传回退出码。
export function ptyCommand(cmd, args, platform = process.platform) {
  if (platform === 'darwin') return ['/usr/bin/script', ['-q', '/dev/null', cmd, ...args]];
  return ['script', ['-q', '-e', '-c', [cmd, ...args].map(quote).join(' '), '/dev/null']];
}

// 子进程自成进程组，中止时整组 TERM，宽限后 KILL；输出实时转到本步骤日志并逐行扫描授权链接。
function runChild(cmd, args, what, { env, signal, onUrl = () => {}, killGrace, pty = false }) {
  return new Promise((resolvePromise, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const [file, argv] = pty ? ptyCommand(cmd, args) : [cmd, args];
    // script -c 经 $SHELL 执行，固定 /bin/sh 让上面的引号规则成立。
    const child = spawnChild(file, argv, { env: pty ? { ...env, SHELL: '/bin/sh' } : env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stdout = '', timer;
    const kill = sig => { try { process.kill(-child.pid, sig); } catch { /* 已退出 */ } };
    const onAbort = () => { kill('SIGTERM'); timer = setTimeout(() => kill('SIGKILL'), killGrace); };
    signal.addEventListener('abort', onAbort, { once: true });
    for (const [stream, out] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      let buffer = '', pending = false;
      const scan = lines => { for (const line of lines) pending = scanLine(line, pending, onUrl); };
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        out.write(chunk);
        if (stream === child.stdout) stdout += chunk;
        const lines = (buffer + chunk).split(/\r?\n/);
        buffer = lines.pop();
        scan(lines);
      });
      stream.on('end', () => scan([buffer]));
    }
    child.on('error', error => { signal.removeEventListener('abort', onAbort); reject(new Error(`${what}无法启动：${error.message}`)); });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) return reject(signal.reason);
      if (code !== 0) return reject(Object.assign(new Error(`${what}失败：${code === null ? `信号 ${sig}` : `退出码 ${code}`}`), { exitCode: code }));
      resolvePromise({ stdout });
    });
  });
}

// 在同一个隔离 npmrc 下登录、核验、执行 publish-npm.mjs 的写操作，最后 logout 并删掉临时目录，写 cli-done.json。
// browser-abort.json 出现或 signal 中止时立刻结束活跃子进程。
export async function runCli({ mode, name, version, message }, {
  dir, npm = 'npm', publish = [process.execPath, PUBLISH], env = process.env, tmpRoot = env.RUNNER_TEMP || tmpdir(), signal, killGrace = 5000, watchMs = 500,
} = {}) {
  const temp = mkdtempSync(join(tmpRoot, 'npm-admin-'));
  const npmrc = join(temp, 'npmrc');
  writeFileSync(npmrc, '', { mode: 0o600 });
  const controller = new AbortController();
  const stop = reason => { if (!controller.signal.aborted) controller.abort(new Error(reason)); };
  signal?.addEventListener('abort', () => stop(signal.reason?.message ?? String(signal.reason)), { once: true });
  const watch = setInterval(() => {
    const abort = readState(dir, FILES.abort);
    if (abort) stop(`浏览器侧中止：${abort.reason}`);
  }, watchMs);
  const userconfig = [...REGISTRY_FLAGS, `--userconfig=${npmrc}`];
  const childEnv = { ...env, npm_config_userconfig: npmrc, npm_config_browser: 'false' };
  let seq = 0, phase = 'login', result;
  const onUrl = raw => {
    let url;
    try { url = validateNpmAuthUrl(raw); } catch (error) { return stop(`CLI 给出的授权链接不可信：${error.message}`); }
    writeState(dir, FILES.auth, { seq: ++seq, url, phase: phase === 'login' ? 'login' : 'write' });
  };
  const exec = (cmd, args, what, pty) => runChild(cmd, args, what, { env: childEnv, signal: controller.signal, onUrl, killGrace, pty });
  try {
    await exec(npm, ['login', '--auth-type=web', '--browser=false', ...userconfig], 'npm login ', true);
    phase = 'whoami';
    const user = (await exec(npm, ['whoami', ...userconfig], 'npm whoami ')).stdout.trim();
    if (!user) throw new Error('npm whoami 没有返回用户名');
    console.log(`已登录 npm：${user}`);
    phase = mode;
    const args = mode === 'bootstrap' ? ['--bootstrap', '--package', name]
      : ['--deprecate', '--package', name, '--version', version, '--message', message];
    await exec(publish[0], [...publish.slice(1), ...args], `publish-npm.mjs --${mode} `, true);
    result = { ok: true, exitCode: 0, error: null, phase };
  } catch (error) {
    result = { ok: false, exitCode: error.exitCode ?? null, error: error.message, phase };
  }
  // 结果一出就写 cli-done.json，浏览器分支不必等较慢的 logout；本步骤仍等清理完才结束，汇合也就等到清理之后。
  try {
    writeState(dir, FILES.done, result);
  } finally {
    clearInterval(watch);
    await runChild(npm, ['logout', ...userconfig], 'npm logout ', { env: childEnv, signal: AbortSignal.timeout(30_000), killGrace })
      .catch(error => console.error(`npm logout 没有完成（忽略）：${error.message}`));
    rmSync(temp, { recursive: true, force: true });
  }
  return result;
}

export function writeAbort(dir, reason) {
  writeState(dir, FILES.abort, { reason: oneLine(reason), at: new Date().toISOString() });
}

export function safariBrowser(runner = createRunner()) {
  return {
    open: url => openAuthUrl(url, runner),
    observe: () => observeSafari(runner),
    press: button => pressWebButton(button, runner),
    continuePasskey: () => pressPasskeyContinue(runner),
  };
}

export const POLL_LIMITS = Object.freeze({ interval: 1000, settle: 3000, grace: 10_000, actedGrace: 30_000, total: 45 * 60_000, steps: 80, repeats: 3 });

// 一次调用推进到流程要做的下一件事：done / verify_human / need_credentials / fill_login / system_auth / abort。
// browser-state.json 记已打开的 seq、本 seq 各动作的次数、是否已动手。页面无法识别时每一轮仍先看 cli-done 与新链接；
// 持续无法识别超过宽限（动手前 grace，动手后授权页多半已跳到结果页，给 CLI 稍长的 actedGrace）就放弃。
export async function pollStep({ dir, browser, now = Date.now, sleep = delay, limits = POLL_LIMITS }) {
  const state = readState(dir, FILES.state) ?? { startedAt: now(), steps: 0, seq: 0, credentials: false, acted: false, asks: {} };
  state.steps++;
  const save = () => writeState(dir, FILES.state, state);
  const reply = (action, reason = '') => { save(); return { action, reason }; };
  const abort = reason => { writeAbort(dir, reason); return reply('abort', reason); };
  const over = key => (state.asks[key] = (state.asks[key] ?? 0) + 1) > (key === 'login' ? 1 : limits.repeats);
  try {
    if (state.steps > limits.steps) return abort(`轮询超过 ${limits.steps} 步`);
    if (state.steps > 1) await sleep(limits.settle);
    let unknownSince = null;
    for (;;) {
      if (readState(dir, FILES.done)) return reply('done', 'npm CLI 已结束');
      if (now() - state.startedAt > limits.total) return abort(`等待 npm 授权超过 ${Math.round(limits.total / 60_000)} 分钟`);
      const auth = readState(dir, FILES.auth);
      if (auth && auth.seq > state.seq) {
        await browser.open(auth.url);
        Object.assign(state, { seq: auth.seq, acted: false, asks: {} });
        save();
        unknownSince = null;
        await sleep(limits.settle);
        continue;
      }
      if (state.seq) {
        const page = await browser.observe();
        if (page.state !== 'unknown') unknownSince = null;
        switch (page.state) {
          case 'cloudflare-turnstile':
            return over('verify_human') ? abort(`人机验证后仍是 Cloudflare 质询：${page.reason}`) : reply('verify_human', page.reason);
          case 'npm-login':
            if (over('login')) return abort('提交登录后又回到 npm 登录页，用户名或密码可能不对');
            state.acted = true;
            return reply(state.credentials ? 'fill_login' : 'need_credentials', page.reason);
          case 'npm-security-key':
          case 'passkey-confirm':
            if (over(page.state)) return abort(`多次点击后仍停在 ${page.state}：${page.reason}`);
            if (page.state === 'npm-security-key') await browser.press('Use security key');
            else await browser.continuePasskey();
            state.acted = true;
            save();
            await sleep(limits.settle);
            continue;
          case 'passkey-password-ready':
            if (over('system_auth')) return abort(`系统密码提交后仍停在 Passkey 密码框：${page.reason}`);
            state.acted = true;
            return reply('system_auth', page.reason);
          default: {
            unknownSince ??= now();
            const grace = state.acted ? limits.actedGrace : limits.grace;
            if (now() - unknownSince < grace) break;
            return abort(state.acted
              ? `授权动作后 ${Math.round(grace / 1000)} 秒内 CLI 既没有结束也没有给出新链接，Safari 页面无法识别：${page.reason}`
              : `Safari 页面无法识别：${page.reason}`);
          }
        }
      }
      await sleep(limits.interval);
    }
  } catch (error) {
    return abort(`Safari 观测或点击出错：${error.message}`);
  }
}

// CLI 已成功就以它为准：浏览器分支此后才写的 browser-abort.json 不改变结果。
export function finish(dir) {
  const abort = readState(dir, FILES.abort), done = readState(dir, FILES.done);
  if (done?.ok) return done;
  if (abort) throw new Error(`浏览器侧中止：${abort.reason}`);
  if (!done) throw new Error('npm CLI 没有写出 cli-done.json');
  if (!done.ok) throw new Error(`npm 操作没有完成（${done.phase}）：${done.error}`);
  return done;
}

function gh(run, args, what) {
  const result = run('gh', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${what}失败：${result.error?.message ?? result.stderr?.trim() ?? `退出码 ${result.status}`}`);
  return result.stdout ?? '';
}

const listRuns = run => JSON.parse(gh(run, ['run', 'list', '--repo', REPO, '--workflow', WORKFLOW, '--branch', 'main', '--limit', '20',
  '--json', 'databaseId,status,event,headSha'], '列出 publish.yml 运行'));

// 只复用 main 当前 HEAD 上未结束的 publish.yml 运行（旧提交上的运行可能还没有这个包），否则新触发一次；等它成功结束。
async function publishRun(run, sleep, limits) {
  const head = gh(run, ['api', `repos/${REPO}/commits/main`, '--jq', '.sha'], '读取 main 的 HEAD').trim();
  const runs = listRuns(run);
  let id = runs.find(({ status, headSha }) => status !== 'completed' && headSha === head)?.databaseId;
  if (id) console.log(`复用 main（${head}）上进行中的 publish.yml 运行 ${id}`);
  else {
    const seen = new Set(runs.map(({ databaseId }) => databaseId));
    // 新版 gh 会打印运行的地址；旧版只说已创建事件，再从列表里找新运行。
    id = Number(/\/actions\/runs\/(\d+)/.exec(gh(run, ['workflow', 'run', WORKFLOW, '--repo', REPO, '--ref', 'main'], '触发 publish.yml'))?.[1]) || undefined;
    for (let attempt = 0; !id && attempt < limits.dispatch; attempt++) {
      await sleep(5000);
      id = listRuns(run).find(({ databaseId, event }) => !seen.has(databaseId) && event === 'workflow_dispatch')?.databaseId;
    }
    if (!id) throw new Error('触发 publish.yml 后没有找到新的运行');
    console.log(`已触发 publish.yml 运行 ${id}`);
  }
  const watched = run('gh', ['run', 'watch', String(id), '--repo', REPO, '--exit-status'], { stdio: 'inherit' });
  if (watched.status !== 0) throw new Error(`publish.yml 运行 ${id} 没有成功`);
}

function notReady(data, version) {
  if (!data) return '版本还没有出现（404）';
  if (data.version !== version) return `registry 返回的版本是 ${data.version}`;
  if (!data.dist?.tarball || !data.dist?.shasum) return '缺少 dist.tarball 或 dist.shasum';
  if (!data.dist.attestations?.provenance) return '缺少 provenance（dist.attestations）';
  return null;
}

function npmInstall(name, version) {
  const dir = mkdtempSync(join(tmpdir(), 'npm-admin-install-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
    const result = spawnSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...REGISTRY_FLAGS, `${name}@${version}`], { cwd: dir, stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`npm install ${name}@${version} 失败：${result.error?.message ?? `退出码 ${result.status}`}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const VERIFY_LIMITS = Object.freeze({ interval: 15_000, total: 20 * 60_000, dispatch: 12 });

// 首发之后：目标版本没上线就经 publish.yml 发布，再等 registry 给出 tarball、shasum 与 provenance，下载核对 SHA-1 并试装。
export async function verifyBootstrap({ name, version }, {
  fetch = globalThis.fetch, run = spawnSync, sleep = delay, now = Date.now, install = npmInstall, limits = VERIFY_LIMITS,
} = {}) {
  if (notReady(await versionDoc(name, version, fetch), version)) await publishRun(run, sleep, limits);
  const deadline = now() + limits.total;
  let data;
  for (;;) {
    let problem;
    try { data = await versionDoc(name, version, fetch); problem = notReady(data, version); }
    catch (error) { problem = error.message; }
    if (!problem) break;
    if (now() >= deadline) throw new Error(`${name}@${version} 没有在 npm 上就绪：${problem}`);
    console.log(`等待 ${name}@${version}：${problem}`);
    await sleep(limits.interval);
  }
  const { tarball, shasum } = data.dist;
  if (!tarball.startsWith(`${REGISTRY}/`)) throw new Error(`dist.tarball 不在 ${REGISTRY}：${tarball}`);
  const response = await fetch(tarball);
  if (response.status !== 200) throw new Error(`下载 ${tarball} 失败：${response.status}`);
  const actual = createHash('sha1').update(Buffer.from(await response.arrayBuffer())).digest('hex');
  if (actual !== shasum) throw new Error(`${name}@${version} 的 tarball SHA-1 ${actual} 与 dist.shasum ${shasum} 不符`);
  await install(name, version);
  console.log(`${name}@${version} 已上线：SHA-1 ${shasum} 一致，带 provenance，可以安装`);
}

function summary(env, text) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  console.log(text);
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const [command, ...rest] = argv;
  const input = { mode: env.MODE, name: env.PACKAGE ?? '', version: env.VERSION ?? '', message: env.MESSAGE ?? '' };
  const dir = () => stateDir(env.CODA_ARTIFACTS);
  switch (rest.length ? '' : command) {
    case 'preflight': {
      rmSync(dir(), { recursive: true, force: true });
      const result = await preflight(input);
      writeOutputs(result, env.GITHUB_OUTPUT);
      return summary(env, result.needs_write ? `${input.name}@${result.version}：npm 上现为 ${result.registry}，需要登录 npm 执行 ${input.mode}`
        : `${input.name}@${result.version} 已带同样的废弃说明，无需写入`);
    }
    case 'unpack-secrets': {
      const handles = unpackSecretHandles(env.SECRETS ?? '');
      writeState(dir(), FILES.state, { ...readState(dir(), FILES.state), credentials: true });
      writeOutputs(handles, env.GITHUB_OUTPUT);
      return console.log('已取得 npm 用户名与密码的 memory: 句柄');
    }
    case 'run-cli': {
      const controller = new AbortController();
      for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => controller.abort(new Error(`收到 ${sig}，已停止`)));
      const result = await runCli(input, { dir: dir(), env, signal: controller.signal });
      if (!result.ok) throw new Error(result.error);
      return;
    }
    case 'poll-step': {
      const result = await pollStep({ dir: dir(), browser: safariBrowser() });
      writeOutputs(result, env.GITHUB_OUTPUT);
      return console.log(`${result.action}${result.reason ? `：${result.reason}` : ''}`);
    }
    case 'post-web-login':
      await pressWebButton('Sign In', createRunner());
      return console.log('已点击 Sign In');
    case 'abort-browser':
      writeAbort(dir(), env.REASON || '浏览器侧放弃');
      return console.log(`已通知 npm CLI 停止：${env.REASON}`);
    case 'finish': {
      const done = finish(dir());
      return summary(env, `npm ${done.phase} 已完成：${input.name}${input.mode === 'deprecate' ? `@${input.version}` : ''}`);
    }
    case 'verify-bootstrap':
      await verifyBootstrap({ name: input.name, version: input.version });
      return summary(env, `${input.name}@${input.version} 已由 publish.yml 发布并核验`);
    default:
      throw new Error('用法：npm-admin.mjs preflight | unpack-secrets | run-cli | poll-step | post-web-login | abort-browser | finish | verify-bootstrap');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
