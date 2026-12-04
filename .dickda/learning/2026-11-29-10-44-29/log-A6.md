# A6.md

# A6 · 盲测前把已装插件跟到 b017ded 并复跑核对

- 角色：architect / standard（antigravity · claude-opus-5-5 · high）
- 分支：`agent/fc6eb383-9031-4f73-ab1c-c3357f34d796`，起点 `b017ded70dce4e11cb492071b729ea853a87dd06`，与 origin 上需求分支 `dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c` 的 HEAD 相同。
- 机器：macmini（本机，`coda://machines/49057de5-4a09-465b-af32-2c3bc655bfab`），Coda 预览版后端，数据目录 `~/.coda-preview/data`。
- 依据：`.dickda/verifiers/memory-agent.md` 的「每轮开工前复位」与「开工前核对」；做法参考 A5（`git show 4162b05:.dickda/tasks/logs/A5.md`）。

## 0. 开工时的现场（2026-11-29 10:32:32 +0800）

| 项 | 现场 | 是否要处理 |
| --- | --- | --- |
| `R/.memory` | 没有；`git status --porcelain` 空；`ls` 只有 `. .. .agents .claude .git` | 否 |
| 插件层设置 | `settings_json` 为 `{}` | 否 |
| R 目录层 | `project_plugins` 里 memory 的行数为 `0`（全库 memory 的行也是 0 条） | 否 |
| 装着的提交 | `a8d5c61…`（`previous` 为 `de44e2a…`），树 `548e975…`；`b017ded` 的树是 `7be0046…`，**不一致** | 是 |

b017ded 的提交时间是 10:30:21，本单开工时刚推上去 2 分钟。

## 1. 复位

### 1a. 移走 `R/.memory`

不需要：R 里本来就没有 `.memory`，也没有 `.memory.bak`。

### 1b. 清除设置覆盖

不需要：插件层 `{}`，R 目录层 `0`。本单没有发起 `change-setting`，没有写 `product.sqlite`。

### 1c. 插件跟上需求分支

选了等自动更新，没有动界面，也没有开 Codex 子会话。
- 前两次换版的时刻：`de44e2a` 09:16，`a8d5c61` 09:33。按这个节奏，10:30 推上的提交应在下一轮换过去。
- 10:32 时还是 `a8d5c61`。10:42 再看，已经换成 `b017ded`：

```
$ sqlite3 -readonly -list "file:$HOME/.coda-preview/data/product.sqlite?mode=ro" "select source_json, installed_at from plugins where id='memory'"
{"commit":"b017ded70dce4e11cb492071b729ea853a87dd06","kind":"git","path":"plugins/memory","previous":"a8d5c61afa3b1b6e903ca693a8254402237231b1","ref":"dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c","repo":"https://github.com/coda-console/coda-plugins.git"}|1795891342112
$ ls -lT ~/.coda-preview/data/plugin-versions/memory/
drwx------  10 leavan  staff  320 Nov 29 03:07:31 2026 9a28404822154615f038e1a263750513d111f2f9
drwx------  10 leavan  staff  320 Nov 29 09:33:47 2026 a8d5c61afa3b1b6e903ca693a8254402237231b1
drwx------  10 leavan  staff  320 Nov 29 10:39:19 2026 b017ded70dce4e11cb492071b729ea853a87dd06
```

`plugin-versions/memory/b017ded…` 建于 10:39:19，那就是自动更新换版的时刻，离推送约 9 分钟。`de44e2a…` 的旧目录已被清掉。

已装目录与 `b017ded:plugins/memory` 的文件逐个比对，只多一个 Coda 自己写的 `.ready` 标记：

```
$ T=$(mktemp -d); git archive b017ded plugins/memory | tar -x -C $T
$ diff -r $T/plugins/memory ~/.coda-preview/data/plugin-versions/memory/b017ded70dce4e11cb492071b729ea853a87dd06
Only in /Users/leavan/.coda-preview/data/plugin-versions/memory/b017ded70dce4e11cb492071b729ea853a87dd06: .ready
```

## 2. 开工前核对（换版后复跑，`V` 为本单检出，HEAD `b017ded`）

