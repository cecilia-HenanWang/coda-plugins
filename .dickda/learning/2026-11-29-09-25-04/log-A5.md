# A5.md

# A5 · 复位盲测环境并把每轮复位写进规约

- 角色：architect / senior（claude-sdk · claude-opus-5-5 · xhigh）
- 分支：`agent/626f86cc-fcb0-4081-ab46-e2fd4ab15a33`。起点 `de44e2a88484f80fab85936e3e950a4fe6d1b482`，与需求分支 `dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c` 在 origin 上的 HEAD 相同。
- 机器：macmini（本机，`coda://machines/49057de5-4a09-465b-af32-2c3bc655bfab`），Coda 预览版后端，数据目录 `~/.coda-preview/data`。
- 上一轮停在开工前核对，证据在 `/Users/leavan/.coda-preview/data/uploads/dickda-memory-de44e2a-y26zquda/00-preflight.log`。

## 0. 复位前的现场（2026-11-29 09:18:33 +0800）

与上一轮 preflight 记的四处偏离一致，只有第 (4) 条在本单开工前已经自己好了：

| # | 偏离 | 现场 |
| --- | --- | --- |
| 1 | `R/.memory` 未跟踪 | `?? .memory/`；`LOG.txt` 49200 字节，`TREE/` 下有 2、4、8、16、32；没有 `R/.memory.bak` |
| 2 | 插件层 `memory.wakeLines` | `{"memory.wakeLines":{"value":8}}` |
| 3 | R 目录层覆盖 | 1 行：`ead945df-…|memory|0|{"memory.enabled":{"value":true}}` |
| 4 | 装着的提交 | 已经自动更新到 `de44e2a…`（`previous` 为 `9a28404…`）。`plugin-versions/memory/de44e2a…` 目录建于 09:16:44，就是「自动更新插件」换版的时刻 |

## 1. 复位

### 1a. 移走 `R/.memory`（09:19:12）

```
$ K=/Users/leavan/.coda-preview/data/uploads/dickda-memory-reset-20261129-091912
$ mkdir "$K"
$ (cd R && shasum -a 256 .memory/LOG.txt .memory/TREE/*) > "$K/memory-before-move.sha256"
8ceeecfe005b3d14b7bb7c3d675fa881e65caaa3c8980576dd3e86a096449267  .memory/LOG.txt
90f341e41cbfe00d014b48623580ceef643fce9503cf8770899a1ac4e1bdc027  .memory/TREE/16
6cdcdab3d14340682e9534eb5520a4dba5833dedbc1152bf0141e69b65226ae4  .memory/TREE/2
76290fed287c19312fe87d011d9a3219d0ad9ee830d5040529c67d974b507a1c  .memory/TREE/32
a867abeb1adbe53356b558a523526c87e5f21640476490981974e2d955e86a25  .memory/TREE/4
d63b95b008cfefd37eccadfad6b2665968beb789e7508af137b922f36efb9f68  .memory/TREE/8
$ mv R/.memory "$K/.memory"
moved
$ (cd "$K" && shasum -a 256 -c memory-before-move.sha256)
.memory/LOG.txt: OK
.memory/TREE/16: OK
.memory/TREE/2: OK
.memory/TREE/32: OK
.memory/TREE/4: OK
.memory/TREE/8: OK
$ git -C R status --porcelain
[exit 0]
```

留存目录里有：`.memory/`（原样）、`memory-before-move.sha256`、`99-reset-preflight.log`（第 3 节的核对输出）。

### 1b. 清除两处设置覆盖（`change-setting`，用户点了「应用」）

| 运行 | 层 | 输入 | 结果 |
| --- | --- | --- | --- |
| `0b489d38-cc71-4bf8-a33a-325947687c31`（09:19:30–09:19:44） | 插件层 | `plugin=memory`，`setting=memory.wakeLines`，`value=null`，`machines=49057de5-…` | `applied`；macmini `written`，`layer` 为 `null`，解析值 `96` |
| `02bb98f1-670c-42a0-a770-b12ae79775da`（09:19:46–09:19:56） | R 目录层 | `plugin=memory`，`setting=memory.enabled`，`value=null`，`project=/Users/leavan/work/research/memory-verify-R` | `applied`；macmini `written`，`layer` 为 `null`，解析值 `false` |

没有直接写 `product.sqlite`，也没有调后端接口。

