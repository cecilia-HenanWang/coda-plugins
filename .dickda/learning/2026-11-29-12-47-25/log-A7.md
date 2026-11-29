# A7.md

# A7 · 盲测前把已装插件跟到 269dc98 并复跑核对

- 角色：architect / standard（antigravity · claude-opus-5-5 · high）
- 分支：`agent/10403966-a067-469a-bc78-7591e1250c8b`，起点 `269dc98b4a5332668143dca833db6e43062a985c`，与 origin 上需求分支 `dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c` 的 HEAD 相同。
- 机器：macmini（本机，`coda://machines/49057de5-4a09-465b-af32-2c3bc655bfab`），Coda 预览版后端，数据目录 `~/.coda-preview/data`。
- 依据：`.dickda/verifiers/memory-agent.md` 的「每轮开工前复位」与「开工前核对」；做法同 A6（`git show e881883:.dickda/tasks/logs/A6.md`）。

## 0. 开工时的现场（2026-11-29 12:35 +0800）

| 项 | 现场 | 是否要处理 |
| --- | --- | --- |
| `R/.memory` | 没有；`git status --porcelain` 空；`ls` 只有 `. .. .agents .claude .git` | 否 |
| 插件层设置 | `settings_json` 为 `{}` | 否 |
| R 目录层 | `project_plugins` 里 memory 的行数为 `0`（全库 memory 的行也是 0 条） | 否 |
| 装着的提交 | `3349d3e…`（`previous` 为 `b017ded…`），树 `7be00461…`；`269dc98` 的树是 `97386b6c…`，**不一致** | 是 |

269dc98 的提交时间是 12:33:21，本单开工时刚推上去约 2 分钟。`3349d3e..269dc98` 改了 `plugins/memory` 下 6 个文件（`README.md`、`lib/optmem.mjs`、`lib/settings.mjs`、`lib/store.mjs`、`package.json`、`skills/research-memory/SKILL.md`）。

## 1. 复位

### 1a. 移走 `R/.memory`

不需要：R 里本来就没有 `.memory`，也没有 `.memory.bak`。

### 1b. 清除设置覆盖

不需要：插件层 `{}`，R 目录层 `0`。本单没有发起 `change-setting`，没有写 `product.sqlite`。

### 1c. 插件跟上需求分支

选了等自动更新，没有动界面，也没有开 Codex 子会话。12:35 还是 `3349d3e`；12:45 再看，已经换成 `269dc98`：

```
$ sqlite3 -readonly -list "file:$HOME/.coda-preview/data/product.sqlite?mode=ro" "select source_json, installed_at from plugins where id='memory'"
{"commit":"269dc98b4a5332668143dca833db6e43062a985c","kind":"git","path":"plugins/memory","previous":"3349d3e43c56065f0b7fc3f9aa4b1b4d690373b4","ref":"dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c","repo":"https://github.com/coda-console/coda-plugins.git"}|1795891342112
$ ls -lT ~/.coda-preview/data/plugin-versions/memory/
drwx------  10 leavan  staff  320 Nov 29 12:39:51 2026 269dc98b4a5332668143dca833db6e43062a985c
drwx------  10 leavan  staff  320 Nov 29 10:55:41 2026 3349d3e43c56065f0b7fc3f9aa4b1b4d690373b4
drwx------  10 leavan  staff  320 Nov 29 03:07:31 2026 9a28404822154615f038e1a263750513d111f2f9
drwx------  10 leavan  staff  320 Nov 29 09:33:47 2026 a8d5c61afa3b1b6e903ca693a8254402237231b1
```

`plugin-versions/memory/269dc98…` 建于 12:39:51，就是自动更新换版的时刻，离推送约 6.5 分钟。`installed_at` 不随换版变化（与 A6 相同）。

已装目录与 `269dc98:plugins/memory` 的文件逐个比对，只多一个 Coda 自己写的 `.ready` 标记：

