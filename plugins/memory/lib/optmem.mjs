// OptMem 的纯算法：块代数、唤醒覆盖、待压缩块、定宽记录编解码、文本校验、分页、config 解析。
// 全部是纯函数：不碰文件系统、不读时钟、不读环境，同样的输入永远给同样的输出；磁盘读写只在 store.mjs。
// 算法基准是 VictorTaelin/OptMem 提交 1fb164cf39028047781f72ac3bb1e5a691c1dcb0 的 memo 脚本（下称「上游」）；
// cover、待压缩块、分页与 config 的写法和上游相同；记录更宽（LOG_REC 600 / TREE_REC 568，上游 320 / 288），
// 文本校验与记录解码比上游严（I2、I3）。
//
// 不变式（I5–I9 在 store.mjs）：
//   I1 位置即身份：记忆 i 在 LOG.txt 的 [i·LOG_REC, (i+1)·LOG_REC)；块 [k·s, (k+1)·s) 在 TREE/<s> 的 [k·TREE_REC, (k+1)·TREE_REC)。
//      一切切片在 Buffer 上做，逐条解码，绝不在解码后的字符串上切。
//   I2 文本规范形：checkText 接受的文本 trim() 后非空、isWellFormed()、不含 [\u0000-\u001f\u007f\u2028\u2029]、
//      UTF-8 字节数不超过 entryChars。所以对一切规范文本 x，decode(encode(x)) === x
//      （解码用 new TextDecoder('utf-8', { fatal: true }) 再 trimEnd()）。
//   I3 严格解码：decodeLog 要求末字节是 \n、其余字节没有 \n、UTF-8 合法、形如 `#<id> <date> <text>` 且 id === index；
//      任一不满足即 store_corrupt 并指出位置，不做容错。它同时挡住三种事故：指向上游 320 字节宽的旧库、
//      分支合并后编号重复或错位、编辑器删了行尾空格。
//   I4 预算界：cover(T, B) 恰好铺满 [0, T)、块相邻且对齐、块大小朝现在单调不增；块数等于 min(T, B)，
//      唯一例外是 popcount(T) > B 时等于 popcount(T)（对齐块铺满 [0, T) 的数学下界，如 B = 8、T = 511 得 9 块）。
//      B ≥ 53 时对所有安全整数严格不超过 B。
//
// 这里的函数失败时抛 fail(code, message)，消息一律中文；各函数会抛哪些 code 写在各自的说明里。
import { ENTRY_MAX, KNOBS, LOG_REC, PART_CHARS_MAX, PART_LINES_MAX, RAW_MAX, RESULT_BYTES_MAX, TREE_REC, WAKE_LINES_MAX, fail } from './definitions.mjs';

/**
 * 一个块：半开区间 [lo, hi)。size = hi - lo 是 2 的幂，lo % size === 0。size 为 1 的块就是一条记忆。
 * @typedef {{lo: number, hi: number}} Block
 */

/**
 * 一条日志记录解码后的样子。
 * @typedef {{id: number, date: string, text: string}} LogEntry
 */

/**
 * wake 要显示的块：把 [0, T) 铺成至多 budget 块（例外见 I4），越靠近现在越细。与上游的 cover 逐块相同
 * （test/plugins/memory/fixtures/cover-golden.json 是上游实际跑出来的黄金表）。
 *
 * 上游的算法，移植时逐步对应，不要「等价改写」：
 *   1. T ≤ 0 返回 []；T ≤ budget 返回 T 个大小为 1 的块。
 *   2. 记 tile(alpha)：取 root 为不小于 T 的最小 2 的幂，从 [0, root) 起递归对半分——lo ≥ T 的块丢弃；
 *      size > 1 且（hi > T 或 size > alpha × (T - lo)）的块对半分；其余保留——结果按 lo 升序。
 *   3. 在 [0, 1] 上对 alpha 二分恰好 60 轮：lo = 0、hi = 1，每轮 mid = (lo + hi) / 2，
 *      tile(mid) 的块数 > budget 则 lo = mid，否则 hi = mid；最后取 tile(hi)。
 *   4. 块数仍小于 budget 时，反复把「下标最大的、size > 1 的块」对半分，直到够 budget 或没有可分的块。
 * alpha 与 alpha × (T - lo) 都按 IEEE double 计算（JavaScript 的 number 与上游的 Python float 相同）；
 * 块的端点是整数，可以到 2^53 - 1，所以不能用 32 位位运算（|、>>、>>> 之类）。
 *
 * @param {number} T       记忆条数（快照），非负安全整数
 * @param {number} budget  行数预算，正整数
 * @returns {Block[]}  按 lo 升序，满足 I4
 */
