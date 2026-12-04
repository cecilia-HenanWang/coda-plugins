# B3.md

# B3 · 记忆服务与宿主适配

## 基线

- Coda 分配的本地 Work Order 分支为 `agent/964d4dea-04c7-48e9-82ab-f02e606d5991`，起点与需求分支 `dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c` 同为 `a42f98a`。`git merge-base --is-ancestor cab37367ad19059c83fd94176ff0cced158598cc HEAD` 退出 0。
- 在该起点直接调用 `wake` 抛出 `not_implemented`，进程退出 1。`node --test test/plugins/memory/service.test.mjs test/plugins/memory/main.test.mjs` 退出 0，其中 16 项都是待办，实际通过 0 项。

## 实验与结果

- 在两片之间追加第六条记录，后两片仍按五条的快照渲染，只在最后一片返回该快照的压缩提示。64 条记录共提交 63 次摘要，每一步都核对块、剩余数及逐行正文。
- 在真实的树层取到文件长度后追加另一写方的完整记录。`nap` 经存储层的长度比对返回 `raced`，保留对方的字节并提示下一块。用相同时序截短半边摘要时得到 `summary_corrupt`。
- 分别破坏定宽日志和摘要，验证写入已经生效时保留原错误码，返回的消息写明已追加的编号、已保存或已丢弃的摘要。级联重建前后校验原始日志的 SHA-256。
- 对仓库及其旁边的锁目录取路径、修改时间、文件 SHA-256 快照，覆盖空目录和带残尾的已有库。检索覆盖 5,000 条，进程内和跨进程并发合计 150 条，每个返回编号均与对应磁盘记录逐条核对。
- 六个工具经仓库共用假宿主调用，输入和结果均由清单 schema 校验。Git worktree 与主检出共用项目 ID，两处独立读写，记录的项目计数为 1。
- 在设置文件换名前暂停，工具和文件均读到旧目录，临时文件已含完整新值。换名失败后继续使用旧值，恢复后按通知顺序保存。宿主退避重试用手动触发的计时器检查间隔、上限和恢复后的重置。
- 发布在途用例首跑发现 Node mock 的 `calls` 返回访问时的快照。将断言移到实际观察点读取 `callCount()` 后，service 与 main 合计 26 项通过，退出 0。
- 在日志追加后让项目锁清理返回 `EIO`，最初只返回了清理失败消息。把写入结果记录在整个持锁操作的错误处理范围内后，同一用例从退出 1 变为 0，原文可读，错误保留 `EIO` 和「已记为 #0，不要重记」。
- 暂停设置换名后调用 `deactivate`，复现了停用先于写入结束。停用现在撤销处理函数、监听和重试计时器，等待已经开始的设置保存及记录发布。对两项操作分别放行的用例通过。

## 自检命令

| 命令 | 退出码 | 实测结果 |
| --- | --- | --- |
| `dickda lint` | 0 | 1 项规则通过 |
| `node .dickda/lints/memory-architecture.mjs` | 0 | R1–R7 全部通过 |
| `node --import ./test/coda-view-loader.mjs --test 'test/plugins/memory/*.test.mjs'` | 0 | 78 项通过，失败、取消、跳过、待办均为 0。在 Node 26.8.2 和 CI 同主版本的 Node 24.21.0 上分别实跑 |
| `for i in $(seq 25); do node --test test/plugins/memory/service.test.mjs \|\| exit 1; done` | 0 | 连续 25 轮，每轮 17 项通过 |
| `bash .dickda/verifiers/memory-code.sh` | 0 | 79 个规则自检样本、13,700 个黄金表样本、78 项测试及脚本内的 25 轮并发复验均通过 |
| `npm test` | 0 | 2,181 项中 2,149 项通过、32 项跳过，失败、取消、待办均为 0，耗时 137.8 秒 |
| `node scripts/check-plugins.mjs` | 0 | 22 个插件的清单和工作流通过 |
| `node scripts/check-versions.mjs origin/main` | 0 | 改动插件版本检查通过 |
| `coda plugin check plugins/memory` | 0 | 10 项通过，模块加载另验 |
| `coda plugin check plugins/memory --module` | 0 | 12 项通过，实际加载并登记 6 个操作 |

全仓测试需要在宿主运行。受限环境中单独探测 `sandbox-exec` 返回 71 和 `sandbox_apply: Operation not permitted`。

一次全仓复验中，`test/plugins/claude/native-permissions.test.mjs` 清理临时 `config/sessions` 遇到 `ENOTEMPTY`。核对进程树后结束了该用例驻留的进程，该轮退出 1，其余用例均无失败。宿主单独执行 `node --import ./test/coda-view-loader.mjs --test test/plugins/claude/native-permissions.test.mjs` 退出 0。随后在相同源码上从头运行 `npm test`，该用例和全仓均通过。
