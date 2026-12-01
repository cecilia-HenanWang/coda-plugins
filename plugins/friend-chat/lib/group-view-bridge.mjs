// 群管理页（view/）的后端：把群引擎的读写收成一张动作表，既登记为 `coda.self.handle`，也经页面消息桥（main.mjs）供页面调用。
// 全局拉黑名单直接读本机 Accord 的原始 status.blocked（含不是好友的公钥），只在这里读写，不进 friends/machine@1。
import { identityTitles, isAuthor } from '@coda-console/protocol/accord';
import { ACCORD, accordView, invitees } from './group-accord.mjs';
import { isGroupId } from './group-events.mjs';
import { resolveAccordPeers } from './identity.mjs';

const PROVIDE = 'friend-chat.provideSessions';

/** `coda`：插件宿主；`groups`：群引擎。返回 `{ 动作名: (input) => 结果 }`。 */
export function createGroupViewBridge(coda, groups) {
  const fail = (code, message) => coda.error(code, message, { effects: 'none' });
  const text = (value, what) => {
    if (typeof value !== 'string' || !value.trim()) throw fail('invalid_input', `${what}不能为空`);
    return value.trim();
  };
  const groupId = input => {
    if (!isGroupId(input?.group)) throw fail('invalid_input', '群 ID 不合法');
    return input.group;
  };
  const authorOf = input => {
    if (!isAuthor(input?.author)) throw fail('invalid_input', '须为 ed25519:… 公钥');
    return input.author;
  };

  async function groupSnapshot() {
    const entry = await coda.get(ACCORD), view = accordView(entry), certificate = entry?.status?.certificate ?? null;
    const root = groups.selfRoot();
    // 与私聊同一口径：个人根签名、证书 active（宿主按时间窗口算好的）。
    const certActive = resolveAccordPeers(entry).canSign;
    const listed = (await groups.listGroups()).filter(info => info.active || info.history);
    const invites = new Map((await groups.listPendingInvites()).map(one => [one.group, one]));
    const friends = invitees(view), blocked = entry?.status?.blocked ?? [];
    const titles = identityTitles([...new Set([...(root ? [root] : []), ...friends.map(one => one.author), ...blocked.map(one => one.author),
      ...[...invites.values()].map(one => one.from.author),
      ...listed.flatMap(info => [...info.members.map(member => member.author), ...Object.entries(info.neighbors).flat(2)])])]);
    return {
      root, machine: view.selfMachine, certActive,
      ...(Number.isFinite(certificate?.until) ? { certUntil: certificate.until } : {}),
      provideSessions: (await coda.settings?.get())?.[PROVIDE] !== false,
      groups: listed.map(info => ({
        group: info.group, title: info.title, active: info.active,
        members: info.members.map(member => ({ author: member.author, name: titles.get(member.author), machine: member.machine,
          self: member.author === root, link: member.author === root ? null : groups.reachability(info.group, member), blocked: view.blocked.has(member.author) })),
        neighbors: Object.fromEntries(Object.entries(info.neighbors).map(([author, peers]) => [author, peers.map(peer => ({ author: peer, name: titles.get(peer) }))])),
      })),
      pendingInvites: [...invites.values()].map(one => ({ group: one.group, title: one.title,
        inviter: { author: one.from.author, name: titles.get(one.from.author), machine: one.from.machine } })),
      friends: friends.map(one => ({ ...one, name: titles.get(one.author) })),
      blocked: blocked.map(one => ({ author: one.author, since: one.since, name: titles.get(one.author) })),
    };
  }

  return {
    groupSnapshot,
    groupCreate: async input => groups.createGroup({ title: text(input?.title, '群名') }),
    // 只能邀请此刻绑定了个人身份的直连未拉黑好友：通道、范围以本机 Accord 为准，不信页面给的。
    async groupInvite(input) {
      const group = groupId(input), view = accordView(await coda.get(ACCORD));
      const friend = invitees(view).find(one => one.author === input?.author && one.machine === input.machine && one.channel === input.channel && one.scope === input.scope);
      if (!friend) throw fail('invalid_input', '对方不是可邀请的直连好友');
      return groups.inviteFriend(group, friend);
    },
    groupAcceptInvite: async input => groups.acceptInvite(groupId(input)),
    async groupDeclineInvite(input) { await groups.declineInvite(groupId(input)); return {}; },
    groupRename: async input => groups.updateTitle(groupId(input), text(input?.title, '群名')),
    groupLeave: async input => groups.leaveGroup(groupId(input)),
    async groupBlock(input) {
      const author = authorOf(input);
      if (author === groups.selfRoot() || author === accordView(await coda.get(ACCORD)).selfMachine) throw fail('invalid_input', '不能拉黑自己');
      await groups.blockAuthor(author);
      return {};
    },
    async groupUnblock(input) { await groups.unblockAuthor(authorOf(input)); return {}; },
  };
}
