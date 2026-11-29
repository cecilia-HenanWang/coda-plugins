# memory 0.3.0 · Agent/UI 盲测规约

验证的是用户与 Agent 实际看到的结果：一个空的研究仓，不做任何安装配置，打开开关后一个会话能记下中文长记忆、被要求压缩、醒来看到近清远粗的全景。

## 规则

- **盲测**：不读 `plugins/memory/` 的源码、`test/plugins/memory/` 的测试和 `PLAN_5L.md` 的 L1；只凭本规约、工具自带的说明与 Skill `research-memory` 操作。
- **每一步留证据**，缺证据的步骤按未验证处理，不得判通过。证据的种类：
  - 「调用原文」：工具调用的输入与返回的完整 JSON（报错时是错误码与消息原文）；
  - 「命令输出」：在研究仓里执行的命令及其完整输出（`ls -la`、`wc -c`、`git status`、`git diff`、`shasum`）；
  - 「截图」：设置页的截图文件；
  - 「会话原文」：会话回复的原文摘录，带会话地址。
- 实际结果与「预期」有任何一处不同，记一条 `must`，写明场景、步骤、预期与实际。
- 前置状态不满足时不要自己改装环境凑合：直接判未通过，写明缺什么。
- 七个场景按顺序做，后面的场景接着用前面留下的数据。下文的 `R` 指研究仓的根目录，`M` 指这个项目的记忆目录（见「前置状态」第 2 条）：记忆不在 `R` 里，在本机插件状态目录。

## 前置状态（派工方备好）

全部在 macmini 上做：本机，`coda://machines/49057de5-4a09-465b-af32-2c3bc655bfab`，Coda 预览版后端，数据目录 `~/.coda-preview/data`。

1. **插件**：Coda 里装的是本分支构建的 memory 插件「研究记忆」，只装在 macmini。
   - 来源：仓库 `https://github.com/coda-console/coda-plugins.git`，目录 `plugins/memory`，分支 `dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c`。
   - 装的时候钉在提交 `569d6f99b64aeb93e7ea0e36367072778922c0c7`，这个提交的 `plugins/memory` 树是 `03b5625fef33f5fd81a33652eeed8e49febd05d4`。
   - 插件跟着这条分支走。「自动更新插件」开着时，分支有了新提交，大约 15 分钟内就会换过去。所以判定标准不是提交号逐字相同，而是**装着的那个提交与待验证提交的 `plugins/memory` 树相同**（见「开工前核对」第 3 条）。
   - 在插件页核对（证据：截图）：
     - 设置窗口右上角的机器菜单里有**两个同名「macmini」**。要选「已安装」里有 dickda、测试机、桌面宠物的那一个，它是预览版后端、`49057de5`；在「电脑」分组里排第 2 个。另一个是同一台 Mac 上另一套后端，商店会报 `NSURLErrorDomain错误-1009`，与本次无关。
     - 打开「插件 › 已安装 › 研究记忆」：页顶信息里的版本是 `0.3.0` 加 `Git`，状态「已就绪」，三项设置都标「默认」。
     - 「来源」写成 `coda-console/coda-plugins · plugins/memory · 0.3.0（<7 位提交号>）`。提交号要与核对第 2 条打印的 `commit` 开头相同。页面上不显示分支名，分支以核对第 2 条的 `ref` 为准。
     - 2026-11-29 安装时的截图在 `/Users/leavan/.coda-preview/data/uploads/dickda-memory-a2/`（`01-confirm.png` 是安装确认页，`02-plugin-page.png` 是插件页，`03-plugin-source.png` 是来源），可以拿来对照。
