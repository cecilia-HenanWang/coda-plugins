# B2.md

# Investigation · B2

<!-- dickda-execution {"runId":"7f4532b0-1a04-4186-a682-c12bbf1c220c","round":2,"session":"1c51120c-4579-492b-ab39-f0a110a0cce2","head":"5e6f330ace70a2122194b76b687cc871edddb268"} -->

## Execution · 7f4532b0-1a04-4186-a682-c12bbf1c220c · round 2

- Run ID：7f4532b0-1a04-4186-a682-c12bbf1c220c
- Work Order：B2
- 工种/级别：builder/standard
- 标题：开场指令、Skill、README 与 instructions 测试
- Session：1c51120c-4579-492b-ab39-f0a110a0cce2
- Base：ea4b9be76e3e5f3cb2dc11325113210259a787bb
- Commit：5e6f330ace70a2122194b76b687cc871edddb268
- 集成状态：landed
- exitCode：0
- signal：none
- failureKind：none

### Diff 统计
README.md                                      |   2 +-
 plugins/memory/README.md                       |  62 +++++++--
 plugins/memory/scripts/instructions.mjs        |   9 +-
 plugins/memory/skills/research-memory/SKILL.md |  66 +++++++--
 test/plugins/memory/instructions.test.mjs      | 183 ++++++++++++++++++++++++-
 5 files changed, 288 insertions(+), 34 deletions(-)

### 验证结论
正在写 Skill、README 与测试，接着跑自检。

B2 已完成并提交到当前分支，提交 `5e6f330`，没有推送，也没有开 PR。

**交付说明**:三条验收命令都通过，均为实跑。
- `node .dickda/lints/memory-architecture.mjs` 退出码 0（R1–R7 全过）。
- `node --import ./test/coda-view-loader.mjs --test test/plugins/memory/instructions.test.mjs test/plugins/memory/architecture.test.mjs` 为 12 项全绿，没有 todo 或 skip。
- `node scripts/check-plugins.mjs` 通过（22 个插件）。
- 沙箱里原先没装依赖，我跑了 `npm ci` 和 `node scripts/install-plugins.mjs`，没有产生任何受版本管理的改动。

改动如下：
- **`scripts/instructions.mjs`**：
  - 保留 A1 骨架已有的结构。
  - 开启时输出 5 行中文指引，依次是先 wake 到 awake、记忆目录、收到 nap 立刻压缩、省略 `target`、子 Agent 红线加 Skill 名。
  - 未启用时输出空串、退出码 0；`memoryDir` 非法时只输出一行配置有误的提示。
  - 它只 import `lib/settings.mjs`，没有用到 `lib/definitions.mjs`，lint 允许。
- **`SKILL.md`**：
  - 保留 frontmatter，按 OptMem 重写 `name` 和 `description`。
  - 正文覆盖 wake 分页与 blocked、note 的 560 字节和 `[docs/xxx.md]` 出处写法、nap 的 size≤16 与 >16 压缩规则、recall、zoom、forget，以及 `LOG.txt`/`TREE` 不能手工编辑。
  - 6 个工具名都在，另有子 Agent 红线和代码仓红线，没有 R3 禁词。
- **`plugins/memory/README.md`**：
  - 写了零依赖 OptMem、3 项设置、6 个工具、存储布局和四条领域说明。
  - 从 0.1.x 升级单独成节，mnemon 只在这一节出现。
  - 「使用须知」写了 L5 的第 1、3、6 条。
- **根 `README.md`**：memory 那一行简介已更新。
- **`instructions.test.mjs`**：
  - 覆盖未启用、启用、非法目录，以及机器层 `memoryDir` 优先于目录层覆盖。
  - 对 `SKILL.md` 校验了 frontmatter 和正文契约。

lint 抓到一处问题并已改正：README 的升级说明最初放在「领域说明」的一条里，R3 规定只有标题含「升级」的小节才能提 mnemon，所以我把它拆成了独立的「从 0.1.x 升级」节。

我没改任何被禁止的文件。

### Findings
[]
