// 群管理页的后端（lib/group-view-bridge.mjs）：跑在真群引擎上的多端宿主（./group-network-host.mjs）里，覆盖快照与全部读写动作、入参拒绝，
// 以及 main.mjs 把这张动作表同时登记成 coda.self.handle 与页面消息桥。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { titleOf } from '../../helpers/accord-keys.mjs';
import { createGroupViewBridge } from '../../../plugins/friend-chat/lib/group-view-bridge.mjs';
import { activate, deactivate } from '../../../plugins/friend-chat/main.mjs';
import { deferred } from '../view-dom.mjs';
import { HOUR, groupNetwork, invite, until } from './group-network-host.mjs';

const STRANGER = `ed25519:${'d4'.repeat(32)}`;
const rejects = (promise, code) => assert.rejects(promise, error => error.code === code && error.effects === 'none');

// 这一端的页面桥：Accord 记录取本端的账本视图（证书 active 由测试宿主按手动时钟算好）。
const bridgeOf = (_net, node) => createGroupViewBridge({ ...node.host.coda, get: ref => (ref.kind === 'coda/accord@1' ? Promise.resolve(node.accord()) : node.host.coda.get(ref)) },
  node.engine);

// A 与 B、C 互为好友；A 建群「小组」并拉 B 入群。
async function trio(t) {
  const net = groupNetwork(t);
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(name => net.node(name)));
  net.befriend(a, b);
  net.befriend(a, c);
  const { group } = await a.engine.createGroup({ title: '小组' });
  await invite(a, b, group);
  return { net, a, b, c, group, view: { a: bridgeOf(net, a), b: bridgeOf(net, b), c: bridgeOf(net, c) } };
}

test('groupSnapshot：身份与证书、群与成员（自己、直连好友、邻居）、可邀请好友，拉黑名单取原始 status.blocked（含非好友公钥）', async t => {
  const { net, a, b, c, group, view } = await trio(t);
  await net.touch(a);
  await view.a.groupBlock({ author: STRANGER });
  const snapshot = await view.a.groupSnapshot();
  assert.deepEqual([snapshot.root, snapshot.machine, snapshot.certActive, snapshot.certUntil, snapshot.provideSessions], [a.root, a.machine, true, a.cert.until, true]);
  assert.equal(snapshot.groups.length, 1);
  const [info] = snapshot.groups;
  assert.deepEqual([info.group, info.title, info.active], [group, '小组', true]);
  assert.deepEqual(info.members.map(member => [member.author, member.name, member.machine, member.self, member.link, member.blocked]).toSorted(),
    [[a.root, titleOf(a.root), a.machine, true, null, false], [b.root, titleOf(b.root), b.machine, false, 'ready', false]].toSorted());
  assert.deepEqual(Object.keys(info.neighbors).toSorted(), [a.root, b.root].toSorted());
  assert.deepEqual(info.neighbors[a.root].map(peer => peer.author), [b.root]);
  assert.deepEqual(snapshot.pendingInvites, []);
  // 可邀请的直连好友：A 的两个好友都在，带 inviteFriend 要的通道与范围。
  assert.deepEqual(snapshot.friends.map(one => [one.author, one.machine, one.channel, one.scope, one.name]).toSorted(),
    [b, c].map(node => [node.root, node.machine, `link:${node.name}`, 'coda-tailnet/test', titleOf(node.root)]).toSorted());
  // 被拉黑的不是好友的公钥照样列出，带拉黑时刻与展示名。
  assert.deepEqual(snapshot.blocked, [{ author: STRANGER, since: net.clock.now(), name: titleOf(STRANGER) }]);
  assert.equal((await view.b.groupSnapshot()).blocked.length, 0, '拉黑只落在本机，不会出现在别的机器上');
});

