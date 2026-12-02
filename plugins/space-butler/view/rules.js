// 空间管家浮窗的纯规则：脚底锚点的几何、选屏、拖到边缘的半藏、命中区域、轻点与草稿参数、待签数的显示、角色帧路径与帧图的加载、串行的几何提交与页面摆位、启动期间的屏幕列表与手势。
// 零 DOM、零真实时钟：view/butler.js 画它、把用户的操作交给它。屏幕坐标 y 向下；`visible` 是当前屏幕的可见区 `{ x, y, width, height }`。

export const SIZE = 128, PAD = 8, REVEAL = 32, TUCK_AT = 40, SAFE = 48;
export const BUBBLE_W = 280, CARET = 8, MIN_BUBBLE = 72, MAX_SURFACES = 8;
export const CHAR_H = SIZE + PAD;                   // 角色所占窗口高度：角色框加脚下的 PAD
export const DOCK_W = PAD + SIZE + SAFE;            // 贴边窗口的宽度：半藏与就近展开共用，放得下探出后离边 SAFE 的整只角色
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

// MARK: 帧图的加载

/** 占位图形（128×128 的圆角身体）：帧图没加载好、加载失败或显示出错时顶上，它在 viewBox 里的位置也决定半藏露出哪一截。 */
export const PLACEHOLDER = { x: 26, y: 30, width: 76, height: 86, radius: 34 };
export const placeholder = character => {
  const { x, y, width, height, radius } = PLACEHOLDER, hue = 200 + CHARACTERS.indexOf(character) * 50;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><ellipse cx="64" cy="118" rx="30" ry="6" fill="#000" opacity=".12"/><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="hsl(${hue} 70% 72%)"/><circle cx="50" cy="70" r="5" fill="#1d1d1f"/><circle cx="78" cy="70" r="5" fill="#1d1d1f"/><path d="M54 88q10 8 20 0" stroke="#1d1d1f" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`)}`;
};
export const isPlaceholder = src => src.startsWith('data:');

export const RETRY_FIRST = 1000, RETRY_MAX = 30000;
/** 同一张帧图第 `failures` 次失败后要隔多久才重试：1 秒起、翻倍、至多 30 秒。 */
export const retryAfter = failures => Math.min(RETRY_MAX, RETRY_FIRST * 2 ** (failures - 1));

/**
 * 页面上那张 `<img>` 显示什么：只显示有效图。`load(path)` 预载一张帧图（返回 Promise，失败就拒绝），`show(src)` 把 `<img>` 的 src 换掉，`now()` 是毫秒时钟。
 * 每帧 `draw(character, path)`：路径已预载好就显示它；没好就继续显示上一张显示成功的帧，一张也没有就是占位；没在加载、也没到退避时间的才发起预载，
 * 角色还不知道（配置没到）时 `path` 是 null：只显示占位，什么都不预载；每次预载落定（成功或失败）调 `settled()`，还没有帧循环的启动期间靠它把刚就绪的图换上去，
 * 失败的隔 `retryAfter` 再试（重试成功后下一帧自然切回真实角色）。`<img>` 自己的 load 事件报 `shown(src)`（记住这张成功的帧），
 * error 事件报 `error(src)`（这条路径当作失败，退回上一张成功的帧或占位）。`src` 是此刻 `<img>` 显示的那张。
 */
export function spriteLoader({ load, show, now, settled = () => {} }) {
  const ready = new Set(), loading = new Set(), failures = new Map();
  let good = null, current = null, character = CHARACTERS[0];
  const set = src => { if (src !== current) { current = src; show(src); } };
  const fail = path => { loading.delete(path); ready.delete(path); failures.set(path, { count: (failures.get(path)?.count ?? 0) + 1, at: now() }); };
  return {
    get src() { return current; },
    draw(who, path) {
      character = who;
      const failed = failures.get(path);
      if (path && !ready.has(path) && !loading.has(path) && (!failed || now() >= failed.at + retryAfter(failed.count))) {
        loading.add(path);
        load(path).then(() => { loading.delete(path); failures.delete(path); ready.add(path); settled(); }, () => { fail(path); settled(); });
      }
      set(path && ready.has(path) ? path : good ?? placeholder(who));
    },
    shown(src) { if (src === current && !isPlaceholder(src)) good = src; },
    error(src) {
      if (src !== current || isPlaceholder(src)) return;
      fail(src);
      if (good === src) good = null;
      current = null;
      set(good ?? placeholder(character));
    },
  };
}

