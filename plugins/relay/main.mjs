// 跨机器 Agent。两台各有一半，每台装了都是两半都有：
//   「Agent 所在那台」：放一条本机的 relay/host@1 记录，实现它的两条流 out、in（lib/host.mjs）；
//   「用的那台」：接线入口（entrance.mjs）连上这里开的 socket，模块把它接到那台（lib/client.mjs）。见 README。
import { RelayHost } from './lib/host.mjs';
import { RelayClient } from './lib/client.mjs';

let host, client;
// `keepAliveMs` 只为测试里不真等：out 上多久没有字节就写一个空行。
export async function activate(coda, options) {
  host = new RelayHost(coda, options);
  client = new RelayClient(coda);
  try { await host.start(); await client.start(); } catch (error) { await deactivate(); throw error; }
}
export async function deactivate() {
  await Promise.all([host?.stop(), client?.stop()]);
  host = null; client = null;
}
