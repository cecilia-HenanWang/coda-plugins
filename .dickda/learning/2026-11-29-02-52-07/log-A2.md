# A2.md

# A2 · 备好 Agent/UI 盲测前置环境并补全规约

- 角色：architect / senior（claude-sdk · claude-opus-5-5 · xhigh）
- 分支：`agent/69fa0164-cf70-4a19-83a9-d3b830a3b003`，起点 `569d6f99b64aeb93e7ea0e36367072778922c0c7`（与需求分支 `dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c` 的 HEAD 相同）
- 机器：macmini（本机，`coda://machines/49057de5-4a09-465b-af32-2c3bc655bfab`），Coda 预览版后端，数据目录 `~/.coda-preview/data`
- 上一轮盲测的证据：`/Users/leavan/.coda-preview/data/uploads/dickda-memory-ui-7239ff63/`（`preflight.txt`、`coda-memory-preflight.png`：商店里的「研究记忆」是 npm 的 0.1.0，描述还是旧的，macmini 显示「未安装」）

## 1. 从仓库子目录安装：可行，做法与理由

读了 Skill `coda`（concepts.md「插件」一节）和 Skill `space`。指南只写了「别的插件可以填仓库地址或 npm 包名添加」，没写子目录怎么填。所以又去读了本机后端的来源规则：
`~/.coda-preview/data/runtime/4775d777-…/src/components/plugins/plugin-source-rules.mjs`。

- Git 来源是 `{ kind: 'git', repo, path, ref, commit }`。`sourcePath` 允许仓库根下**至多 2 层**的目录，`plugins/memory` 正好合格。`sourceRef` 接受分支、标签或提交号，带 `/` 的分支名也合法。安装时 Coda 钉住当时的提交。
- `candidates()` 会把一个提交里根下 2 层以内带 `package.json` 的目录都列成候选插件，所以 monorepo 子目录**能直接装**，不需要临时分支或本地目录。
- 跟版：Coda 按来源的分支取最新提交。新提交是装着的那个的后代，就算更新；「自动更新插件」开着时 15 分钟内装上（`plugins.mjs` 的 `older` 判定）。所以本次 A2 提交合进需求分支以后，装着的提交会自动挪过去；`plugins/memory` 树不变，规约里改成按树核对。
- 需求分支已推到 origin，HEAD 与本地一致：

```
$ git ls-remote origin 'refs/heads/dickda/req-7f4532b0*'
569d6f99b64aeb93e7ea0e36367072778922c0c7	refs/heads/dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c
$ git rev-parse 569d6f9:plugins/memory
03b5625fef33f5fd81a33652eeed8e49febd05d4
```

- 本机 `memory` 当时没装：`product.sqlite` 的 `plugins` 表里没有 `memory` 这一行，`project_plugins` 里也没有 `memory` 的目录覆盖。`plugin-versions/memory/0d91b2…` 和 `plugins/memory/{machine-settings.json,bin/mnemon}` 是 0.1.0 装过又卸掉后留下的。0.2.0 启动时会用 Coda 的设置快照覆盖写 `machine-settings.json`（只写 `memoryDir`），不受影响。

### 安装前预检（`plugin_check`，带 `module`）

```
插件 memory（…/plugins/memory）
清单
  ✓ package.json 合乎它用到的类型，插件 ID memory
  ✓ 分类 Skills 与工具
  ✓ 设置 3 项
  ✓ 协议 memory/engine@1 的 resource：name、status、projects，成为资源
  ✓ 协议 memory/engine@1 给会话的工具：memory_engine_wake、memory_engine_note、memory_engine_nap、memory_engine_recall、memory_engine_zoom、memory_engine_forget
  ✓ 用到 coda/thread@1 的权限组 workspace：不含事件
  ✓ 用到 coda/machine@1 的权限组 read：不含事件
  ✓ engines.coda 15，用到的项最高 Level 15
来源
  ✓ 无符号链接与子模块，12 个文件共 105.4 KiB（至多 10 MiB）
  ✓ ID memory 与它声明的东西不和自带的、已装的插件冲突
模块
  ✓ activate 完成：main.mjs
  ✓ 模块登记了 6 个操作，与清单一致
结果：通过（通过 12，失败 0，跳过 0，提醒 0）
```

