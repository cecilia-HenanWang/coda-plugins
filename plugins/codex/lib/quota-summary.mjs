// What a reading of an account's quota (`account/rateLimits/read`) says, as far as it is shown: its windows and its full resets left.
// Only these fields are taken from Codex's answer, for the resources page (scripts/quota.mjs) and the centre's status (lib/pool.mjs).

export const line = (value, max = 80) => typeof value === 'string' ? [...value.replace(/\s+/g, ' ').trim()].slice(0, max).join('') : '';
export const unixTime = value => typeof value === 'number' && Number.isFinite(new Date(value * 1000).getTime()) ? new Date(value * 1000).toISOString() : null;

// A value per window of each limit, of what is left and when it resets; unknown is said as unknown, never a zero. A limit's
// name is said only when there are several: by default Codex's, else `name(limit, index)`.
export function windows(result, { name = limit => line(limit.limitName ?? limit.limitId, 40) || '额度' } = {}) {
  const byID = result?.rateLimitsByLimitId ? Object.values(result.rateLimitsByLimitId) : [];
  const limits = (byID.length ? byID : [result?.rateLimits]).filter(Boolean);
  return limits.flatMap((limit, index) => ['primary', 'secondary'].flatMap(key => {
    const w = limit[key]; if (!w) return [];
    const minutes = w.windowDurationMins;
    const duration = minutes === 300 ? '5 小时' : minutes === 10080 ? '7 天' : Number.isSafeInteger(minutes) && minutes > 0 ? `${minutes} 分钟` : '额度';
    const used = typeof w.usedPercent === 'number' && w.usedPercent >= 0 && w.usedPercent <= 100 ? w.usedPercent : null;
    const left = used === null ? null : Math.round(100 - used), resets = unixTime(w.resetsAt);
    return [{ label: `${limits.length > 1 ? `${name(limit, index)} · ` : ''}${duration}`,
      ...(left === null ? { value: '—' } : { value: `剩余 ${left}%`, fraction: left / 100 }),
      ...(resets ? { time: resets } : {}) }];
  }));
}

// The full resets left: the count is Codex's word (its list of them may be capped or missing). Those listed are the
// available ones, earliest to expire first; one without an expiry never expires.
export function credits(result) {
  const summary = result?.rateLimitResetCredits;
  if (!Number.isSafeInteger(summary?.availableCount)) return null;
  const listed = (summary.credits ?? []).filter(c => c?.status === 'available' && c.resetType === 'codexRateLimits' && typeof c.id === 'string' && c.id)
    .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  return { count: summary.availableCount, listed };
}

// A reading as the centre's status says it: the windows, and how many full resets are left and when the first of them expires.
// Nothing else of Codex's answer: not even a limit's name, which is free text (`额度 1`, `额度 2` in its place).
export function summarizeQuota(result) {
  const resets = credits(result), first = resets?.listed[0], next = first?.expiresAt == null ? null : unixTime(first.expiresAt);
  return { windows: windows(result, { name: (limit, index) => `额度 ${index + 1}` }), resets: resets ? { count: resets.count, ...(next ? { nextExpiresAt: next } : {}) } : null };
}
