// 空间管家浮窗页面（plugins/space-butler/view/butler.js）在 Node 里的启动：宿主的库（帧循环、手势、桥）换成记录调用的替身，DOM 是只够 butler.js 用的假元素，
// 宿主照 iOS 的做法照单应用 place 的坐标（直接设 window.frame，不夹回屏幕）。判 screens() 迟迟不回时：不按后备屏幕挪窗口、第一次输入不碰还没有的角色；
// 屏幕列表到了再正常放置，小人始终在真实屏幕的可见区内。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const stub = code => `data:text/javascript,${encodeURIComponent(code)}`;
const LIBRARIES = new Map([
  ['coda-view://lib/v1/loop.js', stub('export const frameLoop = fn => { globalThis.butlerHost.frames.push(fn); };')],
  ['coda-view://lib/v1/gestures.js', stub('export const listenGestures = handlers => { globalThis.butlerHost.gestures.push(handlers); };')],
  ['coda-view://lib/v1/bridge.js', stub('export class Bridge { on() {} send(message) { globalThis.butlerHost.sent.push(message); } }')],
]);
registerHooks({ resolve: (specifier, context, next) => (LIBRARIES.has(specifier) ? { url: LIBRARIES.get(specifier), shortCircuit: true } : next(specifier, context)) });

const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const element = () => {
  const attrs = {};
  return { style: {}, dataset: {}, hidden: false, value: '', textContent: '', offsetHeight: 40, scrollHeight: 30, disabled: false, classList: { toggle() {} },
    setAttribute: (key, value) => { attrs[key] = String(value); }, getAttribute: key => attrs[key] ?? null, addEventListener() {}, focus() {}, setSelectionRange() {}, append() {}, replaceChildren() {} };
};
const isOn = (rect, box) => rect.x >= box.x && rect.y >= box.y && rect.x + rect.width <= box.x + box.width && rect.y + rect.height <= box.y + box.height;

test('iPhone 上 screens() 迟迟不回：窗口原地不动、第一次输入不抛错；屏幕列表到了再放置，之后重读返回 [] 也沿用它，小人始终在屏幕可见区内', async t => {
  const visible = { x: 0, y: 47, width: 390, height: 763 }, phoneScreens = [{ main: true, frame: { x: 0, y: 0, width: 390, height: 844 }, visible }];
  const start = { x: 358, y: 500, width: 32, height: 128 };                 // 宿主保留着上次半藏在右边的窄窗口
  const host = { frames: [], gestures: [], sent: [], window: { ...start }, places: [], timers: [] };
  let reply, poll, listed = phoneScreens;
  const coda = {
    platform: 'ios',
    screens: () => new Promise(resolve => { reply = () => resolve(listed); }),
    place: async rect => { host.places.push(rect); host.window = { ...rect }; return { ...rect }; },   // 照单应用请求的坐标
    layout: async () => {}, open: async () => {}, close() {}, postMessage: async () => true,
  };
  const elements = {};
  const fakes = {
    butlerHost: host, window: { coda }, innerWidth: start.width, innerHeight: start.height,
    document: { getElementById: id => (elements[id] ??= element()), createElement: element, addEventListener() {}, visibilityState: 'visible' },
    Image: class { set src(_) {} }, addEventListener() {}, setInterval: fn => { poll = fn; return 0; },
    setTimeout: fn => { host.timers.push(fn); return host.timers.length; }, clearTimeout() {},
  };
  const saved = Object.fromEntries(Object.keys(fakes).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, fakes);
  t.after(() => { for (const [key, d] of Object.entries(saved)) if (d) Object.defineProperty(globalThis, key, d); else delete globalThis[key]; });

  const loaded = import(new URL('../../../plugins/space-butler/view/butler.js', import.meta.url).href);
  await flush();
  for (const fire of host.timers.splice(0)) fire();                          // 时间过去：早就过了从前等屏幕列表的 1.5 秒
  await loaded; await flush();
  const frames = n => { for (let i = 0; i < n; i++) for (const frame of host.frames) frame(); };
  const point = { x: 380, y: 560, screenX: 380, screenY: 560 };
  const input = () => { for (const g of host.gestures) { g.tap(point); g.long(point); g.drag.start(point); g.drag.move(point); g.drag.end(point); } };
  frames(5);
  assert.doesNotThrow(input, '屏幕列表还没回时来的第一次输入不碰还没有的角色');
  frames(5); await flush();
  assert.deepEqual(host.places, [], '屏幕列表还没回：不按后备屏幕提交窗口');
  assert.deepEqual(host.window, start, '宿主已经显示的窗口原地不动');

  reply(); await flush();                                                    // 轮询或唤醒重读到了屏幕列表
  frames(3); await flush();
  listed = []; poll(); reply(); await flush();                                // 唤醒后重读返回空列表：沿用上一份，不退回后备屏幕
  frames(3); await flush();
  assert.ok(isOn(host.window, visible), `重读返回 [] 后窗口 ${JSON.stringify(host.window)} 出了 iPhone 屏幕的可见区`);
  for (const g of host.gestures) g.tap(point);                               // 轻点探出来（iPhone 一开始半藏在右边）
  frames(3); await flush();
  assert.ok(host.places.length >= 2, `屏幕列表到了：正常放置，再轻点探出（提交了 ${host.places.length} 次）`);
  for (const rect of host.places) assert.ok(isOn(rect, visible), `窗口 ${JSON.stringify(rect)} 出了 iPhone 屏幕的可见区 ${JSON.stringify(visible)}`);
});
