import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { restoreClaudeTimers, saveClaudeTimers } from './lent-timers.mjs';

const launcher = fileURLToPath(new URL('./lent-shell-entry.mjs', import.meta.url));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

// The host supplies a connection-private executable and the session's sandbox roots.
export function lentSession(env, project) {
  if (env.CODA_LENT_SHELL_RELAY === undefined) return null;
  const relay = env.CODA_LENT_SHELL_RELAY;
  const scratch = realpathSync(env.TMPDIR);
  const config = realpathSync(env.CLAUDE_CONFIG_DIR);
  if (!isAbsolute(relay) || !lstatSync(relay).isFile() || dirname(dirname(realpathSync(relay))) !== scratch)
    throw new Error('Claude 好友会话缺少有效的 Shell 中继');
  const shell = join(scratch, 'bash');
  const node = env.CODA_NODE ?? process.execPath;
  writeFileSync(shell, '#!/bin/dash\nexec ' + [node, launcher, relay, config, project].map(quote).join(' ') + ' "$@"\n',
    { mode: 0o700, flag: 'wx' });
  restoreClaudeTimers(project, config);
  return { shell, save: () => saveClaudeTimers(project, config) };
}
