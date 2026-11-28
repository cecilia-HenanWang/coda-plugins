# 研究记忆

`memory`：研究仓的长期记忆。引擎是纯 Node.js、零依赖的 OptMem 实现（算法来自 [VictorTaelin/OptMem](https://github.com/VictorTaelin/OptMem)）：
记忆是研究仓里只追加的定宽文本日志，外加一棵按 2 的幂分层的摘要树；唤醒时近处给原文、远处给摘要，总行数落在固定预算内。
会话通过 6 个工具读写它：`memory_engine_wake`、`memory_engine_note`、`memory_engine_nap`、`memory_engine_recall`、`memory_engine_zoom`、`memory_engine_forget`，
用法见 Skill `research-memory`。

> 本文是 0.2.0 骨架阶段的占位，完整说明（存储布局、设置、压缩纪律、与上游的差别）随实现补齐。

## 设置

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| `memory.enabled` | 关 | 该目录的会话开场是否带上记忆指令；可按目录覆盖 |
| `memory.wakeLines` | 96 | 每次唤醒输出的行数预算，8–1000 |
| `memory.memoryDir` | `.memory` | 研究仓内存放记忆文件的相对目录 |

## 从 0.1.x 升级

0.2.0 把底层引擎整个换掉了，`memory/engine@1` 的 6 个操作也随之全部更换，不兼容旧数据：

- 旧的 `.memory/items/*.md` 卡片不会被读取，也不会被删除；要保留的内容请手工整理后用 `memory_engine_note` 重新记下。
- 插件状态目录里旧的 mnemon 索引与二进制成为孤儿文件，插件不再碰它们，可以手工删除。
- 不再需要任何安装步骤、向量服务配置或同步流程。
