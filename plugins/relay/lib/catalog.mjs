// 「用的那台」的模型列表：空间目录里别台的 Agent，一组是一台机器上的一个 Agent，组里是它的各个模型。
// 只列在线、装了 relay（有它持有的 relay/host@1 记录）的别台机器上的 Agent，`relay` 自己不列。
import { HOST, RELAY } from './host.mjs';

export const AGENT = 'coda/agent@1', MACHINE = 'coda/machine@1';
// 用量记录对模型 ID 的上限：取值比它长的模型不列出。
export const MAX_MODEL = 200;
// Coda 对配置项 ID 的上限：加了前缀超过它的选项不列出（应答与设置都只认列出的）。
export const MAX_OPTION = 100;
// 对方 relay 的 out 只收这样的 Agent ID（relay/host@1 的流参数）。
export const AGENT_ID = /^[a-z][a-z0-9-]{0,39}$/;
// 强度与选择型配置项里「交给对方 Agent 自己的默认」那一项（_meta.coda.default）的取值：Coda 没选时切回它。
// 用空串：Agent 记录里的取值至少一个字符，所以它不会与对方的真实取值相同（Codex 速度的「标准」就是 `default`）。
export const OWN_DEFAULT = '';
// 对方的普通选项在 ACP 里的 ID：加这个前缀，与 relay 自己的 `model`、`effort` 互斥；会话里记的仍是对方的原 ID。
export const optionId = id => `option:${id}`;
// 对方的开关型选项在这里列成三个取值的选择项：「Agent 默认」（OWN_DEFAULT，不动对方）、开、关。连上之前不知道对方的真实值，
// 「没选」与「关」得分得清（后端只发与显示值不同的项）。会话里记的、设给对方的仍是它的布尔值。
export const SWITCH = [{ value: 'on', name: '开' }, { value: 'off', name: '关' }];
export const switched = value => value === 'on' ? true : value === 'off' ? false : undefined;
export const switchValue = chosen => chosen === true ? 'on' : chosen === false ? 'off' : OWN_DEFAULT;
// 用户的选择 `{ effort?, options }`，什么也没选。选项 ID 来自目录与对方，表没有原型：叫 constructor 的不会读到继承来的东西。
export const nothingChosen = () => ({ options: Object.create(null) });

// 模型的取值是「机器 ID/Agent ID/对方的模型 ID」：机器 ID 是后端的 UUID，Agent ID 合 AGENT_ID，都没有 `/`，
// 所以前两个 `/` 之后整个是对方的模型 ID，它自己含 `/` 也拆得对。
export const modelValue = (machine, agent, model) => `${machine}/${agent}/${model}`;
export function parseModel(value) {
  const match = /^([^/]+)\/([^/]+)\/(.+)$/s.exec(value);
  return match && { machine: match[1], agent: match[2], model: match[3] };
}

// 各组 `{ id, name, models }`，按组名排；`models` 是那个 Agent 记录里的模型（`{ id, name?, group?, efforts, options }`）各加 `value`。
// 记录里模型列表为空（那台还没探测过）的，有 defaultModel 就只列它，没有就不列这个 Agent。读的是目录此刻的样子，离线按此刻算。
export async function borrowable(coda) {
  const [agents, machines, hosts] = await Promise.all([coda.list(AGENT), coda.list(MACHINE), coda.list(HOST)]);
  const relayed = new Set(hosts.filter(host => !host.local).map(host => host.owner));
  const online = new Map(machines.filter(machine => !machine.local && !machine.status?.offline).map(machine => [machine.owner, machine]));
  const groups = [];
  for (const { owner, spec: { agent, title, models, defaultModel } } of agents) {
    const machine = online.get(owner);
    if (!machine || !relayed.has(owner) || agent === RELAY || !AGENT_ID.test(agent)) continue;
    const listed = (models.length ? models : defaultModel ? [{ id: defaultModel, efforts: [], options: [] }] : [])
      .map(model => ({ ...model, value: modelValue(owner, agent, model.id), options: model.options.filter(option => optionId(option.id).length <= MAX_OPTION) }))
      .filter(model => model.value.length <= MAX_MODEL);
    if (listed.length) groups.push({ id: `${owner}/${agent}`, name: `${machine.spec.name || machine.location} · ${title || agent}`, models: listed });
  }
  return groups.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const named = item => ({ name: item.name || item.id, ...(item.shortName ? { _meta: { coda: { shortName: item.shortName } } } : {}) });
const choice = item => ({ value: item.id, ...named(item) });
export const own = { value: OWN_DEFAULT, name: 'Agent 默认', _meta: { coda: { default: true } } };

// 模型那一项：按组列，取值是三段的那个。
export const modelOption = (groups, model) => ({ id: 'model', name: '模型', category: 'model', type: 'select', currentValue: model,
  options: groups.map(group => ({ group: group.id, name: group.name,
    options: group.models.map(one => ({ ...choice(one), value: one.value, ...(one.group ? { description: one.group } : {}) })) })) });

// 会话此刻的 ACP 配置项：模型（按组），选中的模型的强度与其余选项（`chosen`：`{ effort?, options }`，没选的是对方自己的默认）。
// 开关型列成「Agent 默认」、开、关。
export function configOptions(groups, model, chosen) {
  const selected = groups.flatMap(group => group.models).find(one => one.value === model);
  return [
    modelOption(groups, model),
    ...(selected.efforts.length ? [{ id: 'effort', name: '推理强度', category: 'thought_level', type: 'select',
      currentValue: chosen.effort ?? OWN_DEFAULT, options: [own, ...selected.efforts.map(choice)] }] : []),
    ...selected.options.map(option => option.type === 'boolean'
      ? { ...named(option), id: optionId(option.id), type: 'select', currentValue: switchValue(chosen.options[option.id]), options: [own, ...SWITCH] }
      : { ...named(option), id: optionId(option.id), type: 'select', currentValue: chosen.options[option.id] ?? OWN_DEFAULT, options: [own, ...option.choices.map(choice)] }),
  ];
}
