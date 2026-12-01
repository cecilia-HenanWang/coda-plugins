// `agy conversations clean --yes -- <id>`, which is how Antigravity's history loses a conversation: its ACP has no
// session/delete (-32601, checked on 1.5.20). It exits 0 and says `Deleted N conversation(s), ...` when it removed one, and exits 1
// with `Error: conversation "<id>" not found` when there was none. Resolves null for the first, else the JSON-RPC error to answer
// with: -32002 for a conversation that is not there (a non-zero exit with its line anywhere in stderr, or an id that is not a full UUID),
// -32603 for anything else (no confirmation line included, a command that cannot be started, a signal). It never rejects.
// agy 1.5.20 takes the argument of `clean` as a prefix (`11111111` removes `11111111-aaaa-...`), so the command only runs for a full UUID.
import { spawn } from 'node:child_process';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const firstLine = text => text.split('\n').map(line => line.trim()).find(Boolean);

export function deleteSession(binary, sessionId, timeoutMs = 15000) {
  return new Promise(resolve => {
    if (!UUID.test(sessionId)) return resolve({ code: -32002, message: `Antigravity 会话不存在：${sessionId}` });
    // `--` keeps an id that starts with a dash from being read as an option.
    let child;
    try { child = spawn(binary, ['conversations', 'clean', '--yes', '--', sessionId], { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { return resolve({ code: -32603, message: `无法运行 Antigravity CLI：${error.message}` }); }
    let stdout = '', stderr = '', done = false;
    const finish = error => { if (done) return; done = true; clearTimeout(timer); resolve(error); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish({ code: -32603, message: '删除 Antigravity 会话超时' }); }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', text => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
    child.on('error', error => finish({ code: -32603, message: `无法运行 Antigravity CLI：${error.message}` }));
    child.on('close', (code, signal) => {
      if (code === 0) {
        return finish(/^Deleted \d+ conversation\(s\)/m.test(stdout) ? null
          : { code: -32603, message: `agy conversations clean 没有确认删除：${firstLine(stdout) ?? '没有输出'}` });
      }
      const missing = code !== null && stderr.split('\n').map(line => line.trim()).find(line => line.includes(`conversation ${JSON.stringify(sessionId)} not found`));
      if (missing) return finish({ code: -32002, message: missing });
      finish({ code: -32603, message: firstLine(stderr) ?? (code === null ? `agy conversations clean 被信号 ${signal} 结束` : `agy conversations clean 退出码 ${code}`) });
    });
  });
}
