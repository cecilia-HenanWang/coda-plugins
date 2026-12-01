// `deleteSession` against the fake `agy conversations clean` (fixture.mjs).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deleteSession } from '../../../plugins/antigravity/agent/delete.mjs';
import { CLEAN, uuid } from './ids.mjs';

const quote = s => `'${s.replaceAll("'", "'\\''")}'`;

test('deleteSession is null for a deleted conversation, -32002 for one that is not there and -32603 for anything else', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'antigravity-delete-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agy = join(dir, 'agy');
  writeFileSync(agy, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fileURLToPath(new URL('./fixture.mjs', import.meta.url)))} "$@"\n`, { mode: 0o755 });
  const id = uuid(1);
  assert.equal(await deleteSession(agy, id), null);
  assert.equal(await deleteSession(agy, id.toUpperCase()), null, 'a UUID in capitals is one too');
  const { gone, noisy, missing2 } = CLEAN;
  assert.deepEqual(await deleteSession(agy, gone), { code: -32002, message: `Error: conversation "${gone}" not found` });
  assert.deepEqual(await deleteSession(agy, noisy), { code: -32002, message: `Error: conversation "${noisy}" not found` }, 'its line is looked for in the whole of stderr');
  assert.deepEqual(await deleteSession(agy, missing2), { code: -32002, message: `Error: conversation "${missing2}" not found` }, 'any non-zero exit with that line, not only 1');
  const signalled = join(dir, 'signalled-agy');
  writeFileSync(signalled, `#!/bin/sh\necho 'Error: conversation "${id}" not found' >&2\nkill -9 $$\n`, { mode: 0o755 });
  assert.deepEqual(await deleteSession(signalled, id), { code: -32603, message: `Error: conversation "${id}" not found` }, 'a signal is not a conversation that is not there');
  for (const [name, message] of [['odd', '没有确认删除：something else'], ['mute', '没有确认删除：没有输出'], ['broken', 'Error: storage is locked'],
    ['quiet', '退出码 3'], ['killed', '被信号 SIGKILL 结束']]) {
    const error = await deleteSession(agy, CLEAN[name]);
    assert.equal(error.code, -32603, name);
    assert.ok(error.message.endsWith(message), error.message);
  }
  assert.equal((await deleteSession(join(dir, 'missing'), id)).code, -32603, 'a CLI that cannot start');
  // agy takes the argument of `clean` as a prefix: anything but a full UUID is answered without starting the CLI.
  const ran = join(dir, 'ran');
  const prefixing = join(dir, 'prefixing-agy');
  writeFileSync(prefixing, `#!/bin/sh\necho "$@" >> ${quote(ran)}\necho 'Deleted 1 conversation(s), reclaimed 1 KB.'\n`, { mode: 0o755 });
  for (const bad of ['11111111', '11111111-aaaa', '-dash', 'a\0b', `${id} `, ` ${id}`, `${id}x`, `"${id}"`, `${id}\n`, 'abc', '']) {
    assert.deepEqual(await deleteSession(prefixing, bad), { code: -32002, message: `Antigravity 会话不存在：${bad}` }, JSON.stringify(bad));
  }
  assert.equal(existsSync(ran), false, 'no command was started for any of them');
  assert.equal(await deleteSession(prefixing, id), null);
  assert.equal(existsSync(ran), true);
  // A CLI that never answers, stood in for by one that only sleeps.
  const slow = join(dir, 'slow-agy');
  writeFileSync(slow, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
  const started = Date.now();
  assert.deepEqual(await deleteSession(slow, id, 300), { code: -32603, message: '删除 Antigravity 会话超时' });
  assert.ok(Date.now() - started < 3000);
});