export function cover(T, budget) {
  if (T <= 0) return [];
  if (T <= budget) return Array.from({ length: T }, (_, lo) => ({ lo, hi: lo + 1 }));

  let root = 1;
  while (root < T) root *= 2;

  // 二分只需要块数。最后一轮沿同一棵树收集块，先左后右即为日志顺序。
  function tile(alpha, blocks) {
    function visit(lo, hi) {
      if (lo >= T) return 0;
      const size = hi - lo;
      if (size > 1 && (hi > T || size > alpha * (T - lo))) {
        const mid = lo + size / 2;
        return visit(lo, mid) + visit(mid, hi);
      }
      blocks?.push({ lo, hi });
      return 1;
    }
    return visit(0, root);
  }

  let low = 0, high = 1;
  for (let round = 0; round < 60; round++) {
    const alpha = (low + high) / 2;
    if (tile(alpha) > budget) low = alpha;
    else high = alpha;
  }
  const blocks = [];
  tile(high, blocks);
  while (blocks.length < budget) {
    const index = blocks.findLastIndex(({ lo, hi }) => hi - lo > 1);
    if (index < 0) break;
    const { lo, hi } = blocks[index];
    const mid = lo + (hi - lo) / 2;
    blocks.splice(index, 1, { lo, hi: mid }, { lo: mid, hi });
  }
  return blocks;
}

/**
 * 解析块的写法 `<lo>-<hi>`（两端都含，wake 与压缩提示里就是这么写的）："16-31" → {lo: 16, hi: 32}。
 * @param {string} text
 * @returns {Block}
 * @throws invalid_argument  不是字符串、不匹配 ^\d+-\d+$、size < 2、size 不是 2 的幂、lo 没有按 size 对齐、端点超出安全整数
 */
export function parseBlock(text) {
  const match = typeof text === 'string' && /^(\d+)-(\d+)$/.exec(text);
  if (!match) throw fail('invalid_argument', '块应写成两个十进制编号，如 16-31');
  const lo = Number(match[1]), hi = Number(match[2]) + 1;
  const size = hi - lo;
  // 大整数靠近 2 的幂时 log2 会舍入为整数，还要用幂本身核对。
  if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) ||
      size < 2 || 2 ** Math.round(Math.log2(size)) !== size || lo % size !== 0) {
    throw fail('invalid_argument', `块 ${text} 的端点须为安全整数，长度须为 2 的幂且至少为 2，起点须按长度对齐`);
  }
  return { lo, hi };
}

/**
 * 块的写法，parseBlock 的逆：{lo: 16, hi: 32} → "16-31"。对一切 size ≥ 2 的合法块 b，parseBlock(blockLabel(b)) 深等于 b。
 * @param {Block} block  size 不小于 2（单条记忆不用块的写法，直接写它的编号）
 * @returns {string}
 */
export function blockLabel(block) { return `${block.lo}-${block.hi - 1}`; }

/**
 * 能建而还没建的块，最小的块优先：size 从 2 起逐层翻倍到不超过 T，每层列出 k = countAt(size) … floor(T / size) - 1 的块
 * [k·size, (k+1)·size)，层内按 lo 升序。每层的文件是稠密前缀（I9），所以它的条数就说明这一层建到了哪里。
 * countAt 是同步的全函数，按 size = 2, 4, 8, … 升序各调用至多一次；某层已有的条数超过 floor(T / size) 时这一层不列任何块。
 * @param {number} T                           记忆条数（快照），非负安全整数
 * @param {(size: number) => number} countAt   该层已有的记录数（非负整数）
 * @param {number} [limit]                     最多列几个，正整数；不给就全列
 * @returns {Block[]}
 */
export function pendingBlocks(T, countAt, limit) {
  const blocks = [];
  for (let size = 2; size <= T; size *= 2) {
    const complete = Math.floor(T / size);
    for (let k = countAt(size); k < complete; k++) {
      blocks.push({ lo: k * size, hi: (k + 1) * size });
      if (blocks.length === limit) return blocks;
    }
  }
  return blocks;
}

/**
 * pendingBlocks(T, countAt) 会列出多少块，不实际列出：各层 max(0, floor(T / size) - countAt(size)) 之和。
 * 一层可能比 T 需要的多（T 是快照，读的时候别的会话还在写），所以每层在 0 处截断。
 * @param {number} T
 * @param {(size: number) => number} countAt
 * @returns {number}
 */
export function pendingCount(T, countAt) {
  let total = 0;
  for (let size = 2; size <= T; size *= 2) {
    total += Math.max(0, Math.floor(T / size) - countAt(size));
  }
  return total;
}