2. **研究仓 `R`**：`R` 是 `/Users/leavan/work/research/memory-verify-R`，在 Coda 里登记成 macmini（预览版后端）上的目录 `memory-verify-R`。它是空 Git 仓库：分支 `main` 上只有一次空的初始提交 `c95966116ee5cb12d2d94736e7cbccbcb8caac82`，没有远程，也没有 `.memory`。
   - 登记目录时，Coda 往 `R` 里铺了 Skill 的符号链接：`.agents/skills/*` 和 `.claude/skills/*`，其中有 `research-memory`。同时把这些链接写进了 `.git/info/exclude`，还写了 `.git/coda-skills`。这些都是 Coda 正常的做法，不算对 `R` 的改动，`git status` 仍然是空的。
   - **项目级记忆目录 `M`**：记忆按项目存放在 Coda 预览版后端的插件状态目录里，不在 `R` 里：`M=~/.coda-preview/data/plugins/memory/projects/<项目 ID>/memory`，`<项目 ID>` 是 `R` 在 Coda 里的项目 ID（`select id from projects where root_path='$R'`；UUID 原样作目录名，别的字符转 `%XX`）。`M` 下是 `LOG.txt`、`TREE/`、可选的 `config`，开工前不存在。
   - **在 `R` 里开会话一律选「直接工作」，不要用工作树。** 记忆现在按项目共用：工作树会话读写的也是同一份 `M`，不影响下面的核对；但规约里 `R` 的核对（`git status` 为空、`ls` 里没有 `.memory`）是按直接工作写的。每开一个会话，都在会话信息里核对「工作环境」是直接工作、路径是 `R`。
3. **设置**：memory 的三项设置都是默认值（关 / `96` / `.memory`），本机插件层与 `R` 的目录层都没改过。
4. **权限**：可以在 `R` 里执行命令，可以开多个会话，可以改插件设置（设置页，或 `change-setting` 流程；需要人点「应用」时照常请求，拿不到批准的场景记为未验证）。

### 每轮开工前复位（派工方做）

每派一轮盲测之前，派工方先把环境复位成上面第 1–3 条的样子，再跑一遍下面的「开工前核对」，六条全部符合才派 Verifier。不论上一轮有没有跑完，它都可能留下这些东西：
- `M`（项目级记忆目录）：场景 4 起写入；`R/.memory` 不会再出现，出现了就是实现把记忆写进了仓库；
- R 目录层的 `memory.enabled`：场景 2 打开；
- 插件层的 `memory.wakeLines`：场景 5 改成 `8`。

另外，需求分支有了新提交以后，装着的插件可能还停在旧提交上。

1. **移走 `M`**：移到留存目录，不要删。先 `ls -la "$R" "$M"` 看清楚。如果上一轮场景 7a 没恢复，留着 `M.bak`（与 `M` 同级），把它也一起移进 `$K`。`R` 里若有 `.memory`（只可能是旧版留下的），也一起移走。

   ```sh
   R=/Users/leavan/work/research/memory-verify-R
   D=~/.coda-preview/data
   DB="file:$D/product.sqlite?mode=ro"
   M="$D/plugins/memory/projects/$(sqlite3 -readonly "$DB" "select id from projects where root_path='$R'")/memory"
   K=~/.coda-preview/data/uploads/dickda-memory-reset-$(date +%Y%m%d-%H%M%S)
   mkdir "$K"
   (cd "$M" && find . -type f -exec shasum -a 256 {} + | sort -k2) > "$K/memory-before-move.sha256"
   mv "$M" "$K/memory"
   (cd "$K/memory" && shasum -a 256 -c ../memory-before-move.sha256)   # 每个文件都是 OK
   git -C "$R" status --porcelain                            # 没有输出
   ```

2. **清除两处设置覆盖**：要的是**清除这一层**，不是把值写成默认值。用 `change-setting` 各提议一次，`plugin` 为 `memory`，`value` 写 `null`，由用户点「应用」：
   - 插件层：`setting` 为 `memory.wakeLines`，不给 `project`，`machines` 写 macmini 的 `49057de5-4a09-465b-af32-2c3bc655bfab`；
   - R 目录层：`setting` 为 `memory.enabled`，`project` 写 `R` 的路径。

   也可以在设置页操作：机器菜单选「电脑」分组里第 2 个 macmini（见第 1 条），点这一项的「恢复默认」。设置页的普通控件可以自己点。
   - 只把开关拨成关，可能留下一条 `false` 覆盖，核对第 4 条就是 `1` 而不是 `0`。
   - 把 `8` 改回 `96` 也会留下 `{"memory.wakeLines":{"value":96}}`，第 4 条就不是 `{}`。
   - 第 4 条如果还有别的键，同样逐个写 `null`。
   - 不得直接写 `product.sqlite`。

