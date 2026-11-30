// 「用的那台」：Agent `relay` 的入口进程（agent/entry.mjs）连上这里开的 Unix socket，一条连接是一个会话的一次进程生命，
// 上面按行说 ACP（JSON-RPC）。握手、开会话、模型列表与设模型在本机回答；第一次 session/prompt 才连上所选机器的真 Agent
// （lib/remote.mjs），由模块代它握手、落实已选的模型与选项，之后两个方向转发，换算会话 ID、路径与配置项（lib/peer.mjs）。
// 连接坏了（out 结束、in 失败、握手被拒）：等着的请求各得一个错误，中止 out，关掉到入口的连接（入口以非零退出）。不恢复。
// socket 在一个短的、0700 的私有目录里（状态目录可能太长，放不下 socket 的路径），状态目录里的 ADDRESS 文件写着它的路径；
// 每一代模块用自己的目录，退出时只删自己的，ADDRESS 由下一代整个换掉，不删（删了可能删掉新一代刚写的）。
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { borrowable, configOptions, modelValue, optionId, OWN_DEFAULT, parseModel } from './catalog.mjs';
import { HOST } from './host.mjs';
import { down, echo, flat, INSTRUCTIONS, instructionsBlock, isCommand, isDefault, mapping, peerEffort, peerModel, peerOthers, systemPrompt, up } from './peer.mjs';
import { Remote } from './remote.mjs';

export const ADDRESS = 'agent-socket';
// JSON-RPC 与 ACP 的错误码。
const INVALID_PARAMS = -32602, NOT_FOUND = -32002, NO_METHOD = -32601, INTERNAL = -32603;
const failure = (code, message) => Object.assign(new Error(message), { rpc: code });
// 转给了对方，回答由对方来；握手时用户停止了。
const FORWARDED = Symbol('forwarded'), CANCELLED = Symbol('cancelled');
const key = id => JSON.stringify(id);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
// 等问候与整个握手的期限：后端开会话的期限在本机回答握手时就过了，对方的 Agent 起来却不答，这一轮不能一直挂着。
export const HANDSHAKE_MS = 60_000;
const timer = expire => { const at = setTimeout(expire, HANDSHAKE_MS); return () => clearTimeout(at); };

// 固定的最小能力：接受配置探测与会话指令（systemPrompt，只留讲显示的那段交给对方），不收图片等额外输入，不恢复会话。
const INITIALIZED = { protocolVersion: 1, agentCapabilities: { loadSession: false, sessionCapabilities: { systemPrompt: {} }, _meta: { coda: { probe: {} } } }, authMethods: [] };

