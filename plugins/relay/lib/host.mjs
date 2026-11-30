// 「Agent 所在那台」：每台一条 relay/host@1 记录（key `host`），别台的 relay 打开它的两条流用这台上已装的 Agent。
//   out（读流）：在 <状态目录>/sessions/<session>/ 里起 Agent，起来就先写一行问候（带这个会话目录），之后是它标准输出的字节，原样、不缓冲；
//     安静时在行与行之间写空行保活。
//   in（写流）：请求体收完整了一次写进这个会话的 Agent 的标准输入，写完回答 204；没收完的一个字节也不写。
//     同一会话的几次 in 按进入处理函数的先后写入：谁先收完不算。
// 一个会话键同一时刻只有一个活着的 Agent：再开 out 先结束上一个、等它退出；读的一方走了或它的标准输出结束了就结束它（整组），
// 它退出 out 就结束。
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export const HOST = 'relay/host@1', KEY = 'host', RELAY = 'relay';
// 明显短于后端的 120 秒空闲中止。
export const KEEP_ALIVE_MS = 30_000;
// 一次 in 的请求体上限：远大于一条 ACP 消息（含内联的图片）。
export const MAX_IN_BYTES = 16 * 1024 * 1024;
const NEWLINE = new Uint8Array([10]);
// out 的第一行：relay 自己的问候，不是 JSON-RPC（没有 `jsonrpc`），带 Agent 的会话目录（真实路径），用的那台拿它开会话、换算路径。
export const greeting = cwd => `${JSON.stringify({ relay: { cwd } })}\n`;
export function greeted(line) {
  try { const cwd = JSON.parse(line)?.relay?.cwd; return typeof cwd === 'string' && cwd.startsWith('/') ? cwd : null; } catch { return null; }
}

// 标准输出逐块转成响应体：先是问候行（调用方等到第一个字节才拿到回答，ACP 的 Agent 却要等 initialize 才开口），
// 之后读的人要一块才取一块（回压到 Agent 的管道上）。等了 `keepAliveMs` 还没有字节，且上一块
// 以换行结束（不在一行中间），就写一个空行；ACP 是按行的 JSON，对端丢掉空行。
function relayed(stdout, keepAliveMs, stop, first) {
  const chunks = stdout[Symbol.asyncIterator]();
  let next = null, lineStart = true;
  return new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(first)); },
    async pull(controller) {
      for (;;) {
        next ??= chunks.next();
        let timer;
        const got = await Promise.race([next, new Promise(resolve => { timer = setTimeout(resolve, keepAliveMs); })]);
        clearTimeout(timer);
        if (!got) {
          if (!lineStart) continue;
          controller.enqueue(NEWLINE);
          return;
        }
        next = null;
        if (got.done) { controller.close(); return; }
        controller.enqueue(got.value);
        lineStart = got.value[got.value.length - 1] === 10;
        return;
      }
    },
    cancel() { stop.abort(); return chunks.return?.(); },
  }, { highWaterMark: 0 });
}


