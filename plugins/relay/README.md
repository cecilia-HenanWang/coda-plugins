# 跨机器 Agent（relay）

在空间里一台机器（「用的那台」）的会话里，用另一台机器（「Agent 所在那台」）上已装的 Agent。会话和项目在用的那台，
真正的 Agent 进程跑在 Agent 所在那台，两台之间经 Coda 记录的流把 ACP（按行分隔的 JSON-RPC）原样接起来。

借来的 Agent 是**干净**的：由 Coda 的 `spawnAgent` 起，只带它所属插件自己的环境，不带 Coda 的 MCP、会话说明与 Skill，也不带调用方的任何东西。
用的是 Agent 所在那台的登录和额度。只在空间之内：好友到不了这两条流。

## 怎么用

**两台都要装**，要求 Coda API Level 33。空间里每台装了它的机器都可以既借出、也借用。

新建会话时，Agent 选择器按机器分节，在别台那一节里选那台的 Agent 即可；模型、强度、选项、模式都是那台那个 Agent 自己的（Coda 按那台的 Agent 记录列出、校验）。
会话设置里记的是那台那条 `coda/agent@1` 记录（`agentTarget`），Coda 起进程时不起本机的 Agent，而是起本插件声明的**接线入口**，
像驱动本机 Agent 一样经 ACP 驱动它（见 Coda 的插件文档「接线入口」）。

## 权限

- `coda/plugin@1` 的 `spawn-agent`：用这台机器上已装的 Agent 起进程（用的是机主的登录和额度）。
- 协议 `relay/host@1` 是这个插件自己定义并实现的，打开别台的这两条流不另要权限；两条流归在权限组 `agent` 里。

不做权限控制与隔离：空间里任何一台装了 relay 的机器，都能在这台上起任何已装的 Agent，在 Agent 自己的权限范围内读写这台机器。只在你信任空间里每一台机器时装。

## 接线链路

```
后端 ⇄（标准输入输出）入口 entrance.mjs ⇄（Unix socket）本插件模块 ⇄ coda.openStream ⇄ 那台 relay/host@1 记录的 out / in ⇄ 那台 spawnAgent 起的真 Agent
```

- **清单**：`contributes.agentEntrances: [{ "command": "exec \"$CODA_NODE\" \"$CODA_PLUGIN_PATH/entrance.mjs\"", "via": "relay/host@1" }]`。
  Coda 只在目标机器持有 `relay/host@1` 记录时选这个入口，所以那台没装 relay 的，Coda 在准备阶段就报接不过去。
- **入口**（`entrance.mjs`）只是一根管子：连上模块开的 Unix socket，先发一行目标
  `{"relay":{"target":…,"machine":…,"agent":…,"via":{"kind":…,"id":…}}}`（来自 Coda 给的 `CODA_AGENT_TARGET`、`CODA_AGENT_TARGET_MACHINE`、
  `CODA_AGENT_TARGET_AGENT`、`CODA_AGENT_TARGET_VIA_KIND`、`CODA_AGENT_TARGET_VIA_ID`），之后标准输入原样送过去，收到的原样写到标准输出。
  连不上或连接断了，在标准错误写一句原因、以非零退出；Coda 先关了标准输入（会话结束）的，等模块那头也关了再正常退出。
  socket 在系统临时目录下一个 0700 的私有目录里（状态目录的路径可能长过 socket 路径的上限），状态目录里的 `agent-socket` 文件写着它的路径，整个换上，不会读到一半；
  每一代模块用自己的目录，停下时只删自己的，`agent-socket` 由下一代换掉。
- **模块**（`lib/client.mjs`）：收到目标行就按 `via` 直接打开那条记录的 `out`（不查目录），会话键是这次连接随机生成的一个（小写十六进制），只标识这一个入口进程的 `out`/`in`，不存盘。
  `out` 先给一行问候（那台的会话目录），问候之前入口发来的行按序排着，问候到了再依次经 `in` 发过去；之后两个方向原样转发，一行一次 `in`，上一次 `204` 了才发下一行。
- **握手原样**：`initialize` 的请求与回答都不改写，能力、模型、模式、配置项都是真 Agent 自己的；模型、强度、选项、模式的设置请求原样转过去。
  会话 ID 就是真 Agent 回答的那个，不另造、不换算。

### 会改写的几处

其余 ACP 消息一律原样（不用改的连字节都不动）。

- **`session/new` 与 `session/load` 的参数**：`mcpServers` 置为 `[]`，删掉 `additionalDirectories`；`cwd` 换成那台的目录（新会话用这次问候里的目录，恢复用存着的，见下）；
  带 `systemPrompt` 时内容换成显示说明。
