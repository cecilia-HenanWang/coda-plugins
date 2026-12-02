// 空间管家浮窗的纯规则：脚底锚点的几何、拖到边缘的半藏、命中区域、轻点与草稿参数、待签数的显示、角色帧路径、串行的几何提交。
// 零 DOM、零真实时钟：view/butler.js 画它、把用户的操作交给它。屏幕坐标 y 向下；`visible` 是当前屏幕的可见区 `{ x, y, width, height }`。

export const SIZE = 128, PAD = 8, REVEAL = 32, TUCK_AT = 40, SAFE = 48;
export const BUBBLE_W = 280, CARET = 8, MIN_BUBBLE = 72, MAX_SURFACES = 8;
export const CHAR_H = SIZE + PAD;                   // 角色所占窗口高度：角色框加脚下的 PAD
export const SETTINGS_HINT = '前往 Coda → 设置 → 插件 → 空间管家';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// MARK: 角色帧

export const CHARACTERS = ['pina', 'miyu', 'codi', 'lumi'];
export const STATES = ['idle', 'working', 'waiting', 'wave'];
export const FRAMES = { idle: 1, working: 2, waiting: 2, wave: 2 };
export const PERIOD = 12;

/** 帧图的路径：view/sprites/<角色>/<状态>-<序号>.webp；`tick` 是第几帧（每 PERIOD 帧换一张）。 */
export function spriteFrame(character, state, tick = 0) {
  const who = CHARACTERS.includes(character) ? character : 'pina', what = STATES.includes(state) ? state : 'idle';
  return `sprites/${who}/${what}-${Math.floor(tick / PERIOD) % FRAMES[what] + 1}.webp`;
}

/** 此刻的动作：挥手（刚轻点过）最先，等你比在跑优先。 */
export const spriteState = ({ waving = false, waiting = false, working = false }) => waving ? 'wave' : waiting ? 'waiting' : working ? 'working' : 'idle';

// MARK: 位置与半藏

const bounds = visible => ({ left: visible.x + SIZE / 2, right: visible.x + visible.width - SIZE / 2, top: visible.y + SIZE, bottom: visible.y + visible.height - PAD });

/** 角色的位置：`x` 是脚底中心，`foot` 是脚底的 y，`tucked` 是半藏的那一边（null 为站着）。iPhone 一开始半藏在右边。 */
export function createButler(visible, { phone = false } = {}) {
  const at = bounds(visible);
  return phone ? { x: at.right, foot: Math.round(visible.y + visible.height * 0.7), tucked: 'right' }
    : { x: at.right - 24, foot: at.bottom, tucked: null };
}

/** 可见区变了（横竖屏、换屏）：脚底的位置夹回新的范围，半藏与否不变。 */
export function fit(butler, visible) {
  const at = bounds(visible);
  butler.x = clamp(butler.x, at.left, at.right);
  butler.foot = clamp(butler.foot, at.top, at.bottom);
  return butler;
}

/** 松手：夹进可见区；箱子离左右边不到 TUCK_AT 就半藏到那一边。 */
export function settle(butler, visible) {
  const at = bounds(visible);
  butler.x = clamp(butler.x, at.left, at.right);
  butler.foot = clamp(butler.foot, at.top, at.bottom);
  const gapLeft = butler.x - SIZE / 2 - visible.x, gapRight = visible.x + visible.width - butler.x - SIZE / 2;
  butler.tucked = gapLeft < TUCK_AT ? 'left' : gapRight < TUCK_AT ? 'right' : null;
  return butler;
}

/** 拖着走：脚底跟着指针，始终在可见区里。 */
export function carry(butler, hold, point, visible) {
  const at = bounds(visible);
  butler.x = clamp(point.x - hold.dx, at.left, at.right);
  butler.foot = clamp(point.y - hold.dy, at.top, at.bottom);
  return butler;
}

/** 收起到边缘（菜单项）：贴当前所在半区的那一边。 */
export function tuck(butler, visible) {
  butler.tucked = butler.x > visible.x + visible.width / 2 ? 'right' : 'left';
  butler.foot = clamp(butler.foot, visible.y + SIZE, visible.y + visible.height - PAD);
  return butler;
}

/** 轻点露出的部分：探出来，回到离边 SAFE 的安全位置。 */
export function untuck(butler, visible) {
  if (!butler.tucked) return butler;
  butler.x = butler.tucked === 'left' ? visible.x + SAFE + SIZE / 2 : visible.x + visible.width - SAFE - SIZE / 2;
  butler.tucked = null;
  return butler;
}

// MARK: 窗口几何

/** 头顶那块的宽度：不超过 BUBBLE_W，也不超过可见区（两边各留 PAD），窗口、排版与命中区域都用它。 */
export const panelWidth = visible => Math.max(SIZE, Math.min(BUBBLE_W, visible.width - 2 * PAD));

