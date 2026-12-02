// 空间管家浮窗的纯规则（plugins/space-butler/view/rules.js）：脚底锚点的几何、半藏、命中区域、轻点与草稿参数、目录引导、待签数、几何提交的串行。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SIZE, PAD, REVEAL, TUCK_AT, SAFE, BUBBLE_W, CARET, CHAR_H, MAX_SURFACES, SETTINGS_HINT, spriteFrame, spriteState, createButler, settle, fit, carry, tuck, untuck,
  windowFor, panelWidth, prepareFlow, surfaces, hitSurfaces, tapAction, draftTarget, isSubmit, canRestore, isRestore, preparedOutcome, badgeOf, menuModel, geometryQueue } from '../../../plugins/space-butler/view/rules.js';

const visible = { x: 0, y: 25, width: 1440, height: 800 };
const at = (x, foot, tucked = null) => ({ x, foot, tucked });

test('向上生长时脚底在屏幕上纹丝不动，窗口水平居中于脚底', () => {
  const foot = 600;
  for (const panel of [0, 44, 80, 132]) {
    const g = windowFor(at(700, foot), visible, panel);
    assert.equal(g.rect.y + g.rect.height, foot + PAD, `窗底固定（面板 ${panel}）`);
    assert.equal(g.rect.y + g.foot.y, foot, '脚底的屏幕位置不变');
    assert.equal(g.rect.x + g.foot.x, 700);
  }
  const g = windowFor(at(700, foot), visible, 80);
  assert.equal(g.rect.height, CHAR_H + CARET + 80);
  assert.equal(g.rect.x + g.rect.width / 2, 700);
  assert.deepEqual(g.bubble, { x: 0, y: 0, width: BUBBLE_W, height: 80 });
  assert.equal(g.caret, g.foot.x);
  assert.equal(g.flipped || g.limited, false);
});

test('窗口水平夹在可见区内，尖角偏向脚底', () => {
  const left = windowFor(at(SIZE / 2, 600), visible, 60), right = windowFor(at(1440 - SIZE / 2, 600), visible, 60);
  assert.equal(left.rect.x, 0);
  assert.equal(right.rect.x + right.rect.width, 1440);
  assert.equal(left.caret, SIZE / 2);                                     // 窗口靠左，脚底在窗口里偏左
  assert.equal(right.caret, BUBBLE_W - SIZE / 2);
  for (const width of [390, 300, 200]) {
    const narrow = { x: 20, y: 0, width, height: 800 }, w = panelWidth(narrow);
    assert.equal(w, Math.min(BUBBLE_W, width - 2 * PAD));
    for (const x of [narrow.x + SIZE / 2, narrow.x + width / 2, narrow.x + width - SIZE / 2]) {
      const g = windowFor(at(x, 600), narrow, 60);
      assert.equal(g.rect.width, w, '窗口、头顶那块、命中区域都用同一个宽度');
      assert.equal(g.bubble.width, w);
      assert.ok(g.rect.x >= narrow.x && g.rect.x + g.rect.width <= narrow.x + width, `窄屏 ${width} 里窗口不出可见区`);
      assert.ok(g.caret >= 16 && g.caret <= w - 16);
      assert.ok(hitSurfaces({ ...g, tucked: null }).every(h => h.x + h.width <= g.rect.width));
    }
  }
  assert.equal(panelWidth(visible), BUBBLE_W);
});

test('可见区变了（iPhone 横竖屏）：脚底与半藏的纵向位置夹回新范围，半藏不变', () => {
  const portrait = { x: 0, y: 47, width: 390, height: 797 }, landscape = { x: 0, y: 0, width: 844, height: 390 };
  const pet = createButler(portrait, { phone: true });
  pet.foot = 780;
  fit(pet, landscape);
  assert.equal(pet.tucked, 'right');
  assert.ok(pet.foot <= 390 - PAD && pet.foot >= SIZE);
  const g = windowFor(pet, landscape);
  assert.ok(g.rect.y >= 0 && g.rect.y + g.rect.height <= 390 + PAD);
  assert.equal(g.rect.x, 844 - REVEAL, '半藏贴着新的右边');
  const standing = at(1200, 800);
  fit(standing, { x: 0, y: 0, width: 844, height: 390 });
  assert.deepEqual([standing.x, standing.foot, standing.tucked], [844 - SIZE / 2, 390 - PAD, null]);
  fit(standing, portrait);
  assert.ok(standing.x <= 390 - SIZE / 2);
  const open = windowFor(standing, portrait, 80);
  assert.ok(open.rect.x + open.rect.width <= 390 && open.rect.x >= 0);
});