### 谁来点界面

安装和添加目录都只有界面入口：「设置 › 插件 › 商店」填仓库地址，「添加目录」。Agent 没有可用的 CLI 或能力。
- `coda` CLI 没有安装子命令。`workflow_list` 里的能力也没有装插件的。
- 后端有 `POST /v1/plugins/<id>/install`，但要用客户端私有连接文件里的令牌。直接调它等于冒充客户端，还会绕过安装确认页，不做。
- 本会话（claude-sdk）没有 Computer Use，确认页上的普通按钮点不了。

所以按 Coda 的原生机制，用 `operate-desktop` 请用户在桌面上操作：
- 第 1 次（运行 `2efcfdfb-5730-48fc-9bc9-e63dfaffe4f1`）`target` 写了 `{"bundleID":"dev.leavan.coda.preview"}`，失败在「定位操作范围」：`目标应用不在前台，或尚未授予辅助功能权限`。当时前台是 Chrome。
- 第 2 次（运行 `283e5581-0e9e-4f01-8c19-fc1b6b1a7465`）`target` 写 `{}`，卡片发出，等用户操作。卡片原文：
  > 请在 Coda β 里做两件事（memory 盲测前置）：① 设置 › 插件 › 商店，用仓库地址添加插件：地址 https://github.com/coda-console/coda-plugins.git，分支 dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c，选目录 plugins/memory 的「研究记忆」（应显示版本 0.2.0、提交 569d6f9），只装到 macmini，确认安装，三项设置不要改；② 添加目录：选 macmini 上的 /Users/leavan/work/research/memory-verify-R，名称保持 memory-verify-R，不改目录的插件设置。做完点「交回 Agent」。
- 02:33:10 卡片以「交回 Agent」（`done`）结束。核对下来**没有生效**：
  - 预览版后端 `~/.coda-preview/data/product.sqlite`：`plugins` 里没有 `memory`，`projects` 里没有 R。
  - 正式版后端 `~/.local/state/coda/data/product.sqlite`：同样没有。
  - `plugin-versions/memory/` 里只有 0.1.0 的旧目录，也没有拉取中的 git 进程。
  - 截屏看到前台是 Chrome 的 npm 认证页，Coda β 不在前台。`npm view @coda-console/memory` 仍只有 `0.0.0-stage`、`0.0.0`、`0.1.0`。
- 第 3 次（运行 `f03e867c-9b8d-4f15-8cfe-3010964bbf66`）：先 `open -b dev.leavan.coda.preview` 把 Coda β 切到前台，再用 `bundleID` 发卡片（这次定位成功，画面就是 Coda β）。卡片写明上次没生效、这次要等到安装状态显示已装，并给了「取消」的出口。
- 02:37 第 3 次卡片又以 `done` 结束，核对结果仍**没有生效**：
  - 两个后端都没有 `memory` 这一行，也没有 R。
  - `plugin-versions/.cache` 里没有新拉取的 git 缓存，说明 coda-plugins 仓库根本没被读过。
  - 截屏看到 Coda 主窗口停在一个无关的会话上，设置窗口没打开。
- 改由 Agent 自己点。任务书写明「安装确认页里的普通按钮可以自己点」，本会话没有 Computer Use，所以派 Codex 子会话（`coda://threads/8ffc639c-e39f-4e66-a027-992fd2a29c8d`，codex · agent-full-access）用它的 Computer Use 操作 Coda β 界面。上一轮 Verifier 也是这样读设置页的。
  - 限制：只走界面；不调后端接口，不读令牌；不改仓库文件；只装 macmini；装之前先核对确认页上的版本 0.2.0 和提交 `569d6f9`。
  - 遇到系统密码、Touch ID、管理员授权或隐私权限弹窗就停下汇报。
  - 截图存到 `/Users/leavan/.coda-preview/data/uploads/dickda-memory-a2/`。