// MARK: 位置与半藏

const bounds = visible => ({ left: visible.x + SIZE / 2, right: visible.x + visible.width - SIZE / 2, top: visible.y + SIZE, bottom: visible.y + visible.height - PAD });

export const MIN_REVEAL_FILL = 0.3;               // 半藏露出的那一条里，不透明像素（alpha ≥ 128）至少占这么多
export const EDGE_STRIP = { left: SIZE - REVEAL, right: 0 };    // 不指定时：贴边的整块
/** 半藏时露出素材（CSS 128×128）里的哪一截：从第 `left`（贴左边缘时）或 `right`（贴右边缘时）列起的 REVEAL 列。数据由 scripts/space-butler-strips.mjs 按素材算出，assets.test.mjs 校验。 */
export const STRIPS = {
  pina: { left: 71, right: 22 },
  miyu: { left: 77, right: 20 },
  codi: { left: 69, right: 27 },
  lumi: { left: 76, right: 20 },
};
const PLACEHOLDER_STRIP = { left: PLACEHOLDER.x + PLACEHOLDER.width - REVEAL, right: PLACEHOLDER.x };
/** 此刻显示的那张图（帧图路径或占位）对应的半藏露出位置：按图里的角色，不按想要的角色（新帧没就绪时显示的可能是上一个角色的帧）。 */
export const stripOf = src => STRIPS[/^sprites\/(\w+)\//.exec(src)?.[1]] ?? PLACEHOLDER_STRIP;

/**
 * 角色的位置：`x` 是脚底中心，`foot` 是脚底的 y，`tucked` 是半藏的那一边（null 为站着）。iPhone 一开始半藏在右边。
 * `near`（窗口此刻的锚点，见 anchorOf）有就站在 `visible` 里离它最近的地方，没有就站在右下。
 */
export function createButler(visible, { phone = false, near = null } = {}) {
  const at = bounds(visible);
  if (phone) return { x: at.right, foot: Math.round(visible.y + visible.height * 0.7), tucked: 'right' };
  return near ? { x: clamp(near.x, at.left, at.right), foot: clamp(near.foot, at.top, at.bottom), tucked: null } : { x: at.right - 24, foot: at.bottom, tucked: null };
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

// MARK: 选屏

export const FALLBACK_VISIBLE = { x: 0, y: 0, width: 1440, height: 900 };
const inside = (v, x, y) => x >= v.x && x < v.x + v.width && y >= v.y && y < v.y + v.height;
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const distance = (v, x, y) => Math.hypot(Math.max(v.x - x, 0, x - v.x - v.width), Math.max(v.y - y, 0, y - v.y - v.height));

/**
 * 角色所在的屏（二维）：角色框中心落在哪块屏的可见区就选哪块；不在任何屏上则选重叠面积最大的；一块也不重叠就选离得最近的。
 * 还没有角色（刚启动）时选主屏；没有屏幕列表用 FALLBACK_VISIBLE（只用于没有屏幕列表时的排版宽度，角色要等拿到非空屏幕列表才创建（见 startup），不按它提交窗口）。返回那块屏的可见区。
 */
export function pickVisible(screens, butler) {
  if (!screens.length) return FALLBACK_VISIBLE;
  if (!butler) return (screens.find(s => s.main) ?? screens[0]).visible;
  const all = screens.map(s => s.visible), cx = butler.x, cy = butler.foot - SIZE / 2, box = { x: butler.x - SIZE / 2, y: butler.foot - SIZE, width: SIZE, height: SIZE };
  const best = (list, score) => list.reduce((a, b) => (score(b) > score(a) ? b : a));
  return all.find(v => inside(v, cx, cy)) ?? (all.some(v => overlap(v, box) > 0) ? best(all, v => overlap(v, box)) : best(all, v => -distance(v, cx, cy)));
}

/** 宿主窗口的矩形对应的角色锚点：水平中心，脚底在窗底往上 PAD（窗底恒为脚底加 PAD）。 */
export const anchorOf = rect => ({ x: rect.x + rect.width / 2, foot: rect.y + rect.height - PAD });

/** 首次放置的屏：宿主窗口（`rect`）此刻在哪块屏就选哪块（同 pickVisible 的二维规矩）；读不到窗口（null）就是主屏。 */
export const firstScreen = (rect, screens) => pickVisible(screens, rect && anchorOf(rect));

/** 拖动中与松手时角色所在的屏：先用指针减去抓取偏移 `grab`（`{ dx, dy }`）算出候选的脚底位置，再按它选屏，指针移到另一块屏上角色就跟着去。 */
export const dragTarget = (pointer, grab, screens) => pickVisible(screens, { x: pointer.x - grab.dx, foot: pointer.y - grab.dy });

/** 页面里的点 `p` 在屏幕上的位置：只用宿主确认过的实际窗口原点（`origin`）加页面内坐标，不读 WebKit 的屏幕坐标（它与宿主的 Y 基准不同）。 */
export const pointerOf = (origin, p) => ({ x: origin.x + p.x, y: origin.y + p.y });

/** 宿主回传的窗口矩形是否完整可用。 */
export const isRect = rect => Boolean(rect) && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(rect[k]));

/** 哪些时刻要立刻重读屏幕列表（轮询之外）：窗口重新获得焦点、页面从后台或睡眠里恢复（pageshow、visibilitychange 回到可见）。 */
export const rereadsScreens = (event, visibilityState = 'visible') => event === 'focus' || event === 'pageshow' || (event === 'visibilitychange' && visibilityState === 'visible');

// MARK: 窗口几何

/** 头顶那块的宽度：不超过 BUBBLE_W，也不超过可见区（两边各留 PAD），窗口、排版与命中区域都用它。 */
export const panelWidth = visible => Math.max(SIZE, Math.min(BUBBLE_W, visible.width - 2 * PAD));

/**
 * 窗口与里面各物的位置。窗底恒为 `foot + PAD`（脚底在屏幕上不动）；`panelHeight` 是头顶那块（输入框、菜单……）想要的高度，
 * 不要时为 0。返回 `rect`（屏幕上的窗口）、`foot`（脚底在窗口里的位置）、`sprite`（角色框在窗口里的左边）、
 * `bubble`（头顶那块在窗口里的位置，没有则 null）、`caret`（尖角在窗口里的 x）、`flipped`（空间太小翻到了脚下）、
 * `limited`（高度被屏幕顶边限住，里面该自己滚动）、`clip`（半藏时露出的那一条在窗口里的位置，否则 null）。
 * 半藏和轻点探出后的就近站位（untuck 的位置、没有头顶那块）共用同一个贴边窗口：一边贴住屏幕边、宽 DOCK_W，`sprite` 都是探出后的站位，
 * 两者只差 `clip`，收起与展开在页面里当帧完成、不发 place。半藏时角色框按露出哪一截（STRIPS）偏移由 landing 算。
 */
export function windowFor(butler, visible, panelHeight = 0) {
  const { x, foot, tucked } = butler;
  const dock = tucked ?? (panelHeight > 0 ? null : x === visible.x + SAFE + SIZE / 2 ? 'left' : x === visible.x + visible.width - SAFE - SIZE / 2 ? 'right' : null);
  if (dock) {
    const left = dock === 'left', sprite = left ? SAFE : PAD;
    return { rect: { x: left ? visible.x : visible.x + visible.width - DOCK_W, y: foot - SIZE, width: DOCK_W, height: CHAR_H },
      foot: { x: sprite + SIZE / 2, y: SIZE }, sprite, clip: tucked ? { x: left ? 0 : DOCK_W - REVEAL, y: 0, width: REVEAL, height: SIZE } : null,
      bubble: null, caret: null, flipped: false, limited: false };
  }
  const width = panelHeight > 0 ? panelWidth(visible) : SIZE + 2 * PAD, left = clamp(x - width / 2, visible.x, Math.max(visible.x, visible.x + visible.width - width));
  const base = { sprite: x - left - SIZE / 2, clip: null, bubble: null, caret: null, flipped: false, limited: false };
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

/** 此刻可点的地方：半藏时是露出的那一条（`clip`），站着时是角色的轮廓，加上头顶那块（有的话）；贴边窗口里其余透明的地方都穿过去。 */
export function hitSurfaces(geometry) {
  const { rect, bubble, foot, tucked, clip } = geometry, size = { width: rect.width, height: rect.height };
  const body = tucked ? { id: 'butler', ...clip }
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

/**
 * 输入框什么时候聚焦：打开输入气泡（`open(panel)`）时视口往往还放不下，气泡藏着（visibility:hidden），那时聚焦落不上；
 * 要等它第一次实际画出来的那一帧（`frame(panel, bubble)`：这一帧画的头顶那块与呈现里的气泡）才聚焦，只聚焦一次。在那之前关掉或换成别的就作罢。
 * `frame` 返回这一帧要不要聚焦。
 */
export function inputFocus() {
  let pending = false;
  return {
    open(panel) { pending = panel === 'input'; },
    frame(panel, bubble) {
      if (panel !== 'input') pending = false;
      if (!pending || !bubble) return false;
      pending = false;
      return true;
    },
  };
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

// MARK: 几何提交与页面摆位

// 框在 room 里的位置：放得下就整个落在里面，放不下就至少让框盖住整个视口。
const lie = (at, length, room) => room >= length ? clamp(at, 0, room - length) : clamp(at, room - length, 0);

/**
 * 几何 `g`（windowFor 的结果，带 `tucked`：目标是不是半藏）此刻在页面里（相对窗口左上角）该怎么呈现，必须在 `windows` 里的每个窗口里都对。
 * `windows` 是窗口此刻可能的样子 `{ x, width, height }`：当前实际的（`x` 是宿主确认过的原点，不知道就没有；尺寸取实际视口）、可能已经生效的在飞提交、最终要的窗口。
 * 页面里的东西跟着窗口原点走：半藏的那一条只在每个可能的窗口原点都与目标相同、也都放得下它时才画，这样它在屏幕上始终贴着目标那一侧的屏幕边；
 * 否则（窗口要挪、视口还没跟上）放得下整只就画整只（`lie(g.sprite)`），放不下就先藏起来（`shown` 为 null），绝不把那一条带到屏幕中部。
 * 头顶那块（连尖角）放不下就先藏起来。返回 `{ sprite: {x, y}, shown, tucked, size, bubble, caret }`：`shown` 是露出的部分（半藏时是那一条，展开时是整个角色框，藏着为 null），
 * `tucked` 是呈现的半藏边，`size` 是呈现所用的视口尺寸（命中区域也按它算），`bubble` 是 g.bubble 或 null（藏着），`caret` 是尖角在页面里的位置（随头顶那块，已含翻转）。
 * 页面画角色的裁切、头顶那块和尖角只看这份，不看目标几何：恢复旧摆位时画出来的与命中区域是同一份。
 * 半藏呈现的位置按此刻的 `strip`（显示的那张图露出哪一截）算，不按提交时的：恢复旧摆位时图可能已经换了角色。
 */
export function landing(g, windows, strip = EDGE_STRIP) {
  const width = Math.min(...windows.map(s => s.width)), height = Math.min(...windows.map(s => s.height)), b = g.bubble, y = lie(g.foot.y - SIZE, SIZE, height);
  const size = { width, height }, still = windows.every(w => w.x === g.rect.x) && height >= SIZE;
  if (g.tucked && still && width >= g.clip.x + REVEAL) {
    return { sprite: { x: g.clip.x - strip[g.tucked], y }, shown: { ...g.clip, y }, tucked: g.tucked, size, bubble: null, caret: null };
  }
  if (width < SIZE || height < SIZE) return { sprite: { x: 0, y }, shown: null, tucked: null, size, bubble: null, caret: null };
  const sprite = { x: lie(g.sprite, SIZE, width), y }, bubble = b && b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height ? b : null;
  return { sprite, shown: { ...sprite, width: SIZE, height: SIZE }, tucked: null, size, bubble, caret: bubble && { x: g.caret, y: g.flipped ? b.y : b.y + b.height } };
}

/** 呈现 `at`（landing 的结果）对应的命中区域：与页面里摆的小人（半藏时只是露出的那一条）和头顶那块同一份，且不出视口；藏着时一处都不接。 */
export const hitOf = at => at.shown ? hitSurfaces({ rect: at.size, foot: { x: at.sprite.x + SIZE / 2, y: at.sprite.y + SIZE }, bubble: at.bubble, tucked: at.tucked, clip: at.shown }) : [];

/**
 * 几何提交：一次只有一个 place 在飞；在飞的期间来的新几何只留最新一个，旧的不会盖过新的。
 * `place` 要回传宿主实际放好的矩形（可能被夹过，尺寸也可能不同）；回传为空或失败就是这一步没成功，宿主保留着旧窗口：
 * 目标仍待提交；失败后的下一次 `show`（下一帧）把页面恢复成与旧窗口、旧命中区域配套的那份（上一次确认的几何；重载后还没确认过就按当前视口放得下的样子）而不重试，再下一次 `show` 才重试
 * （重试在飞时页面照缩窗的规矩先摆到新旧视口都容得下的位置，不能一直停在那里）。
 * 命中区域（`layout({ surfaces })`）只按页面已经应用（写进 DOM）的那份呈现提交（hitOf），在应用的当下就提交、不排在 place 后面，所以宿主手上的命中区域始终是画面那一份；
 * 那份呈现在新旧视口里都放得下，place 生效前后都对。place 回包后先沿用已画的那份，下一帧画了新的再提交；提交失败的下次应用时再试。
 * `view()` 是页面此刻的视口尺寸（innerWidth、innerHeight）。
 * 每帧两步：`show(g, strip)` 登记最新几何（与半藏露出哪一截，默认贴边的整块）并返回页面此刻该怎么摆（landing），不提交任何东西；
 * 页面把它写进 DOM 之后调 `applied(at)`，队列才按它提交：先命中区域，再 place。缩窗时安全摆位本来就在新旧视口里，先摆好、提交它的命中区域，最后才发 place；
 * 扩窗时页面里的东西留在当前实际视口内，同样先命中区域后 place，视口生效后（回传的矩形与视口尺寸都到位）才挪到最终位置。
 */
export function geometryQueue({ place, layout, view }) {
  let look = EDGE_STRIP, actual = null, maybe = null, latest = null, confirmed = null, placed = null, laid = null;
  let wanted = false, busy = false, failed = false, restoring = false, idle = Promise.resolve();
  const now = () => {                                                         // 此刻的窗口：宿主确认过的原点（还没确认过就不知道）与实际视口
    const seen = view();
    return actual ? { x: actual.x, width: Math.min(actual.width, seen.width), height: Math.min(actual.height, seen.height) } : seen;
  };
  // 恢复旧摆位时，旧的半藏只在旧窗口仍贴着现在要贴的那条边（原点与最新目标相同）时才画；换了屏、边挪走了就按整只摆在旧窗口里。
  const restore = () => !confirmed ? { ...latest, tucked: null } : confirmed.rect.x === latest.rect.x ? confirmed : { ...confirmed, tucked: null };
  const current = () => restoring ? landing(restore(), [now()], look) : landing(latest, [now(), ...(maybe ? [maybe] : []), latest.rect], look);
  const drain = async () => {
    busy = true;
    while (wanted) {
      wanted = false;
      const g = latest, key = JSON.stringify(g.rect);
      try {
        if (key !== placed && !restoring) {
          maybe = g.rect;
          const got = await place(maybe);
          if (!isRect(got)) throw new Error('place 没有回传实际窗口');
          actual = got; maybe = null; placed = key; confirmed = g;
        }
      } catch { maybe = null; failed = JSON.stringify(latest.rect) === key; if (failed) wanted = false; }
    }
    busy = false;
  };
  return {
    get actual() { return actual; },
    get idle() { return idle; },
    show(g, strip = EDGE_STRIP) {
      latest = g; look = strip;
      restoring = failed; failed = false;
      return current();
    },
    applied(at) {
      const surfaces = hitOf(at), key = JSON.stringify(surfaces);
      if (key !== laid) { laid = key; layout({ surfaces }).catch(() => { if (laid === key) laid = null; }); }
      wanted = true;
      if (!busy) idle = drain();
    },
  };
}

/** 一帧的摆位：角色与头顶那块的窗口几何 `g`，与页面里现在该摆的位置 `at`（几何登记给提交队列，页面写进 DOM 后再 `queue.applied(at)`）；半藏露出 `strip` 那一截。 */
export function present(queue, butler, visible, panelHeight, strip) {
  const g = windowFor(butler, visible, panelHeight);
  return { g, at: queue.show({ ...g, tucked: butler.tucked }, strip) };
}

/** 一帧的绘制：先按想要的帧更新 `<img>`（加载、回退、重试都在 spriteLoader 里；角色还不知道就只有占位），再按此刻显示的那张图摆位。 */
export function paint({ sprites, queue, butler, visible, panelHeight, character, state, tick }) {
  sprites.draw(character, character && spriteFrame(character, state, tick));
  return present(queue, butler, visible, panelHeight, stripOf(sprites.src));
}

/**
 * 首次配置到达（角色从未知变为已知）：不管屏幕列表回没回、帧循环起没起，立刻预载这个角色 idle 的第一帧，就绪后由启动期间的 `settled` 或之后的帧循环换上去。
 * 之后换角色靠帧循环里的 draw；返回有没有做这件事。
 */
export function configArrived(sprites, before, after) {
  if (before || !after) return false;
  sprites.draw(after, spriteFrame(after, 'idle', 0));
  return true;
}

/**
 * 启动期间（还没有角色、没有帧循环）页面里的那一张：角色还不知道就是占位，知道了就是它 idle 的第一帧（没就绪先占位，就绪后再调一次）。
 * 返回精灵框在页面里的位置：窗口放得下整只小人就在左上角；宿主保留着半藏的窄窗口（`view` 是此刻的视口）时，直接露出这张图里角色的一截，不等第一轮 rAF。
 * 不知道半藏在哪一边，用贴右的那一截：它在素材里本身就是够用的 32 列，贴哪边的窗口都一样。
 */
export function firstPaint({ sprites, character, view }) {
  sprites.draw(character, character && spriteFrame(character, 'idle', 0));
  return { x: view.width >= SIZE && view.height >= SIZE ? 0 : 0 - stripOf(sprites.src).right, y: 0 };
}

// MARK: 启动

/**
 * 页面启动与屏幕列表：角色、帧循环（也就是几何提交）与手势都等第一次拿到非空屏幕列表才有；在那之前宿主的窗口原样不动，不按 FALLBACK_VISIBLE 提交任何几何，页面里只有首帧那一张。
 * `read(list, home)` 是一次 screens() 回包：`list` 为屏幕列表（可能为空），失败为 null；`home` 是宿主窗口此刻的矩形（读不到为 null）。空列表或失败沿用上一份有效的，返回 'keep'；
 * 第一次拿到非空列表就创建角色，返回 'start'（页面这时开帧循环）：Mac 上站在窗口所在的屏、靠近窗口的位置（没有 `home` 就是主屏右下），iPhone 一开始半藏在右边；之后的把角色夹回当前屏的可见区，返回 'fit'。
 * screens() 迟迟不回就一直停在启动期间，不设超时，等轮询或唤醒重读。
 * `booting` 为还在启动期间（首帧那一张随配置、预载重画）；`screens`、`butler`、`desk` 是此刻沿用的屏幕列表、角色（启动前为 null）与角色所在屏的可见区。
 * `gestures(handlers)` 包好交给 listenGestures 的手势处理（可嵌套，如 drag 的 start/move/end）：启动之前来的手势没有角色可动，一律忽略。
 */
export function startup({ phone = false } = {}) {
  let screens = [], butler = null;
  const gate = handlers => Object.fromEntries(Object.entries(handlers).map(([key, value]) => [key, typeof value === 'function' ? (...args) => { if (butler) value(...args); } : gate(value)]));
  return {
    get booting() { return !butler; },
    get screens() { return screens; },
    get butler() { return butler; },
    get desk() { return pickVisible(screens, butler); },
    read(list, home = null) {
      if (!list?.length) return 'keep';
      screens = list;
      if (butler) { fit(butler, pickVisible(screens, butler)); return 'fit'; }
      butler = createButler(firstScreen(home, screens), { phone, near: home && anchorOf(home) });
      return 'start';
    },
    gestures: gate,
  };
}