test('靠近屏幕顶边限高让输入框自己滚动，空间极小时翻到脚下，都不飞出可见区', () => {
  const room = windowFor(at(700, 300), visible, 400);                      // 脚在 300：头顶只剩约 160
  assert.equal(room.limited, true);
  assert.equal(room.rect.y, visible.y);
  assert.equal(room.rect.y + room.rect.height, 300 + PAD, '脚底仍不动');
  assert.ok(room.bubble.height < 400 && room.bubble.height >= 72);
  const tiny = windowFor(at(700, SIZE + visible.y + 10), visible, 90);     // 头顶几乎没有空间
  assert.equal(tiny.flipped, true);
  assert.equal(tiny.rect.y + tiny.foot.y, SIZE + visible.y + 10, '翻转后脚底也不动');
  assert.equal(tiny.bubble.y, CHAR_H + CARET);
  assert.ok(tiny.rect.y >= visible.y && tiny.rect.y + tiny.rect.height <= visible.y + visible.height);
  const flipLimited = windowFor(at(700, 790), { ...visible, height: 800 }, 900);
  assert.ok(flipLimited.rect.y >= visible.y && flipLimited.rect.y + flipLimited.rect.height <= visible.y + visible.height + PAD * 2);
});

test('拖到离左右边不到阈值就半藏，只露出一条；远处不藏', () => {
  const pet = at(500, 600);
  assert.equal(settle(pet, visible).tucked, null);
  assert.equal(settle(at(SIZE / 2 + TUCK_AT - 1, 600), visible).tucked, 'left');
  assert.equal(settle(at(SIZE / 2 + TUCK_AT + 1, 600), visible).tucked, null);
  assert.equal(settle(at(1440 - SIZE / 2 - TUCK_AT + 1, 600), visible).tucked, 'right');
  assert.equal(settle(at(5, 600), visible).x, SIZE / 2, '拖出屏外也夹回可见区');
  const clamped = carry(at(0, 0), { dx: 0, dy: 0 }, { x: 99999, y: -50 }, visible);
  assert.deepEqual([clamped.x, clamped.foot], [1440 - SIZE / 2, visible.y + SIZE]);
  const left = windowFor(at(SIZE / 2, 600, 'left'), visible), right = windowFor(at(1440 - SIZE / 2, 600, 'right'), visible);
  assert.deepEqual(left.rect, { x: 0, y: 600 - SIZE, width: REVEAL, height: SIZE });
  assert.deepEqual(right.rect, { x: 1440 - REVEAL, y: 600 - SIZE, width: REVEAL, height: SIZE });
  assert.ok(REVEAL >= 28 && REVEAL <= 36);
  assert.equal(left.rect.x + left.sprite + SIZE, REVEAL, '左半藏露出角色的右侧');
  assert.equal(windowFor(at(SIZE / 2, 600, 'left'), visible, 80).bubble, null, '半藏时没有头顶那块');
  const strip = hitSurfaces({ ...left, tucked: 'left' });
  assert.deepEqual(strip, [{ id: 'butler', x: 0, y: 0, width: REVEAL, height: SIZE }]);
});

test('轻点露出部分探出到安全位置；菜单「收起到边缘」按所在半区贴边', () => {
  const left = untuck(at(10, 600, 'left'), visible), right = untuck(at(1430, 600, 'right'), visible);
  assert.deepEqual([left.tucked, left.x], [null, SAFE + SIZE / 2]);
  assert.deepEqual([right.tucked, right.x], [null, 1440 - SAFE - SIZE / 2]);
  assert.ok(SAFE > TUCK_AT, '探出后不会立刻又被当成靠边');
  assert.equal(settle({ ...left }, visible).tucked, null);
  assert.equal(untuck(at(500, 600), visible).x, 500, '站着时无事发生');
  assert.equal(tuck(at(300, 600), visible).tucked, 'left');
  assert.equal(tuck(at(900, 600), visible).tucked, 'right');
  assert.equal(tuck(at(500, 10), visible).foot, visible.y + SIZE, '纵向夹在可见区');
  const phone = createButler({ x: 0, y: 0, width: 390, height: 844 }, { phone: true });
  assert.equal(phone.tucked, 'right');
  assert.equal(createButler(visible).tucked, null);
});

