// 管理页的编辑草稿：组是数组（组名可以改、可以暂时重复），保存时才合成策略的 groups。纯函数。
export const API_LABELS = { 'openai-completions': 'Chat', 'openai-responses': 'Responses', 'anthropic-messages': 'Anthropic' };

export const blankMember = leafId => ({ leafId, model: '', pool: '', enabled: true });
export const blankTier = () => ({ name: '', cost: 'free', preferLocal: true, members: [] });
export const blankGroup = () => ({ name: '', canonicalModel: '', paidFallback: false, apis: {} });

export const toDraft = groups => Object.entries(groups).map(([name, group]) => ({
  name, canonicalModel: group.canonicalModel ?? '', paidFallback: group.paidFallback,
  apis: Object.fromEntries(Object.entries(group.apis).map(([api, { tiers }]) => [api, { tiers: tiers.map(tier => ({
    ...tier, members: tier.members.map(member => ({ ...member, pool: member.pool ?? '' })),
  })) }])),
}));

// 空的 canonicalModel、pool 不写；没动过的 preferLocal（缺省）保持缺省。用 fromEntries 建对象：组名 `__proto__` 也是普通的键，交给校验去拒。
export const toGroups = draft => Object.fromEntries(draft.map(group => [group.name, {
  ...(group.canonicalModel ? { canonicalModel: group.canonicalModel } : {}), paidFallback: group.paidFallback,
  apis: Object.fromEntries(Object.entries(group.apis).map(([api, { tiers }]) => [api, { tiers: tiers.map(tier => ({
    name: tier.name, cost: tier.cost, ...(tier.preferLocal === undefined ? {} : { preferLocal: tier.preferLocal }),
    members: tier.members.map(member => ({ leafId: member.leafId, model: member.model, ...(member.pool ? { pool: member.pool } : {}), enabled: member.enabled })),
  })) }])),
}]));

export const duplicateName = draft => draft.map(group => group.name).find((name, index, names) => names.indexOf(name) !== index);

// 上移（-1）、下移（+1）；到头不动。
export function move(list, index, delta) {
  const to = index + delta;
  if (to < 0 || to >= list.length) return;
  [list[index], list[to]] = [list[to], list[index]];
}
