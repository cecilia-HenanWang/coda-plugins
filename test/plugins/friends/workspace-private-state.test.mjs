import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decode, packageFor } from '../../../plugins/friends/agent-workspace/directory-mirror.mjs';

const program = fileURLToPath(new URL('../../../plugins/friends/agent-workspace/entry.mjs', import.meta.url));

test('a rebuilt workspace restores private timer state without sending it to the peer', async t => {
  const root = mkdtempSync(join(tmpdir(), 'coda-workspace-state-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = name => { const path = join(root, name); mkdirSync(path); return path; };
  const project = dir('project'), peer = dir('peer'), stateDirectory = dir('state');
  const files = packageFor(peer, []), timer = join(project, '.claude', 'scheduled_tasks.json');
  const value = '{"tasks":[{"id":"one"}]}';

  async function open() {
    const child = spawn(process.execPath, [program, project, join(root, 'candidates'),
      JSON.stringify({ agent: 'claude-sdk', stateDirectory })], { stdio: ['pipe', 'pipe', 'inherit'] });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const done = once(child, 'close');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    child.stdin.write(JSON.stringify({ op: 'receive', files }) + '\n');
    const reply = JSON.parse((await lines.next()).value);
    assert.ok(reply.result, JSON.stringify(reply));
    assert.equal(decode(reply.result).puts.some(entry => entry.path.endsWith('scheduled_tasks.json')), false);
    return async () => {
      child.stdin.end();
      assert.deepEqual(await done, [0, null]);
    };
  }

  const close = await open();
  mkdirSync(join(project, '.claude'));
  writeFileSync(timer, value);
  await close();
  rmSync(timer);
  const reopened = await open();
  assert.equal(readFileSync(timer, 'utf8'), value);
  await reopened();
});