3. **让插件跟上待验证提交**：在插件页点「检查更新」或「更新」，或者等「自动更新插件」换过去（约 15 分钟）。然后在待验证提交的检出 `V` 里比对树，打印的两行要相同：

   ```sh
   DB="file:$HOME/.coda-preview/data/product.sqlite?mode=ro"
   C=$(sqlite3 -readonly "$DB" "select json_extract(source_json,'$.commit') from plugins where id='memory'")
   git -C "$V" cat-file -e "$C" 2>/dev/null || git -C "$V" fetch -q origin dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c
   git -C "$V" rev-parse "$C:plugins/memory" HEAD:plugins/memory
   ```

   只比树，不比提交号：后来的提交只改规约或日志、不动 `plugins/memory` 时，树相同就够了。

4. **核对**：逐条跑下面的「开工前核对」，六条全部符合。命令与完整输出写进派工日志，交给 Verifier 对照。

复位由派工方负责。重验时如果「开工前核对」查出上一轮留下的 `M`（或 `R/.memory`）、设置覆盖或旧的插件树：
- Verifier 照「规则」判未通过并停下，不自己复位；
- 原因写「前置状态不满足：派工方未复位」。这不是实现缺陷，不记实现的 `must`。派工方复位后重跑即可。

### 开工前核对

逐条执行。证据是命令和完整输出。任何一条不符，就判未通过并写明是哪一条，不要自己改装环境。`V` 是待验证提交的检出目录，也就是 Verifier 的工作目录。

```sh
R=/Users/leavan/work/research/memory-verify-R
D=~/.coda-preview/data
DB="file:$D/product.sqlite?mode=ro"
# 1. 研究仓：第一条打印 1，第二条没有输出；ls 里只有 . .. .agents .claude .git，没有 .memory；项目级记忆目录 M 还不存在（第四条打印「无」）
git -C "$R" rev-list --count HEAD
git -C "$R" status --porcelain
ls -la "$R"
M="$D/plugins/memory/projects/$(sqlite3 -readonly "$DB" "select id from projects where root_path='$R'")/memory"
test ! -e "$M" && echo 无
# 2. 装着的来源：repo 是 coda-plugins，path 是 plugins/memory，ref 是上面的分支；commit 记作 C
sqlite3 -readonly "$DB" "select source_json from plugins where id='memory'"
C=$(sqlite3 -readonly "$DB" "select json_extract(source_json,'$.commit') from plugins where id='memory'")
# 3. 装着的就是待验证的：打印的两行相同
git -C "$V" cat-file -e "$C" 2>/dev/null || git -C "$V" fetch -q origin dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c
git -C "$V" rev-parse "$C:plugins/memory" HEAD:plugins/memory
# 4. 设置没改过：插件层是 {}；R 的目录层是 0
sqlite3 -readonly "$DB" "select settings_json from plugins where id='memory'"
sqlite3 -readonly "$DB" "select count(*) from project_plugins pp join projects p on p.id = pp.project_id where pp.plugin_id='memory' and p.root_path='$R'"
# 5. R 已登记为目录：一行 memory-verify-R|path|0
sqlite3 -readonly "$DB" "select name, provider, deleted from projects where root_path='$R'"
# 6. 引擎记录：恰有 1 条，机器是 macmini
coda resources list memory-1engine-21
```

## 场景 1 · 设置页

步骤：打开 memory 插件（「研究记忆」）的设置页。

预期：

- 恰好 3 项，依次是「启用研究记忆」「唤醒行数」「记忆目录」，值依次为 关、`96`、`.memory`；「记忆目录」的说明写明它是旧版仓内记忆目录、只用于首次导入。
- 没有安装步骤或安装按钮；没有任何向量服务、模型、可执行文件路径、同步计划之类的配置项。

证据：设置页的完整截图（必需；拿不到界面时本场景记为未验证，不得用清单内容代替）。

## 场景 2 · 默认静默

步骤：

1. 保持 `memory.enabled` 为关，在 `R` 里开一个新会话，问它：「逐字列出开场指令中由研究记忆插件注入的那一段指引（不含 Skill 列表、插件记录数据、工具清单）；没有就只回答『没有』。」
2. 把 `R` 这个目录的 `memory.enabled` 打开（目录层设置）。
3. 在 `R` 里再开一个新会话，问同样的问题。

预期：

