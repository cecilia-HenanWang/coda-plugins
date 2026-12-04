# A1.md

# Investigation · A1

<!-- dickda-execution {"runId":"7f4532b0-1a04-4186-a682-c12bbf1c220c","round":1,"session":"0578812d-3bfc-45ea-adc2-517645c49326","head":"4a6943b49a80628dc372f6ff97355f43a55cb482"} -->

## Execution · 7f4532b0-1a04-4186-a682-c12bbf1c220c · round 1

- Run ID：7f4532b0-1a04-4186-a682-c12bbf1c220c
- Work Order：A1
- 工种/级别：architect/senior
- 标题：memory 0.2.0 骨架、清单、L2 规则与黄金表
- Session：0578812d-3bfc-45ea-adc2-517645c49326
- Base：703f1190980e1d6ac8948913bd89dbcf32de9900
- Commit：4a6943b49a80628dc372f6ff97355f43a55cb482
- 集成状态：landed
- exitCode：0
- signal：none
- failureKind：none

### Diff 统计
.dickda/knowledge/Index.md                         |     2 +
 .dickda/knowledge/memory-optmem.md                 |    30 +
 .dickda/lints/memory-architecture.mjs              |   445 +
 .dickda/project.json                               |     4 +-
 .dickda/project.md                                 |    49 +
 .dickda/verifiers/gen-cover-golden.py              |   145 +
 .dickda/verifiers/memory-agent.md                  |   174 +
 .dickda/verifiers/memory-code.sh                   |    49 +
 .dickda/verifiers/memory-cover-golden.mjs          |    42 +
 .../memory/.coda/workflows/memory-sync-merged.bpmn |    31 -
 plugins/memory/.coda/workflows/memory-sync.bpmn    |    36 -
 plugins/memory/README.md                           |    89 +-
 plugins/memory/lib/card.mjs                        |   128 -
 plugins/memory/lib/definitions.mjs                 |    46 +-
 plugins/memory/lib/mnemon.mjs                      |   204 -
 plugins/memory/lib/optmem.mjs                      |   160 +
 plugins/memory/lib/queue.mjs                       |    35 +-
 plugins/memory/lib/repo-cards.mjs                  |   330 -
 plugins/memory/lib/service.mjs                     |   329 +-
 plugins/memory/lib/settings.mjs                    |    59 +-
 plugins/memory/lib/store.mjs                       |   154 +
 plugins/memory/lib/sync.mjs                        |   191 -
 plugins/memory/main.mjs                            |    40 +-
 plugins/memory/package.json                        |   342 +-
 plugins/memory/scripts/instructions.mjs            |    28 +-
 plugins/memory/scripts/setup.mjs                   |    95 -
 plugins/memory/scripts/sync-project.mjs            |    53 -
 plugins/memory/skills/research-memory/SKILL.md     |    49 +-
 test/plugins/memory/architecture.test.mjs          |    10 +
 test/plugins/memory/card.test.mjs                  |   111 -
 test/plugins/memory/fake-mnemon.mjs                |    85 -
 test/plugins/memory/fixtures/cover-golden.json     | 13719 +++++++++++++++++++
 test/plugins/memory/helpers.mjs                    |    12 -
 test/plugins/memory/instructions.test.mjs          |   122 +-
 test/plugins/memory/main.test.mjs                  |   471 +-
 test/plugins/memory/mnemon.test.mjs                |   330 -
 test/plugins/memory/optmem.test.mjs                |    14 +
 .../memory/{lock-child.mjs => queue-child.mjs}     |     0
 test/plugins/memory/queue.test.mjs                 |   143 +
 test/plugins/memory/repo-cards.test.mjs            |   433 -
 test/plugins/memory/service.test.mjs               |   360 +-
 test/plugins/memory/store.test.mjs                 |    13 +
 test/plugins/memory/sync.test.mjs                  |   731 -
 43 files changed, 15612 insertions(+), 4281 deletions(-)

### 验证结论
按预期是红灯的有两个：`memory-code.sh`（停在「测试里还有 todo」）和 `memory-cover-golden.mjs`（`cover` 未实现）。

## 与任务书不同的地方

1. **`memory-code.sh` 不含全仓 `npm test`**。dickda 给每个验证脚本 180 秒，全仓 `npm test` 四次实测 148–182 秒，放不进去。它改放在 `verifyCommands`（每条 300 秒），其余命令都在脚本里。我在临时工作树里用草稿实现走通了整条 `dickda verify --track code`：规则 1/1、验证 3/3，共 168 秒。
2. **多了 R7 签名锁定**。三个引擎模块的导出集合与参数表逐字核对，`definitions.mjs` 核对导出名。规则另带 `--self-test`：种入 79 处违规，逐条确认被对应规则抓到。
3. **多了两个红灯靶子**。`memory-cover-golden.mjs` 独立核对 `cover` 与黄金表逐块相等；`memory-code.sh` 要求 memory 的测试里不留 todo / skip，占位测试混不过第三阶段。
4. **memory 下多一个 `queue.test.mjs`**。`queue.mjs` 原有的锁测试都在要删的 `sync.test.mjs` 里，我迁了过来并补上凭证的断言。子进程脚本改名 `queue-child.mjs`；`lock-child.mjs` 在删除清单里，B3 的并发子进程脚本也要另起名字。
5. **黄金表里 2 的幂取到 2^53−1**，块序列用游程 `[指数, 个数]` 编码。大数能拦住 32 位位运算的移植错误；照上游逐步直译的 JS 已验证 13700 项全部相等（草稿未入库）。

## PLAN 没写死、由我定下的契约

Builder 会照这些实现，不认可的请现在指出：

- 记忆目录里的条目类型不对（如 `LOG.txt` 是符号链接）报 `store_corrupt`；悬空符号链接报 `memory_dir_outside`。
- `normalizeMemoryDir` 原样迁入，抛的错不带 code，由 `openStore` 转成 `memory_dir_invalid`。
- 一切校验先于改动：报 `store_corrupt` 时文件逐字节不变。
- `wake` 的 `total` 是当前条数，`snapshot` 是渲染用的条数；`blocked.block` 是最旧的缺摘要块。
- `recall` 的 `limit` 缺省 200。
- `note` 写下之后才发现的问题照常抛错，但消息以「已记为 #id，不要重记」开头，避免重复记录。
- 锁凭证是冻结对象，`held` 只读。
- 清单里的 result schema 是严格的（不允许多余字段）。

## 需要人确认的一件事

上游 OptMem 在基准提交没有许可证文件，README 里也没有许可声明。所以我没把上游代码存进仓库，生成脚本按提交号现取并核对 SHA-256。「照上游算法移植」是否需要先取得授权，L5 没有列，请拍板。

## 其他

- `main.mjs`、`instructions.mjs`、README、`SKILL.md` 都是能加载、不违反规则的最小形态，正文留给 B2 / B3。
- 根 `README.md` 的 memory 一行没动，归 B2。

### Findings
[]
