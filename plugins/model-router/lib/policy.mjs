// 路由策略快照：形状、校验与全序比较。纯函数，不碰 Coda，也不用 node:*（管理页在 WebView 里直接 import 它）。
//   { version: { generation, editor }, groups: { <组名>: { canonicalModel?, paidFallback, apis: { <api>: { tiers: [{ name, cost, preferLocal?, members: [{ leafId, model, pool?, enabled }] }] } } } } }

export const POLICY = 'model-router/policy@1';
export const MODELS = 'model-router/models@1';
export const APIS = ['openai-completions', 'openai-responses', 'anthropic-messages'];
// 单条记录须小于 Coda 的 64 KiB（含状态与外壳）：快照序列化后留出余量。
export const LIMITS = { groups: 100, tiers: 8, members: 64, text: 200, bytes: 56 * 1024 };
const GROUP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// 字符串须是良构的 UTF-16：孤立的代理码元在 JSON 里合法，却编不进 URL 与 HTTP 头。
const text = (value, max = LIMITS.text) => typeof value === 'string' && value.length > 0 && value.length <= max && value.isWellFormed();
const unknownKey = (object, allowed) => Object.keys(object).find(key => !allowed.includes(key));

export function validateVersion(version) {
  if (!isObject(version)) return 'version 须为对象';
  const stray = unknownKey(version, ['generation', 'editor']);
  if (stray) return `version 不认识 ${stray}`;
  if (!Number.isSafeInteger(version.generation) || version.generation < 1) return 'version.generation 须为正整数';
  if (!text(version.editor, 256)) return 'version.editor 须为非空字符串';
  return null;
}

function validateMember(member, where) {
  if (!isObject(member)) return `${where} 须为对象`;
  const stray = unknownKey(member, ['leafId', 'model', 'pool', 'enabled']);
  if (stray) return `${where} 不认识 ${stray}`;
  if (typeof member.leafId !== 'string' || !UUID.test(member.leafId)) return `${where}.leafId 须为 UUID`;
  if (!text(member.model)) return `${where}.model 须为非空字符串`;
  if (member.pool !== undefined && !text(member.pool)) return `${where}.pool 须为非空字符串`;
  if (typeof member.enabled !== 'boolean') return `${where}.enabled 须为布尔`;
  return null;
}

function validateTier(tier, where) {
  if (!isObject(tier)) return `${where} 须为对象`;
  const stray = unknownKey(tier, ['name', 'cost', 'preferLocal', 'members']);
  if (stray) return `${where} 不认识 ${stray}`;
  if (!text(tier.name)) return `${where}.name 须为非空字符串`;
  if (tier.cost !== 'free' && tier.cost !== 'paid') return `${where}.cost 须为 free 或 paid`;
  if (tier.preferLocal !== undefined && typeof tier.preferLocal !== 'boolean') return `${where}.preferLocal 须为布尔`;
  if (!Array.isArray(tier.members) || tier.members.length > LIMITS.members) return `${where}.members 须为至多 ${LIMITS.members} 项的数组`;
  for (const [index, member] of tier.members.entries()) {
    const problem = validateMember(member, `${where}.members[${index}]`);
    if (problem) return problem;
  }
  return null;
}

function validateGroup(group, where) {
  if (!isObject(group)) return `${where} 须为对象`;
  const stray = unknownKey(group, ['canonicalModel', 'paidFallback', 'apis']);
  if (stray) return `${where} 不认识 ${stray}`;
  if (group.canonicalModel !== undefined && !text(group.canonicalModel)) return `${where}.canonicalModel 须为非空字符串`;
  if (typeof group.paidFallback !== 'boolean') return `${where}.paidFallback 须为布尔`;
  if (!isObject(group.apis)) return `${where}.apis 须为对象`;
  for (const [api, config] of Object.entries(group.apis)) {
    if (!APIS.includes(api)) return `${where}.apis 不认识接口 ${api}`;
    if (!isObject(config) || unknownKey(config, ['tiers'])) return `${where}.apis.${api} 只能有 tiers`;
    if (!Array.isArray(config.tiers) || config.tiers.length > LIMITS.tiers) return `${where}.apis.${api}.tiers 须为至多 ${LIMITS.tiers} 项的数组`;
    for (const [index, tier] of config.tiers.entries()) {
      const problem = validateTier(tier, `${where}.apis.${api}.tiers[${index}]`);
      if (problem) return problem;
    }
  }
  return null;
}

export function validateGroups(groups) {
  if (!isObject(groups)) return 'groups 须为对象';
  const names = Object.keys(groups);
  if (names.length > LIMITS.groups) return `组至多 ${LIMITS.groups} 个`;
  for (const name of names) {
    if (!GROUP_NAME.test(name)) return `组名 ${JSON.stringify(name)} 不合规则（字母数字开头，只含字母数字与 . _ -，至多 128 个字符）`;
    if (name in Object.prototype || name === 'prototype') return `组名 ${name} 与对象原型上的名字重名，不能用`;
    const problem = validateGroup(groups[name], `groups.${name}`);
    if (problem) return problem;
  }
  return null;
}

// 完整快照（含 version）；null 为合法。
export function validateSnapshot(snapshot) {
  if (!isObject(snapshot)) return '快照须为对象';
  const stray = unknownKey(snapshot, ['version', 'groups']);
  if (stray) return `快照不认识 ${stray}`;
  const problem = validateVersion(snapshot.version) ?? validateGroups(snapshot.groups);
  if (problem) return problem;
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > LIMITS.bytes) return `快照序列化后超过 ${LIMITS.bytes} 字节`;
  return null;
}

// 全序：generation 大者胜，相同按 editor 字典序（大者胜）；null（还没有策略）最小。返回 -1、0、1。
export function compare(a, b) {
  if (!a || !b) return (a ? 1 : 0) - (b ? 1 : 0);
  if (a.generation !== b.generation) return a.generation > b.generation ? 1 : -1;
  return a.editor === b.editor ? 0 : a.editor > b.editor ? 1 : -1;
}

export const hasGroup = (snapshot, name) => Boolean(snapshot) && Object.hasOwn(snapshot.groups, name);
// 配了这个接口的组才对该接口可见。
export const hasApi = (snapshot, name, api) => hasGroup(snapshot, name) && Object.hasOwn(snapshot.groups[name].apis, api);
export const groupNames = (snapshot, api) => snapshot ? Object.keys(snapshot.groups).filter(name => hasApi(snapshot, name, api)).sort() : [];

// 静态候选资格：该接口下可进入的 tier（付费 tier 只在 paidFallback 时进）里，未停用、叶子存在（`leafById`：id → 叶子）且接口匹配的成员，按 tier 顺序逐 tier 给出。
// 不含运行时状态（离线、冷却）与去重，由调用方自己处理。
export function* eligibleTiers(snapshot, name, api, leafById) {
  if (!hasApi(snapshot, name, api)) return;
  const group = snapshot.groups[name];
  for (const tier of group.apis[api].tiers) {
    if (tier.cost === 'paid' && group.paidFallback !== true) continue;
    const members = [];
    for (const member of tier.members) {
      const leaf = leafById.get(member.leafId);
      if (member.enabled !== false && leaf?.kind === api) members.push({ member, leaf });
    }
    yield { tier, members };
  }
}