test('待处理邀请：受邀方的快照列出群名与邀请人，同意后成为成员、邀请消失；拒绝后也消失', async t => {
  const { a, c, group, view } = await trio(t);
  const second = (await a.engine.createGroup({ title: '另一个群' })).group;
  await a.engine.inviteFriend(group, a.friend(c));
  await a.engine.inviteFriend(second, a.friend(c));
  await until(async () => (await view.c.groupSnapshot()).pendingInvites.length === 2, 'C 收到两条邀请');
  const { pendingInvites, groups } = await view.c.groupSnapshot();
  assert.deepEqual(groups, []);
  assert.deepEqual(pendingInvites.map(one => [one.group, one.title, one.inviter]).toSorted(), [
    [group, '小组', { author: a.root, name: titleOf(a.root), machine: a.machine }],
    [second, '另一个群', { author: a.root, name: titleOf(a.root), machine: a.machine }]].toSorted());

  await view.c.groupAcceptInvite({ group });
  await view.c.groupDeclineInvite({ group: second });
  const after = await view.c.groupSnapshot();
  assert.deepEqual([after.pendingInvites, after.groups.map(info => [info.group, info.title, info.active])], [[], [[group, '小组', true]]]);
});

test('写动作：建群、邀请好友、改名、退群（退后仍列出为只读历史）、拉黑成员与按公钥拉黑、解除拉黑', async t => {
  const { a, b, c, group, view } = await trio(t);
  const { group: made } = await view.a.groupCreate({ title: '  新群  ' });
  assert.equal((await view.a.groupSnapshot()).groups.find(info => info.group === made).title, '新群', '群名去掉首尾空白');

  const friend = (await view.a.groupSnapshot()).friends.find(one => one.author === c.root);
  const sent = await view.a.groupInvite({ group, author: friend.author, machine: friend.machine, channel: friend.channel, scope: friend.scope });
  assert.match(sent.admitHash, /^[0-9a-f]{64}$/);
  await until(async () => (await view.c.groupSnapshot()).pendingInvites.length === 1, 'C 收到邀请');

  await view.b.groupRename({ group, title: '新群名' });
  await until(async () => (await view.a.groupSnapshot()).groups.find(info => info.group === group).title === '新群名', 'A 看到新群名');

  await view.a.groupBlock({ author: b.root });
  const blockedMember = (await view.a.groupSnapshot()).groups.find(info => info.group === group).members.find(member => member.author === b.root);
  assert.deepEqual([blockedMember.blocked, blockedMember.link], [true, 'none'], '被拉黑的成员仍在成员表里，标已拉黑、不再是可搬运的直连好友');
  assert.deepEqual((await view.a.groupSnapshot()).blocked.map(one => one.author), [b.root]);
  await view.a.groupUnblock({ author: b.root });
  assert.deepEqual((await view.a.groupSnapshot()).blocked, []);

  await view.a.groupLeave({ group: made });
  const left = (await view.a.groupSnapshot()).groups;
  assert.equal(left.find(info => info.group === made), undefined, '退群后没有消息历史的群不再列出');
  await a.engine.sendText(group, '留下的话');
  await view.a.groupLeave({ group });
  const kept = (await view.a.groupSnapshot()).groups.find(info => info.group === group);
  assert.deepEqual([kept.title, kept.active], ['新群名', false], '有历史的退群仍列出，标为不在籍');
});

test('入参拒绝：群 ID、群名、公钥不合法，邀请不是此刻的直连好友（含伪造通道、已拉黑），拉黑自己；都不改状态', async t => {
  const { a, c, group, view } = await trio(t);
  const friend = a.friend(c);
  await rejects(view.a.groupCreate({ title: '   ' }), 'invalid_input');
  await rejects(view.a.groupCreate({ title: 7 }), 'invalid_input');
  await rejects(view.a.groupCreate(), 'invalid_input');
  for (const call of ['groupAcceptInvite', 'groupDeclineInvite', 'groupLeave']) await rejects(view.a[call]({ group: 'grp:zz' }), 'invalid_input');
  await rejects(view.a.groupRename({ group: 'x', title: '甲' }), 'invalid_input');
  await rejects(view.a.groupRename({ group, title: '' }), 'invalid_input');
  await rejects(view.a.groupInvite({ group: 'x', ...friend }), 'invalid_input');
  await rejects(view.a.groupInvite({ group, ...friend, channel: 'link:假' }), 'invalid_input');
  await rejects(view.a.groupInvite({ group, ...friend, machine: STRANGER }), 'invalid_input');
  await rejects(view.a.groupInvite({ group, author: STRANGER, machine: STRANGER, channel: friend.channel, scope: friend.scope }), 'invalid_input');
  for (const call of ['groupBlock', 'groupUnblock']) {
    await rejects(view.a[call]({ author: 'ed25519:xyz' }), 'invalid_input');
    await rejects(view.a[call]({}), 'invalid_input');
  }
  await rejects(view.a.groupBlock({ author: a.root }), 'invalid_input');
  await rejects(view.a.groupBlock({ author: a.machine }), 'invalid_input');
  // 好友被拉黑后不能再邀请。
  await view.a.groupBlock({ author: c.root });
  await rejects(view.a.groupInvite({ group, ...friend }), 'invalid_input');
  assert.deepEqual((await view.a.groupSnapshot()).blocked.map(one => one.author), [c.root]);
});

