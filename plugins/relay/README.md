# 跨机器 Agent（relay）

在空间里一台机器（「用的那台」）的会话里，用另一台机器（「Agent 所在那台」）上已装的 Agent。会话是用的那台后端的本地会话，
真正的 Agent 进程跑在 Agent 所在那台，两台之间经 Coda 记录的流把 ACP（按行分隔的 JSON-RPC）接起来。

> 建设中。现在只有「Agent 所在那台」一侧：记录与两条流。「用的那台」的 Agent（入口、ACP 握手与转发、模型列表、路径换算）和断线后恢复会话还没有，
> 所以装上之后还选不到它。

借来的 Agent 是**干净**的：由 Coda 的 `spawnAgent` 起，只带它所属插件自己的环境，不带 Coda 的 MCP、会话说明与 Skill，也不带调用方的任何东西。
用的是 Agent 所在那台的登录和额度。只在空间之内：好友到不了这两条流。

## 怎么装

**两台都要装**，空间里每台装了它的机器都可以既借出、也借用。要求 Coda API Level 28。

## 权限

- `coda/plugin@1` 的 `spawn-agent`：用这台机器上已装的 Agent 起进程（用的是机主的登录和额度）。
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

## 已知限制

- 会话目录（`<插件状态目录>/sessions/<session>/`）不清理，用过的会话键各留一个目录，会一直累积。
- 不做权限控制、隔离与文件同步：Agent 在会话目录里工作，看到的是 Agent 所在那台的文件系统。
- 插件重启（插件宿主换代、更新、卸载、后端重启）时它起的 Agent 都随之结束。
- 只在空间之内，不对好友开放。