- **新会话第一条不是斜杠命令的 `session/prompt`**：真 Agent 在这条连接上回答的 `initialize` 没声明 `sessionCapabilities.systemPrompt` 时，
  Coda 把它的会话指令作为单独的完整一块（以 `<coda-session-instructions>` 加换行起头、以 `</coda-session-instructions>` 结尾，末尾可再有一个换行）
  放在这条提示开头；这条连接走的是 `session/new`（不是 `session/load`）、第一块正是这样的完整一块时，入口把它换成显示说明块，Coda 的整段说明不转过去。
  三条不全满足（如用户自己的消息以这个标签起头）就原样转。
- **路径**：两边工作目录不同，双向换算。下行是工具步骤（`session/update` 的 `tool_call`、`tool_call_update`，审批请求里的 `toolCall`）的 `locations[].path`、
  改动对比（`type: diff`）的 `path`，以及 `rawInput`、`rawOutput` 里**整个以那个目录起头**的字符串与文件 URI；上行是参数里的 `cwd` 与提示里资源链接的 URI。
  文件 URI 先解码成路径，换了的再编码回去，查询与片段照留；普通的绝对路径先解析掉 `.`、`..`，再按目录边界判断（`/work/My App2` 不在 `/work/My App` 之下），
  哪边是根目录 `/` 也不会多出斜杠。不在目录之下的、相对路径、回复与命令行这类正文原样。

