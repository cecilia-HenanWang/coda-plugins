// Where this machine's `feishu-cli` takes its Feishu account from: the account asked for (the alias Coda resolved for the
// directory, its Tag or the machine), else this machine's `feishu.account`, else the only signed-in one of the space; and the
// one machine whose `feishu/account@1` record hosts it, the records of machines Coda says are offline (`coda/machine@1`) left
// out. A record of this machine is leased by this process's hub (lib/hub.mjs) directly, with the same refresher; another's over
// its stream `lease`, one request and one answer. Only an account whose record says it is ready is leased. A lease is kept in
// memory only, apart by account, host, App ID, site and sign-in (`sessionVersion`), used again while it has more than two
// minutes left; each time the records are read, a lease whose account is no longer ready, no longer online on one machine or
// signed in again is forgotten, whichever account is asked for. Nothing of it is written. No other login
// takes the place of a host that cannot be reached.
import { KIND, said, toJSON } from './wire.mjs';

const MACHINE = 'coda/machine@1';

export const TIMEOUT_MS = 15_000, REUSE_MS = 2 * 60_000;
const text = value => typeof value === 'string' && value !== '';
const isLease = value => text(value?.account) && text(value.accessToken) && Number.isFinite(value.expiresAt) && text(value.baseUrl)
  && text(value.appId) && text(value.appSecret);
const MISMATCH = '飞书托管机的回答不对：两台机器的飞书插件版本可能对不上';
const NOT_READY = {
  signed_out: (alias, at) => `飞书账号「${alias}」还没有登录或已退出：请到托管机「${at}」的 Coda「资源」页登录`,
  needs_sign_in: (alias, at) => `飞书账号「${alias}」的登录已失效：请到托管机「${at}」的 Coda「资源」页重新登录`,
  unconfigured: (alias, at) => `飞书账号「${alias}」在托管机「${at}」上的设置不完整：请在那台的飞书插件设置里补齐 App ID 与 App Secret`,
};
const notReady = (alias, record) => said(NOT_READY[record.spec.state](alias, record.location), 'not_ready', 409);
// What a lease kept is of: its host's record, the app, the site and the sign-in.
const keyOf = record => JSON.stringify([record.owner, record.id, record.spec.appId ?? '', record.spec.site ?? '', record.spec.sessionVersion ?? '']);