```
# 时间：2026-11-29 10:42:10 +0800
# V=/Users/leavan/.coda-preview/data/worktrees/fc6eb383-9031-4f73-ab1c-c3357f34d796（HEAD b017ded70dce4e11cb492071b729ea853a87dd06）

# 1. 研究仓
$ git -C "$R" rev-list --count HEAD
1
[exit 0]

$ git -C "$R" status --porcelain
[exit 0]

$ ls -la "$R"
total 0
drwxr-xr-x   5 leavan  staff  160 Nov 29 09:47 .
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:26 ..
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:43 .agents
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:43 .claude
drwxr-xr-x  13 leavan  staff  416 Nov 29 10:42 .git
[exit 0]

# 2. 装着的来源
$ sqlite3 -readonly "$DB" "select source_json from plugins where id='memory'"
{"commit":"b017ded70dce4e11cb492071b729ea853a87dd06","kind":"git","path":"plugins/memory","previous":"a8d5c61afa3b1b6e903ca693a8254402237231b1","ref":"dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c","repo":"https://github.com/coda-console/coda-plugins.git"}
[exit 0]

C=b017ded70dce4e11cb492071b729ea853a87dd06

# 3. 装着的就是待验证的
$ git -C "$V" cat-file -e "$C" 2>/dev/null || git -C "$V" fetch -q origin dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c
[exit 0]

$ git -C "$V" rev-parse "$C:plugins/memory" HEAD:plugins/memory
7be00461b960b874fd3d7e62e2c238066a0c63e0
7be00461b960b874fd3d7e62e2c238066a0c63e0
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
- 2：来源是 coda-plugins · `plugins/memory` · 需求分支，`C=b017ded`；
- 3：两行都是 `7be00461b960b874fd3d7e62e2c238066a0c63e0`；
- 4：`{}` 与 `0`；
- 5：`memory-verify-R|path|0`；
- 6：恰 1 条，macmini。

关于第 6 条中间那个数：10:32 换版前显示 `· 1 ·`，换版后是 `· 0 ·`。按 `plugins/memory/package.json`，这一列是「这次运行以来用过记忆工具的项目数」，插件进程重启就归零。它不是设置覆盖，与 R 目录层无关；A5 把它解释成「R 目录层开着时的 projects 数」不准确。第 6 条只判记录条数和机器，不受它影响。

## 3. 留给 Verifier 的风险：R 里的 Skill 链接还指着旧版本

```
$ readlink /Users/leavan/work/research/memory-verify-R/.claude/skills/research-memory
/Users/leavan/.coda-preview/data/plugin-versions/memory/a8d5c61afa3b1b6e903ca693a8254402237231b1/skills/research-memory
```

`.agents/skills/research-memory` 也一样，链接时间是 09:44。

- 这不在六条核对之内，`git status` 也看不到。但 b017ded 改了 `SKILL.md`：翻页时要把 `part`、`snapshot`、`digest` 三个都传回，并且写明了 `summary_corrupt`。a8d5c61 版只写了传回 `part` 与 `snapshot`。
- 上一次换版（09:33 装上 a8d5c61）之后，链接是 09:44 才改过去的，看起来是在 R 里开会话时 Coda 重新铺的。本单没有在 R 里开会话，所以没有去触发它。
- 旧版目录会被清理（`de44e2a…` 已经没了）。`a8d5c61…` 被清掉以后，这两个链接就悬空了。
- 建议 Verifier 在 R 里开第一个会话以后，先跑一次上面的 `readlink`，确认指向 `plugin-versions/memory/b017ded…/skills/research-memory` 再往下做。还指着 `a8d5c61…` 就记下来，交给派工方。

## 4. 界面

本单没有动界面，没有补拍插件页截图。按「前置状态」第 1 条，Verifier 应在插件页看到：来源提交号 `b017ded`；版本 `0.2.0 · Git`；三项设置都标「默认」。

## 5. 自检

本单只新增本日志，没有改 `plugins/**`、`test/**`、`.dickda/lints/**`、`.dickda/verifiers/**`。