- Codex 第一轮停下了，没装也没加目录，现场截图在 `/Users/leavan/.coda-preview/data/uploads/dickda-memory-a2/00-error.png`。
  - 原因：设置窗口的机器菜单里有**两个同名「macmini」**。切到第二个时报 `未能完成操作。（NSURLErrorDomain错误-1009。）`、`这里还没有可以装的插件。`，它按停止条件停了。
  - 查 Coda β 偏好（`defaults export dev.leavan.coda.preview`）：`product.sshHost = machine:49057de5-…`，这是本会话所在的预览版后端，也是目标；`product.connectionHosts` 里还有一条「这台 Mac」直连的 `b21e850d-…`（名字也叫 macmini），是 `~/.local/state/coda/data` 那套后端。
  - 两边已装的插件对比：目标后端有 dickda、testbed（测试机）、desktop-pet（桌面宠物）、vn-player（VN 播放器），另一套没有，可以拿来在界面上分辨。
- 用 `send` 给 Codex 补充说明：只在「已安装」里有 dickda、测试机、桌面宠物的那个 macmini 上操作，另一个的报错忽略；停止条件收窄为目标连接上的错误或系统授权弹窗。
- Codex 第二轮停在商店页，没点「从仓库添加…」。截图：`/Users/leavan/.coda-preview/data/uploads/dickda-memory-a2/00-target-error.png`。
  - 它确认目标是「电脑」分组里的**第 2 个 macmini**：已安装里有 dickda、测试机、桌面宠物、VN 播放器。
  - 这个目标连接的商店页同样报 `NSURLErrorDomain错误-1009`。
- Architect 排查：
  - 本机外网正常：`curl` registry.npmjs.org 和 github.com 都是 200。
  - `~/.coda-preview/program/backend.log` 显示预览版后端在 **02:34:02 自动换了版本**（release `4775d777…` → `b08b853c…`，version `20261128181947-827c43de20a1-a25b61aab966`）。02:21 那轮 Verifier 打开商店时还正常。
  - 新版本的 `/v1/plugins/store` 和 `/v1/plugins/sources` 路由与旧版相同。
  - 判断：-1009 只影响商店列表那一个请求，「从仓库添加…」走 `/v1/plugins/sources`，不依赖它。
- 第三轮让 Codex 在目标连接上直接试「从仓库添加…」：失败就刷新后再试一次，仍失败就停下并留截图；添加目录不依赖插件，无论装没装上都做完。

### 安装结果（Codex 第三轮，02:42–02:44）

这一轮只在「电脑」分组的第 2 个 macmini（预览版后端）上操作：「商店 › 从仓库添加…」，填仓库地址和分支，「读取」一次就成功了，选 `plugins/memory`「研究记忆」0.2.0，核对确认页后点「安装」。没有出现选机器的勾选，只装在当前连接。

安装确认页原文（截图 `/Users/leavan/.coda-preview/data/uploads/dickda-memory-a2/01-confirm.png`）：

```text
安装 研究记忆
来源
coda-console/coda-plugins · plugins/memory · 提交 569d6f9 · 版本 0.2.0
会运行的命令
插件宿主里运行的模块（打开它的视图时载入）
main.mjs
权限
它可以：
机器 查看空间里的机器 试行
会话 查看会话的工作目录与所在项目 试行
试行中的权限以后可能变。
Skills
铺进它生效的目录的工作副本，各 Agent 都读得到：
research-memory
设置
3 项，装好后在插件页修改
这些命令会以你的账户在选中安装的机器上运行，Coda 不做隔离。只装你信任的来源。
```

插件页的截图：
- `/Users/leavan/.coda-preview/data/uploads/dickda-memory-a2/02-plugin-page.png`：版本 `0.2.0 · Git`，状态「已就绪」，带来 4 项（Skill·设置），API Level 15（本机 26）。三项设置都标「默认」：关、`96`、`.memory`。
- `/Users/leavan/.coda-preview/data/uploads/dickda-memory-a2/03-plugin-source.png`：来源原文 `coda-console/coda-plugins · plugins/memory · 0.2.0（569d6f9）`。页面上不显示分支名，分支以数据库里的 `ref` 为准。

添加目录用的是「添加目录 › 选择… › 本机」，选已有路径，名称 `memory-verify-R`。截图 `/Users/leavan/.coda-preview/data/uploads/dickda-memory-a2/04-directory.png`。添加完成后界面自动进入「新会话」准备页，**没有发送，也没有开会话**。

