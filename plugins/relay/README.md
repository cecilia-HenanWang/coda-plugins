# 跨机器 Agent（relay）

在空间里一台机器（「用的那台」）的会话里，用另一台机器（「Agent 所在那台」）上已装的 Agent。会话是用的那台后端的本地会话，
真正的 Agent 进程跑在 Agent 所在那台，两台之间经 Coda 记录的流把 ACP（按行分隔的 JSON-RPC）接起来。

> 建设中。装上之后新会话里选得到 Agent「别台的 Agent」，模型列表里是空间里别台的 Agent 和它们的模型，但**还不能对话**：
> 发消息会以「relay 还没接通别台的 Agent」失败。还缺的：连上对方的 Agent 并转发（握手、会话 ID 与路径换算、用量、审批），以及断线后恢复会话。

借来的 Agent 是**干净**的：由 Coda 的 `spawnAgent` 起，只带它所属插件自己的环境，不带 Coda 的 MCP、会话说明与 Skill，也不带调用方的任何东西。
用的是 Agent 所在那台的登录和额度。只在空间之内：好友到不了这两条流。

## 怎么装

**两台都要装**，空间里每台装了它的机器都可以既借出、也借用。要求 Coda API Level 28。

## 选 Agent 与模型

在用的那台新建会话，Agent 选「别台的 Agent」，再在模型里选要用哪台机器的哪个 Agent 的哪个模型：

- 模型按组列：一组是一台机器上的一个 Agent，组名「机器名 · Agent 名」，组里是那个 Agent 在那台的各个模型；默认选列表里的第一个。
  选中一个模型后，强度与其余选项是那个模型自己的（来自那台的 Agent 记录），没选的交给对方 Agent 自己的默认。
- 列出哪些：空间目录里别台的 `coda/agent@1` 记录，那台要同时满足：**不是本机**（本机的 Agent 直接选就行）、**装了 relay**（目录里有它的 `relay/host@1` 记录）、
  **此刻在线**（机器记录的 `status.offline` 不为真；离线的机器记录还在目录里，列的时候按那一刻算）；Agent 本身不是 `relay`。
  那台还没探测过模型的 Agent（记录里模型列表为空）只列它的默认模型，连默认模型也没有的不列。
- 一个也列不出来时，打开会话（含读模型列表）以「空间里没有能借用的 Agent」失败，Coda 把它和清单的 `setupHint` 一起显示，模型列表为空。
- 列表在打开会话那一刻读，同一个会话里不变。

## 权限

- `coda/plugin@1` 的 `spawn-agent`：用这台机器上已装的 Agent 起进程（用的是机主的登录和额度）。
- `coda/agent@1`、`coda/machine@1` 的 `read`：读空间目录里各台的 Agent 与机器（名字、在线与否），列模型。
- 协议 `relay/host@1` 是这个插件自己定义并实现的，打开别台的这两条流不另要权限；两条流归在权限组 `agent` 里。

不做权限控制与隔离：空间里任何一台装了 relay 的机器，都能在这台上起任何已装的 Agent，在 Agent 自己的权限范围内读写这台机器。只在你信任空间里每一台机器时装。

## 两台之间的约定

每台装了它的机器由模块放一条本机持有的记录：协议 `relay/host@1`，key `host`，`spec` 与 `status` 都是 `{}`。
用的那台按记录的 `owner`、`location` 找到 Agent 所在那台，用 `coda.openStream({ kind: 'relay/host@1', id }, …)` 打开它的两条流。

两条流都只收 relay 插件自己的来访（`ctx.caller.plugin` 为 `relay`，别的一律 `forbidden`、`effects: none`）。这不是权限控制，只是保证它们只被这个插件在另一台上的那一半用。

### 会话键与目录

参数 `session` 是会话键：只收小写字母、数字、`_`、`-`，1 到 64 个字符，不合的（含大写字母的也是）是 `invalid_input`。
只收小写，是因为 macOS 的卷默认不区分大小写，只差大小写的两个键会落到同一个目录。
同一个会话键对应 Agent 所在那台上的同一个工作目录：`<插件状态目录>/sessions/<session>/`，不存在就建；同一个会话键重开 `out` 用的永远是这个目录。

### `out`（读流）

```js
const response = await coda.openStream(host, 'out', { search: `?session=${session}&agent=${agent}`, signal });
```

- 参数：`session`（会话键）、`agent`（Agent ID：小写字母开头，小写字母、数字和 `-`，至多 40 个字符）。
- 打开时在会话目录里用 `coda.spawnAgent(agent, { cwd })` 起这个 Agent。`agent` 是 `relay` 的拒绝（`invalid_input`、`effects: none`，防套娃）；
  Agent 没装、起不来等失败原样交回（如 `not_found`）。
