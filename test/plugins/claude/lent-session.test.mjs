import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { lentSession } from '../../../plugins/claude/agent/lent-session.mjs';

test('normal Claude sessions require no borrowed-shell resources', () => {
  assert.equal(lentSession({}, '/unused'), null);
});

test('the borrowed Claude launcher forwards the native command and writes cwd in its own scratch space', { skip: process.platform !== 'darwin' }, t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'coda-claude-lent-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'mirror'), scratch = join(root, 'scratch'), config = join(root, 'home');
  const relayDir = join(scratch, 'relay'), next = join(project, 'next');
  for (const path of [relayDir, next, config]) mkdirSync(path, { recursive: true });
  const relay = join(relayDir, 'shell');
  writeFileSync(relay, '#!/bin/dash\nprintf "%s" "$2"\nprintf \'{"cwd":"next"}\' >&3\n', { mode: 0o700 });
  const env = { ...process.env, TMPDIR: scratch, CLAUDE_CONFIG_DIR: config, CODA_LENT_SHELL_RELAY: relay };
  const lent = lentSession(env, project);
  const receipt = join(scratch, 'claude-123abc-cwd');
  const run = args => spawnSync(lent.shell, args, { cwd: project, env, encoding: 'utf8' });
  const bad = run(['-c', 'unknown wrapper']);
  assert.equal(bad.status, 75, bad.stderr);
  assert.equal(existsSync(receipt), false);
  const command = 'some command with spaces';
  const result = run(['-c', "true && eval '" + command + "' < /dev/null && pwd -P >| " + receipt]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, command);
  assert.equal(readFileSync(receipt, 'utf8'), next + '\n');

  const tasks = join(project, '.claude', 'scheduled_tasks.json');
  mkdirSync(join(project, '.claude'));
  writeFileSync(tasks, '{"tasks":[{"id":"a"}]}');
  lent.save();
  unlinkSync(tasks);
  unlinkSync(lent.shell);
  lentSession(env, project);
  assert.equal(readFileSync(tasks, 'utf8'), '{"tasks":[{"id":"a"}]}');
});
