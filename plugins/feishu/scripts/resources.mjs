#!/usr/bin/env node
// The `coda/resource@1` records of the Feishu accounts, printed once: on the machine that keeps the space's Feishu logins
// (`feishu.host`), a type per account of `feishu.accounts` — one whose App ID or Secret is missing says so and offers no
// sign-in; one not signed in has no resource; one signed in shows who, the site and the state of its tokens, with「退出登录」.
// Elsewhere none. A login file that cannot be read fails the command (the reason on the last line of its standard error),
// which keeps the records Coda has. No token or secret is printed.
import { loadConfig, recordKey } from '../lib/config.mjs';
import { readToken, tokenMatchesAccount } from '../lib/store.mjs';
import { generation } from '../lib/oauth.mjs';

const SIGN_IN = { installed: true, installable: false, note: '用飞书扫码或打开链接授权这个应用；重新登录会替换本机保管的凭据。' };
const oneLine = (text, most) => text.replace(/\s+/g, ' ').trim().slice(0, most);
const iso = ms => new Date(ms).toISOString();

function resource(account, login, now) {
  const user = login.user ?? {}, site = { label: '站点', value: login.baseUrl === 'https://open.larksuite.com' ? 'Lark' : '飞书' };
  const row = values => ({ name: oneLine(user.name || user.enName || account.alias, 80), values,
    buttons: [{ label: '退出登录', action: 'logout', args: { alias: account.alias }, confirm: '退出该飞书账号并清除本机刷新凭据？' }] });
  if (!tokenMatchesAccount(login, account)) return { ...row([site, { label: '登录', value: '需重新登录' }]), error: '应用或站点已更换，请重新登录' };
  const values = [site, { label: '访问令牌', value: login.expiresAt > now ? '有效' : '已过期，使用时续期', time: iso(login.expiresAt) }];
  let error;
  if (login.refreshToken === null) {
    values.push({ label: '续期', value: '不可续期' });
    error = '没有 refresh_token：请开启「刷新 user_access_token」并发布后重新登录';
  } else if (login.refreshFailure?.generation === generation(login.refreshToken)) {
    values.push({ label: '续期', value: '已失效' });
    error = '登录已失效，请重新登录';
  } else values.push({ label: '续期', value: '自动续期', ...(login.refreshExpiresAt ? { time: iso(login.refreshExpiresAt) } : {}) });
  return { ...row(values), ...(error ? { error } : {}) };
}

function spec(account, now) {
  const head = { type: recordKey(account.alias), title: oneLine(`飞书 · ${account.alias}`, 40) };
  if (account.problem) return { ...head, resources: [{ name: '未完成配置', values: [], error: oneLine(account.problem, 80), buttons: [] }] };
  const login = readToken(account.alias);
  return { ...head, resources: login ? [resource(account, login, now)] : [], signIn: SIGN_IN };
}

try {
  const config = loadConfig(), now = Date.now();
  const records = config.isHost ? config.accounts.map(account => ({ key: recordKey(account.alias), spec: spec(account, now) })) : [];
  console.log(JSON.stringify(records));
} catch (error) {
  console.error(oneLine(String(error.message), 400));
  process.exit(1);
}
