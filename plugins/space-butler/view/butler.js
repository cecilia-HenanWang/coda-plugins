// 空间管家的浮窗：平时只有角色与一个极小的待签红点。轻点在 Mac 上开头顶的输入框、在 iPhone 上直达原生草稿页；长按或右键是菜单；
// 拖到左右边缘半藏。几何与规矩在 view/rules.js，这里只画、量与把用户的操作交给它，并与 main.mjs 说话（hello、state、prepareProject、prepared、selectProject）。
// 点击只落在角色与头顶那块上（`layout({ surfaces })`），别处穿过去。
import { frameLoop } from 'coda-view://lib/v1/loop.js';
import { listenGestures } from 'coda-view://lib/v1/gestures.js';
import { Bridge } from 'coda-view://lib/v1/bridge.js';
import { listNodes } from './list.js';
import { CHARACTERS, spriteFrame, spriteState, createButler, settle, fit, carry, tuck, untuck, panelWidth, prepareFlow, pickVisible, rereadsScreens,
  tapAction, draftTarget, isSubmit, canRestore, isRestore, badgeOf, geometryQueue, present } from './rules.js';

const coda = window.coda, phone = coda.platform === 'ios';
const $ = id => document.getElementById(id);
const WAVE = 90, MAX_TEXT = 132;                  // 轻点后挥手的帧数；输入框自己滚动前的最大高度
const bridge = new Bridge();

// 帧图（view/sprites/<角色>/…）加载失败时，用干净的占位图形顶上。
const loaded = new Set(), tried = new Set();
const placeholder = character => {
  const hue = 200 + CHARACTERS.indexOf(character) * 50;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><ellipse cx="64" cy="118" rx="30" ry="6" fill="#000" opacity=".12"/><rect x="26" y="30" width="76" height="86" rx="34" fill="hsl(${hue} 70% 72%)"/><circle cx="50" cy="70" r="5" fill="#1d1d1f"/><circle cx="78" cy="70" r="5" fill="#1d1d1f"/><path d="M54 88q10 8 20 0" stroke="#1d1d1f" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`)}`;
};
const srcOf = (character, path) => {
  if (!tried.has(path)) { tried.add(path); const img = new Image(); img.onload = () => loaded.add(path); img.src = path; }
  return loaded.has(path) ? path : placeholder(character);
};

let world = { agent: null, character: 'pina', project: null, pendingCount: null, threads: [], working: false };
let screens = [], butler = null, tick = 0, waveUntil = 0;
const ui = { panel: null, text: '', busy: false, error: null, force: false, reused: false, settingsOpen: false };
let natural = 0, measure = true, listKey = '', lastSubmitted = '';

const desk = () => pickVisible(screens, butler);
async function readScreens() {
  try { screens = await coda.screens(); } catch { return; }
  if (butler) fit(butler, desk());                  // 可见区变了（横竖屏、换屏、唤醒）：脚底与半藏的位置夹回当前屏的可见区
}

// MARK: 头顶那块

// 头顶那块的内容变了才重建；变了就要重新量高度。
function renderPanel() {
  const { panel } = ui, list = panel && panel !== 'input';
  $('panel').hidden = !panel; $('caret').hidden = !panel;
  $('panel').classList.toggle('list', Boolean(list));
  $('text').hidden = $('send').hidden = $('restore').hidden = panel !== 'input';
  $('list').hidden = !list;
  if (list) {
    const nodes = listNodes(document, panel, world, ui), key = nodes.map(node => node.outerHTML).join('');
    if (key !== listKey) { listKey = key; $('list').replaceChildren(...nodes); }
  } else listKey = '';
  if (panel === 'input') fitText();
  measure = true;
}