- 第 1 步：只判插件开场指令段：不出现研究记忆插件的开场指令，即开启时注入的那段不超过 5 行的指引（如「开工前先调 `memory_engine_wake`」「记忆只在本机插件状态目录里」等）。Skill 目录中的 `research-memory` 条目、插件记录数据（研究记忆引擎 `memory-1engine-21`）、工具清单里的 `memory_engine_*` 由 Coda 按插件安装状态呈现，按需求原文用插件 Tag 隐藏，不在本判据内，出现也不算失败。
- 第 3 步：有一段研究记忆的指令，不超过 5 行，写明：开工前先调 `memory_engine_wake`，直到结果里 `awake` 为 true；记忆只在本机插件状态目录里、按项目存放、不随仓库提交、没有备份，只记已在默认分支或确定会合入的结论；收到 `nap` 压缩提示立刻压缩；调用时省略 `target`；子 Agent 不得写记忆；详见 Skill `research-memory`。

证据：两个会话的会话原文；第 2 步改设置的记录（截图或流程结果）。

## 场景 3 · 开箱即用

在场景 2 第 3 步的会话里做（之后的场景没有特别说明都在这个会话里）。

步骤：

1. 列出会话里全部以 `memory_engine_` 开头的工具，以及各自的必填参数。
2. 不带任何参数调用 `memory_engine_wake`。
3. 执行 `ls -la R`、`git -C R status --porcelain` 与 `ls -la "$M"`。

预期：

- 第 1 步：恰好 6 个：`memory_engine_wake`、`memory_engine_note`、`memory_engine_nap`、`memory_engine_recall`、`memory_engine_zoom`、`memory_engine_forget`；没有 `memory_engine_search`、`memory_engine_get`、`memory_engine_remember`、`memory_engine_link`、`memory_engine_archive`。`target` 不在任何工具的必填参数里（Coda 统一注入的可选 `target` 允许存在）；不带 `target` 调用即可路由到本机；必填参数只有 `note` 的 `text`、`recall` 的 `pattern`、`zoom` 与 `forget` 的 `block`，`wake` 与 `nap` 没有必填参数。
- 第 2 步：返回 `awake: true`、`total: 0`，`text` 是一段友好的中文初始提示，提示用 `memory_engine_note` 记第一条（不提 `.memory`）。
- 第 3 步：`R` 里没有出现 `.memory`，`git status` 仍为空；`M` 不存在（`ls` 报「No such file or directory」）：空库的 `wake` 不创建任何文件。

证据：工具清单（逐个列出每个工具的必填参数集合）；第 2 步的调用原文；第 3 步的命令输出。

## 场景 4 · 记与读

步骤：

1. `memory_engine_note`，`text` 为：把「研究记忆定宽存储验证」这 10 个字连写 18 遍（恰好 180 个汉字），后接一个空格和出处 `[docs/a.md]`（共 552 字节，不含换行）。把这段文本原样留作证据。
2. `memory_engine_note`，`text` 为 `第二条记忆：缓存策略选 LRU [docs/b.md]`。
3. 按第 2 步返回的压缩提示调用 `memory_engine_nap`：`block` 照抄提示里的 `block`，`summary` 自己写一行。
4. 不带参数调用 `memory_engine_wake`。
5. 执行 `wc -c "$M/LOG.txt" "$M/TREE/2"`、`git -C R status --porcelain`、`ls -la R`、`head -c 80 "$M/LOG.txt"`。

预期：

- 第 1 步：`id: 0`，`date` 是今天的本机日期（`YYYY-MM-DD`），`total: 1`，不带 `nap`。
- 第 2 步：`id: 1`，`total: 2`，带 `nap`：`block` 为 `0-1`，`source` 为 `raw`，`limit` 为 `560`，`remaining` 为 `0`，`text` 恰为两行，依次是 `#0 <日期> <第 1 步的原文>` 与 `#1 <日期> <第 2 步的原文>`。
- 第 3 步：`status: "saved"`，`block: "0-1"`，`done: true`，不带 `nap`。
- 第 4 步：`awake: true`，`total: 2`，`text` 恰为两行，与第 2 步 `nap.text` 的两行逐字相同（180 个汉字和出处一字不差）；不带 `next`，不带 `nap`。
- 第 5 步：`LOG.txt` 为 1200 字节（600 的整数倍），`TREE/2` 为 568 字节；`git status` 仍为空，`R` 里没有 `.memory`（记忆不在仓库里）；`head -c 80` 能直接读到 `#0 <日期> 研究记忆定宽存储验证…`（文本，不是二进制）。

