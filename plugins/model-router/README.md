# 模型路由

把空间里零散的物理模型服务（别的插件提供的、各台机器上的）收成几个**逻辑模型组**：Agent 只填组名（比如 `fast`、`smart`），本机的路由器按策略挑一个物理服务（叶子）转过去，叶子出故障就自动换下一个。

需要 Coda API Level 30 及以上（`coda.modelServices`）；更旧的宿主上插件启动时会给出明确的错误，不影响别的插件。不依赖任何中心服务，每台机器自己路由。

## 三个本机逻辑模型服务

插件为每种接口提供一个 `scope: "local"` 的模型服务，名字在各台机器上相同（`models/l-…`），在模型服务的选择里就是「模型路由 · …」：

| 服务 | 接口 | 客户端请求的路径（在 Coda 的本机入口之后） |
| --- | --- | --- |
| 模型路由 · OpenAI Chat | `openai-completions` | `GET /models`、`POST /chat/completions` |
| 模型路由 · OpenAI Responses | `openai-responses` | `GET /models`、`POST /responses` |
| 模型路由 · Anthropic | `anthropic-messages` | `GET /v1/models`（也认 `/models`）、`POST /v1/messages` |

它们在本机一个只监听 `127.0.0.1` 的 HTTP 路由器上（端口随机，启动时经 `coda.modelServices.registerLocal` 登记，日志里打印各服务的 `models/l-…` 名）。路由器是**纯透传**：不转换协议，不记录请求与响应的正文，也不记录任何认证头。

## 策略与无中心同步（`model-router/policy@1`）

策略是一份快照：

```
{ version: { generation, editor },
  groups: { <组名>: { canonicalModel?, paidFallback,
    apis: { <接口>: { tiers: [{ name, cost: "free"|"paid", preferLocal?, members: [{ leafId, model, pool?, enabled }] }] } } } }
```

- 组名只允许字母、数字、`.`、`_`、`-`（字母数字开头，至多 128 个字符）；`groups` 为空对象合法（删光组后防旧组复活）。整条记录须小于 Coda 的单记录上限，校验有组数、tier 数、成员数与字符串长度的上限。
- 版本全序：`generation` 大者胜，相同按 `editor` 字典序（大者胜）；完全相同是同一个版本。
- 每台装了本插件的机器持有**自己的一条**记录：`spec` 是本机已应用的完整快照，`status` 是同步摘要（已应用的版本、本机名、最近刷新时间、冷却项个数，不含任何密钥与请求内容）。摘要只在策略变化时立即写，否则至多每 60 秒一次且只在摘要变了才写，冷却的频繁变化不会写记录。
- 启动先读状态目录里的 `policy.json`（损坏则忽略并记日志）使其生效，再监听全空间的策略记录。看到任何一条记录的版本**严格高于**本机已应用的、且结构合法，就立即生效、原子落盘，并把**同一个 version 原样**写进本机记录（不升 generation、不改 editor）。同版本、更低的版本和不合法的记录一律忽略。所以编辑者离线后，新上线的机器也能从任一存活节点拿到最新策略，也不会引起写入风暴。
- 操作 `save`（写权限组）：`{ groups, base? }`。给了 `base` 且不等于本机已应用的版本（`null` 表示本机还没有策略）回 `conflict`，调用方刷新后重试。新版本的 `generation` 是本机见过的最大 generation 加一，`editor` 是本机的稳定机器 ID（`coda/machine@1`，读不到则 `unavailable`）。
- 操作 `status`（safe，读权限组）：本机已应用的版本、各接口下的组名、当前的物理叶子表（不含叶子的地址）、生效中的冷却项、最近 50 条路由记录（时间、组名、接口、命中的叶子与模型、tier 名与 cost、状态码、耗时、是否切换过）。只含非密信息，管理页读它。
- 登记给 Coda 的 `revision` 取「该接口下可见组名的集合」的摘要，只在集合变化时更新；成员、tier、冷却的变化不触发。

## 路由与故障切换

