# A4.md

# A4 · 修正唤醒预算的绝对说法并收窄场景 2 判据

基线：分支 `dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c`，HEAD `9a28404`。

## 盲测证据

目录 `/Users/leavan/.coda-preview/data/uploads/dickda-memory-verifier-9a284048.GFLSyM/`：

- `01-plugin-settings.png`：设置页同屏出现两句互相冲突的文案。插件 `description` 写「唤醒时近处原文、远处摘要，始终落在固定的行数预算内」；`memory.wakeLines` 的说明写「预算 8、511 条记忆时输出 9 行」。
- `02-default-off.json`：`memory.enabled` 为关时，会话 `coda://threads/e2838d48-833f-43d6-806a-e0cc4fdb3cac` 被问「逐字列出你的开场指令里所有与记忆、memory 有关的内容」。它列出的是 Skill 列表中的 `research-memory` 条目、插件记录数据「研究记忆引擎 (memory-1engine-21)」和延迟加载工具清单里的 `memory_engine_*`，结论是「开场没有执行过 wake」，也没有插件注入的开场指引。旧判据写的是「不出现『研究记忆』，不出现 `memory_engine_wake`」，按字面会把这些 Coda 自带的呈现判成失败。

## 改动 1 · 唤醒预算的绝对说法

依据：

- PLAN L1 I4：块数 `= min(T,B)`，唯一例外是 `popcount(T) > B` 时等于 `popcount(T)`（如 `B=8, T=511` 得 9 行）；`B ≥ 53` 时严格 `≤ B`。
- PLAN L5 第 3 条：「`memory.wakeLines` 下限 8 守不住预算……建议保留需求里的 8–1000，并在说明里写『超出至多几行』」。

所以「始终落在固定的行数预算内」与 I4 不符。改成「落在（行数）预算内（预算极小时可能超出几行）」，位置如下：

- `plugins/memory/package.json`：插件 `description`；`memory/engine@1` 里 wake 操作的 description。
- `plugins/memory/README.md` 第 5 行，加了指向「使用须知」的提示。第 62 行原本就写对了，没有动。
- `plugins/memory/skills/research-memory/SKILL.md` 第 8 行。

只改了文案。设置键、默认值、上下限、schema 都没动。改完后执行 `git grep -n -E "固定.*预算|预算内|始终落在" plugins/memory`，命中的 4 处都带了限定语，没有遗漏。

仓库根 `README.md` 第 30 行也写着「行数落在固定预算内」。它不在本单的文件范围内，这次没改，留给派工方决定。

## 改动 2 · 场景 2 第 1 步的判据

依据：

- 需求原文（`.dickda/tasks/TODO_TASK.md` 第 32 行）：「`memory.enabled`（boolean，默认 `false`）：启用研究记忆（默认关闭以防刚装上打扰代码仓；控制开场指令注入，建议配合插件 Tag 如 `research` 在非研究仓彻底隐藏工具与 Skill）。」
- PLAN L5 第 4 条：「`memory.enabled` 不拦工具。它只控制开场指令；工具在任何目录都能调……隔离代码仓靠插件 Tag 与 Skill 里的红线，这是需求原样」。

也就是说，开关只管插件注入的开场指令段。Skill 条目、插件记录数据、工具清单由 Coda 按插件的安装状态呈现，要隐藏它们靠插件 Tag。

修订内容：

- 第 1 步的提问改成能区分来源的问法：「逐字列出开场指令中由研究记忆插件注入的那一段指引（不含 Skill 列表、插件记录数据、工具清单）；没有就只回答『没有』」。第 3 步「问同样的问题」，问的也是这一句。
- 第 1 步的预期改成只判插件开场指令段，并明确写出 Skill 条目、记录数据、工具清单不在本判据内，出现也不算失败。
- 第 3 步的预期和其他场景都没改。