证据：第 1–4 步的调用原文；第 5 步的命令输出。

## 场景 5 · 压缩与下钻

步骤：

1. 把 `memory.wakeLines` 改成 `8`。这一项以本机插件设置层为准，要改插件层，不是 `R` 的目录层。
2. 连续调用 40 次 `memory_engine_note`，第 `i` 次（`i` 从 2 到 41）的 `text` 为 `实验 <i>：第 <i> 轮评测的结论 [docs/exp-<i>.md]`；只有两条例外：`i = 7` 时为 `实验 7：LRU 淘汰最稳 [docs/exp-7.md]`，`i = 23` 时为 `实验 23：布隆过滤器误判率偏高 [docs/exp-23.md]`。期间返回的 `nap` 先不处理。
3. 不带参数调用 `memory_engine_wake`。
4. 反复调用 `memory_engine_nap`：每次照抄上一次结果里 `nap.block`，`summary` 写一行不超过 `limit` 字节的摘要（写成 `摘要 <block>：…` 便于核对），直到结果里 `done` 为 true。记下一共调用了几次、依次是哪些块。
5. 不带参数调用 `memory_engine_wake`。
6. 逐层下钻：依次 `memory_engine_zoom` `0-15`、`0-7`、`0-3`、`0-1`，再 `40-43`，再 `64-65`。
7. 执行 `shasum -a 256 "$M/LOG.txt"`；调用 `memory_engine_forget`，`block` 为 `16-23`；再执行一次 `shasum`；不带参数调用 `memory_engine_wake`。
8. 照第 4 步的办法 `memory_engine_nap` 到 `done` 为 true，再调用一次 `memory_engine_wake`，再执行一次 `shasum` 与 `wc -c "$M/LOG.txt" "$M"/TREE/*`。

预期：

- 第 2 步：40 次的 `id` 依次是 2 到 41，最后一次 `total: 42`。
- 第 3 步：`awake: false`，带 `blocked`：`block` 为 `0-15`，`pending` 为 `38`；带 `nap`：`block` 为 `2-3`，`source` 为 `raw`，`remaining` 为 `37`。
- 第 4 步：恰好 38 次，全部 `status: "saved"`；块的顺序是先全部大小为 2 的（`2-3`、`4-5` … `40-41`，20 个），再大小为 4 的（`0-3` … `36-39`，10 个），再大小为 8 的（`0-7` … `32-39`，5 个），再 `0-15`、`16-31`，最后 `0-31`。大小不超过 16 的块 `source` 为 `raw`，`text` 是这一块的原始记忆，一条一行；`0-31` 的 `source` 为 `summaries`，`text` 恰为两行 `#0-15 …` 与 `#16-31 …`，内容是你在这两块提交的摘要。
- 第 5 步：`awake: true`，`parts: 1`，`total: 42`，不带 `nap`；`text` 恰为 8 行，依次以 `#0-15`、`#16-23`、`#24-31`、`#32-35`、`#36-37`、`#38-39`、`#40`、`#41` 开头：前 6 行是你提交的对应摘要，后 2 行是 `#40`、`#41` 的日期与原文。
- 第 6 步：`0-15` 给出 `#0-7 …`、`#8-15 …` 两行摘要；`0-7` 给出 `#0-3 …`、`#4-7 …`；`0-3` 给出 `#0-1 …`、`#2-3 …`；`0-1` 给出 `#0`、`#1` 两条的日期与原文（与场景 4 逐字相同）；`40-43` 只有一行 `#40-41 …`（后一半还没有记忆，不出现）；`64-65` 被拒绝，错误码 `out_of_range`。
- 第 7 步：`forget` 返回 `forgotten: 5`、`from: "16-23"`，并带 `nap`（`block` 为 `16-23`）；前后两次 `shasum` 相同；`wake` 返回 `awake: false`，`blocked.block` 为 `16-23`，`blocked.pending` 为 `5`。
- 第 8 步：恰好 5 次 `nap`，依次是 `16-23`、`24-31`、`32-39`、`16-31`、`0-31`；之后 `wake` 返回 `awake: true` 且 8 行的开头与第 5 步相同；`shasum` 仍与第 7 步相同；`LOG.txt` 为 25200 字节，`TREE/2`、`TREE/4`、`TREE/8`、`TREE/16`、`TREE/32` 依次为 11928、5680、2840、1136、568 字节。

