// 假 Agent：起来先写一行 hello（工作目录与 pid；带 --silent 就一直不输出），之后每收到一行 JSON 请求回一行，
// 收到的不是 JSON 回一条 garbled（带原样的那一行）。几个方法供测试用：
//   steps：写 params.count 行 step，每写一行等一条 ack 再写下一行，最后回答；partial：一行分两半写，中间停 params.ms；
//   stderr：往标准错误写 params.text；exit：退出；
//   close-stdout：关掉标准输出，进程照旧活着。
import { closeSync } from 'node:fs';
import { createInterface } from 'node:readline';

const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let acked = () => {};
if (!process.argv.includes('--silent')) send({ method: 'hello', params: { cwd: process.cwd(), pid: process.pid } });
createInterface({ input: process.stdin }).on('line', async line => {
  let message;
  try { message = JSON.parse(line); } catch { send({ method: 'garbled', params: { line } }); return; }
  const { id, method, params = {} } = message;
  if (method === 'exit') process.exit(0);
  if (method === 'ack') { acked(); return; }
  if (method === 'close-stdout') { closeSync(1); return; }
  if (method === 'stderr') process.stderr.write(`${params.text}\n`);
  if (method === 'steps') for (let i = 0; i < params.count; i++) {
    const ack = new Promise(resolve => { acked = resolve; });
    send({ method: 'step', params: { i } });
    await ack;
  }
  if (method === 'partial') {
    const text = JSON.stringify({ jsonrpc: '2.0', id, result: { partial: true } });
    process.stdout.write(text.slice(0, 10)); await sleep(params.ms); process.stdout.write(`${text.slice(10)}\n`);
    return;
  }
  send({ id, result: { method, params } });
});
