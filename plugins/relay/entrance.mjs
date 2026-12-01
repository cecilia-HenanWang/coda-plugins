// relay 的接线入口（清单的 `agentEntrances`）：Coda 要用别台的 Agent 时起它，经 ACP 驱动它。它只是一根管子：
// 连上本插件模块开的 Unix socket，先发一行目标（Coda 给的 CODA_AGENT_TARGET*），之后把标准输入原样送过去，把收到的原样写到标准输出
// （接到那台、改写哪几处由模块做，lib/client.mjs）。socket 的路径在状态目录的 agent-socket 文件里。
// 连不上或连接断了，在标准错误写一句原因、以非零退出；是 Coda 先关了标准输入（会话结束）的，等模块那头也关了再正常退出。
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

const end = (code, reason) => process.stdout.write('', () => {
  if (!reason) process.exit(code);
  process.stderr.write(`relay：${reason}\n`, () => process.exit(code));
});
const env = process.env;
let path;
try { path = readFileSync(join(env.CODA_PLUGIN_STATE, 'agent-socket'), 'utf8'); }
catch (error) { end(1, `找不到 relay 模块的地址（插件没启用或还没起来）：${error.message}`); }
if (path) {
  const socket = connect(path);
  let connected = false, inputEnded = false, failed = null;
  socket.once('connect', () => {
    connected = true;
    socket.write(`${JSON.stringify({ relay: { target: env.CODA_AGENT_TARGET, machine: env.CODA_AGENT_TARGET_MACHINE, agent: env.CODA_AGENT_TARGET_AGENT,
      via: { kind: env.CODA_AGENT_TARGET_VIA_KIND, id: env.CODA_AGENT_TARGET_VIA_ID } } })}\n`);
    process.stdin.once('end', () => { inputEnded = true; });
    process.stdin.pipe(socket);
    socket.pipe(process.stdout, { end: false });
  });
  socket.on('error', error => { failed = error; });
  socket.once('close', () => {
    if (!connected) end(1, `连不上 relay 模块：${failed?.message ?? '连接被关闭'}`);
    else if (inputEnded && !failed) end(0);
    else end(1, `与 relay 模块的连接断了${failed ? `：${failed.message}` : ''}`);
  });
}
