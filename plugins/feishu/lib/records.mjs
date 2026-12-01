// The `feishu/account@1` records of a machine, as its records command (scripts/accounts.mjs) prints them, and the one of an
// account its hub (lib/hub.mjs) writes again at once when a renewal finds the login dead: on the host (`feishu.host`), one per
// account of `feishu.accounts`, saying only its alias, App ID, site, whether it can be leased now (`state`), who signed in, and
// which sign-in it is (`sessionVersion`, the login's random name, '' with none); elsewhere none. An account whose login file
// cannot be read needs signing in again; the others are as they are. No token or secret is in them.
import { recordKey } from './config.mjs';
import { generation } from './oauth.mjs';
import { StoreError, readToken, tokenMatchesAccount } from './store.mjs';

// `ready`: signed in, its token valid or renewable; `signed_out`: no login; `needs_sign_in`: a login that can no longer be used;
// `unconfigured`: the App ID, the App Secret or the site is missing or wrong.
function state(account, login, now) {
  if (account.problem) return 'unconfigured';
  if (!login) return 'signed_out';
  if (!tokenMatchesAccount(login, account)) return 'needs_sign_in';
  if (login.refreshToken === null) return login.expiresAt > now ? 'ready' : 'needs_sign_in';
  return login.refreshFailure?.generation === generation(login.refreshToken) ? 'needs_sign_in' : 'ready';
}

// The record of one account of lib/config.mjs's (with its App Secret).
export function accountRecord(account, stateDir = process.env.CODA_PLUGIN_STATE, now = Date.now()) {
  const spec = { account: account.alias, appId: account.appId, site: account.baseUrl };
  let login;
  try { login = account.problem ? null : readToken(account.alias, stateDir); } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return { key: recordKey(account.alias), spec: { ...spec, state: 'needs_sign_in', userName: '', sessionVersion: '' } };
  }
  const user = login?.user ?? {};
  return { key: recordKey(account.alias), spec: { ...spec, state: state(account, login, now), userName: user.name || user.enName || '', sessionVersion: login?.session ?? '' } };
}

// `config`: lib/config.mjs's, with each account's App Secret.
export const accountRecords = (config, stateDir = process.env.CODA_PLUGIN_STATE, now = Date.now()) =>
  config.isHost ? config.accounts.map(account => accountRecord(account, stateDir, now)) : [];
