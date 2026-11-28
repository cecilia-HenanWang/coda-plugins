// 一个记忆目录的全部磁盘读写：路径边界、定宽 seek、追加、修尾、建树、截断。引擎碰研究仓只经过这个文件。
//
//   <repoDir>/<memoryDir>/LOG.txt       只追加、永不编辑的日志，每条 LOG_REC 字节
//   <repoDir>/<memoryDir>/TREE/<size>   块大小为 size（2、4、8…）那一层的摘要，每条 TREE_REC 字节
//   <repoDir>/<memoryDir>/config        可选，手写的尺寸覆盖；本引擎从不生成、从不改写它
//
// 不变式（I1–I4 在 optmem.mjs）：
//   I5 路径边界：openStore 先用 settings.mjs 的 normalizeMemoryDir 校验写法（仓内相对目录，拒绝绝对路径、..、\），
//      再从 <repoDir>/<memoryDir> 起逐级向上找到最深的已存在路径（按 lstat 判断，悬空的符号链接也算存在），
//      它的 realpath 必须落在 realpath(repoDir) 之内，否则 memory_dir_outside。
//      LOG.txt、config、TREE/<size> 必须是普通文件，TREE 必须是目录（都用 lstat 判断，符号链接一律拒绝）。
//   I6 读零写：openStore、logCount、logSlice、logScan、treeCount、treeGet 不创建、不修改、不截断任何东西；
//      日志的残尾由 floor 自然忽略，读不满一条的树记录当作未建。
//   I7 写必持锁：三个写函数的第一行是 assert(lock?.held)。凭证只来自 queue.mjs 的项目锁，由 service.mjs 在锁内传进来；
//      锁释放后凭证的 held 变成 false。
//   I8 追加协议（日志的追加，锁内）：第一次写才建记忆目录 → 文件长度不是 LOG_REC 的整数倍时，残尾不含 \n 才截掉（崩溃残留），
//      含 \n 即 store_corrupt（异构文件）→ 对最后一条完整记录跑 decodeLog → id = 长度 / LOG_REC → 单次 write 写下整条记录 → fsync。
//      LOG.txt 除此之外没有任何写入路径。
//   I9 树是稠密前缀缓存：建树只在该层条数恰为 lo / size 时追加一条（先截残尾）；丢弃从 size 起逐层把文件截到 floor(lo / size) 条，
//      直到 size > T。TREE/ 整个删掉后可由 nap 重建，LOG.txt 的字节不变。
//
// 尺寸的优先级：记忆目录里的 config > 插件设置 memory.wakeLines > KNOBS 的默认值。
//
// 错误契约：
//   · 一切校验先于一切改动。抛 store_corrupt、summary_corrupt、config_invalid、invalid_argument、memory_dir_* 时，
//     磁盘上的每个字节都和调用前一样（不建目录、不截尾、不追加）。
//   · 记忆目录里的条目类型不对（该是普通文件的是符号链接、目录或别的；TREE 不是真目录；记忆目录本身不是目录）→ store_corrupt，
//     消息写明是哪个路径（相对仓库）。
//   · 没有列在说明里的文件系统错误（EACCES、ENOSPC、EIO…）原样抛出，不吞、不改写。
//   · 写函数拿不到有效凭证是调用方的 bug：assert 失败抛 AssertionError，不带 code。
import { fail } from './definitions.mjs';

/**
 * 一个打开的记忆目录。只由 openStore 构造，是冻结的普通对象（sizes 一并冻结）；别处不要自己拼。
 *   dir    记忆目录的绝对路径，恰为 path.join(repoDir, rel)（不取 realpath）
 *   rel    规范化后的记忆目录（相对仓库，如 ".memory"），给消息用
 *   sizes  这个目录此刻生效的尺寸
 * @typedef {{dir: string, rel: string, sizes: {wakeLines: number, entryChars: number, partChars: number, partLines: number}}} Store
 */

/**
 * @typedef {{lo: number, hi: number}} Block                     见 optmem.mjs
 * @typedef {{id: number, date: string, text: string}} LogEntry  见 optmem.mjs
 * @typedef {{readonly held: boolean}} ProjectLock               锁凭证，见 queue.mjs
 */

const TODO = name => fail('not_implemented', `store.${name} 尚未实现`);

/**
 * 校验路径边界（I5），读 config，算出生效的尺寸。不创建任何东西：记忆目录不存在也照常返回（之后读到的都是空）。
 * sizes = { wakeLines: config 的 WAKE_LINES ?? wakeLines, entryChars: ENTRY_CHARS ?? KNOBS.ENTRY_CHARS,
 *           partChars: PART_CHARS ?? KNOBS.PART_CHARS, partLines: PART_LINES ?? KNOBS.PART_LINES }。
 * config 按 UTF-8 读，交给 optmem.mjs 的 parseConfig，where 传 `<rel>/config`。
 * @param {string} repoDir     研究仓检出目录的绝对路径（必须存在）
 * @param {string} memoryDir   设置里的记忆目录，原样传入
 * @param {{wakeLines: number}} options  wakeLines 是插件设置层的值（readSettings 已保证是 WAKE_LINES_MIN–WAKE_LINES_MAX 的整数）
 * @returns {Promise<Store>}
 * @throws memory_dir_invalid  normalizeMemoryDir 不接受（它抛的 Error 没有 code，这里转成这个 code，消息照用）
 * @throws memory_dir_outside  最深的已存在路径的 realpath 不在仓库内，或它是悬空的符号链接
 * @throws store_corrupt       记忆目录、LOG.txt、config、TREE 的类型不对
 * @throws config_invalid      config 不是合法 UTF-8，或 parseConfig 不接受
 */
