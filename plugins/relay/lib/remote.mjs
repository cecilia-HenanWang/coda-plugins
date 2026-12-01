// 「用的那台」到 Agent 所在那台的一条连接：一个入口进程一条，经那台 relay/host@1 记录的两条流接上它起的真 Agent。
//   读：`out` 的第一行必须是那台的问候（会话目录），之后按行交给 `onLine`，空行丢掉，结束时没以换行结束的半行不交。
//   写：一行一行经 `in` 发，上一行收到 204 才发下一行；哪一行失败，连接就坏了，后面的不发。
// 坏了（out 结束或出错、某次 in 失败）只说一次（`onBroken`）；`close` 是自己不要了（入口断了、等问候过了期限），不说。
// 两样都中止 out（那台随之结束 Agent）。
import { greeted } from './host.mjs';

export class Remote {
  // `host`：那台的 relay/host@1 记录 `{ kind, id }`；`session`：会话键（只标识这一条连接）；`agent`：要起的 Agent。
  constructor(coda, { host, session, agent, onLine, onBroken }) {
    this.coda = coda; this.host = host; this.session = session; this.agent = agent;
    this.onLine = onLine; this.onBroken = onBroken;
    this.stop = new AbortController(); this.reader = null; this.ended = null; this.writing = Promise.resolve();
  }
  // 打开 out（那台的 Agent 起来了才有回答），读第一行，按原样校验：不是问候就是两台的 relay 对不上。`cwd` 是那台的会话目录。之后在后台按行读。
  async open() {
    const response = await this.coda.openStream(this.host, 'out', { search: `?session=${this.session}&agent=${this.agent}`, signal: this.stop.signal });
    this.reader = response.body.getReader();
    if (this.ended) { this.reader.cancel().catch(() => {}); throw new Error(this.ended); }
    const first = await this.line(true);
    if (first === null) throw new Error(this.ended ?? 'out 没有问候就结束了');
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
      for (let line; (line = await this.line()) !== null;) if (!this.ended) this.onLine(line);
      this.fail('那台的 Agent 已结束');
    } catch (error) { this.fail(`读那台的 Agent 时断了：${error.message}`); }
  }
  // 排在上一行之后发；上一行失败了（连接已坏）就不发。
  send(line) {
    this.writing = this.writing.then(async () => {
      if (this.ended) return;
      try { await this.coda.openStream(this.host, 'in', { search: `?session=${this.session}`, body: `${line}\n`, signal: this.stop.signal }); }
      catch (error) { this.fail(`写给那台的 Agent 失败：${error.message}`); }
    });
  }
  fail(reason) {
    if (this.close(reason)) this.onBroken(reason);
  }
  close(reason) {
    if (this.ended) return false;
    this.ended = reason;
    this.stop.abort();
    this.reader?.cancel().catch(() => {});
    return true;
  }
}