export class FeishuRouter {
  // `hub`: this machine's (lib/hub.mjs); `defaultAccount()`: this machine's `feishu.account`.
  constructor(coda, { hub = null, defaultAccount = () => '', now = Date.now, timeoutMs = TIMEOUT_MS } = {}) {
    this.coda = coda; this.hub = hub; this.defaultAccount = defaultAccount; this.now = now; this.timeoutMs = timeoutMs;
    this.cache = new Map(); this.generation = 0;
  }
  // Forgets every lease, and what is under way is not kept.
  clear() { this.cache.clear(); this.generation++; }
  // The account to use and the record of the one online machine that hosts it.
  async route(requested) {
    const [listed, machines] = await Promise.all([this.coda.list(KIND), this.coda.list(MACHINE).catch(() => [])]);
    const offline = new Set(machines.filter(machine => machine.status?.offline === true).map(machine => machine.owner));
    const all = listed.filter(entry => text(entry.spec?.account)), records = all.filter(entry => entry.local || !offline.has(entry.owner));
    const aliases = [...new Set(records.map(entry => entry.spec.account))].sort();
    for (const [kept, { key }] of this.cache) {
      const hosts = records.filter(entry => entry.spec.account === kept);
      if (hosts.length !== 1 || hosts[0].spec.state !== 'ready' || keyOf(hosts[0]) !== key) this.cache.delete(kept);
    }
    let alias = typeof requested === 'string' && requested.trim() ? requested.trim() : String(this.defaultAccount() ?? '').trim();
    if (!alias) {
      const ready = [...new Set(records.filter(entry => entry.spec.state === 'ready').map(entry => entry.spec.account))].sort();
      if (ready.length > 1)
        throw said(`空间里有多个飞书账号（${ready.join('、')}）：请在飞书插件设置「默认账号」（feishu.account）里填要用的别名，可按 Tag 或目录覆盖`, 'ambiguous_account', 409);
      if (!ready.length)
        throw said(aliases.length ? `空间里的飞书账号（${aliases.join('、')}）都还不能用：请到托管机的「资源」页登录，或在「默认账号」（feishu.account）里指定一个`
          : '空间里没有托管飞书账号的机器：请先在一台常驻机器的飞书插件设置里打开「托管飞书登录」并添加账号', 'no_account', 404);
      alias = ready[0];
    }
    const hosts = records.filter(entry => entry.spec.account === alias);
    if (hosts.length > 1)
      throw said(`有 ${hosts.length} 台机器同时托管飞书账号「${alias}」（${hosts.map(entry => entry.location).join('、')}）：只在其中一台打开「托管飞书登录」`, 'conflict', 409);
    const away = all.filter(entry => entry.spec.account === alias);
    if (!hosts.length && away.length)
      throw said(`飞书账号「${alias}」的托管机（${away.map(entry => entry.location).join('、')}）离线：等它上线后再试`, 'host_offline', 503);
    if (!hosts.length)
      throw said(`空间里没有在线的机器托管飞书账号「${alias}」${aliases.length ? `（现有：${aliases.join('、')}）` : ''}：检查别名，或托管机是否在线`, 'no_account', 404);
    return { alias, record: hosts[0] };
  }
  // A lease of the account; the one kept (by alias, `{ key, lease }`) while it is of the same host, app, site and sign-in.
  async lease(requested) {
    const generation = this.generation, { alias, record } = await this.route(requested);
    if (record.spec.state !== 'ready') throw notReady(alias, record);
    const key = keyOf(record), kept = this.cache.get(alias);
    if (kept?.key === key && kept.lease.expiresAt - this.now() > REUSE_MS) return kept.lease;
    const lease = record.local ? await this.#local(alias) : await this.#remote(alias, record);
    if (generation === this.generation) this.cache.set(alias, { key, lease });
    return lease;
  }
  #local(alias) {
    if (!this.hub?.isHost) throw said(`本机的飞书账号「${alias}」记录已过时：这台机器已关掉「托管飞书登录」`, 'not_host', 503);
    return this.hub.lease(alias);
  }
  async #remote(alias, record) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), this.timeoutMs);
    let response, body;
    try {
      response = await this.coda.openStream({ kind: KIND, id: record.id }, 'lease',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: alias }), signal: stop.signal });
      body = await response.text();
    } catch (error) {
      throw said(`飞书托管机「${record.location}」暂时连不上（${stop.signal.aborted ? '超时' : error?.code ?? '连接中断'}）`, 'unreachable', 503);
    } finally { clearTimeout(timer); }
    let value;
    try { value = JSON.parse(body); } catch {}
    if (response.ok) {
      if (!isLease(value) || value.account !== alias) throw said(MISMATCH, 'bad_answer', 502);
      const { account, accessToken, expiresAt, baseUrl, appId, appSecret, userName, host } = value;
      return { account, accessToken, expiresAt, baseUrl, appId, appSecret, userName: typeof userName === 'string' ? userName : '', host: text(host) ? host : record.location };
    }
    if (text(value?.error?.code) && text(value.error.message)) throw said(value.error.message.slice(0, 400), value.error.code, response.status);
    throw said(`飞书托管机「${record.location}」拒绝了请求（HTTP ${response.status}）`, 'rejected', response.status);
  }
  // What `feishu-cli auth status` shows: the account routed to, its host, user and site, and whether a lease can be had now and
  // until when. No token or secret.
  async status(requested) {
    const { alias, record } = await this.route(requested);
    const base = { account: alias, host: record.location, local: Boolean(record.local), site: record.spec.site ?? '', state: record.spec.state ?? '',
      userName: record.spec.userName ?? '' };
    try {
      const lease = await this.lease(alias);
      return { ...base, userName: lease.userName || base.userName, online: true, expiresAt: lease.expiresAt };
    } catch (error) {
      return { ...base, online: false, error: error?.safe ? toJSON(error) : { code: 'internal', message: '飞书账号服务出错' } };
    }
  }
}
