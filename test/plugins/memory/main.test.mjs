// 占位：main.mjs 的宿主适配。由 B3 按 .dickda/tasks/PLAN_5L.md 的 L3 换成真正的测试，这里列的是 L3 锁定的结果与对应的 L1 不变式。
// 占位没清掉之前 .dickda/verifiers/memory-code.sh 不放行：memory 的测试里不许留 todo 或 skip。
import test from 'node:test';

test.todo('恰发布 1 条记录，status.ready 恒为 true；从不调用 coda.on');
test.todo('跨机与 caller.machine 缺失（undefined / null / 空串 / 无 caller）对 6 个操作都 forbidden，且未查工作区、仓库快照不变');
test.todo('no_session、workspace_unavailable');
test.todo('6 个工具经假宿主在临时仓库端到端走通（含 worktree 路径）；业务错误码透传');
test.todo('登记失败退避重试；deactivate 清理计时器与处理函数');
test.todo('machine-settings.json 只含 memoryDir、原子写、落盘失败沿用旧值');
test.todo('目录层覆盖 memory.memoryDir 时，工具与开场指令仍用机器层的值');
