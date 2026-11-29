import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityTitles, shortAuthor } from '@coda-console/protocol/accord';
import { certStateOf, checked, encodeInvite, mergeFriendRows as mergeRows, parseInvite, scopeOf } from '../../../plugins/friends/lib/friends.mjs';
import { NO_NAME, XS_A, XS_B, titleOf } from '../../helpers/accord-keys.mjs';

const mergeFriendRows = (friends, extraAuthors = []) => mergeRows(friends, { titles: identityTitles([...extraAuthors, ...friends.map(friend => friend.author)]), shortAuthor });
const KEY_A = `ed25519:${'a1b2c3d4'.padEnd(64, '0')}`, KEY_B = `ed25519:${'ffeeddcc'.padEnd(64, '1')}`;

const TOKEN = '"bindingToken":"b","peerNode":"p"';
test('parseInvite reads a JSON object and generates a short linkId when missing', () => {
  const invite = parseInvite(JSON.stringify({ control: ' https://c.example ', authKey: 'tskey-1', bindingToken: ' bt-1 ', scope: 'room', peerNode: 'p1', ignored: 1 }));
  assert.equal(invite.control, 'https://c.example');
  assert.equal(invite.bindingToken, 'bt-1');
  assert.equal(invite.authKey, 'tskey-1');
  assert.equal(invite.scope, 'room');
  assert.equal(invite.peerNode, 'p1');
  assert.match(invite.linkId, /^f-[0-9a-f]{8}$/);
  assert.equal('ignored' in invite, false);
  assert.equal(parseInvite(`{"control":"c","authKey":"k",${TOKEN},"linkId":"mine-1"}`).linkId, 'mine-1');
});

test('parseInvite reads URLs and multi-line key=value text', () => {
  const url = parseInvite('coda-friend://x?control=https%3A%2F%2Fc.example&authKey=k1&bindingToken=bt1&peerNode=p1&linkId=l1&hostname=h');
  assert.deepEqual(url, { control: 'https://c.example', authKey: 'k1', bindingToken: 'bt1', peerNode: 'p1', linkId: 'l1', hostname: 'h' });
  const web = parseInvite('https://invite.example/join?authKey=k2&bindingToken=bt2&peerNode=p2&control=https://c2.example');
  assert.equal(web.control, 'https://c2.example');
  const host = parseInvite('coda-friend://c3.example/path?authKey=k3&binding_token=bt3&peerNode=p3');
  assert.equal(host.control, 'https://c3.example/path');
  const lines = parseInvite('control = https://c4.example:8080/x\nauthKey: k4\nbindingToken = bt4\n\npeer_node=n1\n随便一行');
  assert.equal(lines.control, 'https://c4.example:8080/x');
  assert.equal(lines.authKey, 'k4');
  assert.equal(lines.peerNode, 'n1');
  assert.equal(lines.bindingToken, 'bt4');
  assert.equal(web.bindingToken, 'bt2');
  assert.equal(host.bindingToken, 'bt3');
});

