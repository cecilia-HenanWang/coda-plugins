// 「用的那台」：Agent `relay` 的入口进程（agent/entry.mjs）连上这里开的 Unix socket，一条连接是一个会话的一次进程生命，
// 上面按行说 ACP（JSON-RPC）。握手、开会话、模型列表与设模型在本机回答；第一次 session/prompt 才连上所选机器的真 Agent
// （lib/remote.mjs），由模块代它握手、落实已选的模型与选项，之后两个方向转发，换算会话 ID、路径与配置项（lib/peer.mjs）。
// 连接坏了（out 结束、in 失败、握手被拒）：等着的请求各得一个错误，中止 out，关掉到入口的连接（入口以非零退出）。
// 恢复：真会话建成后，对应关系（目标机器、Agent、对方的会话 ID 与目录，以及对方接受并核对过的模型与选项）存进状态目录的 links/<会话 ID>.json；
// 新的入口发 session/load 时凭它连回去，让真 Agent 按原来的会话 ID 与目录 session/load，没有对应关系的是找不到（-32002）。
// socket 在一个短的、0700 的私有目录里（状态目录可能太长，放不下 socket 的路径），状态目录里的 ADDRESS 文件写着它的路径；
// 每一代模块用自己的目录，退出时只删自己的，ADDRESS 由下一代整个换掉，不删（删了可能删掉新一代刚写的）。
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_ID, borrowable, configOptions, modelValue, nothingChosen, optionId, OWN_DEFAULT, parseModel, switched } from './catalog.mjs';
import { HOST } from './host.mjs';
import { down, echo, flat, INSTRUCTIONS, instructionsBlock, isCommand, isDefault, mapping, peerEffort, peerModel, peerOthers, systemPrompt, up } from './peer.mjs';
import { Remote } from './remote.mjs';

export const ADDRESS = 'agent-socket';
// 对应关系的目录（状态目录下），一个会话一个文件 `<会话 ID>.json`。会话 ID 也是对方那台的会话键，只收这些字符。
export const LINKS = 'links';
const SESSION_ID = /^[a-z0-9_-]{1,64}$/;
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

// 固定的最小能力：接受配置探测与会话指令（systemPrompt，只留讲显示的那段交给对方），不收图片等额外输入，能恢复会话。
const INITIALIZED = { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { systemPrompt: {} }, _meta: { coda: { probe: {} } } }, authMethods: [] };

