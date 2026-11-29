# B5.md

# B5 修复复评的四条回归

当前 Work Order 分支为 `agent/58c015ba-6ca3-4180-bff8-6e9626644390`，与需求分支 `dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c` 同从 `3349d3e43c56065f0b7fc3f9aa4b1b4d690373b4` 开始。`git merge-base --is-ancestor cab37367ad19059c83fd94176ff0cced158598cc HEAD` 退出 0。

## 在旧实现上复现

先在五个 memory 测试文件里补入回归用例、替换旧契约断言。此时插件和规约均为起点版本。执行 `node --import ./test/coda-view-loader.mjs --test --test-reporter=tap 'test/plugins/memory/*.test.mjs'`，退出 1。共 93 项，84 通过，9 失败，取消、跳过和待办均为 0。

| 评审项 | 复现与实际结果 | 对应测试名 |
| --- | --- | --- |
| -5 翻页 | 假宿主将两条记忆分成两页，仅按结果清单的必填字段续页，工具报 `invalid_argument`，提示缺少 `digest`。 | 宿主按 wake 清单的必填字段传回完整 next 即可读到末页 |
| -6 损坏后缀 | 四条记忆已有父摘要，第二条二元摘要去掉行尾空格，`forget 0-1` 报 `summary_corrupt`。上层含短记录、指定块只剩短记录也无法丢弃。另构造保留区的定宽坏块 `4-7`，丢弃 `12-13` 却成功，未指出坏块。 | forget 0-1 可丢弃去掉行尾空格的 2-3 和父摘要，按 nap 重建至 done，日志哈希不变<br>树层短记录含换行时读取和追加报损坏，forget 可连同子层和父层后缀一起丢弃<br>forget 可从指定块清除仅剩的短记录，保留此前的完整摘要<br>forget 在任何截断前校验各层保留区，指出应先丢弃的坏块 |
| -7 配置上限 | `PART_CHARS=200001` 在解析阶段报 `config_invalid`。2000 条中文记忆同时配置 `WAKE_LINES=1001`、`PART_CHARS=200001`、`PART_LINES=2001` 后，首个 `wake` 被第一行配置挡住。 | config 的唤醒和分页预算超过上限时取上限<br>三项预算超限时，2000 条中文记忆的 wake 各片、recall、zoom 和 note 均小于 1 MiB |
| -8 目录归一 | 通过工具在 `notes/memory` 写入一条记忆，仅在机器设置的目录末尾加上斜杠，`wake` 报 `memory_dir_invalid`。直接以相同设置调用 `openStore` 也被拒绝。 | 机器目录改写为 notes/memory/ 后，wake 读回已有记忆，开场指令显示同一目录<br>开场指令和 openStore 归一安全相对目录，均拒绝越界和跨平台非法写法 |

## 修法与复测

- **-5 翻页**　清单、Skill 和 README 都指引调用方将整个 `next` 对象作为下一次 `wake` 的输入。`next` 的结果规约要求 `part`、`snapshot`、`digest` 三个字段。假宿主用空参数读首片，再仅按规约的必填字段构造续页输入，读到了第二页原文和 `awake: true`。
- **-6 摘要修复**　`treeDrop` 在持锁期间为每层计算保留边界，按每批至多 256 条解码保留区。保留区的坏记录沿用严格解码器，报错会指出可直接交给 `memory_engine_forget` 的块号。所有层校验通过后，从祖先层向下截掉整个后缀并逐层同步。读和追加仍通过原有的残尾检查。四条记忆的反例实际丢弃 3 个块，依次重建 `0-1`、`2-3`、`0-3` 后返回 `done: true`。丢弃前和重建后 `LOG.txt` 的 SHA-256 同为 `fe3175d4ce2d1e8606938c508c0549fcb7190dc9e36aa1f1a5286fa2479dbe83`。保留区反例准确提示丢弃 `4-7`，报错前后的整棵树快照一致。
- **-7 配置预算**　解析器先校验十进制安全正整数和 `ENTRY_CHARS` 的物理宽度，再将三个预算取到各自上限。实测配置的有效值分别为 1000 行、200000 字节、2000 行。2000 条 560 字节中文记忆的三页 `wake` 结果序列化后为 200828、200840、185615 字节，`recall` 为 116253 字节，`zoom` 为 1179 字节，追加编号 2000 的 `note` 为 9546 字节。
- **-8 目录归一**　开场指令和 `openStore` 共用 `normalizeMemoryDir`。它按原路径检查 `..` 段、绝对路径、反斜杠与 NUL，按归一后的路径检查盘符。测试覆盖末尾斜杠、安全的点段、重复分隔符与首尾空白。机器设置换成 `notes/memory/` 后，工具读回原有的 #0，真实开场脚本在有目录级覆盖时仍显示 `notes/memory/`。

另外在有 300 条记录的 `TREE/2` 上破坏第 257 条，跨越一次读取批次。`forget 598-599` 指出坏块 `512-513`，文件与调用前逐字节相同。按提示丢弃后移除了 44 个块，前 256 条与原字节一致。

## 自检

| 实跑命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `dickda lint` | 0 | 1 项通过 |
| `node .dickda/lints/memory-architecture.mjs` | 0 | R1–R7 全部通过 |
| `node .dickda/lints/memory-architecture.mjs --self-test` | 0 | 79 个测试种子全部符合预期 |
| `node --import ./test/coda-view-loader.mjs --test 'test/plugins/memory/*.test.mjs'` | 0 | 93 项全部通过，失败、取消、跳过和待办均为 0 |
| `node --test test/plugins/memory/service.test.mjs` 连跑 25 次 | 0 | 25/25 轮，每轮 26 项全部通过 |
| `bash .dickda/verifiers/memory-code.sh` | 0 | 13700 项黄金表逐块比对通过，脚本内另跑 25 轮服务测试全部通过 |
| `npm test` | 0 | 全仓 2196 项，2164 通过，32 跳过，失败、取消与待办均为 0。用宿主环境运行 macOS 子沙箱集成用例 |
| `node scripts/check-plugins.mjs` | 0 | 22 个插件的清单与工作流通过 |
| `node scripts/check-versions.mjs origin/main` | 0 | 改动插件的版本检查通过 |
| `coda plugin check plugins/memory --module` | 0 | 12 项通过，登记的 6 个操作与清单一致 |