为什么目录层要写 `null`，不能只把开关拨成关：本机后端 `runtime/b08b853c…/src/components/plugins/plugins.mjs` 的 `setProject`，只有在 `settings` 为空、且没有 `disabled` 时，才 `DELETE FROM project_plugins`。`plugin-rules.mjs` 的 `patchSettings` 对 `null` 才删键，对 `false` 照常存成 `{"value":false}`。所以写成 `false`，那一行还在，核对第 4 条是 `1`。插件层同理：写成 `96` 会留下 `{"memory.wakeLines":{"value":96}}`。规约「每轮开工前复位」第 2 步据此写明「清除这一层，不是写成默认值」。

## 2. 插件跟上需求分支

不需要手动点「更新」，自动更新已经换过去了（见第 0 节）。核对：

```
$ git fetch -q origin dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c
$ git rev-parse origin/dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c HEAD
de44e2a88484f80fab85936e3e950a4fe6d1b482
de44e2a88484f80fab85936e3e950a4fe6d1b482
$ git rev-parse de44e2a:plugins/memory HEAD:plugins/memory
548e975acac187d9d03f9feb576bec57554adbaf
548e975acac187d9d03f9feb576bec57554adbaf
```

本单的提交只改 `.dickda/verifiers/memory-agent.md` 和本日志，`plugins/memory` 树不变。合进需求分支后插件会再自动换一次，树仍是 `548e975…`。

### 观察：R 里的 Skill 链接还指着旧版本

`R/.claude/skills/research-memory` 和 `R/.agents/skills/research-memory` 仍指向 `plugin-versions/memory/9a28404…/skills/research-memory`。这个旧目录还在，内容与 `de44e2a` 只差 A4 改的那一行「预算极小时可能超出几行」。

- 后端 `src/adapters/launch.mjs` 的注释写明「every session links them」：每开一个会话，`reconcile()` 都按当前安装重铺 `.git/coda-skills` 里记的链接。所以下一轮在 R 开会话时会换成 `de44e2a` 的 Skill。
- 本单没有在 R 里开会话，这一点没有实测。`ls -la R` 不显示链接目标，开工前核对不受影响。
- 建议 Verifier 在场景 2 第 3 步的会话里留意 Skill 文案：应有「预算极小时可能超出几行」。

## 3. 开工前核对（规约原样逐条执行，2026-11-29 09:20:12 +0800，`V` 为本工作树）

```
# 2026-11-29 09:20:12 +0800  V=/Users/leavan/.coda-preview/data/worktrees/626f86cc-fcb0-4081-ab46-e2fd4ab15a33（HEAD de44e2a88484f80fab85936e3e950a4fe6d1b482）
# 1. 研究仓
$ git -C "$R" rev-list --count HEAD
1
[exit 0]

$ git -C "$R" status --porcelain
[exit 0]

$ ls -la "$R"
total 0
drwxr-xr-x   5 leavan  staff  160 Nov 29 09:19 .
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:26 ..
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:43 .agents
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:43 .claude
drwxr-xr-x  13 leavan  staff  416 Nov 29 09:20 .git
[exit 0]

# 2. 装着的来源
$ sqlite3 -readonly "$DB" "select source_json from plugins where id='memory'"
{"commit":"de44e2a88484f80fab85936e3e950a4fe6d1b482","kind":"git","path":"plugins/memory","previous":"9a28404822154615f038e1a263750513d111f2f9","ref":"dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c","repo":"https://github.com/coda-console/coda-plugins.git"}
[exit 0]

C=de44e2a88484f80fab85936e3e950a4fe6d1b482

# 3. 装着的就是待验证的
$ git -C "$V" cat-file -e "$C" 2>/dev/null || git -C "$V" fetch -q origin dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c
[exit 0]

$ git -C "$V" rev-parse "$C:plugins/memory" HEAD:plugins/memory
548e975acac187d9d03f9feb576bec57554adbaf
548e975acac187d9d03f9feb576bec57554adbaf
[exit 0]

# 4. 设置没改过
$ sqlite3 -readonly "$DB" "select settings_json from plugins where id='memory'"
{}
[exit 0]

$ sqlite3 -readonly "$DB" "select count(*) from project_plugins pp join projects p on p.id = pp.project_id where pp.plugin_id='memory' and p.root_path='$R'"
0
[exit 0]

# 5. R 已登记为目录
$ sqlite3 -readonly "$DB" "select name, provider, deleted from projects where root_path='$R'"
memory-verify-R|path|0
[exit 0]

# 6. 引擎记录
$ coda resources list memory-1engine-21
研究记忆引擎（memory-1engine-21）
  coda://memory-1engine-21/048be08a-5f22-40c0-ac40-2adab5416034  macmini · 就绪 · 0 · 本机
[exit 0]
```

