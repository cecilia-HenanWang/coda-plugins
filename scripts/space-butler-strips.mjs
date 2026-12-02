#!/usr/bin/env node
// 空间管家半藏时露出素材的哪一截（rules.js 的 STRIPS）：按每张帧图的不透明像素算出来，assets.test.mjs 用同一份算法校验。
//   node scripts/space-butler-strips.mjs     打印该贴进 rules.js 的 STRIPS
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHARACTERS, MIN_REVEAL_FILL, REVEAL, SIZE } from '../plugins/space-butler/view/rules.js';
import decode, { init } from '@jsquash/webp/decode.js';

const SPRITES = fileURLToPath(new URL('../plugins/space-butler/view/sprites/', import.meta.url));
const OPAQUE = 128;

await init({ wasmBinary: readFileSync(fileURLToPath(import.meta.resolve('@jsquash/webp/codec/dec/webp_dec.wasm'))) });   // Node 里 wasm 要自己交给解码器

/** 一张 WebP 的透明通道：`{ width, height, alpha }`（alpha 每像素一字节）。 */
export async function alphaOf(file) {
  const { width, height, data } = await decode(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
  return { width, height, alpha: Uint8Array.from({ length: width * height }, (_, i) => data[i * 4 + 3]) };
}

/** 一个角色所有帧的透明通道。 */
export const framesOf = (character, dir = SPRITES) => Promise.all(readdirSync(join(dir, character)).sort().map(async file => ({ file, ...await alphaOf(readFileSync(join(dir, character, file))) })));

/** 素材里从 CSS 第 `from` 列起的 REVEAL 列（素材比 CSS 的 SIZE 大几倍就按几倍取像素），不透明像素占这一条的比例。 */
export function fillOf({ width, height, alpha }, from) {
  const scale = width / SIZE, start = Math.round(from * scale), end = Math.round((from + REVEAL) * scale);
  let opaque = 0;
  for (let y = 0; y < height; y++) for (let x = start; x < end; x++) if (alpha[y * width + x] >= OPAQUE) opaque++;
  return opaque / ((end - start) * height);
}

/** 每个角色的 { left, right }：贴右边缘时从角色可见边界的左端起往右找、贴左边缘时从右端起往左找，第一处所有帧的露出比例都不小于 MIN_REVEAL_FILL 的位置。 */
export async function stripsOf(dir = SPRITES) {
  const out = {};
  for (const character of CHARACTERS) {
    const frames = await framesOf(character, dir), enough = from => frames.every(frame => fillOf(frame, from) >= MIN_REVEAL_FILL);
    const edges = frames.map(({ width, height, alpha }) => {
      let low = width, high = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha[y * width + x] >= OPAQUE) { low = Math.min(low, x); high = Math.max(high, x + 1); }
      return [low * SIZE / width, high * SIZE / width];
    });
    const first = Math.floor(Math.min(...edges.map(e => e[0]))), last = Math.ceil(Math.max(...edges.map(e => e[1])));
    const right = Array.from({ length: SIZE - REVEAL + 1 }, (_, i) => first + i).find(enough), left = Array.from({ length: SIZE - REVEAL + 1 }, (_, i) => last - REVEAL - i).find(enough);
    if (right === undefined || left === undefined) throw new Error(`${character}：找不到露出比例达到 ${MIN_REVEAL_FILL} 的位置`);
    out[character] = { left, right };
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const strips = await stripsOf();
  console.log(`export const STRIPS = {\n${Object.entries(strips).map(([name, { left, right }]) => `  ${name}: { left: ${left}, right: ${right} },`).join('\n')}\n};`);
}
