import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const CLAUDE = '.claude', TIMERS = 'scheduled_tasks.json', SAVED = 'claude-scheduled-tasks.json';
const LIMIT = 1024 * 1024;

function readState(file) {
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > LIMIT) throw new Error('Claude 定时器状态文件无效');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

function stateDirectory(project, create) {
  const dir = join(project, CLAUDE);
  if (create) mkdirSync(dir, { mode: 0o700, recursive: true });
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('Claude 定时器状态目录不能是链接');
  return dir;
}

// The workspace copy goes away when a friend disconnects. Keep only the native durable cron file in its private config directory.
export function restoreClaudeTimers(project, native) {
  const saved = readState(join(native, SAVED));
  if (saved) writeFileSync(join(stateDirectory(project, true), TIMERS), saved, { mode: 0o600, flag: 'wx' });
}

export function saveClaudeTimers(project, native) {
  const saved = join(native, SAVED), contents = readState(join(stateDirectory(project, false), TIMERS));
  if (!contents) { rmSync(saved, { force: true }); return; }
  const staged = join(native, `.${SAVED}.${randomUUID()}`);
  try {
    writeFileSync(staged, contents, { mode: 0o600, flag: 'wx' });
    renameSync(staged, saved);
  } finally { rmSync(staged, { force: true }); }
}