export class RelayClient {
  // `deadline(expire)`：握手的期限，到了调 `expire`，返回的函数撤掉它；测试换成自己按的。
  // `saving`：本机会话 ID → 这个会话排在最后的那次存盘。
  constructor(coda, { deadline = timer } = {}) { this.coda = coda; this.deadline = deadline; this.connections = new Set(); this.saving = new Map(); }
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
  // 一条连接：按到达的先后逐条处理。没以换行结束的半条（连接断在一行中间）不处理。会话的状态在这条连接上，连接断了只留存盘的对应关系（`save`）。
  // 停止不排队：一到就对这个会话那一轮生效（见 `cancel`）。一轮（`turn`）在它的提示一到就有，排队时就能被停止。
  serve(connection) {
    this.connections.add(connection);
    // `init`：后端这次 initialize 的参数；`sessions`：会话 ID → `{ id, probe, params?, groups, model, chosen, … }`（`chosen.options` 按对方的原 ID），
    // 连上之后另有 `remote`、`target`（`{ machine, agent }`）、`peer`（对方的会话 ID 与配置项）、`way`（ID 与路径的对应）、
    // `agreed`（对方接受并核对过的 `{ model, effort?, options }`，存盘的就是它）、`ready`；
    // `turn`：最近到的那一轮 `{ cancelled, sent, remote }`（`remote`：这一轮正在建的连接）。
    // `waiting`：后端发来、转给了对方还没回答的请求；`asked`：对方发来、交给了后端还没回答的请求（→ 它的会话）；
    // `loading`：一到就登记的恢复（会话 ID → 它那一轮），到它结束为止，停止对它生效。
    const write = text => { if (connection.writable) connection.write(text); };
    const link = { init: null, sessions: new Map(), waiting: new Map(), asked: new Map(), loading: new Map(), gone: false, connection,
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
        const turn = message.method === 'session/prompt' ? this.arrived(link, message.params)
          : message.method === 'session/load' ? this.arrivedLoad(link, message.params) : undefined;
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
    if (method === 'session/load') return this.load(link, params, turn);
    if (method === 'session/set_config_option') {
      const session = this.session(link, params);
      if (params.value === undefined) throw failure(INVALID_PARAMS, `${params.configId} 没给要设的值`);
      if (!session.ready) return this.set(session, params);
      const result = await this.setRemote(session, params);
      // 对方已经设上、盘上却还是旧的：这条连接不再用，走连接坏了的路（这次设置也在等着的里面，得到原因），下次恢复的是盘上那份。
      link.waiting.set(key(message.id), { id: message.id, session, method });
      if (!await this.saved(link, session)) return FORWARDED;
      link.waiting.delete(key(message.id));
      return result;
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
    link.sessions.set(sessionId, { id: sessionId, probe: probe === true, ...(probe ? {} : { params }), groups, model, chosen: nothingChosen() });
    return { sessionId, configOptions: configOptions(groups, model, nothingChosen()) };
  }
  // 恢复：有对应关系就连回那台，让真 Agent 按存着的会话 ID 与目录 session/load（重放的更新照常换算后转给后端），
  // 再按存着的（对方确认过的）落实模型与选项，它的回答换算后作为这次的回答；恢复不了（连不上、它找不到、目录对不上、握手没成、停止了）带原因失败，
  // 会话不留，入口照常，后端可以再试。没有对应关系（文件不存在：探测会话、不认识的 ID、没发过第一句的）：找不到（-32002），
  // 不在本机顶一个会话；后端对从没跑过一轮的会话会自己重新 session/new。
  // 文件在却读不了、认不出，也是恢复不了，但与找不到分得开：原来有上下文，不在本机顶一个新的，也不动那个文件。
  // 先（可停止地）读对应关系，不存在就当场找不到，不等也不受目录查询影响；确实有记录的才查目录。
  // 停止从请求一到就管用（`turn` 一到就登记在 `link.loading`）：当场以停止了结束，查询与读盘回来后不再登记会话、不再开流。
  async load(link, params, turn) {
    const { sessionId } = params;
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw failure(INVALID_PARAMS, `会话 ID ${JSON.stringify(sessionId)} 不合`);
    let session;
    try {
      const reading = this.kept(sessionId);
      reading.catch(() => {});
      const kept = await Promise.race([reading, turn.stopped]);
      if (!kept) throw failure(NOT_FOUND, `没有会话 ${sessionId}`);
      const listing = borrowable(this.coda);
      listing.catch(() => {});
      const groups = await Promise.race([listing, turn.stopped]);
      session = { id: sessionId, probe: false, params, groups, model: modelValue(kept.machine, kept.agent, kept.model), chosen: kept.chosen, turn };
      link.sessions.set(sessionId, session);
      const connecting = this.connect(link, session, turn, kept);
      connecting.catch(() => {});
      const loaded = await Promise.race([connecting, turn.stopped]);
      // 模型、强度与选项按本插件的写法（与设置的回答一样），对方的旧式模型列表与模式不报。
      const { models, modes, configOptions: _, ...rest } = down({ result: loaded ?? {} }, session.way.down).result;
      return { ...rest, configOptions: this.echo(session) };
    } catch (error) {
      if (session && link.sessions.get(sessionId) === session) link.sessions.delete(sessionId);
      throw failure(error === CANCELLED ? INTERNAL : error.rpc ?? INTERNAL, `恢复不了这个会话：${error === CANCELLED ? '停止了' : error.message}`);
    } finally {
      if (session?.turn === turn) session.turn = null;
      if (link.loading.get(sessionId) === turn) link.loading.delete(sessionId);
    }
  }
  // 存着的对应关系（其中的模型与选项都是对方确认过的）；文件不存在是 null。读不了、认不出（坏的 JSON、版本或字段不对）都是错误。来自磁盘：每样都校验，
  // 选项放进没有原型的对象，原值放进 Map。`natives`（各模型各选项替用户设之前的原值）与 `pending`（会话指令还没发）旧记录里可以没有。
  async kept(sessionId) {
    let text;
    try { text = await readFile(this.file(sessionId), 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error(`对应关系的文件读不了：${error.message}`);
    }
    let value;
    try { value = JSON.parse(text); } catch { value = null; }
    const filled = one => typeof one === 'string' && one.length > 0, scalar = one => typeof one === 'string' || typeof one === 'boolean';
    const pairs = (list, check) => Array.isArray(list) && list.every(one => Array.isArray(one) && one.length === 2 && typeof one[0] === 'string' && check(one[1]));
    const { version, machine, agent, session, cwd, model, effort, options, natives = [], pending = false } = record(value) ? value : {};
    if (version !== 1 || !filled(machine) || machine.includes('/') || typeof agent !== 'string' || !AGENT_ID.test(agent) || !filled(session)
      || !filled(cwd) || !cwd.startsWith('/') || !filled(model) || (effort !== undefined && !filled(effort))
      || !record(options) || !Object.values(options).every(scalar) || !pairs(natives, values => pairs(values, scalar)) || typeof pending !== 'boolean')
      throw new Error('对应关系的文件认不出（坏了，或是不认识的版本与字段）');
    return { machine, agent, session, cwd, model, pending, natives: new Map(natives.map(([one, values]) => [one, new Map(values)])),
      chosen: { ...(effort === undefined ? {} : { effort }), options: Object.assign(Object.create(null), options) } };
  }
  // 真会话建成之后（身份）、握手里每一项对方确认之后、设好之后、带会话指令的提示送达之后写。同一个会话的按先后排队，轮到了才取当时的状态，
  // 盘上最后留下的是最新的；每次整个换上，不会读到写了一半的。轮到时发起它的那条连接已经坏了或换掉了，这次作废（失败、不写）：
  // 不把刚向用户报了失败的设置写进盘。
  save(session) {
    const { remote } = session;
    const saving = (this.saving.get(session.id) ?? Promise.resolve()).catch(() => {}).then(() => {
      if (remote.ended || session.remote !== remote) throw new Error('发起这次存盘的连接已经不在了');
      return this.store(session.id, this.record(session));
    });
    this.saving.set(session.id, saving);
    saving.catch(() => {}).finally(() => { if (this.saving.get(session.id) === saving) this.saving.delete(session.id); });
    return saving;
  }
  // 对应关系：对方会话的身份（哪台、哪个 Agent、对方的会话 ID 与目录），与对方确认过的模型与选项（`agreed`）。
  record(session) {
    const { machine, agent } = session.target, { model, effort, options } = session.agreed;
    return JSON.stringify({ version: 1, machine, agent, session: session.peer.id, cwd: session.peer.cwd, model, ...(effort === undefined ? {} : { effort }), options,
      natives: [...session.peer.natives].map(([one, values]) => [one, [...values]]), pending: session.peer.pending !== null });
  }
  async store(sessionId, text) {
    const file = this.file(sessionId), written = `${file}.${randomBytes(6).toString('hex')}`;
    await mkdir(join(this.coda.plugin.state, LINKS), { recursive: true });
    await writeFile(written, text);
    await rename(written, file);
  }
  // 对方此刻的模型与用户的选择都已落实、核对过：记成确认过的（选项放进没有原型的对象）。
  confirm(session) {
    const { effort, options } = session.chosen;
    session.agreed = { model: peerModel(session.peer), ...(effort === undefined ? {} : { effort }), options: Object.assign(Object.create(null), options) };
  }
  // 连着时存：存不下就算连接坏了（对方与盘上不一致，不再用这条连接），回 false。
  async saved(link, session) {
    const { remote } = session;
    try { await this.save(session); return true; } catch (error) { remote.fail(`存不下对应关系：${error.message}`); return false; }
  }
  file(sessionId) {
    if (!SESSION_ID.test(sessionId)) throw new Error(`会话 ID ${JSON.stringify(sessionId)} 不合`);
    return join(this.coda.plugin.state, LINKS, `${sessionId}.json`);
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
      session.model = value; session.chosen = nothingChosen();
    } else if (configId === 'effort' && model.efforts.length) {
      if (value !== OWN_DEFAULT && !model.efforts.some(effort => effort.id === value)) throw invalid();
      if (value === OWN_DEFAULT) delete session.chosen.effort; else session.chosen.effort = value;
    } else {
      const option = model.options.find(one => optionId(one.id) === configId);
      if (!option) throw invalid();
      if (value !== OWN_DEFAULT && (option.type === 'boolean' ? switched(value) === undefined : !option.choices.some(one => one.id === value))) throw invalid();
      if (value === OWN_DEFAULT) delete session.chosen.options[option.id]; else session.chosen.options[option.id] = option.type === 'boolean' ? switched(value) : value;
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
      session.chosen = nothingChosen();
      this.confirm(session);
    } else {
      const effort = configId === 'effort';
      const option = effort ? peerEffort(session.peer) : peerOthers(session.peer).find(one => optionId(one.id) === configId);
      if (!option) throw invalid();
      // 开关型的开、关设成对方的布尔值。
      const back = value === OWN_DEFAULT, wanted = option.type === 'boolean' ? switched(value) : value, natives = this.natives(session);
      if (!back && wanted === undefined) throw invalid();
      const chosen = effort ? session.chosen : session.chosen.options, name = effort ? 'effort' : option.id;
      const to = back ? flat(option).find(isDefault)?.value ?? natives.get(option.id) : wanted;
      // 用户没选过、这个模型上也没往对方写过：它本来就是对方自己的，什么也不用做。
      if (to === undefined && !Object.hasOwn(chosen, name) && !natives.has(option.id)) return { configOptions: this.echo(session) };
      if (to === undefined) throw failure(INTERNAL, `不知道对方「${option.name ?? option.id}」原来的值，设不回 Agent 默认（现在是 ${JSON.stringify(option.currentValue)}）`);
      await this.setOption(session, option, to);
      if (back) delete chosen[name]; else chosen[name] = wanted;
      this.confirm(session);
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
    // 从上面确认没被停止到发出去，中间不等任何东西。
    let { prompt } = message.params;
    const instructed = session.peer.pending && Array.isArray(prompt) && !isCommand(prompt);
    if (instructed) { prompt = [instructionsBlock(session.peer.pending), ...prompt]; session.peer.pending = null; }
    const delivered = session.remote.send(up({ ...message, params: { ...message.params, prompt } }, session.way.up));
    turn.sent = true;
    // 对方收下了这条（这次 in 成功）才在盘上记下指令已发：没送达的，恢复后第一条普通提示再带上。之后存不下按连接坏了收尾。
    if (instructed) delivered.then(done => done && this.saved(link, session));
    return FORWARDED;
  }
  // 一轮的提示到了（还没排到）：它就是这个会话此刻的那一轮。
  arrived(link, params) {
    const session = link.sessions.get(params?.sessionId);
    return session && (session.turn = this.turn());
  }
  // 一次恢复到了（还没排到）：登记成这个会话 ID 此刻的恢复，停止从这时起就管用。
  arrivedLoad(link, params) {
    const turn = this.turn();
    if (typeof params?.sessionId === 'string') link.loading.set(params.sessionId, turn);
    return turn;
  }
  // 一轮（一次恢复也算）：`stop()` 让它当场按被停止结束。
  turn() {
    let stop;
    const turn = { cancelled: false, sent: false, remote: null, stopped: new Promise((_, reject) => { stop = reject; }) };
    turn.stopped.catch(() => {});
    turn.stop = () => stop(CANCELLED);
    return turn;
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
    const session = link.sessions.get(message.params?.sessionId), turn = link.loading.get(message.params?.sessionId) ?? session?.turn;
    if (turn && !turn.sent) { turn.cancelled = true; turn.stop(); turn.remote?.close('停止了'); return; }
    if (session?.ready) session.remote.send(up(message, session.way.up));
  }

  // 连上会话当前模型所在的机器与 Agent，握手。连不上（没装、离线、Agent 起不来）只让这一轮失败；连上之后握手没成（含问候不对、过了期限）算连接坏了。
  // 恢复（`kept`：存着的对应关系）时握手没成也只让这次恢复失败，到建成为止连接坏了都不关入口；回答 session/load 的结果。
  // 这一轮被停止或入口断了，这次尝试就作废：查询回来之后、打开 out 之前、握手的每一步之前都看一眼。
  async connect(link, session, turn, kept) {
    const { machine, agent, model } = parseModel(session.model);
    const live = () => { if (turn.cancelled) throw CANCELLED; if (link.gone) throw new Error('relay 的入口断了'); };
    session.target = { machine, agent };
    let opened = false, cancel = () => {};
    try {
      const host = (await this.coda.list(HOST)).find(one => one.owner === machine && !one.local);
      live();
      if (!host) throw new Error('那台没有装 relay');
      const remote = turn.remote = session.remote = new Remote(this.coda, { host: { kind: HOST, id: host.id }, session: session.id, agent,
        onMessage: (message, line) => this.down(link, session, message, line), onBroken: reason => { if (!kept || session.ready) this.broken(link, reason); } });
      // 期限从开流算起：openStream 要等到第一个字节才回来。还没打开就到期：中止 out，只让这一轮失败；打开之后到期算连接坏了。
      const late = `连接与握手 ${HANDSHAKE_MS / 1000} 秒还没做完`;
      cancel = this.deadline(() => opened ? remote.fail(late) : remote.close(late));
      await remote.open();
      opened = true;
      live();
      await remote.greet();
      const loaded = await this.handshake(link, session, remote, model, live, kept);
      // 握手的最后一步（存盘）期间这一轮可能被停止、入口断了、连接坏了或换了：都不标就绪，下一轮照常重新去连。
      live();
      if (remote.ended || session.remote !== remote) throw new Error(remote.ended ?? '连接换了');
      session.ready = true;
      return loaded;
    } catch (error) {
      const { remote } = turn;
      // 这一轮已当场停止时，会话可能已在下一轮另建连接：只清自己的。
      if (session.remote === remote) { session.remote = null; session.peer = null; session.way = null; }
      if (turn.cancelled) { remote?.close('停止了'); throw CANCELLED; }
      if (!opened) { const reason = remote?.ended || error.message; remote?.close(reason); throw failure(INTERNAL, `连不上${this.named(session)}：${reason}`); }
      if (kept) { remote.close(error.message); throw failure(error.rpc ?? INTERNAL, `和${this.named(session)}握手没成：${error.message}`); }
      remote.fail(`和${this.named(session)}握手没成：${error.message}`);
      throw error;
    } finally { cancel(); turn.remote = null; }
  }
  // 由模块代发，一条等上一条的回答：initialize（后端那次的参数）、session/new（对方的目录、不给 MCP 与附加目录、只留显示的那段说明），
  // 建成就存下对应关系（身份，设置只有对方此刻的模型）；再把用户选了的模型、强度与选项按真 Agent 自己声明的方式设上，
  // 每一项对方确认了就记成确认过的、连同它的原值存下；设不上的就是握手没成，盘上没有它（前面确认过的照留），恢复时不会再被它挡住。
  // 恢复时 session/new 换成 session/load（存着的对方会话 ID，目录得是原来那个，会话指令照新会话的做法），它恢复出来的与存着的不一致就按存着的设。
  // `live()` 在每一步之前：这次尝试作废了就不再发。
  async handshake(link, session, remote, model, live, kept) {
    if (kept && remote.cwd !== kept.cwd) throw new Error(`那台的会话目录对不上：存的是 ${kept.cwd}，现在是 ${remote.cwd}`);
    live();
    const init = await remote.request('initialize', link.init);
    const takes = init?.agentCapabilities?.sessionCapabilities?.systemPrompt != null;
    const instructions = takes ? { systemPrompt: systemPrompt(INSTRUCTIONS) } : {};
    live();
    let loaded;
    if (kept) {
      // 重放的更新在回答之前到，先备好换算。
      session.peer = { id: kept.session, cwd: remote.cwd, pending: kept.pending ? INSTRUCTIONS : null, natives: kept.natives };
      session.way = mapping({ sessions: [session.id, kept.session], dirs: [session.params.cwd, remote.cwd] });
      loaded = await remote.request('session/load', { sessionId: kept.session, cwd: remote.cwd, mcpServers: [], ...instructions });
      Object.assign(session.peer, { options: loaded?.configOptions, models: loaded?.models });
      session.agreed = { model: kept.model, ...(kept.chosen.effort === undefined ? {} : { effort: kept.chosen.effort }), options: Object.assign(Object.create(null), kept.chosen.options) };
    } else {
      await remote.request('session/new', { cwd: remote.cwd, mcpServers: [], ...instructions }, result => {
        session.peer = { id: result?.sessionId, cwd: remote.cwd, options: result?.configOptions, models: result?.models, pending: takes ? null : INSTRUCTIONS, natives: new Map() };
        session.way = mapping({ sessions: [session.id, result?.sessionId], dirs: [session.params.cwd, remote.cwd] });
      });
      if (typeof session.peer.id !== 'string') throw new Error('对方的 Agent 没有给会话 ID');
      session.agreed = { model: peerModel(session.peer) ?? model, options: Object.create(null) };
      live();
      await this.save(session);
    }
    // 恢复时对方报的不是原值（可能就是用户选的那一档）：原值只认存着的，不另记；存着的本来就是确认过的，不再存。
    const remember = !kept, agreed = async () => { if (!kept) { live(); await this.save(session); } };
    live();
    if (peerModel(session.peer) !== model) { await this.setModel(session, model, remember); session.agreed.model = model; await agreed(); }
    live();
    if (session.chosen.effort !== undefined) {
      await this.setOption(session, peerEffort(session.peer), session.chosen.effort, '推理强度', remember);
      session.agreed.effort = session.chosen.effort;
      await agreed();
    }
    for (const [id, value] of Object.entries(session.chosen.options)) {
      live();
      await this.setOption(session, peerOthers(session.peer).find(one => one.id === id), value, id, remember);
      session.agreed.options[id] = value;
      await agreed();
    }
    return loaded;
  }
  // 对方有模型配置项就设它，只报旧式模型列表的用 session/set_model；都没有就设不上。
  async setModel(session, model, remember = true) {
    const option = session.peer.options?.find(one => one.category === 'model');
    if (option) return this.setOption(session, option, model, '模型', remember);
    if (!session.peer.models) throw failure(INVALID_PARAMS, `对方的 Agent 不能选模型，设不成 ${model}`);
    await session.remote.request('session/set_model', { sessionId: session.peer.id, modelId: model });
    session.peer.models = { ...session.peer.models, currentModelId: model };
  }
  // 设一项，回答里它得真是这个值，不然就是设不上。这个模型上第一次替用户设它之前，先记下对方的原值（清掉选择时设回它）；
  // `remember` 为假（恢复时按存着的落实）不记。
  async setOption(session, option, value, what = option?.id, remember = true) {
    if (!option) throw failure(INVALID_PARAMS, `对方的 Agent 没有「${what}」这一项`);
    const natives = this.natives(session);
    if (remember && !natives.has(option.id)) natives.set(option.id, option.currentValue);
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