export async function openStore(repoDir, memoryDir, { wakeLines }) { throw TODO('openStore'); }

/**
 * 日志里完整记录的条数：floor(LOG.txt 的字节数 / LOG_REC)；文件或目录不存在为 0。只看长度，不解码。
 * @param {Store} store
 * @returns {Promise<number>}
 * @throws store_corrupt  LOG.txt 不是普通文件
 */
export async function logCount(store) { throw TODO('logCount'); }

/**
 * 记忆 [lo, hi)，一次 seek 一次读；在 Buffer 上按 LOG_REC 切片，逐条用 decodeLog(片, lo + i) 严格解码（I1、I3）。
 * 前置条件：0 ≤ lo ≤ hi，都是整数，hi 不超过调用方手里的快照 T。lo === hi 返回 []。
 * @param {Store} store
 * @param {number} lo
 * @param {number} hi
 * @returns {Promise<LogEntry[]>}  恰好 hi - lo 条，按 id 升序
 * @throws store_corrupt  读不满 hi - lo 条完整记录（日志比快照短），或任何一条解码失败
 */
export async function logSlice(store, lo, hi) { throw TODO('logSlice'); }

/**
 * 记忆 [0, T)，按 id 升序流式给出。分块读（每块固定条数），同一时刻只持有一块，内存占用与日志规模无关；
 * 每条用 decodeLog 严格解码。读到第 T 条为止，之后追加的不读。块与块之间是真正的异步读，事件循环不会被一次长扫描占死。
 * @param {Store} store
 * @param {number} T  快照条数，非负整数
 * @returns {AsyncGenerator<LogEntry, void, void>}
 * @throws store_corrupt  读不满 T 条完整记录，或任何一条解码失败
 */
export async function* logScan(store, T) { throw TODO('logScan'); }

/**
 * size 那一层已建的摘要条数：floor(TREE/<size> 的字节数 / TREE_REC)；文件或 TREE 目录不存在为 0。只看长度，不解码。
 * @param {Store} store
 * @param {number} size  块大小，不小于 2 的 2 的幂
 * @returns {Promise<number>}
 * @throws store_corrupt  TREE 不是目录，或 TREE/<size> 不是普通文件
 */
export async function treeCount(store, size) { throw TODO('treeCount'); }

/**
 * 块 [lo, hi) 的摘要，一次 seek 一次读。未建（文件不存在，或读不满一条记录）返回 null。
 * @param {Store} store
 * @param {Block} block  size 不小于 2
 * @returns {Promise<string | null>}
 * @throws summary_corrupt  记录在但空白或解码失败；消息带块的写法（如 16-31），并提示用 memory_engine_forget 丢掉它再重建
 * @throws store_corrupt    TREE 不是目录，或 TREE/<size> 不是普通文件
 */
export async function treeGet(store, block) { throw TODO('treeGet'); }

/**
 * 追加一条记忆，返回它的 id。LOG.txt 唯一的写入路径，协议见 I8；第一行 assert(lock?.held)（I7）。
 * text 必须是 checkText 给出的规范形；这里经 encodeLog 再校验一次，且先于任何磁盘改动。
 * 返回时这条记录已 fsync；返回的 id 等于追加前 logCount 的值。
 * @param {Store} store
 * @param {ProjectLock} lock  锁凭证
 * @param {string} date     YYYY-MM-DD
 * @param {string} text     规范形的正文
 * @returns {Promise<number>}
 * @throws invalid_argument  encodeLog 不接受
 * @throws store_corrupt     残尾含 \n、最后一条完整记录解码失败，或 LOG.txt 不是普通文件；文件逐字节不变
 */
export async function logAppend(store, lock, date, text) { throw TODO('logAppend'); }

/**
 * 写下块 [lo, hi) 的摘要（I9）；第一行 assert(lock?.held)（I7）。
 * 只在这一层的条数恰为 lo / size 时追加一条（先截掉残尾，必要时建 TREE 目录）并 fsync，返回 true；
 * 条数不是 lo / size 时什么都不改，返回 false：这一块已被别人建了，或它前面的块被忘掉了。
 * text 必须是规范形；这里经 encodeTree 再校验一次，且先于任何磁盘改动。
 * @param {Store} store
 * @param {ProjectLock} lock  锁凭证
 * @param {Block} block     size 不小于 2
 * @param {string} text     规范形的摘要
 * @returns {Promise<boolean>}
 * @throws invalid_argument  encodeTree 不接受
 * @throws store_corrupt     TREE 不是目录，或 TREE/<size> 不是普通文件
 */
export async function treePut(store, lock, block, text) { throw TODO('treePut'); }

/**
 * 忘掉块 [lo, hi) 的摘要和一切由它建出来的摘要（I9）；第一行 assert(lock?.held)（I7）。
 * 从 size = hi - lo 起逐层翻倍，直到 size > T：这一层的条数 n 大于 k = floor(lo / size) 时，把文件截到 k 条，
 * 被截掉的块 [i·size, (i+1)·size)（i = k … n-1）记入结果；n ≤ k 的层不动。同层在它之后的块一并丢掉，之后由 nap 重建。
 * 不碰 LOG.txt。
 * @param {Store} store
 * @param {ProjectLock} lock  锁凭证
 * @param {Block} block     size 不小于 2
 * @param {number} T        当前记忆条数（锁内取的 logCount）
 * @returns {Promise<Block[]>}  被丢弃的块：先按层从小到大，层内按 lo 升序；一条都没丢时为 []
 * @throws store_corrupt  TREE 不是目录，或 TREE/<size> 不是普通文件
 */
export async function treeDrop(store, lock, block, T) { throw TODO('treeDrop'); }
