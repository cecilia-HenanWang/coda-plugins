// 占位：scripts/instructions.mjs 与 SKILL.md。由 B2 按 .dickda/tasks/PLAN_5L.md 的 L3 换成真正的测试，这里列的是 L3 锁定的结果与对应的 L1 不变式。
// 占位没清掉之前 .dickda/verifiers/memory-code.sh 不放行：memory 的测试里不许留 todo 或 skip。
import test from 'node:test';

test.todo('未启用：输出空串，退出码 0');
test.todo('启用：含 memory_engine_wake、记忆目录、省略 target、子 Agent 红线、Skill 名，行数不超过 5');
test.todo('非法记忆目录：只输出配置有误的提示');
test.todo('SKILL.md 的 frontmatter 与正文契约：6 个工具名、wake 至 awake、收到 nap 立刻压缩、出处写法、子 Agent 红线、代码仓红线');
