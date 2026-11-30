// 「用的那台」：Agent `relay` 的入口进程（agent/entry.mjs）连上这里开的 Unix socket，一条连接是一个会话的一次进程生命，
// 上面按行说 ACP（JSON-RPC）。这一版全在本机回答：握手、会话、模型列表与设模型；还不连对方，prompt 以「还没接通」失败。
// socket 在一个短的、0700 的私有目录里（状态目录可能太长，放不下 socket 的路径），状态目录里的 ADDRESS 文件写着它的路径；
// 每一代模块用自己的目录，退出时只删自己的，ADDRESS 由下一代整个换掉，不删（删了可能删掉新一代刚写的）。
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { borrowable, configOptions, optionId, OWN_DEFAULT } from './catalog.mjs';

export const ADDRESS = 'agent-socket';
// JSON-RPC 与 ACP 的错误码。
const INVALID_PARAMS = -32602, NOT_FOUND = -32002, NO_METHOD = -32601, INTERNAL = -32603;
const failure = (code, message) => Object.assign(new Error(message), { rpc: code });

// 固定的最小能力：接受配置探测与会话指令（systemPrompt，留给下一块交给对方），不收图片等额外输入，不恢复会话。
const INITIALIZED = { protocolVersion: 1, agentCapabilities: { loadSession: false, sessionCapabilities: { systemPrompt: {} }, _meta: { coda: { probe: {} } } }, authMethods: [] };

export class RelayClient {
  constructor(coda) { this.coda = coda; this.connections = new Set(); }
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
  // 一条连接：按到达的先后逐条处理，回答也按这个先后。没以换行结束的半条（连接断在一行中间）不处理。
  // 会话的状态只在这条连接上，连接断了就都没有了。
  serve(connection) {
    this.connections.add(connection);
    // `init`：后端这次 initialize 的参数；`sessions`：会话 ID → `{ probe, params?, groups, model, chosen }`（`chosen.options` 按对方的原 ID），
    // `params` 是 session/new 的参数（探测的不留），下一块拿去和真 Agent 握手、开会话。
    const link = { init: null, sessions: new Map() };
    const say = message => connection.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    let buffer = '', queue = Promise.resolve();
    connection.setEncoding('utf8');
    connection.on('data', text => {
      buffer += text;
      for (let at; (at = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (line.trim()) queue = queue.then(() => this.message(link, line, say));
      }
    });
    connection.on('error', () => {});
    connection.on('close', () => this.connections.delete(connection));
  }
  async message(link, line, say) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params } = message ?? {};
    if (typeof method !== 'string') return;
    try {
      const result = await this.answer(link, method, params ?? {});
      if (id !== undefined && id !== null) say({ id, result });
    } catch (error) {
      if (id !== undefined && id !== null) say({ id, error: { code: error.rpc ?? INTERNAL, message: error.message } });
    }
  }
  async answer(link, method, params) {
    if (method === 'initialize') { link.init = params; return INITIALIZED; }
    if (method === 'session/new') return this.open(link, params);
    if (method === 'session/set_config_option') return this.set(this.session(link, params), params);
    if (method === 'session/prompt') {
      const session = this.session(link, params);
      if (session.probe) throw failure(INVALID_PARAMS, '配置探测会话不接受 prompt');
      throw failure(INTERNAL, 'relay 还没接通别台的 Agent：这一版只列出模型，还不能对话');
    }
    // 没有一轮在进行，取消什么也不用做。
    if (method === 'session/cancel') return null;
    throw failure(NO_METHOD, `relay 不支持 ${method}`);
  }
  async open(link, params) {
    const probe = params._meta?.coda?.probe;
    if (probe !== undefined && probe !== true) throw failure(INVALID_PARAMS, '_meta.coda.probe 只能是 true');
    const groups = await borrowable(this.coda);
    if (!groups.length) throw failure(NOT_FOUND, '空间里没有能借用的 Agent：要有另一台在线的机器装着 relay 和 Agent');
    const sessionId = randomUUID(), model = groups[0].models[0].value;
    link.sessions.set(sessionId, { probe: probe === true, ...(probe ? {} : { params }), groups, model, chosen: { options: {} } });
    return { sessionId, configOptions: configOptions(groups, model, { options: {} }) };
  }
  session(link, { sessionId }) {
    const session = link.sessions.get(sessionId);
    if (!session) throw failure(NOT_FOUND, `没有会话 ${sessionId}`);
    return session;
  }
  // 设模型换成那个模型自己的强度与选项（之前选的都不算了）；设强度或别的选项只在当前模型有它时收。
  set(session, { configId, value }) {
    const invalid = () => failure(INVALID_PARAMS, `${configId} 不能设成 ${JSON.stringify(value)}`);
    const model = session.groups.flatMap(group => group.models).find(one => one.value === session.model);
    if (configId === 'model') {
      if (!session.groups.some(group => group.models.some(one => one.value === value))) throw invalid();
      session.model = value; session.chosen = { options: {} };
    } else if (configId === 'effort' && model.efforts.length) {
      if (value !== OWN_DEFAULT && !model.efforts.some(effort => effort.id === value)) throw invalid();
      if (value === OWN_DEFAULT) delete session.chosen.effort; else session.chosen.effort = value;
    } else {
      const option = model.options.find(one => optionId(one.id) === configId);
      if (!option) throw invalid();
      if (option.type === 'boolean' ? typeof value !== 'boolean' : value !== OWN_DEFAULT && !option.choices.some(one => one.id === value)) throw invalid();
      if (value === OWN_DEFAULT) delete session.chosen.options[option.id]; else session.chosen.options[option.id] = value;
    }
    return { configOptions: configOptions(session.groups, session.model, session.chosen) };
  }
}
