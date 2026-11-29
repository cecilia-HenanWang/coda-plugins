import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ENTRY_MAX, LOG_REC, TREE_REC } from '../../../plugins/memory/lib/definitions.mjs';
import {
  blockLabel, checkText, cover, decodeLog, decodeTree, encodeLog, encodeTree, paginate,
  parseBlock, parseConfig, pendingBlocks, pendingCount,
} from '../../../plugins/memory/lib/optmem.mjs';

const date = '2026-11-29';
const invalid = { code: 'invalid_argument' };

test('cover 与上游黄金表的每个块逐一相等', () => {
  const golden = JSON.parse(readFileSync(new URL('./fixtures/cover-golden.json', import.meta.url), 'utf8'));
  for (const [T, budget, runs] of golden.cases) {
    const expected = [];
    let lo = 0;
    for (const [exponent, count] of runs) {
      const size = 2 ** exponent;
      for (let i = 0; i < count; i++) {
        expected.push({ lo, hi: lo + size });
        lo += size;
      }
    }
    assert.deepEqual(cover(T, budget), expected, `cover(${T}, ${budget})`);
  }
});

test('I4 对齐相邻的块铺满快照，朝现在单调变细，预算仅受 popcount 下界影响', () => {
  const totals = new Set([0, 1, 29, 511, 20261129, Number.MAX_SAFE_INTEGER]);
  for (let power = 1; power <= 52; power++) {
    for (const delta of [-1, 0, 1]) totals.add(2 ** power + delta);
  }
  for (const T of totals) {
    const ones = T.toString(2).replaceAll('0', '').length;
    for (const budget of [1, 3, 8, 16, 52, 53, 54, 96]) {
      const blocks = cover(T, budget);
      let end = 0, previousSize = Infinity;
      for (const { lo, hi } of blocks) {
        const size = hi - lo;
        assert.ok(Number.isSafeInteger(hi));
        assert.equal(lo, end);
        assert.match(size.toString(2), /^10*$/);
        assert.equal(lo % size, 0);
        assert.ok(size <= previousSize);
        end = hi;
        previousSize = size;
      }
      assert.equal(end, T);
      assert.equal(blocks.length, ones > budget ? ones : Math.min(T, budget), `T=${T}, B=${budget}`);
      if (budget >= 53) assert.ok(blocks.length <= budget);
    }
  }
  assert.equal(cover(511, 8).length, 9);
});

test('块标签的两端都含，支持跨 32 位的块，只接受安全、对齐的二次幂区间', () => {
  const lastEven = Number.MAX_SAFE_INTEGER - 1;
  for (const block of [{ lo: 0, hi: 2 }, { lo: 16, hi: 32 }, { lo: 2 ** 40, hi: 2 ** 41 },
    { lo: lastEven - 2, hi: lastEven }]) {
    assert.deepEqual(parseBlock(blockLabel(block)), block);
  }
  assert.equal(blockLabel({ lo: 16, hi: 32 }), '16-31');
  assert.deepEqual(parseBlock('00-01'), { lo: 0, hi: 2 });
  for (const value of [null, 2, {}, ['0-1'], '', '0', '0-1\n', ' 0-1', '0 -1', '-2-1', '0-2.0',
    '1-1', '2-1', '0-2', '1-2', `0-${2 ** 50 - 2}`, `0-${2 ** 53 - 1}`,
    '9007199254740992-9007199254740993']) {
    assert.throws(() => parseBlock(value), invalid, JSON.stringify(value));
  }
});

