import { note } from '../../../plugins/memory/lib/service.mjs';
import { readSettings } from '../../../plugins/memory/lib/settings.mjs';

const [repoDir, stateDir, projectId, writer] = process.argv.slice(2);
const ctx = { repoDir, stateDir, projectId, settings: readSettings() };
const entries = [];
for (let i = 0; i < 25; i++) {
  const text = `子进程 ${writer} 记录 ${i}`;
  const { id, date } = await note(ctx, { text });
  entries.push({ id, date, text });
}
console.log(JSON.stringify(entries));
