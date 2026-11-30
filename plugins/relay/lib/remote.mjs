// 「用的那台」到 Agent 所在那台的一条连接：一个会话一条，经那台 relay/host@1 记录的两条流接上它起的真 Agent。
//   读：`out` 的第一行必须是那台的问候（会话目录），之后按行交给 `onMessage`，空行丢掉，结束时没以换行结束的半行不交。
//   写：一条一条经 `in` 发，上一条收到 204 才发下一条；哪一条失败，连接就坏了，后面的不发。
// 坏了（out 结束或出错、某次 in 失败）只说一次（`onBroken`）；`close` 是自己不要了（停止、入口断了），不说。
// 两样都让等着的自己的请求失败，并中止 out（那台随之结束 Agent）。
import { randomBytes } from 'node:crypto';
import { greeted } from './host.mjs';

export class Remote {
  // `host`：那台的 relay/host@1 记录 `{ kind, id }`；`session`：会话键（本机会话 ID）；`agent`：要起的 Agent。
  constructor(coda, { host, session, agent, onMessage, onBroken }) {
    this.coda = coda; this.host = host; this.session = session; this.agent = agent;
    this.onMessage = onMessage; this.onBroken = onBroken;
    this.stop = new AbortController(); this.reader = null; this.ended = null;
    this.writing = Promise.resolve(); this.own = new Map(); this.tag = randomBytes(6).toString('hex'); this.next = 0;
  }
  // 打开 out（那台的 Agent 起来了才有回答）。
  async open() {
    const response = await this.coda.openStream(this.host, 'out', { search: `?session=${this.session}&agent=${this.agent}`, signal: this.stop.signal });
    this.reader = response.body.getReader();
    if (this.ended) { this.reader.cancel().catch(() => {}); throw new Error(this.ended); }
  }
  // 读第一行，按原样校验：不是问候（含空行：旧版的 out 先写一个空行）就是两台的 relay 对不上。`cwd` 是对方的会话目录。之后在后台按行读。
  async greet() {
    const first = await this.line(true);
    if (first === null) throw new Error('out 没有问候就结束了');
    this.cwd = greeted(first);
    if (!this.cwd) throw new Error('out 的第一行不是 relay 的问候：两台的 relay 版本对不上，都升到最新再试');
    this.read();
  }
  // 下一行（`blank` 为真时空行也算），结束时为 null（没以换行结束的半行丢掉）。按字节切行，不管怎么分块。
  async line(blank = false) {
    this.buffer ??= ''; this.decoder ??= new TextDecoder();
    for (;;) {
      for (let at; (at = this.buffer.indexOf('\n')) >= 0;) {
        const line = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        if (blank || line.trim()) return line;
      }
      const { value, done } = await this.reader.read();
      if (done) return null;
      this.buffer += this.decoder.decode(value, { stream: true });
    }
  }
  async read() {
    try {
      for (let line; (line = await this.line()) !== null;) this.receive(line);
      this.fail('对方的 Agent 已结束');
    } catch (error) { this.fail(`读对方的 Agent 时断了：${error.message}`); }
  }
  // 自己请求的回答在这里收掉（`onReply` 在读下一行前跑），别的交出去；不是 JSON 的行原样交出去（`message` 为 null）。
  receive(line) {
    if (this.ended) return;
    let message = null;
    try { message = JSON.parse(line); } catch {}
    const mine = message && !('method' in message) && this.own.get(message.id);
    if (!mine) { this.onMessage(message, line); return; }
    this.own.delete(message.id);
    if (message.error) mine.reject(Object.assign(new Error(`对方的 Agent 拒绝了 ${mine.method}：${message.error.message ?? JSON.stringify(message.error)}`), { rpc: message.error.code }));
    else { mine.onReply?.(message.result); mine.resolve(message.result); }
  }
  // 模块自己的请求：ID 与后端的不会相撞，回答不往后端转。
  request(method, params, onReply) {
    if (this.ended) return Promise.reject(new Error(this.ended));
    const id = `relay-${this.tag}-${this.next++}`;
    return new Promise((resolve, reject) => {
      this.own.set(id, { method, onReply, resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }
  // 排在上一条之后发；上一条失败了（连接已坏）就不发。返回的在这一条写进去了（in 成功）时为真，没写成为假，不会 reject。
  send(message) {
    const body = `${JSON.stringify(message)}\n`;
    return this.writing = this.writing.then(async () => {
      if (this.ended) return false;
      try { await this.coda.openStream(this.host, 'in', { search: `?session=${this.session}`, body, signal: this.stop.signal }); return true; }
      catch (error) { this.fail(`写给对方的 Agent 失败：${error.message}`); return false; }
    });
  }
  fail(reason) {
    if (this.end(reason)) this.onBroken(reason);
  }
  close(reason) { this.end(reason); }
  end(reason) {
    if (this.ended) return false;
    this.ended = reason;
    for (const { reject } of this.own.values()) reject(new Error(reason));
    this.own.clear();
    this.stop.abort();
    this.reader?.cancel().catch(() => {});
    return true;
  }
}
