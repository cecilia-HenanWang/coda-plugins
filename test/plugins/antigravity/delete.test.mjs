// `deleteSession` against the fake `agy conversations clean` (fixture.mjs).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deleteSession } from '../../../plugins/antigravity/agent/delete.mjs';

const quote = s => `'${s.replaceAll("'", "'\\''")}'`;

test('deleteSession is null for a deleted conversation, -32002 for one that is not there and -32603 for anything else', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'antigravity-delete-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agy = join(dir, 'agy');
  writeFileSync(agy, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fileURLToPath(new URL('./fixture.mjs', import.meta.url)))} "$@"\n`, { mode: 0o755 });
  assert.equal(await deleteSession(agy, 'abc'), null);
  assert.equal(await deleteSession(agy, '-dash'), null, 'an id that starts with a dash is not an option');
  assert.deepEqual(await deleteSession(agy, 'gone'), { code: -32002, message: 'Error: conversation "gone" not found' });
  assert.deepEqual(await deleteSession(agy, 'noisy'), { code: -32002, message: 'Error: conversation "noisy" not found' }, 'its line is looked for in the whole of stderr');
  const signalled = join(dir, 'signalled-agy');
  writeFileSync(signalled, '#!/bin/sh\necho \'Error: conversation "abc" not found\' >&2\nkill -9 $$\n', { mode: 0o755 });
  assert.deepEqual(await deleteSession(signalled, 'abc'), { code: -32603, message: 'Error: conversation "abc" not found' }, 'a signal is not a conversation that is not there');
  const nul = await deleteSession(agy, 'a\0b');
  assert.equal(nul.code, -32603, 'an id spawn refuses is an answer, not a rejection');
  for (const [id, message] of [['odd', '没有确认删除：something else'], ['mute', '没有确认删除：没有输出'], ['broken', 'Error: storage is locked'],
    ['quiet', '退出码 3'], ['killed', '被信号 SIGKILL 结束']]) {
    const error = await deleteSession(agy, id);
    assert.equal(error.code, -32603, id);
    assert.ok(error.message.endsWith(message), error.message);
  }
  assert.equal((await deleteSession(join(dir, 'missing'), 'abc')).code, -32603, 'a CLI that cannot start');
  // A CLI that never answers, stood in for by one that only sleeps.
  const slow = join(dir, 'slow-agy');
  writeFileSync(slow, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
  const started = Date.now();
  assert.deepEqual(await deleteSession(slow, 'abc', 300), { code: -32603, message: '删除 Antigravity 会话超时' });
  assert.ok(Date.now() - started < 3000);
});