test('surfaces 与窗口求交、剔除空矩形、总数不超过 8', () => {
  const size = { width: 100, height: 100 };
  assert.deepEqual(surfaces(size, [{ id: 'a', x: -10, y: -10, width: 30, height: 30 }, { id: 'b', x: 90, y: 90, width: 50, height: 50 }]),
    [{ id: 'a', x: 0, y: 0, width: 20, height: 20 }, { id: 'b', x: 90, y: 90, width: 10, height: 10 }]);
  assert.deepEqual(surfaces(size, [{ id: 'out', x: 200, y: 0, width: 10, height: 10 }, { id: 'zero', x: 5, y: 5, width: 0, height: 9 }, { id: 'edge', x: 100, y: 0, width: 5, height: 5 }]), []);
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, x: 0, y: 0, width: 10, height: 10 }));
  assert.equal(surfaces(size, many).length, MAX_SURFACES);
  const g = windowFor(at(700, 600), visible, 80), hits = hitSurfaces({ ...g, tucked: null });
  assert.deepEqual(hits.map(h => h.id), ['butler', 'panel']);
  assert.equal(hitSurfaces({ ...windowFor(at(700, 600), visible), tucked: null }).length, 1, '平时只有角色');
  for (const h of hits) assert.ok(h.x >= 0 && h.y >= 0 && h.x + h.width <= g.rect.width && h.y + h.height <= g.rect.height);
});

test('Mac 与 iPhone 的草稿参数：未配 Agent 省略 agent，iPhone 不带 text', () => {
  const agent = { provider: 'claude', model: 'x' };
  assert.deepEqual(draftTarget({ phone: false, project: 'p1', text: '你好', agent }), { draft: { project: 'p1', text: '你好', agent } });
  assert.deepEqual(draftTarget({ phone: false, project: 'p1', text: '你好', agent: null }), { draft: { project: 'p1', text: '你好' } });
  assert.deepEqual(draftTarget({ phone: true, project: 'p1', text: '忽略', agent }), { draft: { project: 'p1', agent } });
  assert.deepEqual(draftTarget({ phone: true, project: 'p1', agent: null }), { draft: { project: 'p1' } });
  assert.equal('agent' in draftTarget({ phone: false, project: 'p1', text: 'x', agent: null }).draft, false);
});

test('回车提交，Shift+Enter、输入法选词与空内容不提交', () => {
  assert.equal(isSubmit({ key: 'Enter' }, '你好'), true);
  assert.equal(isSubmit({ key: 'Enter', shiftKey: true }, '你好'), false);
  assert.equal(isSubmit({ key: 'Enter', isComposing: true }, '你好'), false);
  assert.equal(isSubmit({ key: 'Enter', keyCode: 229 }, '你好'), false);
  assert.equal(isSubmit({ key: 'Enter' }, '  \n'), false);
  assert.equal(isSubmit({ key: 'a' }, '你好'), false);
});

test('提交后清空的输入框可以填回上次的原文：空输入框里按 ↑ 或点恢复图标，有内容或没提交过就不行', () => {
  assert.equal(canRestore('', '刚才那句'), true, '空输入框且有上次的原文：显示恢复图标');
  assert.equal(canRestore('  \n', '刚才那句'), true);
  assert.equal(canRestore('', ''), false, '没提交过：不显示');
  assert.equal(canRestore('新的', '刚才那句'), false, '已有内容：不显示');
  assert.equal(isRestore({ key: 'ArrowUp' }, '', '刚才那句'), true);
  assert.equal(isRestore({ key: 'ArrowUp' }, '新的', '刚才那句'), false, '有内容时 ↑ 照常移动光标');
  assert.equal(isRestore({ key: 'ArrowUp' }, '', ''), false);
  assert.equal(isRestore({ key: 'ArrowUp', isComposing: true }, '', '刚才那句'), false, '输入法选词中不抢 ↑');
  assert.equal(isRestore({ key: 'ArrowUp', keyCode: 229 }, '', '刚才那句'), false);
  assert.equal(isRestore({ key: 'ArrowDown' }, '', '刚才那句'), false);
});

