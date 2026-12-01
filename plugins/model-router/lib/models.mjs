// 拉一个物理叶子的型号名（管理页填成员型号用）：以占位凭据 GET 它的模型列表，只回 `data[].id`，不回传任何头或正文。
// 路径与块 1 的转发规则一致：OpenAI 两种是 `叶子地址/models`，Anthropic 是 `叶子地址/v1/models`（叶子地址已以 /v1 结尾则不重复，见 upstreamUrl；分页跟 has_more / last_id）。
import { LIMITS as POLICY_LIMITS } from './policy.mjs';
import { upstreamUrl } from './router.mjs';

export const LIMITS = { ms: 10_000, bytes: 4 * 1024 * 1024, pages: 3, pageSize: 1000, ids: 2000 };
const ANTHROPIC = 'anthropic-messages';
const HEADERS = {
  'openai-completions': { authorization: 'Bearer coda' },
  'openai-responses': { authorization: 'Bearer coda' },
  [ANTHROPIC]: { 'x-api-key': 'coda', 'anthropic-version': '2023-06-01' },
};

// 读响应体到上限为止；超过就放弃。
async function readText(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Error(`响应超过 ${limit} 字节`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function getJson(url, headers, { fetch, timers, limits }) {
  const controller = new AbortController();
  const timer = timers.set(() => controller.abort(), limits.ms);
  try {
    const response = await fetch(url, { headers, signal: controller.signal, redirect: 'manual' });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
    const text = await readText(response, limits.bytes);
    try { return JSON.parse(text); } catch { throw new Error('响应不是 JSON'); }
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`超过 ${limits.ms} 毫秒没有回应`);
    throw new Error(String(error?.cause?.code ?? error?.message ?? error).slice(0, 200));
  } finally { timers.clear(timer); }
}

// 返回去重、排序、至多 `limits.ids` 个型号名；失败抛 Error（消息里没有上游的头或正文）。
export async function fetchModelIds(leaf, { fetch = globalThis.fetch, timers = { set: setTimeout, clear: clearTimeout }, limits = {} } = {}) {
  const used = { fetch, timers, limits: { ...LIMITS, ...limits } };
  const anthropic = leaf.kind === ANTHROPIC, base = upstreamUrl(leaf, anthropic ? '/v1/models' : '/models');
  const ids = new Set();
  let after = null;
  for (let page = 0; page < (anthropic ? used.limits.pages : 1); page++) {
    const url = anthropic ? `${base}?limit=${used.limits.pageSize}${after ? `&after_id=${encodeURIComponent(after)}` : ''}` : base;
    const body = await getJson(url, HEADERS[leaf.kind], used);
    if (!Array.isArray(body?.data)) throw new Error('响应里没有 data 列表');
    for (const item of body.data) if (typeof item?.id === 'string' && item.id && item.id.length <= POLICY_LIMITS.text) ids.add(item.id);
    if (!anthropic || body.has_more !== true || typeof body.last_id !== 'string') break;
    after = body.last_id;
  }
  return [...ids].sort().slice(0, used.limits.ids);
}
