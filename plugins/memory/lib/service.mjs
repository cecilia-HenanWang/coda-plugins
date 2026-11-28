// 六个记忆工具的业务编排：wake、note、nap、recall、zoom、forget。
// 这个文件不碰文件系统：磁盘读写只经 store.mjs，算法只用 optmem.mjs，项目锁只用 queue.mjs。
//
// 读写纪律
//   · wake、recall、zoom 是只读操作，不拿项目锁，前后整个研究仓逐字节不变（I6），记忆目录不存在时也不创建它。
//   · note、nap（带参数）、forget 是写操作：从打开记忆目录、取条数、算下一个待压缩块、比对，到调用 store.mjs 的写函数，
//     整体在同一把项目锁里，凭证原样传给写函数（I7）。nap 不带参数时只读，不拿锁。
//   · 插件自己从不调用模型，也没有后台任务：摘要由宿主会话里的 Agent 写，这里只把要压缩的原文或两半摘要交出去（NapPrompt）。
//   · 写操作在磁盘改动已经生效之后才发现的问题（组装下一条压缩提示时读到坏的摘要或坏的日志记录）照常抛出，
//     但消息必须先说清已经生效的部分（note 以「已记为 #<id>，不要重记」开头），免得调用方把同一件事再做一遍。
//
// 参数
//   · 每个操作自己校验全部参数，不依赖宿主按清单 schema 做过的校验；不合法一律 invalid_argument，且发生在任何磁盘改动之前。
//   · 文案一律中文。结果里的 text 是按 \n 连接的多行串，行的格式与上游一致：
//     一条记忆是 `#12 2026-11-29 正文`，一个块的摘要是 `#16-31 摘要`（块的两端都含）。每行以 # 开头，行首行尾没有多余的空白，
//     末尾没有多余的换行；wake、zoom、recall 与压缩提示里的同一条记忆，写出来逐字相同。
//
// 每个操作都可能抛：memory_dir_invalid、memory_dir_outside、config_invalid、store_corrupt（见 store.mjs 的 openStore）；
// 写操作另可能抛 lock_timeout。各操作自己的错误码写在各自的说明里。错误都是 definitions.mjs 的 fail(code, message)。
import { fail } from './definitions.mjs';

/**
 * 一次调用的上下文，由 main.mjs 按会话的工作区拼出。
 *   projectId  项目 ID，项目锁按它分
 *   repoDir    研究仓检出目录的绝对路径（可以是 worktree）
 *   stateDir   插件状态目录，锁目录在它下面
 *   settings   settings.mjs 的 readSettings 的结果；这里用 memoryDir 与 wakeLines
 *   now        取日期用的时刻，缺省为调用时的 new Date()；测试用它固定日期
 * @typedef {{projectId: string, repoDir: string, stateDir: string, settings: {enabled: boolean, wakeLines: number, memoryDir: string}, now?: Date}} Context
 */

/**
 * 一条压缩提示：请宿主 Agent 把一个块压成一行摘要，再调 memory_engine_nap 交回来。
 *   block        要压缩的块，如 "0-1"、"16-31"；交回时原样填进 nap 的 block
 *   limit        摘要的 UTF-8 字节数上限（这个记忆目录的 entryChars）
 *   source       'raw'：块不超过 RAW_MAX 条，text 是原始记忆，每条一行；'summaries'：text 是左右两半的摘要，共两行
 *   text         要压缩的内容，行的格式同上
 *   remaining    压完这一块之后还剩几块待压缩（不含这一块）
 *   instruction  给 Agent 的中文指示：压成一行、不超过 limit 字节、只留有长期价值的、不要编造，然后调 memory_engine_nap
 * @typedef {{block: string, limit: number, source: 'raw' | 'summaries', text: string, remaining: number, instruction: string}} NapPrompt
 */

const TODO = name => fail('not_implemented', `记忆引擎的 ${name} 尚未实现`);

/**
 * 读出近清远粗的全景记忆。只读。
 *
 * 取 T = snapshot ?? 当前条数，按 cover(T, sizes.wakeLines) 渲染：size 为 1 的块给原文，更大的块给摘要；
 * 全部行按 paginate 分片，返回第 part 片。之后每一片都用同一个 T 渲染，所以两片之间插进来的 note 不会让分界漂移。
 *
 * 三种结果：
 *   空库（T 为 0）  { awake: true, total: 0, text }
 *                   text 是初始提示，写明记忆目录在哪、用 memory_engine_note 记第一条。不建目录；此时不检查 part 的范围。
 *                   只在没给 snapshot 且日志为空时出现（给了 snapshot 时它不小于 1，大于当前条数即报错）。
 *   被阻塞          { awake: false, blocked: { block, pending }, nap }
 *                   覆盖里有块还没有摘要。blocked.block 是其中最靠前（最旧）的那一块，blocked.pending 是按 T 算的待压缩总块数，
 *                   nap 是下一个该压的块（最小的优先，不一定就是 blocked.block）。压完再 wake。
 *   正常            { awake, part, parts, snapshot, total, text, next?, nap? }
 *                   awake 当且仅当这是最后一片；part、parts 是第几片、共几片；snapshot 是渲染用的 T；total 是此刻日志的条数（不小于 snapshot）；
 *                   text 是这一片的行。不是最后一片时带 next: { part: part + 1, snapshot }，照着再调一次。
 *                   最后一片且按 T 还有待压缩的块时带 nap。
 * awake: true 只出现在最后一片（或空库）；nap 只随最后一片或被阻塞的结果出现。
 *
 * @param {Context} ctx
 * @param {{part?: number, snapshot?: number}} input  part 从 1 起，缺省 1；snapshot 缺省取当前条数
 * @returns {Promise<object>}
 * @throws invalid_argument  part 不是正整数或超过片数；snapshot 不是正整数或大于当前条数
 * @throws summary_corrupt   覆盖里某一块的摘要坏了
 */