test('待压缩块按层和起点排序，达到 limit 即停止，某层超前不抵消其他层的欠数', () => {
  const calls = [];
  const have = new Map([[2, 6], [4, 1], [8, 99], [16, 0]]);
  const countAt = size => { calls.push(size); return have.get(size); };
  const expected = ['12-13', '14-15', '16-17', '4-7', '8-11', '12-15', '0-15'];
  assert.deepEqual(pendingBlocks(18, countAt).map(blockLabel), expected);
  assert.deepEqual(calls, [2, 4, 8, 16]);
  calls.length = 0;
  assert.deepEqual(pendingBlocks(18, countAt, 2).map(blockLabel), expected.slice(0, 2));
  assert.deepEqual(calls, [2]);
  calls.length = 0;
  assert.equal(pendingCount(18, countAt), expected.length);
  assert.deepEqual(calls, [2, 4, 8, 16]);
  for (const T of [0, 1]) {
    assert.deepEqual(pendingBlocks(T, assert.fail), []);
    assert.equal(pendingCount(T, assert.fail), 0);
  }
  assert.deepEqual(pendingBlocks(Number.MAX_SAFE_INTEGER, () => 0, 1), [{ lo: 0, hi: 2 }]);
  assert.equal(pendingCount(Number.MAX_SAFE_INTEGER, () => 0), Number.MAX_SAFE_INTEGER - 53);
});

test('checkText 先去首尾空白，再按 UTF-8 字节、单行、控制字符和代理项校验', () => {
  const exact = '汉'.repeat(186) + 'AB';
  assert.equal(Buffer.byteLength(exact), 560);
  assert.equal(checkText('\r\n' + exact + '\u3000\t', ENTRY_MAX), exact);
  assert.throws(() => checkText(exact + 'C', ENTRY_MAX), { ...invalid, message: /561.*560/ });
  assert.throws(() => checkText('字', 2), { ...invalid, message: /3.*2/ });
  assert.equal(checkText(' \t\n甲\u3000乙\r\n　', ENTRY_MAX), '甲\u3000乙');
  for (const value of [undefined, null, 1, ['a'], '', '　 \n', 'a\r\nb', 'a\u2028b', 'a\u2029b',
    'a\ud801b', 'a\udcffb']) assert.throws(() => checkText(value, ENTRY_MAX), invalid);
  for (const code of [...Array(32).keys(), 0x7f]) {
    assert.throws(() => checkText('左' + String.fromCharCode(code) + '右', ENTRY_MAX), invalid);
  }
});

// 独立构造磁盘字节，能检查编码器的空格、换行，也能构造正常编码器不会输出的坏记录。
function fixed(line, width) {
  const bytes = Buffer.from(line);
  return Buffer.concat([bytes, Buffer.alloc(width - 1 - bytes.length, 0x20), Buffer.from('\n')]);
}

test('I2 中英文、emoji 和四字节汉字逐字节往返，行尾全角空格由 checkText 规范化', () => {
  for (const input of ['研究结论 [docs/x.md]', '图🧠🧑🏽‍🔬', '𠮷野家', '保留　中间　',
    '汉'.repeat(186) + 'xy']) {
    const text = checkText(input, ENTRY_MAX);
    for (const id of [0, 16, Number.MAX_SAFE_INTEGER]) {
      const record = encodeLog(id, date, text);
      assert.deepEqual(record, fixed(`#${id} ${date} ${text}`, LOG_REC));
      assert.deepEqual(decodeLog(record, id), { id, date, text });
    }
    assert.deepEqual(encodeTree(text), fixed(text, TREE_REC));
    assert.equal(decodeTree(encodeTree(text)), text);
  }
  for (const text of [' 尾', '尾　', 'a\nb', '\udc00', 'x'.repeat(561), null]) {
    assert.throws(() => encodeLog(0, date, text), invalid);
    assert.throws(() => encodeTree(text), invalid);
  }
  for (const id of [-1, 1.1, '0', 2 ** 53]) assert.throws(() => encodeLog(id, date, '文'), invalid);
  for (const bad of ['2026-1-2', '2026-11-29\n', [date], '昨天']) {
    assert.throws(() => encodeLog(0, bad, '文'), invalid);
  }
});

