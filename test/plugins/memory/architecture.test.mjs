// L2 的全部架构规则也跑在 npm test 里。规则本体在 .dickda/lints/memory-architecture.mjs（唯一规则源），
// 这个文件只做一件事：断言它对当前仓库返回 []。对 Builder 锁定，不要在这里加别的测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { checkMemoryPlugin } from '../../../.dickda/lints/memory-architecture.mjs';

test('memory 插件满足 L2 的全部架构规则（R1–R7）', () => {
  assert.deepEqual(checkMemoryPlugin(fileURLToPath(new URL('../../../', import.meta.url))), []);
});