/**
 * 窗口与里面各物的位置。窗底恒为 `foot + PAD`（脚底在屏幕上不动）；`panelHeight` 是头顶那块（输入框、菜单……）想要的高度，
 * 不要时为 0。返回 `rect`（屏幕上的窗口）、`foot`（脚底在窗口里的位置）、`sprite`（角色框在窗口里的左边）、
 * `bubble`（头顶那块在窗口里的位置，没有则 null）、`caret`（尖角在窗口里的 x）、`flipped`（空间太小翻到了脚下）、
 * `limited`（高度被屏幕顶边限住，里面该自己滚动）。
 */
export function windowFor(butler, visible, panelHeight = 0) {
  const { x, foot } = butler;
  if (butler.tucked) {
    const left = butler.tucked === 'left', spriteX = left ? REVEAL - SIZE : 0;
    return { rect: { x: left ? visible.x : visible.x + visible.width - REVEAL, y: foot - SIZE, width: REVEAL, height: SIZE },
      foot: { x: spriteX + SIZE / 2, y: SIZE }, sprite: spriteX, bubble: null, caret: null, flipped: false, limited: false };
  }
  const width = panelHeight > 0 ? panelWidth(visible) : SIZE + 2 * PAD, left = clamp(x - width / 2, visible.x, Math.max(visible.x, visible.x + visible.width - width));
  const base = { sprite: x - left - SIZE / 2, bubble: null, caret: null, flipped: false, limited: false };
  const bottom = foot + PAD;
  if (panelHeight <= 0) return { ...base, rect: { x: left, y: bottom - CHAR_H, width, height: CHAR_H }, foot: { x: x - left, y: foot - (bottom - CHAR_H) } };
  const caret = clamp(x - left, 16, width - 16);
  let height = CHAR_H + CARET + panelHeight, top = bottom - height, flipped = false, limited = false;
  if (top < visible.y) {
    const room = bottom - visible.y - CHAR_H - CARET;
    if (room >= MIN_BUBBLE) { height = bottom - visible.y; top = visible.y; limited = true; } else flipped = true;
  }
  if (flipped) {
    top = bottom - CHAR_H;
    const room = Math.max(0, visible.y + visible.height - top - CHAR_H - CARET);
    limited = panelHeight > room;
    height = CHAR_H + CARET + Math.min(panelHeight, room);
  }
  const bubbleHeight = height - CHAR_H - CARET;
  return { ...base, rect: { x: left, y: top, width, height }, foot: { x: x - left, y: foot - top }, caret, flipped, limited,
    bubble: { x: 0, y: flipped ? CHAR_H + CARET : 0, width, height: bubbleHeight } };
}

// MARK: 命中区域

/** 窗口 `[0, 0, width, height]` 与各个矩形求交，去掉空的，最多 MAX_SURFACES 个。 */
export function surfaces(size, rects) {
  const out = [];
  for (const { id, x, y, width, height } of rects) {
    const left = Math.max(0, x), top = Math.max(0, y), right = Math.min(size.width, x + width), bottom = Math.min(size.height, y + height);
    if (right > left && bottom > top) out.push({ id, x: left, y: top, width: right - left, height: bottom - top });
  }
  return out.slice(0, MAX_SURFACES);
}

/** 此刻可点的地方：半藏时是露出的那一条，站着时是角色的轮廓，加上头顶那块（有的话）。 */
export function hitSurfaces(geometry) {
  const { rect, bubble, foot, tucked } = geometry, size = { width: rect.width, height: rect.height };
  const body = tucked ? { id: 'butler', x: 0, y: 0, width: rect.width, height: rect.height }
    : { id: 'butler', x: foot.x - SIZE * 0.3, y: foot.y - SIZE * 0.92, width: SIZE * 0.6, height: SIZE * 0.87 };
  return surfaces(size, [body, ...(bubble ? [{ id: 'panel', ...bubble }] : [])]);
}

// MARK: 轻点、草稿与目录引导

/**
 * 轻点角色该做什么：'untuck'（半藏的探出）、'close'（头顶的东西收起）、'input'（Mac 开输入框）、'draft'（iPhone 直达草稿页）、
 * 'prepare'（目录缺失，弹准备按钮）、'candidates'（多个候选，弹名称列表）、'none'（状态还没来）。
 */
export function tapAction({ phone, tucked, panel, project }) {
  if (tucked) return 'untuck';
  if (panel) return 'close';
  switch (project?.status) {
    case 'ready': return phone ? 'draft' : 'input';
    case 'missing': return 'prepare';
    case 'ambiguous': return 'candidates';
    default: return 'none';
  }
}

