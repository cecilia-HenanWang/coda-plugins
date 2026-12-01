// 「用的那台」：接线入口（entrance.mjs）连上这里开的 Unix socket，一条连接是一个入口进程（会话的一次进程生命）。
// 连接的第一行是入口发来的目标（Coda 给它的 CODA_AGENT_TARGET*）；模块随即按目标里那台的 relay/host@1 记录打开 out，
// 在那台干净地起真 Agent（lib/remote.mjs），等到问候行，再把排着的与之后的 ACP 行依次转过去，两个方向原样，只改写：
//   session/new、session/load 的参数（cwd 换成那台的目录、不给 MCP 与附加目录、会话指令换成显示说明）；
//   新会话第一条不是斜杠命令的 session/prompt 开头那块 Coda 的会话指令（真 Agent 不收 systemPrompt 时才有，换成显示说明）；
//   两边工作目录之下的路径（lib/peer.mjs）。
// 问候之前就连不上（含过了期限）：排着的（还没到的，下一个）请求各回一个错误，关掉到入口的连接；问候之后连接坏了：关掉到入口的连接。入口都以非零退出。
// 恢复：真 Agent 答了 session/new 就把那台的目录存进状态目录的 links/<机器、Agent、会话 ID 的 SHA-256>.json；
// 新的入口发 session/load 时按这次的目标与会话 ID 找到它，把 cwd 换回原来那台的目录，没有记录的当场以错误回答，不发给那台。
// socket 在一个短的、0700 的私有目录里（状态目录可能太长，放不下 socket 的路径），状态目录里的 ADDRESS 文件写着它的路径；
// 每一代模块用自己的目录，退出时只删自己的，ADDRESS 由下一代整个换掉，不删（删了可能删掉新一代刚写的）。
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { down, INSTRUCTIONS, instructionsBlock, isCommand, isInstructionsBlock, mapping, up } from './peer.mjs';
import { Remote } from './remote.mjs';

export const ADDRESS = 'agent-socket';
// 接线记录的目录（状态目录下），一个会话一个文件。
export const LINKS = 'links';
// 等那台问候的期限：openStream 要等到第一个字节（问候）才回来，那台收下请求却迟迟不起 Agent，入口不能一直挂着。
export const GREETING_MS = 60_000;
// JSON-RPC 与 ACP 的错误码。
const NOT_FOUND = -32002, INTERNAL = -32603;
const key = id => JSON.stringify(id);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const filled = value => typeof value === 'string' && value.length > 0;