- 回答 `200`，`content-type: application/x-ndjson`。Agent 起成功就马上写一个空行（`\n`，同保活的空行），所以 **`out` 有回答即表示 Agent 已起来，可以开始写 `in`**；
  起不来则以失败回答，一个字节也不写。ACP 的 Agent 要等客户端先发 `initialize` 才有输出，而 `coda.openStream` 要等到第一个字节才回答，这个空行让它不用等。
- 之后的响应体是 Agent 标准输出的字节，原样、按产生的快慢逐块送出，不缓冲、不改写。标准错误不进响应体，写进这台 relay 的日志。
- **保活**：连续 30 秒没有字节，且上一块以换行结束（不在一行中间），就写一个空行（`\n`）。ACP 的空行不是消息，读的一方丢掉它即可（`coda.frames.read` 本来就跳过空行）。
- **一个会话键同一时刻只有一个活着的 Agent**（按进程算）：同一会话键再打开 `out`，先结束上一个 Agent（整组）、等它的进程真正退出，再起新的；上一条 `out` 随之结束。对端重连后要重新握手、恢复会话。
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
- `out` 有了回答（Agent 已起来）之后 `in` 才收；对端先拿到 `out` 的回答再写。

## 用的那台：入口与模块

Agent `relay` 的进程（`agent/entry.mjs`）只是一根管子：连上本插件模块开的 Unix socket，标准输入原样送过去，收到的原样写到标准输出；
连不上或连接断了（模块停了、插件重启）就在标准错误写一句原因、以非零退出。一条连接是一个会话的一次进程生命，会话的状态只在这条连接上。

- socket 在系统临时目录下一个 0700 的私有目录里（状态目录的路径可能长过 socket 路径的上限），状态目录里的 `agent-socket` 文件写着它的路径，整个换上，不会读到一半。
  每一代模块用自己的目录，停下时只删自己的；`agent-socket` 不删，由下一代换掉，指着已删的 socket 时入口连不上、照上面退出。
- ACP 全在本机回答（`lib/client.mjs`）：
  - `initialize`：能力固定为 `loadSession: false`、`sessionCapabilities.systemPrompt`、`_meta.coda.probe`，不声明图片等额外输入，不恢复会话。参数留着，下一块拿去和真 Agent 握手。
  - `session/new`：会话 ID 是一个 UUID（小写、数字与 `-`，也当对方那台的会话键用），配置项见上「选 Agent 与模型」；带 `_meta.coda.probe: true` 的是探测，照样回答，只是不留参数、不接 prompt（-32602）。
    普通会话的参数（`cwd`、`systemPrompt` 等）留着，下一块用。
  - `session/set_config_option`：设模型（`model`）、强度（`effort`）与那个模型的其余选项，回答是设好后的全部配置项；换模型时强度与选项回到默认。
    对方的其余选项在 ACP 里的 ID 是 `option:<对方的原 ID>`，与 `model`、`effort` 互斥，会话里记的是对方的原 ID 与原取值；加了前缀超过 100 个字符（Coda 对配置项 ID 的上限）的选项不列出。
    强度与选择型选项里「Agent 默认」（`_meta.coda.default`）的取值是空串：Agent 记录里的取值至少一个字符，所以不会与对方的真实取值相同（如 Codex 速度的「标准」就是 `default`）；选它是清掉选择。
    不认识的会话 -32002，不合的取值 -32602。不报旧式的 `models`，所以 Coda 不会发 `session/set_model`。
  - `session/prompt` 以「relay 还没接通别台的 Agent」失败；`session/cancel` 什么也不用做。
- 模型的取值是 `<机器 ID>/<Agent ID>/<对方的模型 ID>`：机器 ID（后端的 UUID）与 Agent ID 都没有 `/`，所以前两个 `/` 之后整个是对方的模型 ID，含 `/` 也拆得对（`parseModel`）。
  取值至多 200 个字符（用量记录对模型 ID 的上限），超出的模型不列。

## 已知限制

- 「用的那台」还不连对方：选得到、列得出模型，对话还不行（见开头）。
- 开关型选项不知道对方的默认，没设时显示为关。

- 会话目录（`<插件状态目录>/sessions/<session>/`）不清理，用过的会话键各留一个目录，会一直累积。
- 不做权限控制、隔离与文件同步：Agent 在会话目录里工作，看到的是 Agent 所在那台的文件系统。
- 插件重启（插件宿主换代、更新、卸载、后端重启）时它起的 Agent 都随之结束。
- 只在空间之内，不对好友开放。