**显示说明**（`lib/peer.mjs` 的 `INSTRUCTIONS`）只讲回复在用的那台的 Coda 里怎么显示：按 GitHub 风格的 Markdown 渲染；```` ```mermaid ```` 代码块渲染成图；
用户常在手机上读，段落要短、不要很宽的表格与很长的不换行代码；它在磁盘上生成的文件用户看不到，不要用路径引用图片、语音或可交互的草图。
Coda 的整段说明（在磁盘上生成文件再按路径引用、用 Coda 的工具操作空间等）借来的 Agent 都做不到，一概不转。

### 恢复

- 真 Agent 对 `session/new` 回答成功、拿到会话 ID 时，模块在用的那台写一条接线记录：`<插件状态目录>/links/<[机器 ID, Agent ID, 会话 ID] 的 JSON 的 SHA-256>.json`，
  内容 `{"machine":"<机器 ID>","agent":"<Agent ID>","cwd":"<那台的会话目录>"}`，之后不改。写不下时这次 `session/new` 以错误回答。
- 进程被回收后 Coda 再起入口、发 `session/load`：模块按这次的目标（机器、Agent）与会话 ID 查接线记录（不同目标给出同一个会话 ID 也各查各的），`cwd` 换成存着的那台目录（路径换算的那台一侧也用它），再转给那台新起的真 Agent，由它恢复。
  每次恢复，那台的 `sessions/` 下会多一个空目录（这次进程自己的会话键）。
- 查不到记录：以错误回答（-32002，「这个会话在本机没有接线记录」），不发给那台。

### 停止与断开

- `session/cancel` 原样转过去。
- 入口那一头断了（Coda 回收了进程）：中止 `out`，那台随之结束真 Agent。
- 到那台的流断了（`out` 结束或出错、某次 `in` 失败）：关掉到入口的连接，入口以非零退出，Coda 按「进程被回收后再起」重新起入口、发 `session/load`。
- **连不上那台**（离线、Agent 起不来、`out` 的第一行不是问候、60 秒没等到问候）：排着的请求（如 `initialize`）各回一个错误
  「连不上 <机器 ID> 上的 <Agent>：原因」，然后关掉到入口的连接，入口以非零退出；还一个请求也没到的，等到下一个请求回了错误再关。

## 两台之间的约定

每台装了它的机器由模块放一条本机持有的记录：协议 `relay/host@1`，key `host`，`spec` 与 `status` 都是 `{}`。
两条流都只收 relay 插件自己的来访（`ctx.caller.plugin` 为 `relay`，别的一律 `forbidden`、`effects: none`）。这不是权限控制，只是保证它们只被这个插件在另一台上的那一半用。

### 会话键与目录

参数 `session` 是会话键：只收小写字母、数字、`_`、`-`，1 到 64 个字符，不合的（含大写字母的也是）是 `invalid_input`。
只收小写，是因为 macOS 的卷默认不区分大小写，只差大小写的两个键会落到同一个目录。
同一个会话键对应 Agent 所在那台上的同一个工作目录：`<插件状态目录>/sessions/<session>/`，不存在就建。

### `out`（读流）

```js
const response = await coda.openStream(host, 'out', { search: `?session=${session}&agent=${agent}`, signal });
```

- 参数：`session`（会话键）、`agent`（Agent ID：小写字母开头，小写字母、数字和 `-`，至多 40 个字符）。
- 打开时在会话目录里用 `coda.spawnAgent(agent, { cwd })` 起这个 Agent。Agent 没装、起不来等失败原样交回（如 `not_found`）。
- 回答 `200`，`content-type: application/x-ndjson`。Agent 起成功就马上写第一行：relay 自己的**问候**，`{"relay":{"cwd":"<会话目录的绝对路径>"}}`（真实路径，符号链接已解开），
  所以 **`out` 有回答即表示 Agent 已起来，可以开始写 `in`**；起不来则以失败回答，一个字节也不写。ACP 的 Agent 要等客户端先发 `initialize` 才有输出，
  而 `coda.openStream` 要等到第一个字节才回答，这一行让它不用等。问候不是 JSON-RPC（没有 `jsonrpc`、`method`、`id`），与 Agent 的行分得清。
  用的那台按原样校验**第一行**：不是问候就是两台的 relay 版本对不上，算连不上。
- 之后的响应体是 Agent 标准输出的字节，原样、按产生的快慢逐块送出，不缓冲、不改写。标准错误不进响应体，写进这台 relay 的日志。
- **保活**：连续 30 秒没有字节，且上一块以换行结束（不在一行中间），就写一个空行（`\n`）。读的一方丢掉空行即可。
- **一个会话键同一时刻只有一个活着的 Agent**（按进程算）：同一会话键再打开 `out`，先结束上一个 Agent（整组）、等它的进程真正退出，再起新的；上一条 `out` 随之结束。
- **读的一方走了就结束 Agent**：`out` 的读方断开或中止，Agent 整组结束，没人读的 Agent 不留着。
- **Agent 的标准输出结束，`out` 就结束，Agent 整组随之结束**（Agent 自己退出也是这样）：响应体正常结束。

### `in`（写流）

```js
await coda.openStream(host, 'in', { search: `?session=${session}`, body: lines });
```

- 参数：`session`（会话键）。
- 请求体是要写进这个会话的 Agent 标准输入的字节：一条或几条完整的行（每行以 `\n` 结束），至多 16 MiB。
- **整份写入**：请求体收完整了才一次写进 Agent 的标准输入，写完回答 `204`。几次 `in` 各自整份写入，不交错。
- **按到达的先后写入**：同一会话的几次 `in` 按进入这台处理函数的先后排顺位，一进来就占位；轮到它、且请求体已收完整没超限，才写进去。
  后到的哪怕先收完，也等前面的写了（或失败了）再写；失败的（没传完、超限）让出顺位，不写，也不挡后面的。
  排着队时调用方取消了的也一样：轮到它时不写，以 `cancelled`、`effects: none` 结束，所以取消之后整份重发不会让 Agent 收到两遍。
  到达的先后只在调用方一条一条发时才是确定的：**调用方应等上一次 `in` 成功（`204`）再发下一次**，否则 ACP 消息的次序没有保证。
  - 请求体没传完就断了：一个字节也不写，这次以 `interrupted`、`effects: none` 失败，可以整份重发。
  - 超过 16 MiB：`too_large`、`effects: none`，什么也没写。
- 这个会话此刻没有活着的 Agent（没开过 `out`、Agent 已退出或正在结束、`out` 的读方已走）是 `not_found`、`effects: none`，什么也没写。

## 已知限制

- 不做权限控制与隔离：Agent 在那台的会话目录里工作，看到的是 Agent 所在那台的文件系统。
- 不同步项目文件、不传附件：项目在用的那台，Agent 读写的是那台的会话目录；它生成的文件这台看不到。
- 0.4.0 及以前的「别台的 Agent」会话从此不能用（不兼容、不迁移）；它们留在状态目录里的 `links/`、`sessions/` 旧文件不清理。
- 会话目录（那台的 `<插件状态目录>/sessions/<session>/`）与接线记录（用的那台的 `<插件状态目录>/links/`）都不清理，会一直累积；每次恢复那台多一个空目录。
- 连接一断，那一轮以失败结束；Coda 再起入口时恢复，断时没做完的那一轮不重发。
- 插件重启（插件宿主换代、更新、卸载、后端重启）时它起的 Agent 都随之结束。
- 只在空间之内，不对好友开放。