function fitText() {
  const ta = $('text');
  ta.style.maxHeight = ''; ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, MAX_TEXT)}px`;
  $('send').disabled = !ta.value.trim();
  $('restore').hidden = !canRestore(ta.value, lastSubmitted);
}

// 把上次提交的原文填回输入框，光标放到末尾。
function restore() {
  const ta = $('text');
  ta.value = lastSubmitted;
  fitText(); measure = true;
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}

const open = panel => { ui.panel = panel; ui.error = null; ui.busy = false; ui.force = false; ui.reused = false; ui.settingsOpen = false; renderPanel(); if (panel === 'input') $('text').focus(); };
const close = () => { if (ui.panel) { ui.panel = null; renderPanel(); } };

// MARK: 画与提交

const queue = geometryQueue({ place: rect => coda.place(rect), layout: layout => coda.layout(layout), view: () => ({ width: innerWidth, height: innerHeight }) });

function draw() {
  const d = desk(), panel = ui.panel && !butler.tucked ? ui.panel : null;
  if (!panel && ui.panel) close();
  if (panel && measure) {
    $('panel').style.width = `${panelWidth(d)}px`; $('panel').style.height = 'auto';
    if (ui.panel === 'input') fitText();
    natural = $('panel').offsetHeight; measure = false;
  }
  const { at } = present(queue, butler, d, panel ? natural : 0);
  const character = world.character, state = spriteState({ waving: tick < waveUntil, waiting: world.threads.some(t => t.needsAction), working: world.working });
  const src = srcOf(character, spriteFrame(character, state, tick));
  if ($('sprite').getAttribute('src') !== src) $('sprite').setAttribute('src', src);
  const me = $('butler');
  me.style.left = `${at.sprite.x}px`; me.style.top = `${at.sprite.y}px`; me.dataset.tucked = at.tucked ?? '';
  const badge = badgeOf(world.pendingCount);
  $('badge').hidden = !badge.show; $('badge').textContent = badge.text; $('badge').classList.toggle('unknown', badge.unknown);
  const style = $('panel').style;                                          // 头顶那块与尖角只按呈现的那份画（at），与命中区域同源
  style.visibility = $('caret').style.visibility = at.bubble ? '' : 'hidden';     // 视口还放不下就先藏起来，生效后再出现
  if (at.bubble) {
    style.left = `${at.bubble.x}px`; style.top = `${at.bubble.y}px`; style.width = `${at.bubble.width}px`; style.height = `${at.bubble.height}px`;
    if (ui.panel === 'input') $('text').style.maxHeight = `${Math.max(30, at.bubble.height - 16)}px`;
    $('caret').style.left = `${at.caret.x - 5}px`; $('caret').style.top = `${at.caret.y - 5}px`;
  }
}

// MARK: 用户的手

// 指针在屏幕上的位置：WebKit 自己的屏幕坐标，或者窗口的位置加页面里的点。
const screenPoint = p => {
  const at = queue.actual ?? { x: 0, y: 0 }, own = { x: at.x + p.x, y: at.y + p.y };
  return Math.abs(p.screenX - own.x) + Math.abs(p.screenY - own.y) < 80 ? { x: p.screenX, y: p.screenY } : own;
};
const wave = () => { waveUntil = tick + WAVE; };
const warn = error => console.warn(error?.message ?? error);

let fromPanel = false, hold = null;
document.addEventListener('pointerdown', event => { fromPanel = Boolean(event.target.closest?.('#panel')); }, true);

async function submit() {
  const sentText = $('text').value, project = world.project;
  if (project?.status !== 'ready' || !sentText.trim()) return;
  try {
    await coda.open(draftTarget({ phone, project: project.id, text: sentText, agent: world.agent }));
    lastSubmitted = sentText;                                                  // 目标目录已有原生草稿时不会预填，留一份能填回
    if ($('text').value === sentText) { $('text').value = ''; close(); }      // 等的时候用户又输入了，就不擦掉
  } catch (error) { warn(error); }
}

function tap() {
  if (fromPanel) return;
  const action = tapAction({ phone, tucked: butler.tucked, panel: ui.panel, project: world.project });
  if (action !== 'none') wave();
  if (action === 'untuck') untuck(butler, desk());
  else if (action === 'close') close();
  else if (action === 'draft') coda.open(draftTarget({ phone, project: world.project.id, agent: world.agent })).catch(warn);
  else if (action !== 'none') open(action);
}
const menu = () => {
  if (fromPanel) return;
  if (butler.tucked) untuck(butler, desk());
  if (ui.panel === 'menu') close(); else open('menu');
};

listenGestures({
  tap, two: menu, long: menu,
  drag: {
    start(p) {
      if (fromPanel) return;
      const s = screenPoint(p);
      close();
      if (butler.tucked) { butler.x = s.x; butler.tucked = null; hold = { dx: 0, dy: s.y - butler.foot }; } else hold = { dx: s.x - butler.x, dy: s.y - butler.foot };
    },
    move(p) { if (hold) carry(butler, hold, screenPoint(p), desk()); },
    end() { if (hold) { hold = null; settle(butler, desk()); } },
  },
}, { longMs: 450 });

$('text').addEventListener('input', () => { fitText(); measure = true; });
$('text').addEventListener('keydown', event => {
  if (event.key === 'Escape') { close(); return; }
  if (isRestore(event, $('text').value, lastSubmitted)) { event.preventDefault(); restore(); return; }
  if (isSubmit(event, $('text').value)) { event.preventDefault(); submit(); }
});
$('send').addEventListener('click', submit);
$('restore').addEventListener('click', restore);
document.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });

// 准备管家目录：发出去被拒或一直等不到 prepared 都解除忙碌、显示错误、允许重试。
const preparing = prepareFlow({
  send: async message => { if (await coda.postMessage(message) === false) throw new Error('页面与插件的连接已断开'); },
  setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id),
  done(outcome) {
    if (ui.panel !== 'prepare') return;
    if (outcome.kind === 'error') { ui.busy = false; ui.error = outcome.text; ui.force = outcome.force; ui.reused = false; renderPanel(); return; }
    if (outcome.kind === 'open' || outcome.kind === 'reused') coda.open({ plugin: 'control', view: 'page' }).catch(warn);
    // 复用的是旧提议：面板留着「重新发起」，那条被拒了也不会卡住。
    if (outcome.kind === 'reused') { ui.busy = false; ui.error = null; ui.force = outcome.force; ui.reused = true; renderPanel(); return; }
    ui.force = false; close();
  },
});
function prepare() {
  ui.busy = true; ui.error = null; renderPanel();
  preparing.start(ui.force);
}

$('list').addEventListener('click', event => {
  const target = event.target.closest('button');
  if (!target) return;
  const { act, id } = target.dataset;
  if (act === 'prepare') prepare();
  else if (act === 'select') { bridge.send({ type: 'selectProject', id }); close(); }
  else if (act === 'thread') { coda.open(`coda://threads/${id}`).catch(warn); close(); }
  else if (act === 'control') { coda.open({ plugin: 'control', view: 'page' }).catch(warn); close(); }
  else if (act === 'tuck') { close(); tuck(butler, desk()); }
  else if (act === 'settings') { ui.settingsOpen = !ui.settingsOpen; renderPanel(); }
});

// MARK: start

bridge.on('state', message => {
  world = { agent: message.agent ?? null, character: message.character ?? 'pina', project: message.project ?? null, pendingCount: message.pendingCount ?? null,
    threads: message.threads ?? [], working: Boolean(message.working) };
  if (ui.panel === 'prepare' && world.project?.status === 'ready') close();
  else if (ui.panel === 'candidates' && world.project?.status !== 'ambiguous') close();
  else renderPanel();
});
bridge.on('prepared', message => preparing.reply(message));
bridge.on('close', () => coda.close());
await readScreens();
// 宿主还没有屏幕变化的事件：这里先靠 3 秒轮询加 focus、pageshow、visibilitychange 兜底，有了事件再接进来。
setInterval(readScreens, 3000);
for (const name of ['focus', 'pageshow', 'visibilitychange']) {
  addEventListener(name, () => { if (rereadsScreens(name, document.visibilityState)) readScreens(); });
}
butler = createButler(desk(), { phone });
bridge.send({ type: 'hello' });
frameLoop(() => { tick += 1; draw(); });
