// npm-admin.test.mjs 的假 npm 与假 publish-npm.mjs：argv 为 npm|publish <原参数…>，行为由 FAKE_SCENARIO 决定，调用记进 FAKE_LOG。
// 假写操作照 npm otplease 的规矩：stdin 与 stdout 不都是 TTY 就不给授权链接，直接以 EOTP 失败。
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';

const [cmd, ...args] = process.argv.slice(2);
const log = line => appendFileSync(process.env.FAKE_LOG, `${line}\n`);
const hang = () => setInterval(() => {}, 1000);
const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
const userconfig = args.find(arg => arg.startsWith('--userconfig='))?.slice('--userconfig='.length);

if (cmd === 'publish') {
  log(`publish ${args.join(' ')} userconfig=${process.env.npm_config_userconfig} browser=${process.env.npm_config_browser} tty=${tty}`);
  if (!tty) {
    console.error('npm error code EOTP\nnpm error This operation requires a one-time password from your authenticator.');
    process.exit(1);
  }
  console.log('Authenticate your account at:\nhttps://www.npmjs.com/auth/cli/write-1\nPress ENTER to open in the browser...');
} else if (args[0] === 'login') {
  log(`login ${args.slice(1).join(' ')}`);
  writeFileSync(`${process.env.FAKE_LOG}.pid`, String(process.pid));
  writeFileSync(userconfig, '//registry.npmjs.org/:_authToken=npm_FAKETOKEN123\n');
  const scenario = process.env.FAKE_SCENARIO;
  console.log(`Login at:\n${scenario === 'evil' ? 'https://www.npmjs.com.evil.test/login' : 'https://www.npmjs.com/login?next=/login/cli/login-1'}`);
  if (scenario === 'ok' || scenario === 'slow') {
    const wait = setInterval(() => { if (existsSync(`${process.env.FAKE_LOG}.release`)) clearInterval(wait); }, 20);
  } else if (scenario === 'hang') hang();
} else if (args[0] === 'whoami') console.log('coda-bot');
else if (args[0] === 'logout') {
  // slow：注销要等测试放行，模拟较慢的 npm logout。
  const done = () => { log(`logout ${userconfig}`); clearInterval(wait); };
  const wait = setInterval(() => { if (process.env.FAKE_SCENARIO !== 'slow' || existsSync(`${process.env.FAKE_LOG}.logout`)) done(); }, 20);
}