test('裸机器钥匙好友（certified: false）不可邀请：快照的可邀请列表里没有它，直接 groupInvite 也被拒，不签 admit', async t => {
  const { net, a, b, c, group, view } = await trio(t);
  c.certified = false;
  net.touch(a);
  assert.deepEqual((await view.a.groupSnapshot()).friends.map(one => one.author), [b.root]);
  const signed = a.signs.length;
  await rejects(view.a.groupInvite({ group, ...a.friend(c) }), 'invalid_input');
  assert.equal(a.signs.length, signed);
  assert.deepEqual(await c.engine.listPendingInvites(), []);
});

test('个人证书过期：快照标 certActive 为假，建群、邀请、改名、退群被宿主拒绝，拉黑与读取不受影响', async t => {
  const { net, a, c, group, view } = await trio(t);
  const friend = a.friend(c);
  net.clock.pass(49 * HOUR);
  assert.equal((await view.a.groupSnapshot()).certActive, false);
  await rejects(view.a.groupCreate({ title: '新群' }), 'invalid_state');
  await rejects(view.a.groupInvite({ group, ...friend }), 'invalid_state');
  await rejects(view.a.groupRename({ group, title: '改名' }), 'invalid_state');
  await rejects(view.a.groupLeave({ group }), 'invalid_state');
  await view.a.groupBlock({ author: STRANGER });
  const snapshot = await view.a.groupSnapshot();
  assert.deepEqual([snapshot.groups.length, snapshot.blocked.length, snapshot.certActive], [1, 1, false]);
});

test('groupInvite 落盘登记后立即返回：对端网络卡住时也不等投递，admit 已在本机账本里，对端恢复后自动补投', async t => {
  const { net, a, c, group, view } = await trio(t);
  net.offline(c);
  const friend = a.friend(c);
  const sent = await Promise.race([view.a.groupInvite({ group, ...friend }), new Promise(resolve => setTimeout(() => resolve('卡住'), 2000))]);
  assert.match(sent.admitHash, /^[0-9a-f]{64}$/);
  assert.deepEqual((await c.engine.listPendingInvites()), []);
  net.online(c);
  net.touch(a);
  await until(async () => (await c.engine.listPendingInvites()).length === 1, '对端恢复后收到补投的邀请');
});

test('成员直连状态按（公钥，机器）对：没发同步名片的好友与可达好友可区分，同一个人换了机器不误标直连，自己没有状态', async t => {
  const net = groupNetwork(t);
  const [a, b, c, b2] = await Promise.all(['A', 'B', 'C', 'B2'].map(name => net.node(name)));
  net.befriend(a, b);
  net.befriend(b, c);
  const { group } = await a.engine.createGroup({ title: '小组' });
  await invite(a, b, group);
  await invite(b, c, group);
  const view = bridgeOf(net, a), linkOf = async node => (await view.groupSnapshot()).groups[0].members.find(member => member.author === node.root).link;
  await until(async () => (await a.engine.getGroup(group)).members.length === 3, 'A 看到 C 入群');
  assert.deepEqual([await linkOf(a), await linkOf(b), await linkOf(c)], [null, 'ready', 'none'], 'A 与 C 还不是好友');
  // A 与 C 成了好友，但 C 的群同步名片读不到：名片查询还没回来时是 pending，不当作可达；查完没有名片是 no_card。
  const card = net.cards.get('C'), hold = deferred();
  net.cards.delete('C');
  a.holdQuery = hold.promise;
  net.befriend(a, c);
  await until(async () => (await linkOf(c)) === 'pending', 'C 名片查询中');
  assert.equal(await linkOf(b), 'ready', 'B 的同步已建立，名片缓存清了也仍可达');
  hold.resolve();
  await until(async () => (await linkOf(c)) === 'no_card', 'C 待同步名片');
  assert.equal(await linkOf(b), 'ready');
  net.cards.set('C', card);
  net.touch(a);
  await until(async () => (await linkOf(c)) === 'ready', 'C 名片到了，直连可达');
  // B 的公钥换到另一台机器（B2）上加好友：A 与 B 原来那台的通道没了，群里的成员记录仍是原来那台。
  b2.root = b.root;
  a.friends.delete('B');
  a.friends.add('B2');
  net.touch(a);
  await until(async () => (await linkOf(b)) === 'none', '同公钥不同机器不算直连');
});