export async function wake(ctx, { part = 1, snapshot } = {}) { throw TODO('wake'); }

/**
 * 追加一条记忆。写操作，整体在项目锁内。
 * 文本先过 checkText(text, sizes.entryChars)；日期取 ctx.now 的本机日期（YYYY-MM-DD，本机时区）。第一条记忆顺带建出记忆目录。
 * 结果 { id, date, total, nap? }：id 是这条记忆的编号，total = id + 1，nap 是按 T = id + 1 算的下一个待压缩块（没有就不带）。
 * 同一项目的并发调用拿到的 id 恰为连续整数，不重复、不跳号。
 * @param {Context} ctx
 * @param {{text: string}} input
 * @returns {Promise<{id: number, date: string, total: number, nap?: NapPrompt}>}
 * @throws invalid_argument  文本为空、多行、含控制字符、有孤立代理项、超过 entryChars 字节
 * @throws summary_corrupt   组装压缩提示时发现缺了半边摘要；这时记忆已经写下，消息以「已记为 #<id>，不要重记」开头
 */
export async function note(ctx, { text } = {}) { throw TODO('note'); }

/**
 * 查询或完成压缩。block 与 summary 必须同给或同缺。
 *
 * 不带参数（只读，不拿锁）：{ done, nap? }。done 为 true 表示没有待压缩的块；否则 nap 是下一个。
 *
 * 带参数（写操作，「取 T → 算下一个待压缩块 → 比对 → 写摘要」整体在项目锁内）：{ status, block, done, nap? }
 *   status 'saved'            block 正是下一个待压缩的块，摘要已写下
 *          'already_settled'  block 不是下一个，但它的摘要已经建成（别的会话先做了），什么都没改
 *          'raced'            block 是下一个，但写的时候这一层的条数已经变了（store.mjs 的写函数返回 false），什么都没改
 *   block 原样回显；done、nap 是这次调用之后的状态，含义同上。
 * 校验顺序：先 parseBlock(block)，再比对，比对通过才 checkText(summary, sizes.entryChars)。
 * 压缩提示的正文：size ≤ RAW_MAX 取原始日志，更大的取左右两半的摘要。
 *
 * @param {Context} ctx
 * @param {{block?: string, summary?: string}} input
 * @returns {Promise<{done: boolean, nap?: NapPrompt, status?: 'saved' | 'already_settled' | 'raced', block?: string}>}
 * @throws invalid_argument  只给了 block 或只给了 summary；block 不是合法的块；summary 不合 checkText
 * @throws wrong_block       block 不是下一个待压缩的块，也还没建成；消息指出正确的块（没有待压缩的块时照实说）
 * @throws summary_corrupt   组装提示时发现缺了半边摘要；消息提示用 memory_engine_forget 丢掉坏的那一块
 */
export async function nap(ctx, { block, summary } = {}) { throw TODO('nap'); }

/**
 * 用正则搜索全部记忆。只读。
 * new RegExp(pattern, 'iu') 对整行 `#id date text` 匹配；一趟流式扫描（T 取调用时的条数），只留最新的若干条：
 * 同时满足不超过 limit 条、不超过 sizes.partLines 行、总字节数（每行加 1 个换行）不超过 sizes.partChars；按旧到新输出。
 * 结果 { matches, shown, truncated, text }：matches 是命中的总条数，shown 是给出的条数，truncated = shown < matches；
 * 没有命中时 text 为空串。
 * @param {Context} ctx
 * @param {{pattern: string, limit?: number}} input  limit 缺省 RECALL_LIMIT_MAX
 * @returns {Promise<{matches: number, shown: number, truncated: boolean, text: string}>}
 * @throws invalid_argument  pattern 不是非空字符串、超过 PATTERN_MAX 个字符（按 Unicode 码点计，与清单的 maxLength 同口径）、
 *                           不是合法的正则；limit 不是 1 … RECALL_LIMIT_MAX 的整数
 */
export async function recall(ctx, { pattern, limit } = {}) { throw TODO('recall'); }

/**
 * 把一个块展开成左右两半，供逐层下钻。只读。
 * 两半各按 wake 的样子渲染成一行：size 为 1 的半边给原文；更大的半边给摘要，还没压缩的写「#a-b 尚未压缩」；
 * 整个落在现有记忆之后的半边（lo ≥ T）跳过。结果 { block, text }，block 原样回显，text 是一行或两行。
 * @param {Context} ctx
 * @param {{block: string}} input
 * @returns {Promise<{block: string, text: string}>}
 * @throws invalid_argument  block 不是合法的块
 * @throws out_of_range      块的 lo ≥ 当前条数
 * @throws summary_corrupt   某半边的摘要坏了
 */
export async function zoom(ctx, { block } = {}) { throw TODO('zoom'); }

/**
 * 丢掉一个块的摘要以及一切由它建出来的上层摘要，之后由 nap 重建。写操作，整体在项目锁内。不碰 LOG.txt。
 * 结果 { forgotten, from, nap? }：forgotten 是丢掉的摘要条数，from 是其中最小、最靠前的那一块（丢弃结果的第一项），
 * nap 是丢完之后的下一个待压缩块。
 * @param {Context} ctx
 * @param {{block: string}} input
 * @returns {Promise<{forgotten: number, from: string, nap?: NapPrompt}>}
 * @throws invalid_argument  block 不是合法的块
 * @throws not_found         那里没有摘要（一条都没丢）
 */
export async function forget(ctx, { block } = {}) { throw TODO('forget'); }
