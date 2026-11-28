// 占位：lib/optmem.mjs 的纯算法。由 B1 按 .dickda/tasks/PLAN_5L.md 的 L3 换成真正的测试，这里列的是 L3 锁定的结果与对应的 L1 不变式。
// 占位没清掉之前 .dickda/verifiers/memory-code.sh 不放行：memory 的测试里不许留 todo 或 skip。
import test from 'node:test';

test.todo('忠实性：cover 对 fixtures/cover-golden.json（上游基准提交实际跑出的黄金表）逐块相等');
test.todo('I4：cover 恰好铺满 [0,T)、块相邻且对齐、块大小朝现在单调不增；块数为 min(T,B)，popcount(T) > B 时为 popcount(T)；B ≥ 53 时不超过 B');
test.todo('parseBlock / blockLabel 往返，以及全部非法形状（非 ^\\d+-\\d+$、size < 2、非 2 的幂、未对齐）');
test.todo('pendingBlocks 最小块优先并受 limit 约束；pendingCount 每层在 0 处截断');
test.todo('checkText 边界：恰 560 字节通过、561 拒绝、多行、控制字符、孤立代理项');
test.todo('I2 往返：中文、emoji、4 字节字符、行尾全角空格');
test.todo('I3：decodeLog 对末字节、内部换行、非法 UTF-8、形状、编号错位逐一报 store_corrupt');
test.todo('encodeTree / decodeTree：定宽、往返、空白或坏记录报 summary_corrupt');
test.todo('paginate：行数与字节双上限，每片至少 1 行');
test.todo('parseConfig：全部错误分支（未知键、非正整数、ENTRY_CHARS 超过 ENTRY_MAX），消息带文件与行号');
