// 一个接口下可见组名集合的摘要：只在组名集合变化时变（登记给 Coda 的 revision）。
import { createHash } from 'node:crypto';
import { groupNames } from './policy.mjs';

export const revisionOf = (snapshot, api) => createHash('sha256').update(groupNames(snapshot, api).join('\n')).digest('hex').slice(0, 16);