export class RelayClient {
  // `greetingMs`：等问候的期限，只为测试换短。
  constructor(coda, { greetingMs = GREETING_MS } = {}) { this.coda = coda; this.greetingMs = greetingMs; this.connections = new Set(); }
  async start() {
    this.dir = await mkdtemp(join(tmpdir(), 'coda-relay-'));
    this.socket = join(this.dir, 'agent.sock');
    this.server = createServer(connection => this.serve(connection));
    await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(this.socket, resolve); });
    // 整个换上，入口读不到写了一半的。
    const address = join(this.coda.plugin.state, ADDRESS), written = `${address}.${randomBytes(6).toString('hex')}`;
    await writeFile(written, this.socket);
    await rename(written, address);
  }
  async stop() {
    for (const connection of this.connections) connection.destroy();
    if (this.server?.listening) await new Promise(resolve => this.server.close(resolve));
    if (this.dir) await rm(this.dir, { recursive: true, force: true });
  }
  // 一条连接：第一行是目标，之后按到达的先后逐行处理；问候之前到的排着。没以换行结束的半行（连接断在一行中间）不处理。
  // `way`：路径的对应（session/new 或 session/load 时定）；`opening`：转出去还没回答的 session/new（请求 ID → 那台的目录）；
  // `initializing`：转出去的 initialize 的请求 ID；`takes`：真 Agent 的 initialize 回答声明了 sessionCapabilities.systemPrompt；
  // `fresh`：走的是 session/new，还没过第一条不是斜杠命令的提示；`failed`：连不上时回给请求的错误。
  serve(connection) {
    this.connections.add(connection);
    const link = { connection, target: null, remote: null, queued: [], failed: null, way: null, opening: new Map(), initializing: null, takes: false, fresh: false,
      write: line => { if (connection.writable) connection.write(`${line}\n`); } };
    link.say = message => link.write(JSON.stringify({ jsonrpc: '2.0', ...message }));
    let buffer = '';
    connection.setEncoding('utf8');
    connection.on('data', text => {
      buffer += text;
      for (let at; !connection.destroyed && (at = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (!link.target) this.connect(link, line);
        else if (!line.trim()) continue;
        else if (link.failed) this.refuse(link, [line]);
        else if (link.queued) link.queued.push(line);
        else this.up(link, line);
      }
    });
    connection.on('error', () => {});
    connection.on('close', () => { this.connections.delete(connection); link.remote?.close('relay 的入口断了'); });
  }
  // 入口的第一行：`{ relay: { target, machine, agent, via: { kind, id } } }`。打开那台的 out，等问候；之后把排着的依次转过去。
  connect(link, line) {
    let target;
    try { target = JSON.parse(line)?.relay; } catch {}
    if (!filled(target?.machine) || !filled(target.agent) || !filled(target.via?.kind) || !filled(target.via.id)) {
      console.error('relay：入口的第一行不是目标（CODA_AGENT_TARGET* 不全），关掉这条连接');
      link.connection.destroy();
      return;
    }
    link.target = target;
    const remote = link.remote = new Remote(this.coda, { host: target.via, session: randomBytes(16).toString('hex'), agent: target.agent,
      onLine: line => this.down(link, line), onBroken: reason => this.broken(link, reason) });
    const late = setTimeout(() => remote.close(`${this.greetingMs / 1000} 秒没等到那台的问候`), this.greetingMs);
    remote.open().then(() => {
      const queued = link.queued;
      link.queued = null;
      for (const line of queued) this.up(link, line);
    }, error => {
      const reason = remote.ended ?? error.message;
      remote.close(reason);
      link.failed = `连不上 ${target.machine} 上的 ${target.agent}：${reason}`;
      console.error(`relay：${link.failed}`);
      const queued = link.queued;
      link.queued = null;
      this.refuse(link, queued);
    }).finally(() => clearTimeout(late));
  }
  // 连不上之后：请求各回一个错误，回过了就关掉到入口的连接。还一个请求也没到（initialize 还在路上）就等下一个请求再回、再关。
  refuse(link, lines) {
    let answered = false;
    for (const line of lines) {
      let request;
      try { request = JSON.parse(line); } catch { continue; }
      if (typeof request?.method !== 'string' || request.id === undefined || request.id === null) continue;
      link.say({ id: request.id, error: { code: INTERNAL, message: link.failed } });
      answered = true;
    }
    if (answered) link.connection.end();
  }
  // 后端 → 那台：改写后发；不用改写的发原来那一行。不是 JSON 的行原样发。
  up(link, line) {
    let message = null;
    try { message = JSON.parse(line); } catch {}
    if (!record(message)) { link.remote.send(line); return; }
    const out = this.rewrite(link, message);
    if (out) link.remote.send(out === message ? line : JSON.stringify(out));
  }
  // 改写一条上行的消息；本机已经回答了的（恢复不了的 session/load）是 null。
  rewrite(link, message) {
    const { method, params } = message;
    if (method === 'initialize') link.initializing = key(message.id);
    if (method === 'session/new' || method === 'session/load') {
      link.fresh = method === 'session/new';
      let cwd = link.remote.cwd;
      if (method === 'session/load') {
        try { cwd = this.kept(link, params.sessionId); } catch (error) {
          link.say({ id: message.id, error: { code: error.rpc ?? INTERNAL, message: `恢复不了这个会话：${error.message}` } });
          return null;
        }
      } else link.opening.set(key(message.id), cwd);
      link.way = mapping([params.cwd, cwd]);
      const { additionalDirectories, ...rest } = params;
      return { ...message, params: { ...rest, cwd, mcpServers: [],
        ...(rest.systemPrompt ? { systemPrompt: { ...rest.systemPrompt, content: [{ type: 'text', text: INSTRUCTIONS }] } } : {}) } };
    }
    if (method === 'session/prompt' && link.fresh && Array.isArray(params?.prompt) && !isCommand(params.prompt)) {
      link.fresh = false;
      const [first, ...rest] = params.prompt;
      if (!link.takes && isInstructionsBlock(first)) message = { ...message, params: { ...params, prompt: [instructionsBlock(INSTRUCTIONS), ...rest] } };
    }
    return link.way ? up(message, link.way.up) : message;
  }
  // 那台 → 后端：session/new 的回答先存下接线记录；工具步骤换路径；别的发原来那一行。
  down(link, line) {
    let message = null;
    try { message = JSON.parse(line); } catch {}
    if (!record(message)) { link.write(line); return; }
    if (!('method' in message) && key(message.id) === link.initializing) link.takes = message.result?.agentCapabilities?.sessionCapabilities?.systemPrompt != null;
    const opening = !('method' in message) && link.opening.get(key(message.id));
    if (opening) {
      link.opening.delete(key(message.id));
      if (typeof message.result?.sessionId === 'string') {
        try { this.store(link, message.result.sessionId, opening); } catch (error) {
          link.say({ id: message.id, error: { code: INTERNAL, message: `存不下这个会话的接线记录：${error.message}` } });
          return;
        }
      }
    }
    const out = link.way ? down(message, link.way.down) : message;
    link.write(out === message ? line : JSON.stringify(out));
  }
  // 问候之后连接坏了：关掉到入口的连接，入口以非零退出，后端照进程被回收后再起。
  broken(link, reason) {
    console.error(`relay：和 ${link.target.machine} 上的 ${link.target.agent} 的连接断了：${reason}`);
    link.connection.end();
  }
  // 接线记录：按这次的目标（机器、Agent）与会话 ID 一起定位，不同目标给出同一个会话 ID 也各是各的；会话 ID 由真 Agent 给，未必合文件名，
  // 取三者的 SHA-256。写临时文件再改名，整个换上；写下之后不改。
  file(link, sessionId) {
    const { machine, agent } = link.target;
    return join(this.coda.plugin.state, LINKS, `${createHash('sha256').update(JSON.stringify([machine, agent, sessionId])).digest('hex')}.json`);
  }
  store(link, sessionId, cwd) {
    const file = this.file(link, sessionId), written = `${file}.${randomBytes(6).toString('hex')}`;
    mkdirSync(join(this.coda.plugin.state, LINKS), { recursive: true });
    writeFileSync(written, JSON.stringify({ machine: link.target.machine, agent: link.target.agent, cwd }));
    renameSync(written, file);
  }
  // 恢复时那台的目录；没有记录、读不了都是错误（`rpc` 是回给后端的错误码）。
  kept(link, sessionId) {
    let text;
    try { text = readFileSync(this.file(link, sessionId), 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(new Error('这个会话在本机没有接线记录'), { rpc: NOT_FOUND });
      throw new Error(`接线记录读不了：${error.message}`);
    }
    return JSON.parse(text).cwd;
  }
}
