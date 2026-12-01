// 管理页的节点：目录里各台的 model-router/policy@1 记录（spec 是已应用的策略快照，status 是同步摘要）。纯函数。
import { compare, validateVersion } from '../lib/policy.mjs';

// 版本不合规的记录（损坏的、别的实现写的）不算节点；还没有策略的节点（version 为 null）算，它也是锚点候选。
export const nodesOf = entries => entries.filter(entry => entry.spec?.version === null || !validateVersion(entry.spec?.version)).map(entry => ({
  id: entry.id, owner: entry.owner, local: entry.local === true, spec: entry.spec, version: entry.spec.version,
  name: entry.status?.machine || entry.location || entry.owner,
  refreshedAt: Number.isFinite(entry.status?.refreshedAt) ? entry.status.refreshedAt : null,
  cooldowns: Number.isInteger(entry.status?.cooldowns) ? entry.status.cooldowns : 0,
}));

export const highest = nodes => nodes.reduce((best, node) => (compare(node.version, best) > 0 ? node.version : best), null);

// 候选锚点的顺序：本机，其次已应用版本高者，再次最近刷新者，最后按名字。
export const rank = nodes => [...nodes].sort((a, b) => Number(b.local) - Number(a.local) || compare(b.version, a.version)
  || (b.refreshedAt ?? 0) - (a.refreshedAt ?? 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

// 版本里的 editor 是机器 ID（与记录的 owner 同一个）；认得出就写机器名。
export const editorName = (nodes, version) => nodes.find(node => node.owner.toLowerCase() === version.editor.toLowerCase())?.name ?? version.editor;