test('parseInvite explains what is wrong, in Chinese', () => {
  assert.throws(() => parseInvite(''), /请先粘贴/);
  assert.throws(() => parseInvite('{bad'), /JSON/);
  assert.throws(() => parseInvite('[1]'), /对象/);
  assert.throws(() => parseInvite('{"authKey":"k"}'), /缺少 control/);
  assert.throws(() => parseInvite('{"control":"c"}'), /缺少 authKey/);
  assert.throws(() => parseInvite('{"control":"c","authKey":"   "}'), /缺少 authKey/);
  assert.throws(() => parseInvite('{"control":"c","authKey":"a\\u0000b"}'), /不合法的字符/);
  assert.throws(() => parseInvite('control=c\nauthKey=k\nbindingToken=b\npeerNode=p\nlinkId=bad id!'), /linkId/);
  for (const bad of ['Upper', 'a.b', '-x', '_x', 'a'.repeat(65)]) assert.throws(() => parseInvite(JSON.stringify({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', linkId: bad })), /linkId/, bad);
  assert.equal(parseInvite(JSON.stringify({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', linkId: `a${'b'.repeat(63)}` })).linkId.length, 64);
  assert.throws(() => parseInvite(JSON.stringify({ control: 'c', authKey: 'k'.repeat(501), bindingToken: 'b', peerNode: 'p' })), /太长/);
  assert.throws(() => checked({ control: 'c' }), /缺少 authKey/);
  assert.throws(() => parseInvite('{"control":"c","authKey":"k","peerNode":"p"}'), /邀请缺少 bindingToken（一次性口令），请让对方重新生成邀请/);
  assert.throws(() => parseInvite('{"control":"c","authKey":"k","bindingToken":"  "}'), /邀请缺少 bindingToken（一次性口令），请让对方重新生成邀请/);
});

test('parseInvite and checked take an optional peerPort under its aliases and a scope up to 520 characters', () => {
  assert.equal(parseInvite(JSON.stringify({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', peerPort: 41641 })).peerPort, 41641);
  assert.equal(parseInvite(JSON.stringify({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', peer_port: '8443' })).peerPort, 8443);
  assert.equal(parseInvite('coda-friend://c.example?authKey=k&bindingToken=b&peerNode=p&peerport=1').peerPort, 1);
  assert.equal(parseInvite('control=c\nauthKey=k\nbindingToken=b\npeerNode=p\npeer_port = 65535').peerPort, 65535);
  assert.equal('peerPort' in parseInvite('{"control":"c","authKey":"k","bindingToken":"b","peerNode":"p"}'), false, 'no peerPort is given when there was none');
  assert.equal(checked({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', peerPort: 22 }).peerPort, 22);
  assert.equal('peerPort' in checked({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', peerPort: '' }), false);
  for (const bad of [0, 65536, -1, 1.5, '12a', 'x', '1e3', true, [443], ['443'], { port: 443 }, [], 443n]) assert.throws(() => checked({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', peerPort: bad }), /peerPort/, String(bad));
  assert.throws(() => parseInvite('{"control":"c","authKey":"k","bindingToken":"b","peerNode":"p","peerPort":70000}'), /peerPort/);
  assert.equal(parseInvite(JSON.stringify({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', scope: 's'.repeat(520) })).scope.length, 520);
  assert.throws(() => parseInvite(JSON.stringify({ control: 'c', authKey: 'k', bindingToken: 'b', peerNode: 'p', scope: 's'.repeat(521) })), /scope 太长（最多 520 字）/);
});

// ---- 邀请码 coda-friend-v1: ----

const CODE = 'coda-friend-v1:';
const base = { control: 'https://hs.example.com', authKey: 'hskey-auth-1', peerNode: 'node-1', bindingToken: 'bt-1' };
const payloadOf = code => JSON.parse(Buffer.from(code.slice(CODE.length), 'base64url').toString());
const codeOf = payload => CODE + Buffer.from(JSON.stringify(payload)).toString('base64url');

test('encodeInvite writes one line: the prefix and an unpadded base64url of compact JSON with short keys, and parseInvite brings it back', () => {
  const author = `ed25519:${'ab'.repeat(32)}`, expires = 1795132800000;
  const code = encodeInvite({ ...base, author, expires });
  assert.ok(code.startsWith(CODE) && !/[\s=+/]/.test(code), 'one line, base64url without padding');
  assert.deepEqual(payloadOf(code), { c: base.control, k: base.authKey, n: base.peerNode, t: base.bindingToken, a: author, e: expires });
  const invite = parseInvite(code);
  assert.deepEqual({ ...invite, linkId: undefined }, { ...base, scope: 'coda-tailnet/https://hs.example.com', linkId: undefined, inviter: author, expires });
  assert.match(invite.linkId, /^f-[0-9a-f]{8}$/);
  assert.equal(parseInvite(`  ${code}\n`).bindingToken, base.bindingToken, 'surrounding whitespace is ignored');
  // 非 ASCII 也能往返；没有邀请人与过期时刻时不带这两项。
  const plain = parseInvite(encodeInvite({ ...base, peerNode: '节点-一' }));
  assert.equal(plain.peerNode, '节点-一');
  assert.ok(!('inviter' in plain) && !('expires' in plain));
  assert.deepEqual(Object.keys(payloadOf(encodeInvite(base))), ['c', 'k', 'n', 't']);
});

test('an expiry of 0 is kept, written and read back: the field counts when it is there, not when it is truthy', () => {
  const code = encodeInvite({ ...base, expires: 0 });
  assert.equal(payloadOf(code).e, 0);
  assert.equal(parseInvite(code).expires, 0);
  assert.equal(parseInvite(codeOf({ c: 'c', k: 'k', n: 'n', t: 't', e: 0 })).expires, 0);
});

test('the scope is derived from the control address like the client does, and is only written (as s) when it differs', () => {
  assert.equal(scopeOf(' https://hs.example.com// '), 'coda-tailnet/https://hs.example.com');
  assert.equal(scopeOf('https://controlplane.tailscale.com'), 'coda-tailnet/https://controlplane.tailscale.com');
  assert.equal(scopeOf('https://login.tailscale.com'), 'coda-tailnet/https://controlplane.tailscale.com');
  assert.equal(scopeOf(''), 'coda-tailnet/https://controlplane.tailscale.com');
  for (const [control, scope] of [['https://hs.example.com', 'coda-tailnet/https://hs.example.com'], ['https://hs.example.com/', 'coda-tailnet/https://hs.example.com'],
    ['https://controlplane.tailscale.com', 'coda-tailnet/https://controlplane.tailscale.com'], ['https://login.tailscale.com', 'coda-tailnet/https://controlplane.tailscale.com']]) {
    const code = encodeInvite({ ...base, control, scope });
    assert.ok(!('s' in payloadOf(code)), `${control}: the derived scope is not written`);
    assert.equal(parseInvite(code).scope, scope, control);
    assert.equal(parseInvite(codeOf({ c: control, k: 'k', n: 'n', t: 't' })).scope, scope, `${control}: an unwritten scope is derived`);
  }
  const custom = encodeInvite({ ...base, scope: 'room-7' });
  assert.equal(payloadOf(custom).s, 'room-7');
  assert.equal(parseInvite(custom).scope, 'room-7');
});

test('a bad invite code is refused in Chinese: broken base64url, not JSON, not an object, wrong types, an unknown version, missing fields', () => {
  assert.throws(() => parseInvite(`${CODE}%%%`), /base64url/);
  assert.throws(() => parseInvite(CODE), /base64url/);
  assert.throws(() => parseInvite(`${CODE}a`), /base64url/, 'a length that cannot be base64');
  assert.throws(() => parseInvite(`${CODE}${Buffer.from('not json').toString('base64url')}`), /不是合法的 JSON/);
  assert.throws(() => parseInvite(`${CODE}${Buffer.from([0xff, 0xfe]).toString('base64url')}`), /base64url/, 'not UTF-8');
  assert.throws(() => parseInvite(codeOf([1])), /须是对象/);
  assert.throws(() => parseInvite(codeOf({ c: 1, k: 'k', n: 'n', t: 't' })), /c 须是文本/);
  assert.throws(() => parseInvite(codeOf({ c: 'c', k: 'k', n: 'n', t: 't', e: 'soon' })), /过期时刻/);
  assert.throws(() => parseInvite(codeOf({ k: 'k', n: 'n', t: 't' })), /缺少 control/);
  assert.throws(() => parseInvite(codeOf({ c: 'c', k: 'k', n: 'n' })), /缺少 bindingToken/);
  assert.throws(() => parseInvite('coda-friend-v2:abc'), /不认识这个版本/);
  assert.throws(() => parseInvite('coda-friend-v:abc'), /缺少 control/, 'not a versioned code: read as plain text as before');
});

test('the old JSON, coda-friend:// links and key=value lines are still read, and carry no inviter or expires', () => {
  const json = parseInvite(JSON.stringify({ ...base, scope: 'room' }));
  assert.deepEqual([json.control, json.scope, json.peerNode], [base.control, 'room', base.peerNode]);
  const lines = parseInvite('control=https://c.example\nauthKey=k\nbindingToken=b\npeerNode=p');
  assert.equal('scope' in lines, false, 'no scope is invented for old invites');
  const url = parseInvite('coda-friend://x?control=https%3A%2F%2Fc.example&authKey=k1&bindingToken=bt1&peerNode=p1');
  for (const invite of [json, lines, url]) assert.ok(!('inviter' in invite) && !('expires' in invite));
});

test('mergeFriendRows builds rows only from the friend table, titles them from the key, and sorts conflicts, pending, then bound', () => {
  const friends = [
    { node: 'n-bound', mode: 'm', scope: 's', author: KEY_A, bound: true, createdAt: 1, updatedAt: 10, peerNode: 'p1' },
    { node: 'n-pending', mode: 'm', scope: 's', author: null, bound: false, createdAt: 1, updatedAt: 20 },
    { node: 'n-conflict', mode: 'm', scope: 's', author: KEY_B, bound: true, conflict: true, createdAt: 1, updatedAt: 5 },
    { node: 'n-bound2', mode: 'm', scope: 's', author: KEY_B.replace('f', 'e'), bound: true, createdAt: 1, updatedAt: 30 },
  ];
  const rows = mergeFriendRows(friends);
  assert.deepEqual(rows.map(r => r.node), ['n-conflict', 'n-pending', 'n-bound2', 'n-bound']);
  const bound = rows.find(r => r.node === 'n-bound');
  assert.deepEqual(bound, { node: 'n-bound', author: KEY_A, short: 'a1b2c3d4', status: 'bound', peerNode: 'p1', scope: 's', certified: null, updatedAt: 10, title: titleOf(KEY_A, 'n-bound'),
    channels: [{ node: 'n-bound', mode: 'm', peerNode: 'p1', scope: 's', author: KEY_A, machine: null, certified: null, status: 'bound', updatedAt: 10 }] });
  assert.match(bound.title, /^[a-z0-9]{2,36} #\d{4}$/);
  assert.equal(rows[0].status, 'conflict');
  assert.equal(rows[1].title, 'n-pending', 'a pending friend with no key shows its node name');
  for (const row of rows) for (const dropped of ['note', 'profileName', 'emoji', 'color', 'avatar']) assert.ok(!(dropped in row), dropped);
});

test('mergeFriendRows falls back to the key short code when no nickname can be derived, and is empty without friends', () => {
  const rows = mergeFriendRows([{ node: 'n1', author: NO_NAME, bound: true }]);
  assert.equal(rows[0].title, 'ffffffff');
  assert.deepEqual(mergeFriendRows([]), []);
});

test('mergeFriendRows lengthens the tail of friends whose nickname and last 4 digits collide, also against extra authors', () => {
  const friends = [{ node: 'n1', author: XS_A, bound: true }, { node: 'n2', author: XS_B, bound: true }];
  assert.deepEqual(mergeFriendRows(friends).map(r => [r.node, r.title]), [['n1', 'xs #04084'], ['n2', 'xs #14084']]);
  assert.deepEqual(mergeFriendRows(friends.slice(0, 1)).map(r => r.title), ['xs #4084']);
  assert.deepEqual(mergeFriendRows(friends.slice(0, 1), [XS_B]).map(r => r.title), ['xs #04084'], 'the other author is the self or a friend elsewhere');
  assert.deepEqual(mergeFriendRows([...friends, { node: 'n3', bound: false }]).map(r => [r.node, r.title]), [['n3', 'n3'], ['n1', 'xs #04084'], ['n2', 'xs #14084']]);
});

test('mergeFriendRows merges channels of one full author into one friend, with the channels sorted conflict, pending, bound, then newest, then node', () => {
  const rows = mergeFriendRows([
    { node: 'node:p1', author: KEY_A, bound: true, peerNode: 'p1', scope: 's', updatedAt: 5, certified: true },
    { node: 'link:a', author: KEY_A, bound: true, peerNode: 'p1', scope: 's', updatedAt: 9, machine: 'm-key' },
    { node: 'link:b', author: KEY_A, bound: true, peerNode: 'p2', scope: 's', updatedAt: 9 },
    { node: 'link:c', author: KEY_A, bound: false, peerNode: 'p3', scope: 's', updatedAt: 1, certified: false },
    { node: 'other', author: KEY_B, bound: true, updatedAt: 2 },
  ]);
  assert.equal(rows.length, 2);
  const [merged, other] = rows;
  assert.equal(other.node, 'other');
  assert.deepEqual([merged.node, merged.status, merged.peerNode, merged.updatedAt, merged.certified], ['link:a', 'bound', 'p1', 9, true]);
  assert.deepEqual(merged.channels.map(c => c.node), ['link:c', 'link:a', 'link:b', 'node:p1']);
  assert.deepEqual(merged.channels.map(c => c.status), ['pending', 'bound', 'bound', 'bound']);
  assert.equal(merged.channels[1].machine, 'm-key');
  assert.equal(merged.channels[0].certified, false);
});

test('mergeFriendRows: a conflict is never hidden, bound beats pending, all pending stays pending, and the key decides the representative channel', () => {
  const conflict = mergeFriendRows([{ node: 'a', author: KEY_A, bound: true, updatedAt: 9 }, { node: 'b', author: KEY_A, bound: true, conflict: true, updatedAt: 1, peerNode: 'pb' }])[0];
  assert.deepEqual([conflict.status, conflict.node, conflict.peerNode], ['conflict', 'b', 'pb']);
  const mixed = mergeFriendRows([{ node: 'a', author: KEY_A, bound: false, updatedAt: 9, certified: true }, { node: 'b', author: KEY_A, bound: true, updatedAt: 1, certified: false }])[0];
  assert.deepEqual([mixed.status, mixed.node, mixed.certified, mixed.updatedAt], ['bound', 'b', false, 9], 'certified follows the bound channels');
  const pending = mergeFriendRows([{ node: 'a', author: KEY_A, bound: false, updatedAt: 1 }, { node: 'b', author: KEY_A, bound: false, updatedAt: 2 }])[0];
  assert.deepEqual([pending.status, pending.node, pending.channels.length], ['pending', 'b', 2]);
});

test('mergeFriendRows never merges channels without an author, with each other or with a keyed friend', () => {
  const rows = mergeFriendRows([{ node: 'x1', bound: false, updatedAt: 3 }, { node: 'x2', bound: false, updatedAt: 2 }, { node: 'k', author: KEY_A, bound: true, updatedAt: 1 }]);
  assert.deepEqual(rows.map(r => [r.node, r.channels.length, r.author]), [['x1', 1, null], ['x2', 1, null], ['k', 1, KEY_A]]);
});

test('certStateOf reads the certificate when the host writes one, else the author', () => {
  assert.equal(certStateOf({ status: { certificate: null } }), 'no_identity');
  assert.equal(certStateOf({ status: { certificate: { active: true } } }), 'active');
  assert.equal(certStateOf({ status: { certificate: {} } }), 'needs_cert');
  assert.equal(certStateOf({ spec: { author: KEY_A }, status: {} }), 'active');
  assert.equal(certStateOf(undefined), 'no_identity');
});

test('parseInvite and checked take bindingToken in every paste format and in the field form, and refuse a token without peerNode', () => {
  const want = { control: 'https://c.example', authKey: 'k', bindingToken: 'bt-secret', peerNode: 'p' };
  assert.equal(parseInvite(JSON.stringify({ control: 'c', authKey: 'k', peerNode: 'p', binding_token: 'bt-secret' })).bindingToken, 'bt-secret');
  assert.equal(parseInvite(JSON.stringify({ control: 'c', authKey: 'k', peerNode: 'p', bindingtoken: 'bt-secret' })).bindingToken, 'bt-secret');
  assert.equal(parseInvite('coda-friend://x?control=https%3A%2F%2Fc.example&authKey=k&bindingToken=bt-secret&peerNode=p').bindingToken, 'bt-secret');
  assert.equal(parseInvite('control=https://c.example\nauthKey=k\nbindingToken: bt-secret\npeerNode=p').bindingToken, 'bt-secret');
  assert.equal(parseInvite('control=c&authKey=k&bindingToken=bt-secret&peerNode=p').bindingToken, 'bt-secret');
  assert.equal(checked(want).bindingToken, 'bt-secret');
  assert.throws(() => checked({ control: 'c', authKey: 'k', peerNode: 'p' }), /邀请缺少 bindingToken（一次性口令），请让对方重新生成邀请/);
  assert.throws(() => checked({ control: 'c', authKey: 'k', bindingToken: 'bt-secret' }), /peerNode/);
  assert.throws(() => parseInvite('{"control":"c","authKey":"k","bindingToken":"bt-secret"}'), /peerNode/);
  assert.throws(() => parseInvite('control=c\nauthKey=k\nbindingToken=bt-secret'), /peerNode/);
  assert.throws(() => parseInvite('coda-friend://x?control=c&authKey=k&bindingToken=bt-secret'), /peerNode/);
  assert.throws(() => checked({ ...want, peerNode: '  ' }), /peerNode/);
  assert.equal(checked({ ...want, bindingToken: 't'.repeat(200) }).bindingToken.length, 200);
  assert.throws(() => checked({ ...want, bindingToken: 't'.repeat(201) }), /bindingToken 太长（最多 200 字）/);
  assert.throws(() => checked({ ...want, bindingToken: 'a\0b' }), /bindingToken 含有不合法的字符/);
  assert.throws(() => parseInvite('{"control":"c","authKey":"k","peerNode":"p","bindingToken":"a\\u0000b"}'), /bindingToken 含有不合法的字符/);
  for (const bad of [123, true, ['x'], { a: 1 }]) assert.throws(() => parseInvite(JSON.stringify({ control: 'c', authKey: 'k', peerNode: 'p', bindingToken: bad })), /bindingToken 须是文本/, JSON.stringify(bad));
  assert.equal(parseInvite(JSON.stringify({ control: 'c', authKey: 'k', peerNode: 5, bindingToken: 'b' })).peerNode, '5', 'the other fields keep their own handling');
});
