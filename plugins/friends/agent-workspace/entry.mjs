// The host starts one workspace driver per borrowed connection. Its two directories
// are supplied once at launch, and no request can change them.
import { createInterface } from 'node:readline';
import { decode, digestOf, packageFor, receive } from './directory-mirror.mjs';
import { restoreClaudeTimers, saveClaudeTimers } from './claude-timers.mjs';

const [root, candidates, options] = process.argv.slice(2);
const { agent, stateDirectory } = JSON.parse(options ?? '{}');
const localState = stateDirectory && agent === 'claude-sdk' ? {
  restore: () => restoreClaudeTimers(root, stateDirectory), save: () => saveClaudeTimers(root, stateDirectory),
} : null;
let base = [], sent = null, initialized = false;

function after(before, change) {
  if (change.base !== digestOf(before)) throw new Error('好友目录镜像的基线不一致');
  const entries = new Map(before.map(entry => [entry.path, entry]));
  for (const path of change.deletes) entries.delete(path);
  for (const { data: _, ...entry } of change.puts) entries.set(entry.path, entry);
  return [...entries.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function apply(text, before) {
  const result = receive(root, candidates, text, before);
  if (!result.applied) throw new Error(`目录同步冲突：${result.conflicts.join('、')}（已保留候选 ${result.candidate}）`);
}

function exchange({ op, files }) {
  if (op === 'acknowledge') {
    if (sent === null) throw new Error('目录镜像没有等待确认的请求');
    const next = after(sent, decode(files));
    apply(files, sent);
    base = next;
    sent = null;
    return null;
  }
  if (sent !== null) throw new Error('目录镜像仍在等待上一份回执');
  if (op === 'prepare') {
    if (initialized) localState?.save();
    const change = packageFor(root, base);
    sent = after(base, decode(change));
    return change;
  }
  if (op === 'receive') {
    const incoming = after(base, decode(files));
    apply(files, base);
    if (initialized) localState?.save();
    else {
      localState?.restore();
      initialized = true;
    }
    const change = packageFor(root, incoming);
    base = after(incoming, decode(change));
    return change;
  }
  throw new Error('不支持的目录镜像请求');
}

try {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let reply;
    try { reply = { result: exchange(JSON.parse(line)) }; }
    catch (error) { reply = { error: error.message }; }
    await new Promise((resolve, reject) => process.stdout.write(JSON.stringify(reply) + '\n', error => error ? reject(error) : resolve()));
    if (reply.error) break;
  }
} finally {
  if (initialized) localState?.save();
}