export class RelayClient {
  // `deadline(expire)`：握手的期限，到了调 `expire`，返回的函数撤掉它；测试换成自己按的。
  constructor(coda, { deadline = timer } = {}) { this.coda = coda; this.deadline = deadline; this.connections = new Set(); }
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
  // 一条连接：按到达的先后逐条处理。没以换行结束的半条（连接断在一行中间）不处理。会话的状态只在这条连接上，连接断了就都没有了。
  // 停止不排队：一到就对这个会话那一轮生效（见 `cancel`）。一轮（`turn`）在它的提示一到就有，排队时就能被停止。
  serve(connection) {
    this.connections.add(connection);
    // `init`：后端这次 initialize 的参数；`sessions`：会话 ID → `{ id, probe, params?, groups, model, chosen, … }`（`chosen.options` 按对方的原 ID），
    // 连上之后另有 `remote`、`target`（`{ machine, agent }`）、`peer`（对方的会话 ID 与配置项）、`way`（ID 与路径的对应）、`ready`；
    // `turn`：最近到的那一轮 `{ cancelled, sent, remote }`（`remote`：这一轮正在建的连接）。
    // `waiting`：后端发来、转给了对方还没回答的请求；`asked`：对方发来、交给了后端还没回答的请求（→ 它的会话）。
    const write = text => { if (connection.writable) connection.write(text); };
    const link = { init: null, sessions: new Map(), waiting: new Map(), asked: new Map(), gone: false, connection,
      say: message => write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`), raw: line => write(`${line}\n`) };
    let buffer = '', queue = Promise.resolve();
    connection.setEncoding('utf8');
    connection.on('data', text => {
      buffer += text;
      for (let at; (at = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (!record(message)) continue;
        if (message.method === 'session/cancel') { this.cancel(link, message); continue; }
        const turn = message.method === 'session/prompt' ? this.arrived(link, message.params) : undefined;
        queue = queue.then(() => this.message(link, message, turn));
      }
    });
    connection.on('error', () => {});
    connection.on('close', () => { this.connections.delete(connection); this.gone(link, 'relay 的入口断了'); });
  }
  async message(link, message, turn) {
    if (link.gone) return;
    const { id, method } = message, reply = id !== undefined && id !== null;
    if (typeof method !== 'string') { this.answered(link, message); return; }
    try {
      const result = await this.answer(link, message, turn);
      if (result !== FORWARDED && reply) link.say({ id, result });
    } catch (error) {
      if (reply) link.say({ id, error: { code: error.rpc ?? INTERNAL, message: error.message } });
    }
  }
  async answer(link, message, turn) {
    const { method } = message, params = message.params ?? {};
    if (method === 'initialize') { link.init = params; return INITIALIZED; }
    if (method === 'session/new') return this.open(link, params);
    if (method === 'session/set_config_option') {
      const session = this.session(link, params);
      return session.ready ? this.setRemote(session, params) : this.set(session, params);
    }
    if (method === 'session/prompt') return this.prompt(link, this.session(link, params), message, turn);
    const session = link.sessions.get(params.sessionId);
    if (session?.ready) return this.forward(link, session, message);
    throw failure(NO_METHOD, `relay 不支持 ${method}`);
  }
  async open(link, params) {
    const probe = params._meta?.coda?.probe;
    if (probe !== undefined && probe !== true) throw failure(INVALID_PARAMS, '_meta.coda.probe 只能是 true');
    const groups = await borrowable(this.coda);
    if (!groups.length) throw failure(NOT_FOUND, '空间里没有能借用的 Agent：要有另一台在线的机器装着 relay 和 Agent');
    const sessionId = randomUUID(), model = groups[0].models[0].value;
    link.sessions.set(sessionId, { id: sessionId, probe: probe === true, ...(probe ? {} : { params }), groups, model, chosen: { options: {} } });
    return { sessionId, configOptions: configOptions(groups, model, { options: {} }) };
  }
  session(link, { sessionId }) {
    const session = link.sessions.get(sessionId);
    if (!session) throw failure(NOT_FOUND, `没有会话 ${sessionId}`);
    return session;
  }
  // 还没连上：设模型换成那个模型自己的强度与选项（之前选的都不算了）；设强度或别的选项只在当前模型有它时收。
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
  // 已连上：同一台同一个 Agent 的另一个模型、强度与选项转给真 Agent（按它自己的写法），回答换回本插件的写法；换机器或 Agent 的拒绝。
  // 选回「Agent 默认」：对方标了默认的设成它，没标的设回这个模型上第一次替用户设它之前对方报的值；在对方设回了才清掉本机的选择，
  // 设不回（两样都没有、被拒、没设成）就以错误回答，选择与对方的实际值都留着。
  async setRemote(session, { configId, value }) {
    const invalid = () => failure(INVALID_PARAMS, `${configId} 不能设成 ${JSON.stringify(value)}`);
    if (configId === 'model') {
      if (!session.groups.some(group => group.models.some(one => one.value === value))) throw invalid();
      const next = parseModel(value);
      if (next.machine !== session.target.machine || next.agent !== session.target.agent)
        throw failure(INVALID_PARAMS, `这个会话已经连着${this.named(session)}：换机器或换 Agent 要新开会话`);
      await this.setModel(session, next.model);
      session.chosen = { options: {} };
    } else {
      const effort = configId === 'effort';
      const option = effort ? peerEffort(session.peer) : peerOthers(session.peer).find(one => optionId(one.id) === configId);
      if (!option) throw invalid();
      const back = value === OWN_DEFAULT && option.type !== 'boolean', natives = this.natives(session);
      const chosen = effort ? session.chosen : session.chosen.options, name = effort ? 'effort' : option.id;
      const to = back ? flat(option).find(isDefault)?.value ?? natives.get(option.id) : value;
      // 用户没选过、这个模型上也没往对方写过：它本来就是对方自己的，什么也不用做。
      if (to === undefined && !Object.hasOwn(chosen, name) && !natives.has(option.id)) return { configOptions: this.echo(session) };
      if (to === undefined) throw failure(INTERNAL, `不知道对方「${option.name ?? option.id}」原来的值，设不回 Agent 默认（现在是 ${JSON.stringify(option.currentValue)}）`);
      await this.setOption(session, option, to);
      if (back) delete chosen[name]; else chosen[name] = value;
    }
    return { configOptions: this.echo(session) };
  }
  // 对方在当前模型上、替用户设之前的原值：配置项 ID → 值。模型与配置项的 ID 来自对方，用 Map，不会碰到继承来的属性。
  natives(session) {
    const model = peerModel(session.peer) ?? '';
    if (!session.peer.natives.has(model)) session.peer.natives.set(model, new Map());
    return session.peer.natives.get(model);
  }
  named(session) {
    const { machine, agent } = session.target;
    return `「${session.groups.find(group => group.id === `${machine}/${agent}`)?.name ?? `${machine} 的 ${agent}`}」`;
  }
  // 后端的配置项：模型的当前值跟着对方报的走。
  echo(session) {
    const current = peerModel(session.peer);
    if (typeof current === 'string') session.model = modelValue(session.target.machine, session.target.agent, current);
    return echo(session);
  }

  // 一轮：没连上先连，再把它转过去；回答由对方来。转出去之前被停止（排队时、连的时候、握手时）就当场按被停止结束，什么也不发，
  // 不等连接那边回来（它回来时自己作废）。它从一开始就算等着的请求，连接坏了由 `broken` 回它错误。
  async prompt(link, session, message, turn) {
    if (session.probe) throw failure(INVALID_PARAMS, '配置探测会话不接受 prompt');
    const waiting = key(message.id);
    link.waiting.set(waiting, { id: message.id, session, method: 'session/prompt' });
    try {
      if (turn.cancelled) throw CANCELLED;
      if (!session.ready) {
        const connecting = this.connect(link, session, turn);
        connecting.catch(() => {});
        await Promise.race([connecting, turn.stopped]);
      }
      if (turn.cancelled) throw CANCELLED;
    } catch (error) {
      if (!link.waiting.delete(waiting)) return FORWARDED;
      if (error === CANCELLED) return { stopReason: 'cancelled' };
      throw error;
    }
    let { prompt } = message.params;
    if (session.peer.pending && Array.isArray(prompt) && !isCommand(prompt)) {
      prompt = [instructionsBlock(session.peer.pending), ...prompt];
      session.peer.pending = null;
    }
    session.remote.send(up({ ...message, params: { ...message.params, prompt } }, session.way.up));
    turn.sent = true;
    return FORWARDED;
  }
  // 一轮的提示到了（还没排到）：它就是这个会话此刻的那一轮。
  arrived(link, params) {
    const session = link.sessions.get(params?.sessionId);
    if (!session) return undefined;
    let stop;
    session.turn = { cancelled: false, sent: false, remote: null, stopped: new Promise((_, reject) => { stop = reject; }) };
    session.turn.stopped.catch(() => {});
    session.turn.stop = () => stop(CANCELLED);
    return session.turn;
  }
  forward(link, session, message) {
    if (message.id !== undefined && message.id !== null) link.waiting.set(key(message.id), { id: message.id, session, method: message.method });
    session.remote.send(up(message, session.way.up));
    return FORWARDED;
  }
  // 后端对对方的请求（审批等）的回答，ID 原样转回去。
  answered(link, message) {
    const session = link.asked.get(key(message.id));
    if (!session) return;
    link.asked.delete(key(message.id));
    if (session.ready) session.remote.send(up(message, session.way.up));
  }
  // 停止：那一轮的提示还没转出去（排着队、在连、在握手），就让它按被停止结束、放弃正在建的连接；已经转出去了（或两轮之间）且连着，转给对方。
  cancel(link, message) {
    const session = link.sessions.get(message.params?.sessionId), turn = session?.turn;
    if (turn && !turn.sent) { turn.cancelled = true; turn.stop(); turn.remote?.close('停止了'); return; }
    if (session?.ready) session.remote.send(up(message, session.way.up));
  }

  // 连上会话当前模型所在的机器与 Agent，握手。连不上（没装、离线、Agent 起不来）只让这一轮失败；连上之后握手没成（含问候不对、过了期限）算连接坏了。
  // 这一轮被停止或入口断了，这次尝试就作废：查询回来之后、打开 out 之前、握手的每一步之前都看一眼。
  async connect(link, session, turn) {
    const { machine, agent, model } = parseModel(session.model);
    const live = () => { if (turn.cancelled) throw CANCELLED; if (link.gone) throw new Error('relay 的入口断了'); };
    session.target = { machine, agent };
    let opened = false, cancel = () => {};
    try {
      const host = (await this.coda.list(HOST)).find(one => one.owner === machine && !one.local);
      live();
      if (!host) throw new Error('那台没有装 relay');
      const remote = turn.remote = session.remote = new Remote(this.coda, { host: { kind: HOST, id: host.id }, session: session.id, agent,
        onMessage: (message, line) => this.down(link, session, message, line), onBroken: reason => this.broken(link, reason) });
      // 期限从开流算起：openStream 要等到第一个字节才回来。还没打开就到期：中止 out，只让这一轮失败；打开之后到期算连接坏了。
      const late = `连接与握手 ${HANDSHAKE_MS / 1000} 秒还没做完`;
      cancel = this.deadline(() => opened ? remote.fail(late) : remote.close(late));
      await remote.open();
      opened = true;
      live();
      await remote.greet();
      await this.handshake(link, session, remote, model, live);
      session.ready = true;
    } catch (error) {
      const { remote } = turn;
      // 这一轮已当场停止时，会话可能已在下一轮另建连接：只清自己的。
      if (session.remote === remote) { session.remote = null; session.peer = null; session.way = null; }
      if (turn.cancelled) { remote?.close('停止了'); throw CANCELLED; }
      if (!opened) { const reason = remote?.ended || error.message; remote?.close(reason); throw failure(INTERNAL, `连不上${this.named(session)}：${reason}`); }
      remote.fail(`和${this.named(session)}握手没成：${error.message}`);
      throw error;
    } finally { cancel(); turn.remote = null; }
  }
  // 由模块代发，一条等上一条的回答：initialize（后端那次的参数）、session/new（对方的目录、不给 MCP 与附加目录、只留显示的那段说明），
  // 再把用户选了的模型、强度与选项按真 Agent 自己声明的方式设上；设不上的就是握手没成。
  // `live()` 在每一步之前：这次尝试作废了就不再发。
  async handshake(link, session, remote, model, live) {
    live();
    const init = await remote.request('initialize', link.init);
    const takes = init?.agentCapabilities?.sessionCapabilities?.systemPrompt != null;
    live();
    await remote.request('session/new', { cwd: remote.cwd, mcpServers: [], ...(takes ? { systemPrompt: systemPrompt(INSTRUCTIONS) } : {}) }, result => {
      session.peer = { id: result?.sessionId, options: result?.configOptions, models: result?.models, pending: takes ? null : INSTRUCTIONS, natives: new Map() };
      session.way = mapping({ sessions: [session.id, result?.sessionId], dirs: [session.params.cwd, remote.cwd] });
    });
    if (typeof session.peer.id !== 'string') throw new Error('对方的 Agent 没有给会话 ID');
    live();
    if (peerModel(session.peer) !== model) await this.setModel(session, model);
    live();
    if (session.chosen.effort !== undefined) await this.setOption(session, peerEffort(session.peer), session.chosen.effort, '推理强度');
    for (const [id, value] of Object.entries(session.chosen.options)) {
      live();
      await this.setOption(session, peerOthers(session.peer).find(one => one.id === id), value, id);
    }
  }
  // 对方有模型配置项就设它，只报旧式模型列表的用 session/set_model；都没有就设不上。
  async setModel(session, model) {
    const option = session.peer.options?.find(one => one.category === 'model');
    if (option) return this.setOption(session, option, model, '模型');
    if (!session.peer.models) throw failure(INVALID_PARAMS, `对方的 Agent 不能选模型，设不成 ${model}`);
    await session.remote.request('session/set_model', { sessionId: session.peer.id, modelId: model });
    session.peer.models = { ...session.peer.models, currentModelId: model };
  }
  // 设一项，回答里它得真是这个值，不然就是设不上。这个模型上第一次替用户设它之前，先记下对方的原值（清掉选择时设回它）。
  async setOption(session, option, value, what = option?.id) {
    if (!option) throw failure(INVALID_PARAMS, `对方的 Agent 没有「${what}」这一项`);
    const natives = this.natives(session);
    if (!natives.has(option.id)) natives.set(option.id, option.currentValue);
    if (option.currentValue === value) return;
    const result = await session.remote.request('session/set_config_option',
      { sessionId: session.peer.id, configId: option.id, ...(option.type === 'boolean' ? { type: 'boolean' } : {}), value });
    if (Array.isArray(result?.configOptions)) session.peer.options = result.configOptions;
    const now = session.peer.options?.find(one => one.id === option.id)?.currentValue;
    if (now !== value) throw failure(INTERNAL, `对方的 Agent 没有把「${option.name ?? what}」设成 ${JSON.stringify(value)}（现在是 ${JSON.stringify(now)}）`);
  }

  // 对方的一行：回答后端转去的请求的，换算后交回（prompt 的用量补上对方的模型 ID）；别的换算后原样交给后端，它的请求记下好转回答。
  down(link, session, message, line) {
    if (!message || !session.way) { link.raw(line); return; }
    if ('id' in message && !('method' in message)) {
      const waiting = link.waiting.get(key(message.id));
      if (waiting?.session !== session) return;
      link.waiting.delete(key(message.id));
      const out = down(message, session.way.down), usage = out.result?.usage;
      if (waiting.method === 'session/prompt' && record(usage) && usage.asked === undefined)
        out.result = { ...out.result, usage: { ...usage, asked: parseModel(session.model).model } };
      link.say(out);
      return;
    }
    const out = down(message, session.way.down), update = out.params?.update;
    if (out.method === 'session/update' && update?.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions) && out.params.sessionId === session.id) {
      session.peer.options = update.configOptions;
      out.params = { ...out.params, update: { ...update, configOptions: this.echo(session) } };
    }
    if ('id' in out) link.asked.set(key(out.id), session);
    link.say(out);
  }
  // 连接坏了：等着的请求各回一个带原因的错误，不要这条连接上的各个对方，关掉到入口的连接。
  broken(link, reason) {
    for (const { id } of link.waiting.values()) link.say({ id, error: { code: INTERNAL, message: `和别台 Agent 的连接断了：${reason}` } });
    this.gone(link, reason);
    link.connection.end();
  }
  gone(link, reason) {
    if (link.gone) return;
    link.gone = true;
    link.waiting.clear(); link.asked.clear();
    // 在建的（`turn.remote`）与连着的都作废；还没建出来的由 `connect` 自己看 `link.gone`。
    for (const session of link.sessions.values()) { session.turn?.remote?.close(reason); session.remote?.close(reason); }
  }
}