六条全部符合：
- 1：`1`、空、只有 `. .. .agents .claude .git`；
- 2：来源是 coda-plugins · `plugins/memory` · 需求分支，`C=de44e2a`；
- 3：两行树相同；
- 4：`{}` 与 `0`；
- 5：`memory-verify-R|path|0`；
- 6：恰 1 条，macmini。上一轮这里显示 `· 1 ·`，是 R 目录层开着时的 projects 数；清掉以后回到 `0`。

插件页截图（版本 `0.2.0 · Git`、三项设置标「默认」、来源提交号）本单没有补拍，留给 Verifier 按「前置状态」第 1 条在界面上核对。来源提交号应为 `de44e2a`，本单提交合进需求分支以后是那个新提交。

## 4. 规约修订（`.dickda/verifiers/memory-agent.md`）

- 「前置状态」里、「开工前核对」之前，新增「每轮开工前复位（派工方做）」，分四步：
  1. 移走 `R/.memory` 留存，带校验和；上一轮 7a 留下的 `.memory.bak` 一并移走；
  2. 用 `change-setting` 写 `null`，或在设置页点「恢复默认」，清除两处覆盖，并写明为什么不能只拨开关、也不能写回 `96`；
  3. 插件跟上分支：用「检查更新」「更新」或等自动更新，然后按树核对；
  4. 跑「开工前核对」。

  末尾写明：复位由派工方负责。Verifier 查出上一轮的遗留时，照规则停下，原因写「派工方未复位」，不记实现的 `must`。
- 「结论怎么写」之后、「验收结束后的清理」之前，新增「本轮收尾复位（Verifier 做）」：
  - 七个场景做完、证据存好以后做；中途停下的轮次也做。
  - 三步：把 `R/.memory` 带校验和移进本轮证据目录 `E`；把场景 2、5 改过的目录层 `memory.enabled` 和插件层 `memory.wakeLines` 清回默认；再跑一遍「开工前核对」，存进 `E`。
  - 写明这是归还环境，不是改装环境。
- 「验收结束后的清理」跟着改了三处，免得与新流程互相矛盾：
  - 开头改成「Verifier 只做上一节的收尾复位」；
  - 第 1 条注明收尾复位已清回默认，没做成才由派工方补；
  - 第 3 条「保留」改成：`.memory` 已移进证据目录，`R` 留给下一轮复位后接着用，只移走、不直接删。原来写的是「下次另建空仓、不要在 R 上删 `.memory` 凑空仓」，与本单「每轮在 R 上复位」的做法冲突。
- 「规则」与七个场景（含「结论怎么写」）一字未改，比对方法见第 5 节。
- 新写的命令片段在本机实测过：`find … | sort -k2` 的校验和在留存目录上 `shasum -c` 全 OK；树比对片段打印两行 `548e975…`。

## 5. 自检

```
$ git diff -U0 .dickda/verifiers/memory-agent.md | grep '^@@'
@@ -35,0 +36,48 @@
@@ -212,0 +261,29 @@ coda resources list memory-1engine-21
@@ -215 +292 @@ coda resources list memory-1engine-21
@@ -217,2 +294,2 @@ Verifier 不做这些。等证据归档、需求有了结论，再由派工方
@@ -224 +301 @@ Verifier 不做这些。等证据归档、需求有了结论，再由派工方
$ diff <(git show HEAD:.dickda/verifiers/memory-agent.md | awk '/^## 场景 1 /{f=1} /^## 本轮收尾复位|^## 验收结束后的清理/{f=0} f') <(awk '同上' .dickda/verifiers/memory-agent.md)
SCENARIOS+结论 UNCHANGED
$ diff <(… '## 规则' 到 '## 前置状态' …)
规则 UNCHANGED
$ dickda lint
{"passed": true, "total": 1, "failed": 0, … ".dickda/lints/memory-architecture.mjs" … "memory 架构规则 R1–R7 全部通过"}
$ git diff --stat
 .dickda/tasks/logs/A5.md          | 173 +++++
 .dickda/verifiers/memory-agent.md |  85 +++++-
 2 files changed, 254 insertions(+), 4 deletions(-)
```

没有改 `plugins/**`、`test/**`、`.dickda/lints/**`。本单只改文档，没有跑 `npm test`。