请求体里的 `model` 是组名；不是该接口下已配置的组是 `404`。路由只走「逻辑组 → 物理叶子」一跳，叶子按 `id` 与接口（`kind`）严格匹配，找不到的成员跳过。

候选队列（按请求时冻结的策略快照）：

1. 按 tier 顺序；`cost: "paid"` 的 tier 只在组的 `paidFallback` 为 `true` 时进入。
2. 同一 tier 内，`preferLocal` 不为 `false` 时本机的叶子优先，其余保持写明的顺序。
3. 按 (叶子, 模型) 去重；跳过 `enabled: false` 的成员、宿主标为离线的叶子、处于冷却的叶子或额度池。

每次尝试把请求体的 `model` 换成成员的 `model`，转到 `叶子地址 + 剩余路径`（叶子地址已含叶子自己的路径，如 `/openai/v1/chat/completions?x=1` → `<叶子>/chat/completions?x=1`，`/anthropic/v1/messages` → `<叶子>/v1/messages`），带占位凭据（OpenAI 系 `Authorization: Bearer coda`，Anthropic `x-api-key: coda`；客户端自己的凭据不转发，`anthropic-version`、`anthropic-beta` 等原样带）。

响应头提交**之前**按状态分类：

| 情形 | 处理 |
| --- | --- |
| 连接失败、连接超时（10 秒）、等响应头超时（10 分钟）、`500`、`502`、`503`、`504` 及别的 5xx | 该叶子冷却 15 秒，换下一个（`503` 只冷却这一个叶子，不波及同机的别的叶子） |
| `429` | 按 `Retry-After`（秒或 HTTP 日期，缺省 60 秒，钳在 5–300 秒）冷却额度池（成员的 `pool`，没写则 `叶子:模型`），换下一个 |
| `401`、`403` | 该叶子冷却 5 分钟，换下一个 |
| `400`、`404`、`413`、`422` 及别的 4xx | 不重试、不进付费兜底，原样把上游的状态、头、体返回客户端 |
| `2xx` | 透传状态、头与流；加诊断头 `x-coda-router-leaf`、`x-coda-router-model`、`x-coda-router-tier`（非 ASCII 的用 `encodeURIComponent`） |

保护：单个请求至多尝试 8 次，超过 15 分钟不再发起新尝试，请求体上限 32 MiB（超出 `413`）。全部失败时回最后一个上游留下的失败响应（失败响应体读进内存，超过 256 KiB 的不留），没有就是 `503`。一旦开始往客户端写，**绝不**重试，也不拼接别的模型的输出：流中途出错直接断开客户端连接；客户端断开则立即销毁上游请求。冷却只在内存里，重启清零。

## `/models` 的口径

`GET …/models` 返回策略里该接口下**全部**组名（叶子离线也保留），一份同时合 OpenAI 与 Anthropic 的列表：

```json
{ "object": "list", "has_more": false, "first_id": "fast", "last_id": "smart",
  "data": [{ "id": "fast", "object": "model", "type": "model", "display_name": "fast", "created": 1796000000, "created_at": "2026-12-01T00:00:00.000Z", "owned_by": "model-router" }] }
```

仓库里 claude、codex、opencode 插件列模型时都只读 `data[].id`（Anthropic 的另看 `has_more`/`last_id` 翻页，这里恒为 `false`），请求会带 `?limit=1000` 之类的查询串，路由器忽略查询串。claude 插件把模型服务地址直接接 `/models`，所以 Anthropic 服务的 `/anthropic/models` 与 `/anthropic/v1/models` 都认。三个插件不用改。

## 已知限制

- 不支持有状态的 `previous_response_id`（`openai-responses` 请求带它直接 `400`）：响应存在某一台叶子上，跨节点路由不了，请带完整上下文。
- 不跨协议转换：OpenAI Chat、Responses、Anthropic 各自的组只路由到同一接口的叶子。
- 叶子不可达时的切换只发生在响应头之前；响应已经开始后出错，由客户端自己重试。
- 冷却与最近路由记录只在内存里。
