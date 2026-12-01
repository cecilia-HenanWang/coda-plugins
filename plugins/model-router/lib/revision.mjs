// 一个接口下可见组名与各组窗口上限的摘要：只在组名集合或上限变化时变（登记给 Coda 的 revision）。
// `getLimits(name, api)` 给出 { context_length?, max_output_tokens? }；没有上限的组仍只哈希组名，与无上限时的旧值一致。
import { createHash } from 'node:crypto';
import { groupNames } from './policy.mjs';

export const revisionOf = (snapshot, api, getLimits = null) => createHash('sha256').update(groupNames(snapshot, api).map(name => {
  const { context_length: context, max_output_tokens: output } = getLimits?.(name, api) ?? {};
  return context === undefined && output === undefined ? name : `${name}\0${context ?? ''}\0${output ?? ''}`;
}).join('\n')).digest('hex').slice(0, 16);