```
$ T=$(mktemp -d); git archive 269dc98 plugins/memory | tar -x -C $T
$ diff -r $T/plugins/memory ~/.coda-preview/data/plugin-versions/memory/269dc98b4a5332668143dca833db6e43062a985c
Only in /Users/leavan/.coda-preview/data/plugin-versions/memory/269dc98b4a5332668143dca833db6e43062a985c: .ready
```

## 2. 开工前核对（换版后复跑，`V` 为本单检出，HEAD `269dc98`）

```
# 时间：2026-11-29 12:45:44 +0800
# V=/Users/leavan/.coda-preview/data/worktrees/10403966-a067-469a-bc78-7591e1250c8b（HEAD 269dc98b4a5332668143dca833db6e43062a985c）

# 1. 研究仓
$ git -C "$R" rev-list --count HEAD
1
[exit 0]

$ git -C "$R" status --porcelain
[exit 0]

$ ls -la "$R"
total 0
drwxr-xr-x   5 leavan  staff  160 Nov 29 11:20 .
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:26 ..
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:43 .agents
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:43 .claude
drwxr-xr-x  13 leavan  staff  416 Nov 29 12:45 .git
[exit 0]

# 2. 装着的来源
$ sqlite3 -readonly "$DB" "select source_json from plugins where id='memory'"
{"commit":"269dc98b4a5332668143dca833db6e43062a985c","kind":"git","path":"plugins/memory","previous":"3349d3e43c56065f0b7fc3f9aa4b1b4d690373b4","ref":"dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c","repo":"https://github.com/coda-console/coda-plugins.git"}
[exit 0]

C=269dc98b4a5332668143dca833db6e43062a985c

# 3. 装着的就是待验证的
$ git -C "$V" cat-file -e "$C" 2>/dev/null || git -C "$V" fetch -q origin dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c
[exit 0]

$ git -C "$V" rev-parse "$C:plugins/memory" HEAD:plugins/memory
97386b6c01e500c0cf796416c5548a14463acddd
97386b6c01e500c0cf796416c5548a14463acddd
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
- 2：来源是 coda-plugins · `plugins/memory` · 需求分支，`C=269dc98`；
- 3：两行都是 `97386b6c01e500c0cf796416c5548a14463acddd`；
- 4：`{}` 与 `0`；
- 5：`memory-verify-R|path|0`；
- 6：恰 1 条，macmini（中间的 `0` 是本次插件进程以来用过记忆工具的项目数，换版重启后归零，见 A6）。

## 3. 留给 Verifier 的风险：R 里的 Skill 链接还指着旧版本

```
$ readlink /Users/leavan/work/research/memory-verify-R/.claude/skills/research-memory
/Users/leavan/.coda-preview/data/plugin-versions/memory/3349d3e43c56065f0b7fc3f9aa4b1b4d690373b4/skills/research-memory
```

`.agents/skills/research-memory` 也一样，链接时间是 10:57:16（上一次换版 10:55 之后，在 R 里开会话时由 Coda 重铺）。

- 269dc98 改了 `SKILL.md` 的 wake 两步：翻页改为「把整个 `next` 对象（含 `part`、`snapshot`、`digest`）原样作为下一次 `wake` 的参数」；`blocked` 时压完后「不带参数重新调 `wake`」。3349d3e 版的措辞不同。
- 本单没有在 R 里开会话，所以没有触发重铺。
- 建议 Verifier 在 R 里开第一个会话以后，先跑一次上面的 `readlink`，确认指向 `plugin-versions/memory/269dc98…/skills/research-memory` 再往下做；还指着 `3349d3e…` 就记下来，交给派工方。

## 4. 界面

本单没有动界面，没有补拍插件页截图。按「前置状态」第 1 条，Verifier 应在插件页看到：来源提交号 `269dc98`；版本 `0.2.0 · Git`；三项设置都标「默认」。

## 5. 自检

本单只新增本日志，没有改 `plugins/**`、`test/**`、`.dickda/lints/**`、`.dickda/verifiers/**`；没有需要用户本人授权的操作。
