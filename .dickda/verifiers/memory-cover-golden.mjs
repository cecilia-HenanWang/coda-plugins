// L3 结果契约（忠实性）：plugins/memory/lib/optmem.mjs 的 cover 与上游 OptMem 实际跑出来的黄金表逐块相等。
// 骨架阶段是红灯（cover 还没实现），实现后转绿。黄金表（test/plugins/memory/fixtures/cover-golden.json）由
// .dickda/verifiers/gen-cover-golden.py 用上游代码生成；表与本脚本都对 Builder 锁定。
//
//   node .dickda/verifiers/memory-cover-golden.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(process.env.DICKDA_ROOT || join(dirname(fileURLToPath(import.meta.url)), '../..'));
const golden = JSON.parse(readFileSync(join(root, 'test/plugins/memory/fixtures/cover-golden.json'), 'utf8'));
const { cover } = await import(pathToFileURL(join(root, 'plugins/memory/lib/optmem.mjs')).href);

// 游程 [[e, n], …]（从旧到新，连续 n 个大小为 2^e 的块）还原成块序列 [{ lo, hi }, …]。
const blocksOf = runs => {
  const blocks = [];
  let lo = 0;
  for (const [e, n] of runs) for (let k = 0, size = 2 ** e; k < n; k++, lo += size) blocks.push({ lo, hi: lo + size });
  return blocks;
};
const brief = blocks => (blocks.length > 12 ? [...blocks.slice(0, 6), '…', ...blocks.slice(-6)] : blocks).map(block => (block === '…' ? block : `[${block.lo},${block.hi})`)).join(' ');

const failures = [];
for (const [T, budget, runs] of golden.cases) {
  const expected = blocksOf(runs);
  assert.equal(expected.at(-1)?.hi ?? 0, T, `黄金表自身不自洽：T=${T}、budget=${budget}`);
  let actual;
  try { actual = cover(T, budget); } catch (error) {
    console.error(`cover(${T}, ${budget}) 抛出 ${error?.code ?? error?.name}：${error?.message}`);
    process.exit(1);
  }
  try { assert.deepStrictEqual(actual, expected); } catch {
    failures.push(`cover(${T}, ${budget})\n  上游：${expected.length} 块 ${brief(expected)}\n  实际：${Array.isArray(actual) ? `${actual.length} 块 ${brief(actual)}` : JSON.stringify(actual)}`);
  }
}
if (failures.length) {
  console.error(failures.slice(0, 8).join('\n'));
  console.error(`cover 与上游黄金表不一致：${golden.cases.length} 项里有 ${failures.length} 项不同（上游 ${golden.upstream.repo}@${golden.upstream.commit.slice(0, 12)}）`);
  process.exit(1);
}
console.log(`cover 与上游黄金表逐块相等：${golden.cases.length} 项（上游 ${golden.upstream.repo}@${golden.upstream.commit.slice(0, 12)}）`);