### 安装后核对（规约「开工前核对」原样执行，2026-11-29 02:45:06 +0800，`V` 为本工作树）

```
# 1
$ git -C R rev-list --count HEAD
1
$ git -C R status --porcelain
[exit 0]
$ ls -la R
total 0
drwxr-xr-x   5 leavan  staff  160 Nov 29 02:43 .
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:26 ..
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:43 .agents
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:43 .claude
drwxr-xr-x  13 leavan  staff  416 Nov 29 02:45 .git
# 2
$ sqlite3 -readonly "$DB" "select source_json from plugins where id='memory'"
{"commit":"569d6f99b64aeb93e7ea0e36367072778922c0c7","kind":"git","path":"plugins/memory","ref":"dickda/req-7f4532b0-1a04-4186-a682-c12bbf1c220c","repo":"https://github.com/coda-console/coda-plugins.git"}
C=569d6f99b64aeb93e7ea0e36367072778922c0c7
# 3
$ git -C V rev-parse $C:plugins/memory HEAD:plugins/memory
03b5625fef33f5fd81a33652eeed8e49febd05d4
03b5625fef33f5fd81a33652eeed8e49febd05d4
# 4
$ select settings_json from plugins where id='memory'
{}
$ select count(*) … project_plugins … root_path=R
0
# 5
memory-verify-R|path|0
# 6
$ coda resources list memory-1engine-21
研究记忆引擎（memory-1engine-21）
  coda://memory-1engine-21/048be08a-5f22-40c0-ac40-2adab5416034  macmini · 就绪 · 0 · 本机
```

- 本机发布了恰好 1 条 `memory/engine@1` 记录：`coda://memory-1engine-21/048be08a-5f22-40c0-ac40-2adab5416034`，macmini · 就绪 · projects 0。
- 三项设置在插件层没有任何覆盖（`{}`，即 关 / 96 / .memory），R 的目录层也没有覆盖。
- `.agents/`、`.claude/` 是 Coda 登记目录时铺进来的 Skill 符号链接（含 `research-memory → plugin-versions/memory/569d6f9…/skills/research-memory`）。Coda 同时把它们写进了 R 的 `.git/info/exclude`，还写了 `.git/coda-skills`，所以 `git status` 仍为空。R 的 `git branch` 只有 `main`，`git worktree list` 只有 R 本身。规约核对第 1 条的预期据此改成「`. .. .agents .claude .git`」。
- 插件生效后，本会话也收到了 Skill `research-memory`。

### 新会话里的工具清单

为了不在 R 里留下工作树和分支，新会话开在本仓库（`coda://threads/8c0de6e0-4679-4214-a669-e23f407dfa6c`，claude-sdk · claude-haiku-5-5，只读，只加载 schema 不调用）。结果：

| 完整工具名 | 必填参数 | 全部参数名 | 有 `target` |
| --- | --- | --- | --- |
| `mcp__coda__memory_engine_wake` | 无 | `part`、`snapshot`、`target` | 有 |
| `mcp__coda__memory_engine_note` | `text` | `text`、`target` | 有 |
| `mcp__coda__memory_engine_nap` | 无 | `block`、`summary`、`target` | 有 |
| `mcp__coda__memory_engine_recall` | `pattern` | `pattern`、`limit`、`target` | 有 |
| `mcp__coda__memory_engine_zoom` | `block` | `block`、`target` | 有 |
| `mcp__coda__memory_engine_forget` | `block` | `block`、`target` | 有 |

共 6 个，必填参数与场景 3 一致。

**交给 Lead 的风险：** 场景 3 第 1 步预期「6 个工具都没有 `target` 参数」，实际 6 个工具都带可选的 `target`。
- 来源：`target` 是 Coda 给所有「按记录调用」的插件工具统一注入的可选记录选择参数。系统说明的原话是 "Each tool below acts on the record `target` names … Omitted: the one this machine's plugin holds"。插件清单 `memory/engine@1` 各操作的 `input` 里没有它，插件自己去不掉。
- PLAN_5L 的 L3 原文是「均不必填 `target`」，开场指令也要求「调用时省略 `target`」。规约把它写严成了「都没有 `target` 参数」。
- 任务书不允许 A2 改七个场景的步骤与预期，所以没有改。建议 Lead 在派 Verifier 之前，把这句改成「`target` 不在任何工具的必填参数里」（与 PLAN 一致）；否则场景 3 必然记一条 must。

