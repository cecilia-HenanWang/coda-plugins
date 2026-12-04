# memory 插件的 OptMem 引擎：只保留的领域说明

`plugins/memory/`（`@coda-console/memory` 0.2.0 起；0.3.0 起记忆按项目存放）的记忆引擎是纯 Node.js、零依赖的 OptMem 实现。
结构、不变式与验证都已写进代码契约（`plugins/memory/lib/*.mjs` 的说明）、L2 规则（`.dickda/lints/memory-architecture.mjs`）和 L3 测试；
这里只留那些从代码里读不出来的背景与取舍。算法基准是 [VictorTaelin/OptMem](https://github.com/VictorTaelin/OptMem) 提交
`1fb164cf39028047781f72ac3bb1e5a691c1dcb0` 的 `memo` 脚本（下称上游）。

## 记忆放在哪

0.3.0 起记忆在本机的插件状态目录里：`<状态根>/plugins/memory/projects/<safeProjectId(项目 ID)>/memory/`（`LOG.txt`、`TREE/`、可选 `config`），与项目写锁 `.lock` 同级。
同一台机器上同一个项目的所有会话（各自的 worktree 与分支）共用这一份，不在检出目录里，不随仓库提交，没有备份；删除或重新注册项目会换项目 ID，看不到旧记忆。
取舍：0.2.x 按检出目录存，会话间互相看不到，多分支追加编号必冲突，所以改成按项目共用；代价是失去 `git diff` 与随仓库备份。
状态目录（`coda.plugin.state`）由 Coda 建好、跨版本保留，见 Coda 仓库 `docs/plugins.md` 的环境变量表。
`memory.memoryDir` 只指向旧版仓内记忆目录：项目的 `memory/LOG.txt` 还不存在、而检出目录里有 `<memoryDir>/LOG.txt` 时，项目第一次调用任一工具就在锁内把
`LOG.txt`、`TREE/`、`config` 原样复制过来（先校验、再复制、最后放下 `LOG.txt`），只导一次，之后不再读写仓内文件。

## 摘要由宿主会话里的 Agent 写

`nap` 的摘要由宿主会话里的 Agent 写，插件自己从不调用模型，也没有任何后台任务。
插件只在工具的返回值里把要压缩的原文或两半摘要交出去，Agent 写好一行再交回来。压缩债平均每条 `note` 一次。

## 定宽文件不能手工编辑

`LOG.txt` 与 `TREE/` 靠行尾空格把每条记录补到固定宽度，位置就是编号。不能手工编辑；编辑器的「保存时去行尾空格」会破坏它。
坏了的结果是工具报 `store_corrupt` 并保持文件不动，不是静默错位。

## 与上游只有三处差别

- 记录宽度：日志每条 600 字节、摘要每条 568 字节（上游是 320 / 288），为的是一条记忆能写下约 186 个汉字。
- 不提供 `init`、`config`、`import` 命令：第一次 `note` 建库，`config` 文件手写。
- `recall` 用 JavaScript 正则（上游是 Python 正则）。

因此存储与上游不互通：600 字节宽的 `LOG.txt` 不能交给上游 `memo` 读，反过来指向上游的旧库时插件拒绝并保持文件不动。
上游仓库在基准提交没有许可证文件，所以本仓库不存放上游代码：`cover` 的黄金表由 `.dickda/verifiers/gen-cover-golden.py` 按提交号现取上游脚本生成。

## 从 0.2.x 升级

自动导入旧仓内 `.memory/`，见上文「记忆放在哪」；导入后仓内的 `.memory/` 可自行删除。

## 从 0.1.x 升级

旧的 `.memory/items/*.md` 卡片不会被读取，也不会被删除。状态目录里旧的 mnemon 索引与二进制成为孤儿文件，可手工删除。
`memory/engine@1` 的协议名没变，但 6 个操作全部换了，没有迁移工具。