/** `coda.open` 的参数：Mac 带着输入的话，iPhone 只带目录与 Agent（落在原生新会话草稿页）；没配 Agent 就不带 `agent`。 */
export function draftTarget({ phone, project, text, agent }) {
  return { draft: { project, ...(phone ? {} : { text }), ...(agent ? { agent } : {}) } };
}

/** 回车提交：不是 Shift+Enter、不在中文输入法选词中（isComposing 或 keyCode 229），且有内容。 */
export const isSubmit = (event, text) => event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && text.trim() !== '';

/** 上次提交的原文能不能填回：输入框空着且有上次提交的原文（`coda.open` 遇到已有的原生草稿会不预填，原文只剩浮窗里这一份）。 */
export const canRestore = (text, last) => text.trim() === '' && Boolean(last);

/** 空输入框里按 ↑（不在输入法选词中）填回上次提交的原文。 */
export const isRestore = (event, text, last) => event.key === 'ArrowUp' && !event.isComposing && event.keyCode !== 229 && canRestore(text, last);

/**
 * 管家目录准备的结果：`open` 去控制面签，`reused` 去控制面签并留着「重新发起」（复用的那条可能已被拒，重发要带 force），
 * `done` 目录已就绪无事可做，`error` 展示 `text`（`force` 为重试时要带 force）。
 */
export function preparedOutcome(message) {
  if (message?.ok === true) {
    if (message.status === 'pending') return { kind: 'open' };
    if (message.status === 'reused') return { kind: 'reused', force: message.canForce === true };
    if (message.status === 'exists') return { kind: 'done' };
  }
  return { kind: 'error', text: message?.error?.message || '准备没有成功，请重试', force: message?.canForce === true };
}

export const PREPARE_WAIT = 20000;

/**
 * 准备管家目录的一次请求：`send(message)` 发出（被拒就抛），`setTimer`/`clearTimer` 是时钟，`done(outcome)` 收结果（同 preparedOutcome）。
 * 发送失败或等不到回复（wait 毫秒）都以 error 收场，force 为 false：没发出去或不知道有没有排上，不强制重提。
 */
export function prepareFlow({ send, setTimer, clearTimer, done, wait = PREPARE_WAIT }) {
  let timer = null;
  const finish = outcome => { clearTimer(timer); timer = null; done(outcome); };
  return {
    async start(force) {
      if (timer !== null) clearTimer(timer);
      const mine = timer = setTimer(() => { if (timer === mine) finish({ kind: 'error', text: '等了很久没有回音，请重试', force: false }); }, wait);
      try { await send({ type: 'prepareProject', ...(force ? { force: true } : {}) }); } catch (error) {
        if (timer === mine) finish({ kind: 'error', text: `没发出去：${error?.message ?? error}`, force: false });
      }
    },
    reply(message) { if (timer !== null) finish(preparedOutcome(message)); },
  };
}

// MARK: 待签数与菜单

/** 角色旁的小红点：0 不显示；正数显示数字；未知（null）是小问号，绝不当成 0。 */
export function badgeOf(count) {
  if (count === null || count === undefined) return { show: true, text: '?', unknown: true };
  return count > 0 ? { show: true, text: count > 99 ? '99+' : String(count), unknown: false } : { show: false, text: '', unknown: false };
}

/** 菜单里要显示的：最近的管家会话（至多 5 条）、控制面（带待签数）、收起到边缘、设置，与目录的提示行。 */
export function menuModel(state) {
  const badge = badgeOf(state?.pendingCount ?? null), project = state?.project;
  const hints = [];
  if (project?.status === 'ready' && project.missingAdmin) hints.push('管家目录缺少 coda-admin 标签');
  if (project?.staleProjectId) hints.push('设置里的管家目录已不存在');
  return { threads: (state?.threads ?? []).slice(0, 5), control: badge.show ? badge.text : '', hints, settingsHint: SETTINGS_HINT };
}

// MARK: 几何提交的串行

/**
 * 一次只有一个提交在飞；在飞的期间来的新几何只留最新一个，上一个完成后再提交，旧的不会盖过新的；与已提交的相同就不重复提交。
 * `commit(geometry)` 是异步的（依次 `coda.place`、`coda.layout`）；失败的不算已提交，下次同样的几何会再试。
 */
export function geometryQueue(commit) {
  let busy = false, next = null, done = null, idle = Promise.resolve();
  const drain = async () => {
    busy = true;
    while (next) {
      const geometry = next, key = JSON.stringify(geometry);
      next = null;
      if (key === done) continue;
      try { await commit(geometry); done = key; } catch { done = null; }
    }
    busy = false;
  };
  return geometry => { next = geometry; if (!busy) idle = drain(); return idle; };
}
