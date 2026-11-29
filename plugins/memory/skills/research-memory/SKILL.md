---
name: research-memory
description: 研究仓的零依赖 OptMem 研究记忆用法：会话开场先 wake 直到 awake，工作中把有长期价值的发现或决定记成一行并附仓内出处，收到 nap 压缩提示立刻压缩，查历史用 recall 与 zoom，摘要压坏了用 forget 重建。在已启用研究记忆的研究仓里做调研、写结论、回答研究问题时读。
---

# 研究记忆

研究仓里的长期记忆是一份只追加的定宽日志（`LOG.txt`）加一棵按 2 的幂分层的摘要树（`TREE/`）。`wake` 读出的是「近处逐条原文、远处一行摘要」的全景，总行数落在预算内（预算极小时可能超出几行）。摘要由**你**来写：插件不调用模型，没有后台任务。

六个工具都**省略 `target`**，自动作用于本机当前项目：`memory_engine_wake`、`memory_engine_note`、`memory_engine_nap`、`memory_engine_recall`、`memory_engine_zoom`、`memory_engine_forget`。

## 红线

- **子 Agent 红线**：主会话派出的子会话、子 Agent **不得写记忆**，不调用 `memory_engine_note`、`memory_engine_nap`、`memory_engine_forget`。子 Agent 想留下的发现，写进给主会话的汇报里，由主会话决定记不记。
- **代码仓红线**：只在**已启用研究记忆的研究仓**（会话开场带有研究记忆的说明）里用，或用户明确要求时才用。普通代码仓里绝不擅自创建 `.memory/` 目录，也不主动调用写工具：第一次 `memory_engine_note` 就会建出记忆目录。

## 开场：唤醒

会话开工前先调 `memory_engine_wake`，读出全景记忆再动手：

1. 结果的 `awake` 为 `false` 且带 `next` 时，把其中的 `part`、`snapshot`、`digest` 原样传回，再调一次，直到 `awake` 为 `true`。各片按首片的记忆条数渲染。如果提示翻页期间记忆有变，不带参数重新 `wake`。
2. `awake` 为 `false` 且带 `blocked`，说明要显示的某一块还没压缩，读不出来：先按结果里的 `nap` 提示用 `memory_engine_nap` 逐块压完，再重新调 `wake`（从头开始，不带 `part` 与 `snapshot`）。
3. 空库时 `wake` 只返回初始提示，不建任何文件，这是正常的。
4. 最后一片可能带 `nap` 提示，收到就立刻压缩（见下）。

读到的行里，`#12 2026-11-29 …` 是第 12 条记忆的原文，`#16-31 …` 是第 16 到 31 条的一行摘要。

## 记：note

工作中有持久价值的新发现或决定，调 `memory_engine_note` 记下一条：

- **单行精炼**：一行文本，不含换行，不超过 **560 字节**（约 186 个汉字）；太长就精简，不要拆成半截话。
- **附仓内出处**：末尾写在哪份文件里得到或能查到，如 `[docs/design.md]`、`[src/engine.mjs]`，让将来的人能回到原文核对。
- **只记长期有用的**：结论、取舍的理由、踩过的坑、已排除的方案；不记过程流水、临时状态、能从代码里直接读出的东西。
- 记忆只追加，写进去就不能改、不能删。写之前想清楚；写错了，在后面再记一条更正。
- 返回里的 `id` 是这条记忆的编号。返回带 `nap` 时，下一步立刻压缩。

## 压缩：nap

记忆每凑满一块（2 条、4 条、8 条……），就要把这一块压成一行摘要。`wake`、`note`、`forget`、`nap` 的结果里带 `nap` 提示时，**立刻**调 `memory_engine_nap` 完成它，再做别的事：

1. 读提示里的 `source`、`text`、`limit`：`size ≤ 16` 的块 `source` 是 `raw`，`text` 是原始记忆，每条一行；`size > 16` 的块 `source` 是 `summaries`，`text` 是左右两半的摘要，共两行。
2. 写出一行能代表这一段的摘要：只保留有长期价值的结论、决定与出处，不要编造，不超过 `limit` 个 UTF-8 字节。
3. 调 `memory_engine_nap`，`block` 照抄提示里的写法（如 `0-1`、`16-31`），`summary` 填这行摘要。
4. 返回里带下一条 `nap` 就接着压，直到 `done` 为 `true`。块必须按提示的顺序压，压错块会被拒绝并告知正确的块。
5. 也可以不带参数调 `memory_engine_nap` 查询下一个待压缩的块。

`status` 为 `already_settled`（早已压好）或 `raced`（被别的会话抢先）都不是错，什么也没改，继续下一块即可。

## 查：recall 与 zoom

- `memory_engine_recall`：用正则（JavaScript 语法，不区分大小写）搜全部记忆的原文，对整行 `#编号 日期 正文` 匹配，返回最新的若干条。`truncated` 为 `true` 说明命中太多只给了最新的一部分，把正则收窄再查。
- `memory_engine_zoom`：`block` 写 `wake` 里摘要行开头的范围（如 `16-31`），展开成左右两半；只有一条记忆的半边给原文，更大的半边给它的摘要，逐层下钻直到原文。
- 要核对某条摘要有没有失真，用 `zoom` 往下看原文。

## 修：forget

摘要压坏了（写偏了、丢了关键结论），用 `memory_engine_forget` 丢掉那一块的摘要；由它建出来的所有上层摘要也会一并丢掉。**原始记忆一条不少**。丢完按返回的 `nap` 提示，用 `memory_engine_nap` 重新压缩、重建。

## 不能手工编辑

`LOG.txt` 与 `TREE/` 靠**行尾空格**把每条记录补到固定宽度，位置就是编号，所以**不能手工编辑**。编辑器保存时删去行尾空格后，读日志会报 `store_corrupt`，读摘要会报 `summary_corrupt`，原文件保留。要改摘要走 `forget` 加 `nap`，要补记走 `note`。

记忆跟着工作树走：两个分支各自追加会在合并时冲突，所以研究仓的记忆只在一条分支上写。