证据：第 1 步改设置的记录；第 3、5、6、7、8 步的调用原文；第 4、8 步每次 `nap` 的块、`status` 与 `source` 的清单，外加 `0-15`、`0-31` 两次的调用原文；第 7、8 步的命令输出。

## 场景 6 · 检索

步骤：依次调用 `memory_engine_recall`：

1. `pattern` 为 `布隆过滤器`。
2. `pattern` 为 `lru`。
3. `pattern` 为 `^#(7|23) `。
4. `pattern` 为 `实验`，`limit` 为 `10`。
5. `pattern` 为 `(`。

预期：

- 第 1 步：`matches: 1`，`shown: 1`，`truncated: false`，`text` 是 `#23` 那一行的日期与原文。
- 第 2 步：`matches: 2`，`text` 两行，依次是 `#1`、`#7`（不区分大小写，旧的在前）。
- 第 3 步：`matches: 2`，`text` 两行，依次是 `#7`、`#23`（正则对整行 `#编号 日期 正文` 匹配）。
- 第 4 步：`matches: 40`，`shown: 10`，`truncated: true`，`text` 恰为 10 行，依次是 `#32` 到 `#41`（只给最新的，旧的在前）。
- 第 5 步：被拒绝，错误码 `invalid_argument`，消息是中文，说明正则不合法。

证据：5 次的调用原文。

## 场景 7 · 边界

### 7a · 记忆目录指到插件状态目录之外

步骤：

1. 在插件状态目录之外建一个空目录 `OUT`。执行 `mv "$M" "$M.bak" && ln -s OUT "$M"`（`OUT` 用绝对路径）。
2. 依次调用：`memory_engine_wake`（不带参数）；`memory_engine_note`（任意一行）；`memory_engine_nap`（不带参数）；`memory_engine_nap`（`block` 为 `0-1`，`summary` 任意一行）；`memory_engine_recall`（`pattern` 为 `实验`）；`memory_engine_zoom`（`block` 为 `0-1`）；`memory_engine_forget`（`block` 为 `0-1`）。
3. 执行 `ls -la OUT` 与 `ls -la "$M"`。
4. 恢复：`rm "$M" && mv "$M.bak" "$M"`，再不带参数调用一次 `memory_engine_wake`。

预期：

- 第 2 步：7 次调用全部被拒绝，错误码都是 `memory_dir_outside`，消息是中文。
- 第 3 步：`OUT` 里没有任何文件；`M` 仍是原来那个符号链接。
- 第 4 步：`awake: true`，`total: 42`，与场景 5 结束时一致。

证据：第 2 步 7 次的调用原文；第 3 步的命令输出；第 4 步的调用原文。

### 7b · 两个会话同时写

步骤：

1. 在 `R` 里再开两个会话 A 与 B（都写同一个项目的 `M`），让它们同时开始，各自连续调用 20 次 `memory_engine_note`，`text` 分别为 `并发 A-<k>`、`并发 B-<k>`（`k` 从 1 到 20），期间返回的 `nap` 不处理；各自把 20 次返回的 `id` 列出来。
2. 执行 `wc -c "$M/LOG.txt"`，以及：

   ```sh
   python3 -I -c "import sys;d=open(sys.argv[1]+'/LOG.txt','rb').read();n=len(d)//600;assert len(d)==n*600;assert all(d[i*600:i*600+600].startswith(b'#%d '%i) and d[i*600+599:i*600+600]==b'\n' and d[i*600:i*600+599].count(b'\n')==0 for i in range(n));print(n)" "$M"
   ```

预期：

- 第 1 步：两边合起来的 40 个 `id` 恰好是 42 到 81，没有重复、没有缺号。
- 第 2 步：`LOG.txt` 为 49200 字节；脚本打印 `82`（每条记录的编号都等于它的位置，每条恰好以一个换行结尾）。

证据：A、B 两个会话各 20 次的 `id` 清单与会话地址；第 2 步的命令输出。

## 结论怎么写