/**
 * 校验一条记忆或一条摘要的文本，返回规范形（trim 之后的文本，满足 I2）。
 * 先 trim，其余检查都对 trim 之后的文本做：首尾的空白与换行被去掉，不算错；中间的换行才算多行。
 * @param {string} text
 * @param {number} entryChars  UTF-8 字节数上限，1 … ENTRY_MAX
 * @returns {string}
 * @throws invalid_argument  不是字符串、trim 后为空、含换行或其他控制字符（[\u0000-\u001f\u007f\u2028\u2029]）、
 *                           有孤立代理项（!isWellFormed()）、UTF-8 字节数超过 entryChars；消息说明是哪一种，超长时带实际字节数与上限
 */
export function checkText(text, entryChars) {
  if (typeof text !== 'string') throw fail('invalid_argument', '正文必须是字符串');
  const trimmed = text.trim();
  if (!trimmed) throw fail('invalid_argument', '正文不能为空');
  if (/[\r\n\u2028\u2029]/u.test(trimmed)) throw fail('invalid_argument', '正文必须写在一行内');
  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) throw fail('invalid_argument', '正文不能含控制字符');
  if (!trimmed.isWellFormed()) throw fail('invalid_argument', '正文含有孤立的 Unicode 代理项');
  const bytes = Buffer.byteLength(trimmed);
  if (bytes > entryChars) throw fail('invalid_argument', `正文有 ${bytes} 字节，上限为 ${entryChars} 字节`);
  return trimmed;
}

function encodeRecord(text, width, prefix = '') {
  if (checkText(text, ENTRY_MAX) !== text) throw fail('invalid_argument', '正文首尾不能有空白');
  const buf = Buffer.alloc(width, 0x20);
  buf.write(prefix + text);
  buf[width - 1] = 0x0a;
  return buf;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function decodeRecord(buf, width, code, label) {
  if (!Buffer.isBuffer(buf) || buf.length !== width) throw fail(code, `${label}应为 ${width} 字节`);
  if (buf[width - 1] !== 0x0a) throw fail(code, `${label}末尾缺少换行`);
  if (buf.indexOf(0x0a) !== width - 1) throw fail(code, `${label}含有内部换行`);
  try {
    return utf8.decode(buf.subarray(0, -1)).trimEnd();
  } catch {
    throw fail(code, `${label}含有非法 UTF-8 字节`);
  }
}

/**
 * 编码一条日志记录：`#<id> <date> <text>` 的 UTF-8 字节，补 ASCII 空格到 LOG_REC - 1 字节，再加一个 \n。
 * 前置条件：id 是非负安全整数，date 形如 YYYY-MM-DD，text 是规范形（I2）且不超过 ENTRY_MAX 字节。
 * 满足前置条件时 decodeLog(encodeLog(id, date, text), id) 深等于 {id, date, text}。
 * @param {number} id
 * @param {string} date
 * @param {string} text
 * @returns {Buffer}  长度恒为 LOG_REC
 * @throws invalid_argument  前置条件不满足；绝不返回长度不是 LOG_REC 的 Buffer
 */
export function encodeLog(id, date, text) {
  if (!Number.isSafeInteger(id) || id < 0) throw fail('invalid_argument', '记忆编号必须是非负安全整数');
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw fail('invalid_argument', '日期应写作 YYYY-MM-DD');
  }
  return encodeRecord(text, LOG_REC, `#${id} ${date} `);
}

/**
 * 严格解码一条日志记录（I3）。buf 必须恰好是 LOG_REC 字节：末字节是 \n，其余字节没有 \n，是合法 UTF-8，
 * 去掉行尾空白后形如 `#<id> <YYYY-MM-DD> <text>`，id 的十进制写法与 index 完全一致（没有前导零），text 非空。
 * @param {Buffer} buf
 * @param {number} index  这条记录在日志里的位置（从 0 起），也就是它应有的 id
 * @returns {LogEntry}
 * @throws store_corrupt  任一条不满足；消息指出 index 与哪一条不满足
 */
export function decodeLog(buf, index) {
  const label = `日志记录 #${index}`;
  const line = decodeRecord(buf, LOG_REC, 'store_corrupt', label);
  const match = /^#(\d+) (\d{4}-\d{2}-\d{2}) (.+)$/u.exec(line);
  if (!match) throw fail('store_corrupt', `${label}缺少合法的编号、日期或正文`);
  if (match[1] !== String(index)) throw fail('store_corrupt', `${label}位置的编号为 #${match[1]}`);
  return { id: index, date: match[2], text: match[3] };
}

/**
 * 编码一条树记录：摘要的 UTF-8 字节，补 ASCII 空格到 TREE_REC - 1 字节，再加一个 \n。
 * 前置条件：text 是规范形（I2）且不超过 ENTRY_MAX 字节。满足时 decodeTree(encodeTree(text)) === text。
 * @param {string} text
 * @returns {Buffer}  长度恒为 TREE_REC
 * @throws invalid_argument  前置条件不满足；绝不返回长度不是 TREE_REC 的 Buffer
 */