test('I3 日志解码逐项拒绝长度、换行、UTF-8、字段与编号错误，消息指明所在位置', () => {
  const valid = fixed(`#4 ${date} A`, LOG_REC);
  const badUtf8 = Buffer.from(valid);
  badUtf8[20] = 0xff;
  const missingLF = Buffer.from(valid);
  missingLF[LOG_REC - 1] = 0x20;
  for (const buf of [valid.subarray(1), Buffer.concat([valid, Buffer.from('\n')]), missingLF, badUtf8,
    ...['', `#4 ${date} a\nb`, `4 ${date} a`, '#4 26-11-29 a', `#4 ${date}  `,
      `#04 ${date} a`, `#5 ${date} a`, `\ufeff#4 ${date} a`].map(line => fixed(line, LOG_REC))]) {
    assert.throws(() => decodeLog(buf, 4), { code: 'store_corrupt', message: /#4/ });
  }
  assert.deepEqual(decodeLog(valid, 4), { id: 4, date, text: 'A' });
});

test('树解码把定宽、换行、UTF-8 与空白摘要的错误标记为 summary_corrupt', () => {
  const valid = fixed('摘要', TREE_REC);
  const missingLF = Buffer.from(valid);
  missingLF[TREE_REC - 1] = 0x20;
  const badUtf8 = Buffer.from(valid);
  badUtf8[0] = 0x80;
  for (const buf of [fixed('　 ', TREE_REC), fixed('左右\n换行', TREE_REC), valid.subarray(0, -1),
    Buffer.concat([valid, Buffer.from(' ')]), missingLF, badUtf8]) {
    assert.throws(() => decodeTree(buf), { code: 'summary_corrupt' });
  }
});

test('分页在行数或 UTF-8 字节数满时换片，每行计换行，单行过长仍完整保留', () => {
  const lines = ['汉', '🧠', 'a', '', '整行保留', 'b', 'c'];
  assert.deepEqual(paginate(lines, { partLines: 2, partChars: 9 }),
    [['汉', '🧠'], ['a', ''], ['整行保留'], ['b', 'c']]);
  assert.deepEqual(paginate(['汉', '🧠', 'x'], { partLines: 10, partChars: 8 }), [['汉'], ['🧠', 'x']]);
  assert.deepEqual(paginate(['a', '', ''], { partLines: 1, partChars: 100 }), [['a'], [''], ['']]);
  assert.deepEqual(paginate([], { partLines: 1, partChars: 1 }), []);
});

test('config 忽略空行、注释与无等号的行，键不分大小写，同一键取最后一次', () => {
  const text = '# part_lines=123\r\n忽略本行\r wake_lines = 0004 # 行数\n entry_chars = 560\n' +
    'PART_CHARS=300\n pArT_LiNeS = 10 # a=b\n part_Lines=5\n';
  assert.deepEqual(parseConfig(text, 'config'), { WAKE_LINES: 4, ENTRY_CHARS: 560, PART_CHARS: 300, PART_LINES: 5 });
  assert.deepEqual(parseConfig('  \n# ENTRY_CHARS = 0', 'config'), {});
});

test('config 接受分页与唤醒上限，超出一单位即报 config_invalid 和行号', () => {
  for (const [key, maximum] of Object.entries({ PART_CHARS: 200000, PART_LINES: 2000, WAKE_LINES: 1000 })) {
    assert.deepEqual(parseConfig(`${key}=${maximum}`, 'config'), { [key]: maximum });
    for (const number of [maximum + 1, Number.MAX_SAFE_INTEGER]) {
      assert.throws(() => parseConfig(`# 注释\n${key}=${number}`, '.notes/config'),
        { code: 'config_invalid', message: new RegExp(`\\.notes/config.*第 2 行.*${key}.*${maximum}`) });
    }
  }
});

test('config 非法键、非正整数、不安全的整数和超宽正文均报文件与首个错误的行号', () => {
  const where = '.notes/config';
  for (const line of ['MISSING=1', '=1', '__proto__=1', 'WAKE_LINES=', 'ENTRY_CHARS=561',
    ...['0', '-1', '+1', '1.5', '1e2', '0x10', '1=2', '１', '九', '9007199254740992'].map(s => 'PART_LINES=' + s)]) {
    assert.throws(() => parseConfig('# 注释\r\n\r\n' + line + '\nWAKE_LINES=1', where),
      { code: 'config_invalid', message: /\.notes\/config.*第 3 行/ }, line);
  }
});
