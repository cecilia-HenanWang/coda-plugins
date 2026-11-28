// 占位：lib/service.mjs 的六个操作。由 B3 按 .dickda/tasks/PLAN_5L.md 的 L3 换成真正的测试，这里列的是 L3 锁定的结果与对应的 L1 不变式。
// 占位没清掉之前 .dickda/verifiers/memory-code.sh 不放行：memory 的测试里不许留 todo 或 skip。
import test from 'node:test';

test.todo('wake：空库不建目录；不足预算逐条原样；小 PART_LINES 下分页与 next；两片之间插入 note 后第二片不漂移；snapshot 过大报错');
test.todo('wake：缺摘要时 awake: false 并带 nap；补完后出现 #a-b 行');
test.todo('nap：64 条记忆严格按「全部 2 → 4 → … → 64」共 63 步建树；≤16 取原文、>16 取两半摘要');
test.todo('nap：wrong_block / already_settled / raced；block 与 summary 只给一个报 invalid_argument');
test.todo('recall：大小写不敏感、中文、非法正则、跨读块边界（5000 条）、预算截断保留最新并标 truncated、limit');
test.todo('zoom 的四种形态：两半摘要、两条原文、未来的半边跳过、尚未压缩；lo ≥ T 报 out_of_range');
test.todo('forget：跨层级联截断含同层后续兄弟、LOG.txt 哈希不变、之后 nap 可重建；没有摘要报 not_found');
test.todo('I6：三个只读操作前后整个仓库目录快照（路径 + 哈希）相同，含目录不存在时');
test.todo('并发：进程内 50 个并发 note 与 4 个子进程各写 25 条，id 恰为 0..N-1、无重复、逐条通过 decodeLog');
