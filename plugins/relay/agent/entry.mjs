// Agent `relay` 的入口：只把标准输入原样送进本插件模块开的 Unix socket，把收到的原样写到标准输出（ACP 由模块回答，lib/client.mjs）。
// socket 的路径在状态目录的 agent-socket 文件里。连不上或连接断了，在标准错误写一句原因、以非零退出；
// 是 Coda 先关了标准输入（会话结束）的，等模块那头也关了再正常退出。
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

const end = (code, reason) => process.stdout.write('', () => {
  if (!reason) process.exit(code);
  process.stderr.write(`relay：${reason}\n`, () => process.exit(code));
});
let path;
try { path = readFileSync(join(process.env.CODA_PLUGIN_STATE, 'agent-socket'), 'utf8'); }
catch (error) { end(1, `找不到 relay 模块的地址（插件没启用或还没起来）：${error.message}`); }
if (path) {
  const socket = connect(path);
  let connected = false, inputEnded = false, failed = null;
  socket.once('connect', () => {
    connected = true;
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
