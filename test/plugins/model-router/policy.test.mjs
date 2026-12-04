// 路由策略的校验与全序比较。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, compare, groupNames, hasApi, hasGroup, validateGroups, validateSnapshot } from '../../../plugins/model-router/lib/policy.mjs';
import { revisionOf } from '../../../plugins/model-router/lib/revision.mjs';
import { groups, leafId, snapshot } from './harness.mjs';

const one = { g: { tiers: [{ name: '免费', members: [[1, 'm']] }] } };
const valid = () => snapshot(1, 'a', one);

test('合法的快照通过，groups 为空也合法（删光组后防旧组复活）', () => {
  assert.equal(validateSnapshot(valid()), null);
  assert.equal(validateSnapshot({ version: { generation: 3, editor: 'a' }, groups: {} }), null);
});

test('version 与结构不合规则的被拒', () => {
  const bad = mutate => { const s = valid(); mutate(s); return validateSnapshot(s); };
  assert.match(bad(s => { s.version.generation = 0; }), /generation/);
  assert.match(bad(s => { s.version.generation = 1.5; }), /generation/);
  assert.match(bad(s => { s.version.editor = ''; }), /editor/);
  assert.match(bad(s => { s.extra = 1; }), /不认识/);
  assert.match(bad(s => { s.groups.g.paidFallback = 'yes'; }), /paidFallback/);
  assert.match(bad(s => { s.groups.g.apis['openai-speech'] = { tiers: [] }; }), /不认识接口/);
  assert.match(bad(s => { s.groups.g.apis['openai-completions'].tiers[0].cost = 'cheap'; }), /cost/);
  assert.match(bad(s => { s.groups.g.apis['openai-completions'].tiers[0].members[0].leafId = 'nope'; }), /UUID/);
  assert.match(bad(s => { s.groups.g.apis['openai-completions'].tiers[0].members[0].model = ''; }), /model/);
  assert.match(bad(s => { s.groups.g.apis['openai-completions'].tiers[0].members[0].enabled = 1; }), /enabled/);
  assert.match(bad(s => { s.groups.g.apis['openai-completions'].tiers[0].members[0].secret = 'x'; }), /不认识/);
  assert.match(bad(s => { s.groups.g.canonicalModel = ''; }), /canonicalModel/);
  assert.equal(validateSnapshot(null) !== null, true);
});

test('组名只收安全的模型 ID 字符，拒绝原型键', () => {
  for (const name of ['__proto__', 'constructor ', '.dot', '-dash', '', 'a/b', 'a b', '中文', 'a'.repeat(129)]) {
    assert.notEqual(validateGroups(JSON.parse(`{${JSON.stringify(name)}: {"paidFallback": false, "apis": {}}}`)), null, name);
  }
  for (const name of ['gpt-5', 'a.b_c-d', 'A', 'a'.repeat(128)]) {
    assert.equal(validateGroups({ [name]: { paidFallback: false, apis: {} } }), null, name);
  }
});

test('与 Object.prototype 上的名字重名的组名被拒（constructor、toString、hasOwnProperty、valueOf、prototype 等）', () => {
  for (const name of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'prototype', '__proto__']) {
    assert.match(validateGroups(JSON.parse(`{${JSON.stringify(name)}: {"paidFallback": false, "apis": {}}}`)), /不合规则|重名/, name);
  }
  // 按组名查找只认自有属性：这些名字永远查不到组。
  const snap = valid();
  for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.equal(hasGroup(snap, name), false, name);
    assert.equal(hasApi(snap, name, 'openai-completions'), false, name);
  }
  assert.deepEqual(groupNames(snap, 'openai-completions'), ['g']);
});

test('所有字符串都拒绝孤立的 UTF-16 代理码元', () => {
  const bad = mutate => { const s = valid(); mutate(s); return validateSnapshot(s); };
  const lone = '坏\ud800名', tier = s => s.groups.g.apis['openai-completions'].tiers[0];
  assert.match(bad(s => { tier(s).name = lone; }), /name/);
  assert.match(bad(s => { tier(s).members[0].model = lone; }), /model/);
  assert.match(bad(s => { tier(s).members[0].pool = lone; }), /pool/);
  assert.match(bad(s => { s.groups.g.canonicalModel = lone; }), /canonicalModel/);
  assert.match(bad(s => { s.version.editor = lone; }), /editor/);
  assert.notEqual(validateGroups(JSON.parse('{"a\\ud800": {"paidFallback": false, "apis": {}}}')), null);
  assert.equal(bad(s => { tier(s).name = '成对的😀'; }), null);   // 配对的代理码元（emoji）合法
});

