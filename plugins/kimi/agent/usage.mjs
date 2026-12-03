// What a prompt used, as `PromptResponse.usage` says it (Coda's per-turn token collection, docs/plugins.md「Coda 的用量记录」):
// what the main wire's `usage.record` events of the prompt's own user turn said, summed over its steps — Kimi writes one a
// step, `usageScope` 'turn', naming no turn (it is read into the turn it is written in, observe.mjs); the `step.end` that
// follows each says the same and is not read, so nothing is counted twice. Kimi's fields as Coda names them: `inputOther`
// the uncached input, `output` the output, `inputCacheRead` the cached reads, `inputCacheCreation` the cached writes, each
// a non-negative safe integer as the record says it and the rest of a record's fields taken as none; a record that says
// no readable count is no record. This is token usage, not the membership's quota (the resource page reads that itself).
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const FIELDS = [
  ['inputOther', 'inputTokens'],
  ['output', 'outputTokens'],
  ['inputCacheRead', 'cachedReadTokens'],
  ['inputCacheCreation', 'cachedWriteTokens'],
];
// What Coda collects is the four counts; a count is a non-negative safe integer or it is nothing.
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const COLUMNS = FIELDS.map(([, coda]) => coda);
// Coda reads a turn's usage as its `normalizeTurnUsage` does (Coda's domain/usage.mjs), mirrored here item by item to
// say only whether an answer's own usage is one Coda keeps — kept as it is then, told from the wire when it is not.
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
// A model's name (Coda's modelName): not blank, at most 200 long, no NUL.
const named = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 200 && !value.includes('\0');
// A model service's reference, `coda://<接口种类>/<UUID>`, as Coda reads one (its resource-reference.mjs and the
// model-protocols.mjs table of the interfaces a model service may speak): its kind and id, the query it carries left
// out as Coda's own reading of it leaves them out.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KIND = /^[a-z][a-z0-9-]{0,62}$/;
const MODEL_APIS = ['openai-completions', 'openai-responses', 'anthropic-messages', 'openai-speech'];
const service = value => {
  if (typeof value !== 'string') return null;
  let url; try { url = new URL(value.trim()); } catch { return null; }
  const kind = url.hostname.toLowerCase(), id = url.pathname.replace(/^\//, '').toLowerCase();
  return url.protocol === 'coda:' && KIND.test(kind) && UUID.test(id) && MODEL_APIS.includes(kind) ? `coda://${kind}/${id}` : null;
};
// The counts of one object as Coda reads them: each given field of the four a non-negative safe integer, at least one
// given, `thoughtTokens` beside them, checked when given and not enough to make the counts alone.
const counted = raw => COLUMNS.some(field => raw[field] !== undefined && raw[field] !== null) &&
  COLUMNS.every(field => raw[field] === undefined || raw[field] === null || count(raw[field]) !== null) &&
  (raw.thoughtTokens === undefined || raw.thoughtTokens === null || count(raw.thoughtTokens) !== null);
// A breakdown item's identity as Coda reads it, or null where it is none: a `service` (a model service's reference)
// with `asked` and `served` beside it, or a `model` label alone — none, or both kinds at once, is not one.
const identified = item => {
  const identity = {};
  if (item.service !== undefined && item.service !== null) {
    const parsed = service(item.service);
    if (!parsed) return null;
    identity.service = parsed;
  }
  for (const key of ['model', 'asked', 'served']) {
    if (item[key] === undefined || item[key] === null) continue;
    if (!named(item[key])) return null;
    identity[key] = item[key];
  }
  if (!Object.keys(identity).length || identity.model !== undefined && Object.keys(identity).length > 1) return null;
  return identity;
};
// A usage already in the answer is kept as it is only where Coda accepts it whole: its `service` and `asked` (where
// given) read; without a `breakdown`, its own counts; with one — the models' own counts are the whole of what Coda
// counts then, the top level's own counts not read, its `thoughtTokens` checked all the same — the breakdown a
// non-empty array whose every item identifies a model and says counts of its own, one model's entries summed within
// the safe integers. What Coda drops by it, or a usage of nothing at all, is no usage, and what the wire says is told
// instead.
const carries = usage => {
  if (usage === undefined || usage === null) return false;
  if (!plain(usage)) return false;
  if (usage.service !== undefined && usage.service !== null && !service(usage.service)) return false;
  if (usage.asked !== undefined && usage.asked !== null && !named(usage.asked)) return false;
  if (!('breakdown' in usage)) return counted(usage);
  if (!Array.isArray(usage.breakdown) || !usage.breakdown.length) return false;
  if (usage.thoughtTokens !== undefined && usage.thoughtTokens !== null && count(usage.thoughtTokens) === null) return false;
  const sums = new Map();
  for (const item of usage.breakdown) {
    const identity = identified(item);
    if (!identity || !counted(item)) return false;
    const key = JSON.stringify(identity), sum = sums.get(key) ?? {};
    for (const field of COLUMNS) {
      const value = item[field];
      if (value === undefined || value === null) continue;
      sum[field] = (sum[field] ?? 0) + value;
      if (!Number.isSafeInteger(sum[field])) return false;
    }
    sums.set(key, sum);
  }
  return true;
};

// One `usage.record`'s counts as Coda names them; null where it says no readable count.
export function wireUsage(usage) {
  if (!record(usage)) return null;
  const counts = Object.fromEntries(FIELDS.map(([, coda]) => [coda, 0]));
  let said = false;
  for (const [wire, coda] of FIELDS) {
    const value = count(usage[wire]);
    if (value === null) continue;
    counts[coda] = value; said = true;
  }
  return said ? counts : null;
}

// Step over step, one turn's counts.
export function sumUsage(a, b) {
  return Object.fromEntries(FIELDS.map(([, coda]) => [coda, (a?.[coda] ?? 0) + (b?.[coda] ?? 0)]));
}

// The answer carries what its turn used, `totalTokens` the four's sum, every count a non-negative safe integer as Coda
// counts it: sums that left that range (a turn of more tokens than a safe integer counts) are told not at all, not
// distorted. A usage already there that Coda accepts is kept as it is; an answer that failed, or that says no result,
// says none. `counts`: what was summed, or nothing.
export function withUsage(message, counts) {
  if (!counts || !record(message?.result) || carries(message.result.usage)) return message;
  const told = Object.fromEntries(FIELDS.map(([, coda]) => [coda, counts[coda]]));
  const total = FIELDS.reduce((sum, [, coda]) => sum + told[coda], 0);
  if (FIELDS.some(([, coda]) => count(told[coda]) === null) || count(total) === null) return message;
  return { ...message, result: { ...message.result, usage: { totalTokens: total, ...told } } };
}
