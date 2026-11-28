---
name: research-memory
description: 研究仓的研究记忆用法：会话开场先唤醒读出全景记忆，工作中把有长期价值的发现记成一行并附出处，收到压缩提示立刻压缩，查历史用检索或逐层下钻。在已启用研究记忆的研究仓里做调研、写结论、回答研究问题时读。
---

# 研究记忆

> 0.2.0 骨架阶段的占位，完整的操作纪律随实现补齐。

## 红线

- **只在已启用研究记忆的研究仓里用**（会话开场带有研究记忆的说明），或用户明确要求时才用；普通代码仓里绝不擅自创建 `.memory/` 目录，也不主动调用写工具。
- **子 Agent 不写记忆**：主会话派出的子会话、子 Agent 不调用 `memory_engine_note`、`memory_engine_nap`、`memory_engine_forget`。

## 工具

六个工具都**省略 `target`**，自动作用于本机当前项目：

| 工具 | 用途 |
| --- | --- |
| `memory_engine_wake` | 会话开场先调，按返回的 `next` 继续，直到 `awake` 为 true |
| `memory_engine_note` | 记下一条有长期价值的新发现或决定：一行，末尾附仓内出处，如 `[docs/x.md]` |
| `memory_engine_nap` | 结果里带 `nap` 压缩提示时立刻调用，把提示里的内容压成一行摘要 |
| `memory_engine_recall` | 用正则搜索全部记忆的原文 |
| `memory_engine_zoom` | 把一条摘要展开成左右两半，逐层下钻到原文 |
| `memory_engine_forget` | 丢掉压坏的摘要，之后按提示重新压缩 |