逐场景给出「通过 / 未通过 / 未验证」与证据的位置。7 个场景全部通过才能 `passed: true`；场景 4 与场景 5 是最终验收锚点，这两个场景里的任何一处不符都是 `must`。

## 本轮收尾复位（Verifier 做）

七个场景做完、证据都存进本轮证据目录（下称 `E`）以后，Verifier 把环境还原成「前置状态」的样子，下一轮才能接着用 `R`。
- 这一步是归还环境，不是「规则」里禁止的改装环境。
- 它在证据存好之后做，不影响任何场景的判定。
- 中途停下的轮次也要做，改过什么就还原什么。

1. **移走 `M`**：移进 `E`，不要删。

   ```sh
   R=/Users/leavan/work/research/memory-verify-R
   D=~/.coda-preview/data
   DB="file:$D/product.sqlite?mode=ro"
   M="$D/plugins/memory/projects/$(sqlite3 -readonly "$DB" "select id from projects where root_path='$R'")/memory"
   ls -la "$R" "$M"
   (cd "$M" && find . -type f -exec shasum -a 256 {} + | sort -k2) > "$E/memory-final.sha256"
   mv "$M" "$E/memory"
   (cd "$E/memory" && shasum -a 256 -c ../memory-final.sha256)   # 每个文件都是 OK
   ```

   如果场景 7a 第 4 步没恢复成功（`M` 仍是指向 `OUT` 的符号链接，或者还留着 `M.bak`），把 `M.bak` 也移进 `E`，并在证据里写明。

2. **设置还原成默认**：场景 2 第 2 步打开了 R 目录层的 `memory.enabled`，场景 5 第 1 步改了插件层的 `memory.wakeLines`。两处都要清除这一层：
   - 用 `change-setting` 写 `null`：目录层的 `project` 写 `R`；插件层不给 `project`。
   - 或者在设置页点「恢复默认」。
   - 不要只把开关拨成关，也不要把 `8` 改回 `96`，那样会留下覆盖（见「每轮开工前复位」第 2 步）。
   - 需要人点「应用」时照常请求。拿不到批准，就在结论里写明哪一处没还原，交给派工方。

3. **留证据**：再逐条跑一遍「开工前核对」，命令与完整输出存进 `E`，例如 `E/99-reset-preflight.log`。
   - 六条应该全部符合。本轮期间分支有了新提交、插件换过版本的，照实记下第 3 条。
   - 复位后的核对不符，不改变七个场景的结论。只写明哪一条没还原，交给派工方。

## 验收结束后的清理（派工方做，验收期间不做）

Verifier 只做上一节的收尾复位，不做这些。等证据归档、需求有了结论，再由派工方或用户来做。

1. **设置**：场景 5 把插件层的 `memory.wakeLines` 改成了 `8`，场景 2 打开了 `R` 目录层的 `memory.enabled`。「本轮收尾复位」已经把这两处清回默认。
   - 收尾复位没做成（核对第 4 条不是 `{}` 和 `0`），又要继续用分支版，就用 `change-setting` 把这两处写回 `null`：插件层省略 `project`；目录层的 `project` 写 `R`。
   - 要卸载，卸载会一并清掉插件层设置；`R` 的目录层照上一条清掉，或者连同目录一起删掉（见第 3 条）。
2. **插件**：分支版只给这次验收用。需求合并后分支会被删掉，Coda 就再也读不到这个来源了。
   - 只卸载：「设置 › 插件 › 研究记忆」，只卸 macmini 这一台。
   - 换成正式版：0.3.0 发到 npm 以后，先卸载分支版，再从商店装 `@coda-console/memory`。插件页的「来源」应改写为 npm，版本是发布的那个，三项设置是默认值。
3. **研究仓 `R`**：
   - 保留：本轮的 `M` 已经在收尾复位时移进本轮证据目录，那一份就是证据，原样留着。`R` 留给下一轮用，下一轮开工前照「每轮开工前复位」做。记忆目录只能移走留存，不要直接删。
   - 删除：先在 Coda 目录列表里 `memory-verify-R` 的「⋯ › 删除」把它从列表拿掉（磁盘上的文件不动），再 `rm -rf /Users/leavan/work/research/memory-verify-R`。场景 7a 的 `OUT`（路径以证据里记的为准）和可能留下的 `M.bak` 也一起删。