## 2. 研究仓 R

`/Users/leavan/work/research` 原来不存在，没有覆盖任何人的内容。

R 没有远程，Coda 的 GitHub 提交身份按远程地址匹配（`includeIf hasconfig:remote.*.url`），套不上。所以空提交用**只对这一条命令生效**的中性占位身份（环境变量 `GIT_AUTHOR_*`/`GIT_COMMITTER_*` = `memory-verify <memory-verify@localhost>`），没写任何 git 配置，也没用用户的姓名或邮箱。

```
$ git init -b main && git commit --allow-empty -m "初始提交：memory 0.2.0 盲测研究仓"
c95966116ee5cb12d2d94736e7cbccbcb8caac82 memory-verify <memory-verify@localhost> 初始提交：memory 0.2.0 盲测研究仓
count=1
status=[]
$ git config --local --list
core.repositoryformatversion=0
core.filemode=true
core.bare=false
core.logallrefupdates=true
core.ignorecase=true
core.precomposeunicode=true
$ ls -la /Users/leavan/work/research/memory-verify-R
total 0
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:26 .
drwxr-xr-x   3 leavan  staff   96 Nov 29 02:26 ..
drwxr-xr-x  12 leavan  staff  384 Nov 29 02:27 .git
```

### 会话必须「直接工作」

`plugins/memory/main.mjs` 的 `workspaceOf` 取会话工作区的 `path` 当作 `repoDir`，`service.mjs` 注明它「可以是 worktree」。所以在 R 里用工作树开会话，`.memory` 会建在工作树目录里，而不是 `R/.memory`。场景 7b 的 A、B 两个会话也会各写各的日志，编号 42–81 对不上。规约「前置状态」第 2 条因此写明：在 R 里开会话一律选「直接工作」，并在会话信息里核对。这一条只写前置条件，没有改场景的步骤或预期。

为了保持 R 干净，Architect 没有在 R 里开会话：Coda 跨目录 spawn 一定会在 R 里建工作树和 `agent/*` 分支。

## 3. 规约修订（`.dickda/verifiers/memory-agent.md`）

- 「前置状态」改了这些：
  - 写明是哪台机器。
  - 插件来源：仓库、目录、分支、确切提交、`plugins/memory` 的树，并说明插件会跟着分支自动更新。
  - 在插件页核对版本 0.2.0 和提交的办法：设置窗口有两个同名 macmini，要选已安装里有 dickda、测试机、桌面宠物的那个；来源只显示 7 位提交、不显示分支；附上截图路径供对照。
  - R 的绝对路径、Coda 目录名、初始提交号，以及 Coda 在 R 里铺的 `.agents`、`.claude` 链接为什么不算改动。
  - 在 R 里开会话必须选「直接工作」。
- 新增「开工前核对」命令清单，包括 `git -C R rev-list --count HEAD` 应为 1、来源与树的核对、设置未改、目录已登记、引擎记录恰 1 条。
- 文末新增「验收结束后的清理」：卸载分支版或换成 npm 正式版、写回两处设置、保留或删除 R。**这一步现在不执行。**
- 「规则」和七个场景一字未改（`git diff` 只动了「前置状态」和文末）。

## 4. 自检

```
$ git diff -U0 .dickda/verifiers/memory-agent.md | grep '^@@'
@@ -19,6 +19,43 @@
@@ -174,0 +212,14 @@
$ dickda lint
passed: true（.dickda/lints/memory-architecture.mjs：memory 架构规则 R1–R7 全部通过）
$ npm ci --no-audit --no-fund && node scripts/install-plugins.mjs && npm test
ℹ tests 2181
ℹ pass 2149
ℹ fail 0
ℹ skipped 32
```

没有改 `plugins/memory/**`、`test/**`、`.dickda/lints/**`。Coda 铺进本工作树的 Skill 链接在 `.git/info/exclude` 里，不进提交。
