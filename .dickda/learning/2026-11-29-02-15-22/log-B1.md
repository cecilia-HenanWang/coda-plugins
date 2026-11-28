# B1.md

# B1 · OptMem 纯算法与定宽存储

## 基线与实测边界

- 工作树起点为 `ea4b9be`。`git merge-base --is-ancestor cab37367ad19059c83fd94176ff0cced158598cc HEAD` 退出 0，已包含允许合入的提交。
- 骨架上运行 `node .dickda/verifiers/memory-cover-golden.mjs` 在第一项 `cover(0, 8)` 抛出 `not_implemented`，退出 1。直接调用 `openStore(process.cwd(), '.memory', {})` 同样退出 1。
- 固定提交的 `memo` 的 SHA-256 为 `3dc120d01be3115ef6267eab4103e7909fc830d6227b549f20991ba999ee9ffb`，与黄金表记录一致。二分以同一棵二叉树的叶数作判定，最后一次遍历收集块，再用剩余预算切分最新可分块。[上游算法](https://github.com/VictorTaelin/OptMem/blob/1fb164cf39028047781f72ac3bb1e5a691c1dcb0/memo#L82-L131)
- Node 实测 186 个「汉」为 558 字节，紧接 `[docs/x.md]` 为 569 字节。按锁定的 560 字节上限，186 个汉字单独往返，183 个汉字紧接出处恰好 560 字节往返，569 字节写入被拒时保留原文件。Agent 验收里 180 个汉字带空格和出处的样本也通过了往返测试。
- I3 读路径单独使用一条手工构造的合法 600 字节磁盘记录，验证 186 个汉字连同出处可由切片和流式扫描原样读回。
- `Math.log2(2 ** 50 - 1)` 实测舍入成 50。校验块长时将候选的 2 的幂与原数比较，避免把相邻的大整数当成合法块。

## 存储验证

- 在损坏的最后一条完整日志后放置可修复残尾，追加报 `store_corrupt`，验证截尾前已检查完整记录。另在两个待截断的正常树层上方放置错误类型，验证所有目标层均在第一次截断前完成检查。
- 短读、符号链接与待修复残尾用真实临时目录验证。快照比对目录项、链接目标、文件字节与修改时间。写入测试使用项目锁给出的凭证。
- 5,000 条多字节日志的流式扫描中追加一条，扫描恰好返回最初的 5,000 条。

## 自检命令与退出码

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `dickda lint` | 0 | 1 项规则通过 |
| `node .dickda/lints/memory-architecture.mjs` | 0 | R1–R7 通过 |
| `node .dickda/lints/memory-architecture.mjs --self-test` | 0 | 79 个种子行为符合预期 |
| `node .dickda/verifiers/memory-cover-golden.mjs` | 0 | 13,700 项逐块相等 |
| `node --import ./test/coda-view-loader.mjs --test test/plugins/memory/optmem.test.mjs test/plugins/memory/store.test.mjs test/plugins/memory/queue.test.mjs test/plugins/memory/architecture.test.mjs` | 0 | 39 项通过，跳过与待办均为 0 |
| `npm exec --yes --package=node@24 -- node --test test/plugins/memory/store.test.mjs` | 0 | CI 所用的 Node 24 上 17 项存储测试通过 |
| `node scripts/check-plugins.mjs`、`node scripts/check-versions.mjs origin/main` | 0、0 | 22 个插件的静态校验与版本检查通过 |
| `coda plugin check plugins/memory`、`coda plugin check plugins/memory --module` | 0、0 | 宿主清单与模块加载检查通过 |
| `npm test`（宿主） | 0 | 2,162 项，2,110 通过，0 失败，0 取消，32 跳过，20 待办 |

首次在受限沙箱运行全仓测试退出 1，`remote-exec` 的集成用例报告 `sandbox-exec: sandbox_apply: Operation not permitted`。通过宿主权限重跑同一条 `npm test` 命令耗时 155 秒，结果见表。
