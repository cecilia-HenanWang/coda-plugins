// 型号价格：LiteLLM 公开价目表的筛选、型号匹配、各台价格记录的合并与金额计算。纯函数，不碰 Node 的 API，页面和模块、单测都加载它。
//
// 价格表 `{ "<键>": [input, output, cacheRead, cacheWrite] }`，单位是每百万 Token 的美元；键是 LiteLLM 的键（`claude-opus-5-5`、`gemini/gemini-4-neon`）。
// 价格记录（协议 token-board/usage@1 的 record: 'prices'）是各台按榜单上出现过的型号名查出来的一小份：`models` 的键是型号名（lib/usage.mjs 的 modelName）。

import { DAY_ARCHIVE_KIND, MAX_BODY_BYTES, TODAY_CURVE_KIND, USAGE_RECORD_KIND, modelName, readArchiveRecord, readTodayRecord, readUsageRecord } from './usage.mjs';

export const PRICE_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
// 只取官方厂商的条目：azure、bedrock、vertex_ai、openrouter、perplexity 这类转售或代理的价格不算数。
export const OFFICIAL_PROVIDERS = ['anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'moonshot', 'zai', 'dashscope', 'mistral'];
// 按型号名补厂商前缀试时的顺序（anthropic、openai 的键没有前缀）。
const KEY_PREFIXES = ['gemini/', 'xai/', 'deepseek/', 'moonshot/', 'zai/', 'dashscope/', 'mistral/'];
const DATE_SUFFIX = /(?:[-@]\d{8}|-\d{4}-\d{2}-\d{2})$/;

// 每 Token 美元 → 每百万 Token 美元（去掉浮点尾巴）；不是非负数就是 null。
const perMillion = value => (typeof value === 'number' && value >= 0 ? Number((value * 1e6).toPrecision(10)) : null);

/** LiteLLM 原始价目表 → 价格表：只留官方厂商的条目；input 或 output 缺价的丢掉，缓存读、缓存写缺价按 0。 */
export function officialTable(raw) {
  const table = {};
  for (const [key, entry] of Object.entries(raw ?? {})) {
    if (!OFFICIAL_PROVIDERS.includes(entry?.litellm_provider)) continue;
    const [input, output, cacheRead, cacheWrite] = [entry.input_cost_per_token, entry.output_cost_per_token, entry.cache_read_input_token_cost, entry.cache_creation_input_token_cost].map(perMillion);
    if (input !== null && output !== null) table[key] = [input, output, cacheRead ?? 0, cacheWrite ?? 0];
  }
  return table;
}

function lookup(name, table) {
  const bare = name.slice(name.lastIndexOf('/') + 1);
  const key = [name, bare, ...KEY_PREFIXES.map(prefix => prefix + bare)].find(candidate => Object.hasOwn(table, candidate));
  return key === undefined ? null : table[key];
}

/**
 * 型号名 → `[input, output, cacheRead, cacheWrite]`（每百万 Token 美元）；查不到是 null，不猜。依次试，命中就停：
 * ① 精确匹配表里的键；② 去掉最后一个 `/` 之前的前缀再精确匹配；③ 对去掉前缀的名字依次加厂商前缀试；④ 去掉日期后缀后再来一遍 ①～③。
 */
export function resolvePrice(name, table) {
  return lookup(name, table) ?? (DATE_SUFFIX.test(name) ? lookup(name.replace(DATE_SUFFIX, ''), table) : null);
}

/** 一批记录（本机用量或镜像的记录：`{ kind, id, body }`）里出现过的型号名 → Token 用量。 */
export function usedModels(records) {
  const used = new Map();
  for (const record of records) {
    const rows = record.kind === DAY_ARCHIVE_KIND ? (readArchiveRecord(record)?.days ?? []).flatMap(day => day.rows)
      : record.kind === TODAY_CURVE_KIND ? (readTodayRecord(record)?.slots ?? []).flatMap(slot => slot.rows)
        : record.kind === USAGE_RECORD_KIND ? (readUsageRecord(record, { from: -Infinity, to: Infinity })?.rows ?? []) : [];
    for (const row of rows) used.set(modelName(row), (used.get(modelName(row)) ?? 0) + row.input + row.output + row.cacheRead + row.cacheWrite);
  }
  return used;
}

const bytesOf = text => new TextEncoder().encode(text).length;

/**
 * 这台的价格记录 `{ record: 'prices', source, fetchedAt, models }`：`models` 只放 used（型号名 → Token 用量）里查得到价的型号，按名字排序（内容一样记录就一样）。
 * 超过 maxBytes 时按 Token 用量从小到大丢掉型号。
 */
export function buildPriceRecord({ used, table, source, fetchedAt, maxBytes = MAX_BODY_BYTES }) {
  const priced = [...used].flatMap(([name, tokens]) => { const price = resolvePrice(name, table); return price ? [{ name, tokens, price }] : []; })
    .sort((a, b) => b.tokens - a.tokens || (a.name < b.name ? -1 : 1));
  let size = bytesOf(JSON.stringify({ record: 'prices', source, fetchedAt, models: {} }));
  const kept = [];
  for (const entry of priced) {
    size += bytesOf(`${JSON.stringify(entry.name)}:${JSON.stringify(entry.price)},`);
    if (size > maxBytes) break;
    kept.push(entry);
  }
  return { record: 'prices', source, fetchedAt, models: Object.fromEntries(kept.sort((a, b) => (a.name < b.name ? -1 : 1)).map(({ name, price }) => [name, price])) };
}

/** 各台的价格记录合成一张 `{ 型号名: 价格 }`：同名型号 litellm 的优先于内置的，同来源的取 fetchedAt 最新的。 */
export function mergePrices(records) {
  const best = new Map();
  for (const { source, fetchedAt, models } of records) {
    const rank = [source === 'litellm' ? 1 : 0, fetchedAt ?? 0];
    for (const [name, price] of Object.entries(models)) {
      const old = best.get(name)?.rank;
      if (!old || rank[0] > old[0] || (rank[0] === old[0] && rank[1] > old[1])) best.set(name, { rank, price });
    }
  }
  return Object.fromEntries([...best].map(([name, { price }]) => [name, price]));
}

/** 一组用量按价格折成美元；价格是 `[input, output, cacheRead, cacheWrite]`（每百万 Token）。 */
export const costOf = (counts, price) => (counts.input * price[0] + counts.output * price[1] + counts.cacheRead * price[2] + counts.cacheWrite * price[3]) / 1e6;