test('轻点按目录状态分支：ready 在 Mac 开输入框、在 iPhone 直达草稿；missing 弹准备；ambiguous 弹候选', () => {
  const tapped = (project, extra = {}) => tapAction({ phone: false, tucked: null, panel: null, project, ...extra });
  assert.equal(tapped({ status: 'ready', id: 'p' }), 'input');
  assert.equal(tapped({ status: 'ready', id: 'p' }, { phone: true }), 'draft');
  assert.equal(tapped({ status: 'missing' }), 'prepare');
  assert.equal(tapped({ status: 'missing', staleProjectId: 'x' }, { phone: true }), 'prepare', '手配的目录失效了也照常一键准备');
  assert.equal(tapped({ status: 'ambiguous', candidates: [] }), 'candidates');
  assert.equal(tapped(null), 'none');
  assert.equal(tapped({ status: 'ready' }, { panel: 'input' }), 'close', '再点收起');
  assert.equal(tapped({ status: 'ready' }, { tucked: 'left', panel: 'menu' }), 'untuck', '半藏的先探出');
});

test('准备管家目录的结果：新排上去控制面，复用的去控制面并可强制重新发起，出错展示并允许重试', () => {
  assert.deepEqual(preparedOutcome({ ok: true, status: 'pending', actionId: 'a' }), { kind: 'open' });
  assert.deepEqual(preparedOutcome({ ok: true, status: 'reused', actionId: 'a', canForce: true }), { kind: 'reused', force: true });
  assert.deepEqual(preparedOutcome({ ok: true, status: 'exists' }), { kind: 'done' });
  assert.deepEqual(preparedOutcome({ ok: false, status: 'error', error: { message: '读不到控制面的待签' } }), { kind: 'error', text: '读不到控制面的待签', force: false },
    '查不到待签就不知道排没排着，重试不强制');
  assert.equal(preparedOutcome({ ok: false, status: 'rejected', error: { message: '没有权限' } }).kind, 'error');
  assert.equal(preparedOutcome({ ok: false, status: 'unknown', error: { message: '请到控制面页确认' } }).text, '请到控制面页确认');
  assert.equal(preparedOutcome({ ok: false, status: 'error' }).text, '准备没有成功，请重试');
});

test('待签数：0 不显示，正数显示数字，未知是问号而不是 0', () => {
  assert.deepEqual(badgeOf(0), { show: false, text: '', unknown: false });
  assert.deepEqual(badgeOf(3), { show: true, text: '3', unknown: false });
  assert.equal(badgeOf(150).text, '99+');
  assert.deepEqual(badgeOf(null), { show: true, text: '?', unknown: true });
  assert.equal(badgeOf(undefined).text, '?');
  assert.equal(menuModel({ pendingCount: 0 }).control, '');
  assert.equal(menuModel({ pendingCount: 2 }).control, '2');
  assert.equal(menuModel({ pendingCount: null }).control, '?');
});

test('菜单：最近会话至多 5 条，设置项只是一行路径提示，目录问题收在提示行', () => {
  const threads = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, title: `会话${i}`, running: false, needsAction: false }));
  const model = menuModel({ threads, pendingCount: 1, project: { status: 'ready', id: 'p', missingAdmin: true, staleProjectId: 'gone' } });
  assert.equal(model.threads.length, 5);
  assert.equal(model.settingsHint, SETTINGS_HINT);
  assert.equal(SETTINGS_HINT, '前往 Coda → 设置 → 插件 → 空间管家');
  assert.deepEqual(model.hints, ['管家目录缺少 coda-admin 标签', '设置里的管家目录已不存在']);
  assert.deepEqual(menuModel({ threads: [], pendingCount: 0, project: { status: 'ready', id: 'p', missingAdmin: false } }).hints, []);
  assert.deepEqual(menuModel({ project: { status: 'missing' } }).hints, []);
  for (const project of [{ status: 'ready', id: 'p', staleProjectId: 'gone' }, { status: 'missing', staleProjectId: 'gone' },
    { status: 'ambiguous', candidates: [], staleProjectId: 'gone' }]) {
    assert.deepEqual(menuModel({ project }).hints, ['设置里的管家目录已不存在'], `${project.status} 也提示手配目录已失效`);
  }
});

