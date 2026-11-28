# 将 memory 插件底层引擎替换为零依赖 OptMem

将 `coda-plugins` 中的 `plugins/memory/`（`@coda-console/memory`，版本从 `0.1.0` 升至 `0.2.0`）的底层记忆引擎从 `mnemon`（Go 二进制 + SQLite + 向量服务配置）整体替换为基于 [VictorTaelin/OptMem](https://github.com/VictorTaelin/OptMem) 设计的**纯 Node.js 零依赖 OptMem 引擎**，彻底去掉所有向量服务配置、外部二进制安装和后台同步流程，做到真正清爽的开箱即用。

## 核心改动与架构设计

1. **纯 Node.js（ESM）原生实现 OptMem 引擎（零外部依赖，无 Python / 无 Go 二进制 / 无 SQLite / 无向量服务）**：
   - 在研究仓工作树的 `<memoryDir>`（默认 `.memory`）下管理纯文本 UTF-8 存储：
     - `<memoryDir>/LOG.txt`：只追加、永不编辑的固定字节宽原始记忆日志（每条记录格式 `#<id> <YYYY-MM-DD> <text>` 补空格至定宽 + `\n`，位置即身份，`O(1)` seek，可直接 `git diff`）。
     - `<memoryDir>/TREE/<size>`：2 的幂次二叉树分层摘要缓存（`<size>` 为 `2, 4, 8, ...`，每条定宽 UTF-8 摘要 + `\n`；可随仓库提交共享摘要，也可删掉由 Agent 通过 `nap` 从 `LOG.txt` 重建）。
     - `<memoryDir>/config`：可选的仓内尺寸覆盖文件（兼容 `WAKE_LINES`、`ENTRY_CHARS`、`PART_CHARS`、`PART_LINES`）。
   - **中文友好记录宽度**：原版 OptMem 的 280 字节仅够约 90 个汉字；纯 Node 实现默认采用中文友好的定宽尺寸（例如 `ENTRY_CHARS = 560` 字节，`LOG_REC = 600`、`TREE_REC = 568`，足够写 180+ 汉字并附简短仓内出处 `[docs/xxx.md]`），保持严格的 UTF-8 字节切片、`O(1)` seek 与崩溃尾部残缺记录自愈 `repair(path, rec)`。
   - **完整忠实实现 OptMem 核心算法**：
     - `cover(T, WAKE_LINES)`：按年龄指数衰减的 2 的幂次二叉树覆盖（近处逐条原样、远处折叠摘要，剩余预算优先细化最新块），确保任意规模历史在唤醒时严格落在固定上下文预算内。
     - `pending` / `nextNap`：仅在需要压缩时按最小块优先逐条提示宿主 Agent 完成摘要（`size <= 16` 读原始 `LOG.txt`，`size > 16` 读左右两半 `TREE` 摘要），绝不在后台私自调大模型。
     - 保留并复用 `lib/queue.mjs`（按项目 FIFO 队列 + 进程间锁），确保同机多个并发会话写入 `LOG.txt` 时在锁内严格顺序分配 `#id`，不撞号、不错位。
     - 路径边界安全：解析 `<worktree>/<memoryDir>` 真实路径，拒绝指向工作树外的符号链接。

2. **精简插件协议 `memory/engine@1` 与 6 个 OptMem 会话工具（免配 `target`）**：
   - 保持本机恰好发布 1 条 `memory/engine@1` 引擎记录（会话调用可省略 `target` 自动路由到本机），所有 handler 在查询工作区前严格校验 `ctx.caller.machine === localMachineId`（缺失或不匹配直接 `forbidden`）。
   - 通过 `coda/thread@1` 的 `workspace` 查询自动拿到当前会话的 `project.id` 与检出目录（含 worktree）；首次写操作自动安全初始化 `<memoryDir>`（或在 `wake` 时空库返回友好初始提示），无需手工执行 `init`。
   - 6 个 `sessions: true` MCP 工具（input 根均符合无 `oneOf`/`anyOf`/`allOf`/`$ref`、无 `target` 约束；只读操作标 `safe: true`）：
     - `wake`（`part?`, `snapshot?`）：读取当前研究仓的近清远粗全景记忆（分页传输避免截断；若必需树节点尚未压缩，返回待压缩的 `nap` 提示；最后一片返回 `awake: true` 及可选后续 `nap` 提示）。
     - `note`（`text` 必填，单行非空且不超 `ENTRY_CHARS` 字节）：追加记录一条新记忆，返回分配的 `#id`；若触发待压缩块，一并返回 `nap` 提示。
     - `nap`（`block?`, `summary?`）：无参时查询下一个待压缩块及其源内容；带 `block`（如 `"0-1"`、`"16-31"`，校验 2 的幂次对齐）与 `summary` 时写入对应树节点并返回下一条待压缩提示（或全部完成提示）。
     - `recall`（`pattern` 必填，正则不区分大小写；`limit?`）：流式扫描全量 `LOG.txt` 返回最新匹配记录（受输出字节上限保护）。
     - `zoom`（`block` 必填，如 `"16-31"`）：将树节点展开为左右两半（单条读原文、多条读下层摘要），便于 Agent 逐层下钻。
     - `forget`（`block` 必填）：删除指定摘要节点及所有依赖它的上层摘要（不动 `LOG.txt`，零原始数据丢失），提示后续 `nap` 重建。

3. **极致精简设置页（彻底去掉向量服务、二进制路径与后台同步配置）**：
   - 设置页从原来的 10 项瘦身到仅 **3 项**：
     - `memory.enabled`（boolean，默认 `false`）：启用研究记忆（默认关闭以防刚装上打扰代码仓；控制开场指令注入，建议配合插件 Tag 如 `research` 在非研究仓彻底隐藏工具与 Skill）。
     - `memory.wakeLines`（integer，默认 `96`，minimum `8`，maximum `1000`）：每次 `wake` 输出的记忆行数预算（约 8k tokens）。
     - `memory.memoryDir`（string，默认 `.memory`）：研究仓内存放记忆文件的相对目录（本机插件层生效，经 `<stateDir>/machine-settings.json` 在 `main.mjs` 与 `instructions.mjs` 间保持唯一事实源一致）。
   - **彻底移除**的组件与依赖：
     - 删除 `contributes.setup`、`scripts/setup.mjs`、`lib/mnemon.mjs`、`lib/card.mjs`、`lib/repo-cards.mjs`、`lib/sync.mjs`、`scripts/sync-project.mjs`、`test/plugins/memory/fake-mnemon.mjs`；
     - 删除 `.coda/workflows/memory-sync.bpmn` 与 `.coda/workflows/memory-sync-merged.bpmn`（以及 `files` 中的 `.coda`）；
     - 删除 `optionalUses` 中的 `github/pull-request@1`（不再需要 PR 事件监听和定时同步），`uses` 精简为 `{ "coda/thread@1": ["workspace"], "coda/machine@1": ["read"] }`。

4. **统一 Skill、动态开场指令与文档更新**：
   - 更新 `plugins/memory/skills/research-memory/SKILL.md`：
     - 完整融入 OptMem 操作纪律：会话开场先调 `memory_engine_wake` 直至 `awake`；工作中有持久价值的新发现/决定调 `memory_engine_note`（单行精炼并附仓内出处如 `[docs/...]`）；收到 `nap` 压缩提示立刻调 `memory_engine_nap` 完成压缩；查历史用 `memory_engine_recall` 或 `memory_engine_zoom`，压坏的摘要用 `memory_engine_forget` 重建；
     - **子 Agent 红线**：主会话派出的子会话/子 Agent 不得写入记忆（不调用 `note`/`nap`/`forget`）；
     - **代码仓红线**：仅在已启用研究记忆的研究仓使用，绝不在普通代码仓擅自创建 `.memory/`。
   - 更新 `plugins/memory/scripts/instructions.mjs`：目录 `memory.enabled !== true` 时输出空字符串（零污染代码仓）；开启时输出简短开场指引，告知先调用 `memory_engine_wake`、记忆目录位置、工具免填 `target` 与子 Agent 红线。
   - 同步更新 `plugins/memory/README.md` 与根 `README.md` 中 `plugins/memory/` 的简介。

## 验收与检查要求

- 重写 `test/plugins/memory/` 完整测试套件：覆盖 `cover` 二叉树覆盖与预算收敛、定宽 UTF-8 中文/多字节记录读写与尾部残缺自愈 `repair`、`wake` 分页/快照一致性/阻塞压缩、`note` 并发锁分配唯一 ID、`nap` 按序建树与多层递归压缩、`recall` 流式正则与预算截断、`zoom`、`forget` 级联截断、仓内 `config` 覆盖、仓外符号链接拒绝、`main.mjs` 6 工具路由与本机来源校验（含 `caller.machine` 缺失拒绝）、`machine-settings.json` 一致性、`instructions.mjs` 与 `SKILL.md` 契约。
- 通过 `npm test`、`node scripts/check-plugins.mjs`、`node scripts/check-versions.mjs origin/main` 以及 `coda plugin check`（含加载模块检查）。
