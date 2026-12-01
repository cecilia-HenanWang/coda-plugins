// 假的真 Agent：按 ACP 回答，收到的每一行先记进 `--log` 的文件（一行一条 JSON）再处理；经 `send` 写出的每一行原样记进旁边的 `<log>.out`。
//   --no-system-prompt：不声明在 session/new 里收会话指令；--legacy-models：只报旧式的 `models`，没有模型配置项；
//   --session <ID>：session/new 回答这个会话 ID（不给是 peer-<pid>）；--hold <方法>：这个方法一直不回答；--refuse <方法>：这个方法回错误；--fast：开关 fast 原本是开着的。
// 配置项里的 speed 像 Codex 的速度档位：只在模型 gpt-5、constructor 上才有（没标默认，原值 default，`--speed` 给别的原值）。
// session/prompt 按最后一个文本块做事：
//   chunks：分三条回复，每条分两次写；tools：报一个工具步骤（位置、改动对比、原始输入输出都带会话目录下的路径）与它的更新；
//   permission：请求审批，收到答复后把结果说出来；permissions：同时请求三个审批，都答复了才结束；
//   wait：先说一句 waiting，等到 session/cancel 才以 cancelled 结束；config：报一次配置项更新；
//   usage：回答带用量（没有 asked）；asked：用量带着 asked；exit：不回答就退出。
// 会话按 ID 记在 `--log` 旁的 peer-sessions/<ID>.json（每轮提示的最后一个文本块与各配置项的当前值），换了进程也在：session/load 找到就先重放
// （每轮一条用户消息、一个带会话目录下路径的工具步骤），再回答；配置项是这个进程的默认，带 `--restore` 的恢复成原来设的；找不到是 -32002。
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const flag = name => process.argv.includes(name), value = name => process.argv[process.argv.indexOf(name) + 1];
const log = value('--log'), hold = flag('--hold') ? value('--hold') : null, refuse = flag('--refuse') ? value('--refuse') : null;
const line = message => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`;
const send = message => { const text = line(message); if (log) appendFileSync(`${log}.out`, text); process.stdout.write(text); };
const sessions = join(dirname(log), 'peer-sessions');
let sessionId = flag('--session') ? value('--session') : `peer-${process.pid}`, cwd = null, cancel = null, said = [];
const remember = () => {
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, `${sessionId}.json`), JSON.stringify({ said, values: [...options, speed].map(one => [one.id, one.currentValue]) }));
};
const waiting = new Map();
let asked = 0;
const options = [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gpt-5-mini',
    options: [{ value: 'gpt-5', name: 'GPT-5' }, { value: 'gpt-5-mini', name: 'Mini' }, { value: 'k2', name: 'K2' }, { value: 'constructor', name: 'Ctor' }] },
  { id: 'reasoning', name: 'Reasoning', category: 'thought_level', type: 'select', currentValue: 'medium',
    options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
  { id: 'fast', name: 'Fast', type: 'boolean', currentValue: flag('--fast') },
  { id: 'tier', name: 'Tier', type: 'select', currentValue: 'std',
    options: [{ value: 'std', name: 'Std', _meta: { coda: { default: true } } }, { value: 'a', name: 'A' }] },
];
const speed = { id: 'speed', name: 'Speed', type: 'select', currentValue: flag('--speed') ? value('--speed') : 'default',
  options: [{ value: 'default', name: '标准' }, { value: 'priority', name: '加速' }] };
const current = () => [...(flag('--legacy-models') ? options.slice(1) : options), ...(['gpt-5', 'constructor'].includes(options[0].currentValue) ? [speed] : [])];
const models = { availableModels: options[0].options.map(one => ({ modelId: one.value, name: one.name })), currentModelId: 'gpt-5-mini' };
const update = update => send({ method: 'session/update', params: { sessionId, update } });
const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const permission = id => new Promise(resolve => {
  waiting.set(id, resolve);
  send({ id, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: `t-${id}`, title: 'Edit', locations: [{ path: `${cwd}/a.txt` }] },
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] } });
});

async function prompt(id, params) {
  const text = params.prompt.filter(block => block.type === 'text').at(-1)?.text;
  said.push(text);
  remember();
  if (text === 'exit') process.exit(0);
  if (text === 'chunks') for (const i of [0, 1, 2]) {
    const whole = line({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `part ${i}` } } } });
    await new Promise(resolve => process.stdout.write(whole.slice(0, 20), resolve));
    await new Promise(resolve => process.stdout.write(whole.slice(20), resolve));
  }
  if (text === 'tools') {
    update({ sessionUpdate: 'tool_call', toolCallId: 'edit-1', title: 'Edit', kind: 'edit', status: 'pending',
      locations: [{ path: `${cwd}/src/a.js`, line: 3 }, { path: '/etc/hosts' }],
      rawInput: { file_path: `${cwd}/src/a.js`, command: `cat ${cwd}/src/a.js`, list: [cwd, `${cwd}x`] },
      content: [{ type: 'diff', path: `${cwd}/src/a.js`, oldText: 'a', newText: 'b' }, { type: 'content', content: { type: 'text', text: `${cwd}/src/a.js` } }] });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit-1', status: 'completed', rawOutput: { written: `${cwd}/src/a.js` } });
    say(`改好了 ${cwd}/src/a.js`);
  }
  if (text === 'permission') say(`outcome ${JSON.stringify(await permission(`perm-${asked++}`))}`);
  if (text === 'permissions') await Promise.all([0, 1, 2].map(() => permission(`perm-${asked++}`)));
  if (text === 'config') update({ sessionUpdate: 'config_option_update', configOptions: current() });
  if (text === 'wait') {
    const cancelled = new Promise(resolve => { cancel = resolve; });
    say('waiting');
    await cancelled;
    send({ id, result: { stopReason: 'cancelled' } });
    return;
  }
  const usage = text === 'usage' ? { usage: { inputTokens: 10, outputTokens: 5 } } : text === 'asked' ? { usage: { inputTokens: 1, asked: 'own-id' } } : {};
  send({ id, result: { stopReason: 'end_turn', ...usage } });
}

function answer(id, method, params) {
  if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: flag('--no-system-prompt') ? {} : { systemPrompt: {} } } };
  if (method === 'session/new') {
    cwd = params.cwd;
    remember();
    return { sessionId, configOptions: current(), ...(flag('--legacy-models') ? { models } : {}) };
  }
  if (method === 'session/load') {
    let saved;
    try { saved = JSON.parse(readFileSync(join(sessions, `${params.sessionId}.json`), 'utf8')); }
    catch { return { error: { code: -32002, message: `找不到会话 ${params.sessionId}` } }; }
    said = saved.said;
    if (flag('--restore')) for (const [id, value] of saved.values) [...options, speed].find(one => one.id === id).currentValue = value;
    sessionId = params.sessionId; cwd = params.cwd;
    for (const [i, text] of said.entries()) {
      update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
      update({ sessionUpdate: 'tool_call', toolCallId: `old-${i}`, title: 'Read', kind: 'read', status: 'completed', locations: [{ path: `${cwd}/a.txt` }] });
    }
    return { configOptions: current(), ...(flag('--legacy-models') ? { models } : {}) };
  }
  if (method === 'session/set_model') { models.currentModelId = params.modelId; return {}; }
  if (method === 'session/set_config_option') {
    const option = current().find(one => one.id === params.configId);
    if (!option || (option.type === 'boolean' ? typeof params.value !== 'boolean' : !option.options.some(one => one.value === params.value)))
      return { error: { code: -32602, message: `不能设 ${params.configId}` } };
    option.currentValue = params.value;
    remember();
    return { configOptions: current() };
  }
  return { error: { code: -32601, message: `没有 ${method}` } };
}

createInterface({ input: process.stdin }).on('line', text => {
  if (log) appendFileSync(log, `${text}\n`);
  const message = JSON.parse(text), { id, method, params = {} } = message;
  if (!method) { waiting.get(id)?.(message.result?.outcome); waiting.delete(id); return; }
  if (method === 'session/cancel') { cancel?.(); return; }
  if (method === hold) return;
  if (method === refuse) { send({ id, error: { code: -32603, message: `拒绝 ${method}` } }); return; }
  if (method === 'session/prompt') { prompt(id, params); return; }
  const result = answer(id, method, params);
  send(result?.error ? { id, error: result.error } : { id, result });
}).on('close', () => process.exit(0));
