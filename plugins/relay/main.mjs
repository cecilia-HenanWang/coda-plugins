// 跨机器 Agent，「Agent 所在那台」一侧：放一条本机的 relay/host@1 记录，实现它的两条流 out、in（见 lib/host.mjs 与 README）。
import { RelayHost } from './lib/host.mjs';

let host;
// `keepAliveMs` 只为测试里不真等：out 上多久没有字节就写一个空行。
export async function activate(coda, options) {
  host = new RelayHost(coda, options);
  try { await host.start(); } catch (error) { await host.stop(); throw error; }
}
export async function deactivate() { await host?.stop(); host = null; }
