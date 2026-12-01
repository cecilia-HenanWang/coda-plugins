// The conversation IDs of the fake agy (fixture.mjs): `agy conversations clean` takes a shorter id as a prefix, so the entry
// only runs it for a full UUID. `session(n)` names the n-th session the fake opens; CLEAN holds the ones `clean` answers specially.
export const uuid = n => `${n.toString(16).padStart(8, '0')}-aaaa-4444-aaaa-${n.toString(16).padStart(12, '0')}`;
export const session = n => uuid(n);
export const CLEAN = { gone: uuid(0xe001), noisy: uuid(0xe002), odd: uuid(0xe003), mute: uuid(0xe004), broken: uuid(0xe005), quiet: uuid(0xe006),
  killed: uuid(0xe007), slow: uuid(0xe008), twice: uuid(0xe009), missing2: uuid(0xe00a) };