test('角色帧路径映射：四个角色与四种动作，未知值回退', () => {
  assert.equal(spriteFrame('miyu', 'idle'), 'sprites/miyu/idle-1.webp');
  assert.equal(spriteFrame('codi', 'working', 0), 'sprites/codi/working-1.webp');
  assert.equal(spriteFrame('codi', 'working', 12), 'sprites/codi/working-2.webp');
  assert.equal(spriteFrame('lumi', 'wave', 24), 'sprites/lumi/wave-1.webp');
  assert.equal(spriteFrame('pina', 'waiting', 12), 'sprites/pina/waiting-2.webp');
  assert.equal(spriteFrame('nobody', 'dance'), 'sprites/pina/idle-1.webp');
  assert.equal(spriteState({}), 'idle');
  assert.equal(spriteState({ working: true }), 'working');
  assert.equal(spriteState({ working: true, waiting: true }), 'waiting');
  assert.equal(spriteState({ working: true, waiting: true, waving: true }), 'wave');
});

test('几何提交串行：在飞时只留最新，旧的不覆盖新的，相同的不重复，失败可重试', async () => {
  const committed = [], gates = [];
  const queue = geometryQueue(geometry => new Promise((resolve, reject) => { gates.push({ geometry, resolve, reject }); }));
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const first = queue({ n: 1 });
  queue({ n: 2 }); queue({ n: 3 }); queue({ n: 4 });
  await flush();
  assert.deepEqual(gates.map(g => g.geometry), [{ n: 1 }], '在飞时后来的不并发提交');
  gates[0].resolve(); committed.push(gates[0].geometry);
  await flush();
  assert.deepEqual(gates.map(g => g.geometry), [{ n: 1 }, { n: 4 }], '中间的 2、3 被合并掉');
  gates[1].resolve();
  await first;
  queue({ n: 4 });
  await flush();
  assert.equal(gates.length, 2, '与已提交相同的不重复提交');
  queue({ n: 5 });
  await flush();
  gates[2].reject(new Error('place 失败'));
  await flush();
  queue({ n: 5 });
  await flush();
  assert.equal(gates.length, 4, '失败的不算已提交，下次再试');
  gates[3].resolve();
});

test('准备管家目录：发送被拒或等不到回复都以错误收场，可以重试；回复先到则不再超时', async () => {
  const timers = new Map(), sent = [], done = [];
  let id = 0, fail = null;
  const flow = () => prepareFlow({ send: async message => { sent.push(message); if (fail) throw fail; },
    setTimer: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimer: handle => timers.delete(handle), done: outcome => done.push(outcome) });
  const f = flow();
  fail = new Error('页面已断开');
  await f.start(false);
  assert.deepEqual(done.pop(), { kind: 'error', text: '没发出去：页面已断开', force: false });
  assert.equal(timers.size, 0, '发送失败后超时被撤掉');
  fail = null;
  await f.start(true);
  assert.deepEqual(sent.at(-1), { type: 'prepareProject', force: true });
  assert.equal([...timers.values()][0].ms, 20000);
  [...timers.values()][0].fn();                                            // 一直没有回复
  assert.equal(done.pop().kind, 'error');
  assert.equal(timers.size, 0);
  f.reply({ ok: true, status: 'pending', actionId: 'a' });
  assert.equal(done.length, 0, '超时后迟到的回复不再处理');
  await f.start(false);
  assert.deepEqual(sent.at(-1), { type: 'prepareProject' });
  f.reply({ ok: true, status: 'pending', actionId: 'a' });
  assert.deepEqual(done.pop(), { kind: 'open' });
  assert.equal(timers.size, 0);
  f.reply({ ok: false, status: 'error' });
  assert.equal(done.length, 0, '没有在等的时候回复被忽略');
  await f.start(false); await f.start(false);                              // 重复开始只留一个计时
  assert.equal(timers.size, 1);
});