export function encodeTree(text) { return encodeRecord(text, TREE_REC); }

/**
 * 解码一条树记录。buf 必须恰好是 TREE_REC 字节、末字节是 \n、其余字节没有 \n、是合法 UTF-8，去掉行尾空白后非空。
 * 消息里不带块的写法（这里不知道是哪一块）：store.mjs 的 treeGet 负责在消息里补上块与补救办法。
 * @param {Buffer} buf
 * @returns {string}
 * @throws summary_corrupt  记录空白，或任一条不满足
 */
export function decodeTree(buf) {
  const text = decodeRecord(buf, TREE_REC, 'summary_corrupt', '树记录');
  if (!text) throw fail('summary_corrupt', '树记录的摘要为空');
  return text;
}

// 末片可能带 RAW_MAX 条定宽原文的压缩提示。每字节最多转义为六字节，另留 2 KiB 给字段名、块号及固定指令。
// 按最大提示留位使分片边界与翻页期间新产生的压缩任务无关。
const PAGE_JSON_TEXT_MAX = RESULT_BYTES_MAX - 6 * RAW_MAX * LOG_REC - 2048;

/**
 * 把若干行分成片，每片受 partLines、partChars 和宿主的 JSON 字节预算约束。每行按 UTF-8 字节数加 1 个换行计入 partChars。
 * 每片至少 1 行，哪怕单条定宽记录自己就超过 partChars。
 * 各片按顺序拼起来恰好是 lines；lines 为空时返回 []。
 * @param {string[]} lines
 * @param {{partChars: number, partLines: number}} sizes  两个都是正整数
 * @returns {string[][]}
 */
export function paginate(lines, { partChars, partLines }) {
  const pages = [];
  let page = [], bytes = 0, jsonBytes = 0;
  for (const line of lines) {
    const cost = Buffer.byteLength(line) + 1;
    // 每行 JSON 字符串的两个引号，恰好抵消连接各行的 \n 转义与整段字符串的引号。
    const jsonCost = Buffer.byteLength(JSON.stringify(line));
    if (page.length && (page.length >= partLines || bytes + cost > partChars || jsonBytes + jsonCost > PAGE_JSON_TEXT_MAX)) {
      pages.push(page);
      page = [];
      bytes = 0;
      jsonBytes = 0;
    }
    page.push(line);
    bytes += cost;
    jsonBytes += jsonCost;
  }
  if (page.length) pages.push(page);
  return pages;
}

const configMax = { WAKE_LINES: WAKE_LINES_MAX, ENTRY_CHARS: ENTRY_MAX, PART_CHARS: PART_CHARS_MAX, PART_LINES: PART_LINES_MAX };

/**
 * 解析记忆目录里 config 文件的内容，返回它覆盖了哪些尺寸。写法与上游相同：逐行，`#` 起到行尾是注释，
 * 去掉首尾空白后没有 `=` 的行跳过；有 `=` 的行按第一个 `=` 分成键与值，键不分大小写（转成大写再比），
 * 值必须匹配 ^\d+$ 且是不小于 1 的安全整数；同一个键写了多次取最后一次。唤醒与分页预算超过上限时按上限生效。
 * @param {string} text   文件内容
 * @param {string} where  给人看的文件位置（如 ".memory/config"），出错时与行号（从 1 起）一起写进消息
 * @returns {{WAKE_LINES?: number, ENTRY_CHARS?: number, PART_CHARS?: number, PART_LINES?: number}}  只含文件里写了的键，键名与 KNOBS 相同
 * @throws config_invalid  键不在 KNOBS 里、值不是安全正整数或 ENTRY_CHARS 超过 ENTRY_MAX；消息带 where 与行号
 */
export function parseConfig(text, where) {
  const config = {};
  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    const line = raw.split('#', 1)[0];
    const equals = line.indexOf('=');
    if (equals < 0) continue;
    const key = line.slice(0, equals).trim().toUpperCase();
    const value = line.slice(equals + 1).trim();
    const at = `${where} 第 ${index + 1} 行`;
    if (!Object.hasOwn(KNOBS, key)) throw fail('config_invalid', `${at} 的尺寸名「${key}」无效`);
    const number = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
      throw fail('config_invalid', `${at} 的 ${key} 必须是安全范围内的正整数`);
    }
    if (key === 'ENTRY_CHARS' && number > ENTRY_MAX) {
      throw fail('config_invalid', `${at} 的 ENTRY_CHARS 不能超过 ${ENTRY_MAX} 字节`);
    }
    config[key] = Math.min(number, configMax[key]);
  }
  return config;
}