test('后台投递受停止约束：名片查询挂着时 inviteFriend 已返回、stop 不被卡住，之后查询放行也不再开流', async t => {
  const { net, a, c, group } = await trio(t);
  const hold = deferred();
  a.holdQuery = hold.promise;
  const opened = () => net.log.filter(one => one.from === 'A').length;
  assert.match((await a.engine.inviteFriend(group, a.friend(c))).admitHash, /^[0-9a-f]{64}$/);
  await until(() => a.held > 0, '投递卡在名片查询上');
  const stopped = await Promise.race([a.stop().then(() => '已停'), new Promise(resolve => setTimeout(() => resolve('卡住'), 2000))]);
  assert.equal(stopped, '已停');
  const before = opened();
  hold.resolve();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(opened(), before, '停止之后 A 没有再开流');
});

test('没绑个人身份：快照 root 为 null、没有群，写动作报 invalid_state', async t => {
  const net = groupNetwork(t);
  const node = await net.node('A');
  const bridge = createGroupViewBridge({ ...node.host.coda, get: () => Promise.resolve({ kind: 'coda/accord@1', id: 'local', spec: { author: node.machine }, status: { certificate: null, friends: [], blocked: [] } }) },
    { ...node.engine, selfRoot: () => null, listGroups: async () => [], listPendingInvites: async () => [] }, { now: net.clock.now });
  const snapshot = await bridge.groupSnapshot();
  assert.deepEqual([snapshot.root, snapshot.certActive, snapshot.groups, snapshot.pendingInvites], [null, false, [], []]);
});

test('main.mjs：动作表登记成 self.handle，也经 groups 页面消息桥调用；未知消息忽略，失败回错误与 code', async t => {
  const net = groupNetwork(t);
  const node = await net.node('A', { sessions: true });
  await node.stop();
  const views = new Map();
  await activate({ ...node.coda, views: { register: (name, spec) => { views.set(name, spec); return { dispose() {} }; } } });
  t.after(() => deactivate());
  const sent = [], messages = [];
  views.get('groups').open({ onMessage: fn => messages.push(fn), postMessage: message => sent.push(message) });
  const [onMessage] = messages;

  await onMessage({ type: 'groupBlock', rid: 'r1', author: STRANGER });
  await onMessage({ type: 'groupSnapshot', rid: 'r2' });
  await onMessage({ type: 'groupBlock', rid: 'r3', author: 'nope' });
  await onMessage({ type: 'groupSnapshot' });
  await onMessage({ type: 'constructor', rid: 'r4' });
  await onMessage({ type: 'nope', rid: 'r5' });
  assert.deepEqual(sent.map(one => [one.rid, one.ok]), [['r1', true], ['r2', true], ['r3', false]]);
  assert.deepEqual(sent[1].value.blocked.map(one => one.author), [STRANGER]);
  assert.deepEqual([sent[2].code, sent[2].effects], ['invalid_input', 'none']);
  assert.deepEqual((await node.self('groupSnapshot')).blocked.map(one => one.author), [STRANGER]);
  await node.self('groupUnblock', { author: STRANGER });
  assert.deepEqual((await node.self('groupSnapshot')).blocked, []);
});