test('组数、tier 数、成员数与整条记录的大小有上限', () => {
  const group = { paidFallback: false, apis: {} };
  assert.match(validateGroups(Object.fromEntries(Array.from({ length: LIMITS.groups + 1 }, (_, i) => [`g${i}`, group]))), /组至多/);
  const tiers = n => ({ g: { paidFallback: false, apis: { 'openai-completions': { tiers: Array.from({ length: n }, () => ({ name: 't', cost: 'free', members: [] })) } } } });
  assert.equal(validateGroups(tiers(LIMITS.tiers)), null);
  assert.match(validateGroups(tiers(LIMITS.tiers + 1)), /tiers/);
  const members = n => ({ g: { paidFallback: false, apis: { 'openai-completions': { tiers: [{ name: 't', cost: 'free', members: Array.from({ length: n }, () => ({ leafId: leafId(1), model: 'm', enabled: true })) }] } } } });
  assert.match(validateGroups(members(LIMITS.members + 1)), /members/);
  // 每个字段都合规但合起来超过一条记录能放的大小。
  const big = { version: { generation: 1, editor: 'a' }, groups: Object.fromEntries(Array.from({ length: LIMITS.groups }, (_, i) => [`g${i}`, {
    paidFallback: false, apis: Object.fromEntries(['openai-completions', 'openai-responses', 'anthropic-messages'].map(api => [api, { tiers: Array.from({ length: LIMITS.tiers }, () => ({ name: 't'.repeat(LIMITS.text), cost: 'free', members: Array.from({ length: 10 }, () => ({ leafId: leafId(1), model: 'm'.repeat(LIMITS.text), enabled: true })) })) }])),
  }])) };
  assert.match(validateSnapshot(big), /字节/);
  assert.match(validateGroups({ g: { paidFallback: false, apis: {}, canonicalModel: 'x'.repeat(LIMITS.text + 1) } }), /canonicalModel/);
});

test('全序比较：generation 大者胜，相同按 editor 字典序，完全相同为同一版本', () => {
  const v = (generation, editor) => ({ generation, editor });
  assert.equal(compare(v(2, 'a'), v(1, 'z')), 1);
  assert.equal(compare(v(1, 'z'), v(2, 'a')), -1);
  assert.equal(compare(v(3, 'b'), v(3, 'a')), 1);
  assert.equal(compare(v(3, 'a'), v(3, 'b')), -1);
  assert.equal(compare(v(3, 'a'), v(3, 'a')), 0);
  assert.equal(compare(null, v(1, 'a')), -1);
  assert.equal(compare(v(1, 'a'), null), 1);
  assert.equal(compare(null, null), 0);
});

test('组名与 revision 按接口取：只含配了该接口的组，只在组名集合变时变', () => {
  const a = { version: { generation: 1, editor: 'a' }, groups: groups({
    x: { tiers: [{ name: 't', members: [[1, 'm']] }] },
    y: { api: 'anthropic-messages', tiers: [{ name: 't', members: [[2, 'm']] }] },
  }) };
  assert.deepEqual(groupNames(a, 'openai-completions'), ['x']);
  assert.deepEqual(groupNames(a, 'anthropic-messages'), ['y']);
  assert.deepEqual(groupNames(a, 'openai-responses'), []);
  assert.deepEqual(groupNames(null, 'openai-completions'), []);
  const b = structuredClone(a);
  b.groups.x.apis['openai-completions'].tiers[0].members[0].model = 'other';
  assert.equal(revisionOf(a, 'openai-completions'), revisionOf(b, 'openai-completions'));
  b.groups.z = structuredClone(b.groups.x);
  assert.notEqual(revisionOf(a, 'openai-completions'), revisionOf(b, 'openai-completions'));
  assert.equal(revisionOf(a, 'anthropic-messages'), revisionOf(b, 'anthropic-messages'));
});
