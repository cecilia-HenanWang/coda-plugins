// The account-hosting settings of the plugin, as Coda hands them to its processes (`CODA_PLUGIN_SETTINGS`, JSON):
// `codex.accountHosting` ('local' | 'host' | 'remote'), `codex.accountHost` and `codex.multipleAccounts`.
function settings(env) {
  try {
    const value = JSON.parse(env.CODA_PLUGIN_SETTINGS || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
export const hostingMode = (env = process.env) => {
  const mode = settings(env)['codex.accountHosting'];
  return mode === 'host' || mode === 'remote' ? mode : 'local';
};
export const accountHost = (env = process.env) => {
  const host = settings(env)['codex.accountHost'];
  return typeof host === 'string' ? host.trim() : '';
};
export const multipleAccounts = (env = process.env) => settings(env)['codex.multipleAccounts'] === true;
// What a consumer of the space's hosting says to a login or an action meant for this machine's own accounts.
export const remoteRefusal = '当前机器已启用 Codex 空间集中托管，请在托管机管理或切换账号';
export const isHostMode = (env = process.env) => hostingMode(env) === 'host';
export const isRemoteMode = (env = process.env) => hostingMode(env) === 'remote';
// Whether the managed accounts are kept on this machine, and whether sessions take their tokens from the account bridge.
export const usesManagedStore = (env = process.env) => isHostMode(env) || (hostingMode(env) === 'local' && multipleAccounts(env));
export const usesAccountBridge = (env = process.env) => hostingMode(env) !== 'local' || multipleAccounts(env);