export class RelayHost {
  constructor(coda, { keepAliveMs = KEEP_ALIVE_MS } = {}) {
    this.coda = coda; this.keepAliveMs = keepAliveMs;
    // 会话键 → 它此刻的 Agent，到进程退出（或没起成）才摘掉：`stop` 结束它（已触发就是正在结束），`child` 起好之后才有，
    // `ended` 在它退出（或没起成）后 resolve；`writing` 是排在最后的那次 in 轮完（写了或失败了），从不 reject。
    this.sessions = new Map(); this.served = [];
  }
  async start() {
    await this.coda.replace(HOST, [{ key: KEY, spec: {} }]);
    this.served.push(await this.coda.stream(HOST, 'out', (request, ctx) => this.out(ctx)));
    this.served.push(await this.coda.stream(HOST, 'in', (request, ctx) => this.in(request, ctx)));
  }
  // 两条流只给别台（或本台）的 relay 自己用：不是权限控制，只是别的来访一律不收。
  admit(caller) {
    if (caller.plugin !== RELAY) throw this.coda.error('forbidden', '这条流只收 relay 插件的来访', { effects: 'none' });
  }
  async out({ input: { session, agent }, caller, signal }) {
    this.admit(caller);
    if (agent === RELAY) throw this.coda.error('invalid_input', '不能经 relay 起 relay 自己的 Agent', { effects: 'none' });
    let ended;
    const run = { stop: new AbortController(), child: null, ended: new Promise(resolve => { ended = resolve; }), writing: Promise.resolve() };
    const { signal: stop } = run.stop, previous = this.sessions.get(session);
    const forget = () => { if (this.sessions.get(session) === run) this.sessions.delete(session); ended(); };
    signal.addEventListener('abort', () => run.stop.abort(), { once: true });
    if (signal.aborted) run.stop.abort();
    this.sessions.set(session, run);
    const cwd = join(this.coda.plugin.state, 'sessions', session);
    try {
      if (previous) { previous.stop.abort(); await previous.ended; }
      // 等上一个结束的时候，读的人走了，或这个会话又开了一次。
      if (stop.aborted) throw this.coda.error('conflict', `会话 ${session} 又打开了一次，或读的一方已经走了`, { effects: 'none' });
      mkdirSync(cwd, { recursive: true });
      run.child = await this.coda.spawnAgent(agent, { cwd, signal: stop });
    } catch (error) { forget(); throw error; }
    const { stdin, stdout, stderr, exited } = run.child;
    exited.catch(() => {}).then(forget);
    // 标准输出结束了 out 就结束，没有 out 的 Agent 不留着。
    stdout.once('end', () => run.stop.abort());
    stdin.on('error', error => console.error(`relay：会话 ${session} 的 ${agent} 收不下输入：${error.message}`));
    createInterface({ input: stderr, crlfDelay: Infinity }).on('line', line => console.error(`relay：会话 ${session} 的 ${agent}：${line}`));
    return new Response(relayed(stdout, this.keepAliveMs, run.stop, greeting(realpathSync(cwd))), { headers: { 'content-type': 'application/x-ndjson' } });
  }
  async in(request, { input: { session }, caller, signal }) {
    this.admit(caller);
    const run = this.sessions.get(session), absent = () => !run?.child || run.stop.signal.aborted;
    if (absent()) throw this.coda.error('not_found', `会话 ${session} 此刻没有活着的 Agent`, { effects: 'none' });
    // 一进来就占顺位：请求体边到边收，轮到它（前面的都写了或失败了）才写；它失败了（含被取消）不写，后面的照样等前面的轮完。
    const previous = run.writing;
    const written = (async () => {
      const body = await this.collected(request);
      await previous;
      // 排队时调用方走了：它当这次没发出去，会重发；不写，让出顺位。
      if (signal.aborted) throw this.coda.error('cancelled', '调用方已取消，什么也没写', { effects: 'none' });
      if (absent()) throw this.coda.error('not_found', `会话 ${session} 此刻没有活着的 Agent`, { effects: 'none' });
      // 一次 write：整份进管道，不交错。
      await new Promise((resolve, reject) => run.child.stdin.write(body, error => error ? reject(error) : resolve()));
    })();
    run.writing = previous.then(() => written).catch(() => {});
    await written;
    return new Response(null, { status: 204 });
  }
  // 整个请求体；没传完是 interrupted，超过上限是 too_large，都没写任何东西。
  async collected(request) {
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of request.body ?? []) {
        size += chunk.length;
        if (size > MAX_IN_BYTES) throw this.coda.error('too_large', `请求体超过 ${MAX_IN_BYTES} 字节，什么也没写`, { effects: 'none' });
        chunks.push(chunk);
      }
    } catch (error) {
      if (error.code === 'too_large') throw error;
      throw this.coda.error('interrupted', `请求体没传完，什么也没写：${error.message}`, { effects: 'none' });
    }
    return Buffer.concat(chunks);
  }
  async stop() {
    await Promise.all(this.served.map(served => served.dispose()));
    const runs = [...this.sessions.values()];
    for (const run of runs) run.stop.abort();
    await Promise.all(runs.map(run => run.ended));
  }
}
