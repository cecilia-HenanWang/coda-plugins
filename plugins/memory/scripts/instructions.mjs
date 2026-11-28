// 会话开场指令（contributes.instructions）：读 CODA_PLUGIN_SETTINGS 里的目录级设置（memory.enabled）与
// <CODA_PLUGIN_STATE>/machine-settings.json 里的机器层设置（记忆目录），打印一段说明给 Agent；没启用研究记忆就什么都不打印。
// 只读设置，不加载引擎（lib/service.mjs、lib/store.mjs、lib/optmem.mjs 都不 import）。
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeMemoryDir, readMachineSettings, readSettings } from '../lib/settings.mjs';

// settings 是目录层叠上机器层记忆目录之后的设置。没启用返回空串；启用时不超过 5 行。
export function formatInstructions(settings = readSettings()) {
  if (!settings.enabled) return '';
  let dir;
  try { dir = normalizeMemoryDir(settings.memoryDir); } catch (error) {
    return `研究记忆的记忆目录设置有误（${error.message}），记忆工具会拒绝；请用户在插件设置里改成仓库内的相对目录，改好前不要使用 memory_engine_* 工具。`;
  }
  return [
    '当前目录已启用研究记忆：开工前先调 memory_engine_wake，按返回的 next 继续调，直到结果里 awake 为 true（返回 blocked 时先按 nap 提示压缩再重调）。',
    `记忆放在仓库内的 ${dir}/，随仓库提交；有长期价值的发现或决定用 memory_engine_note 记成一行，附仓内出处。`,
    '任何结果里带 nap 压缩提示时，立刻调 memory_engine_nap 完成压缩，再做别的。',
    '调用 memory_engine_* 工具时省略 target，即作用于当前项目。',
    '子 Agent 不得写记忆（不调 note、nap、forget）。详见 Skill research-memory。',
  ].join('\n');
}

// 目录层设置叠上机器层的记忆目录：记忆目录以本机插件层为准，目录覆盖对它不生效。
export const settingsFromEnv = (raw, stateDir) => {
  let directory = {};
  try { directory = JSON.parse(raw || '{}') ?? {}; } catch {}
  return readSettings({ ...directory, ...readMachineSettings(stateDir) });
};

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const text = formatInstructions(settingsFromEnv(process.env.CODA_PLUGIN_SETTINGS, process.env.CODA_PLUGIN_STATE));
  if (text) console.log(text);
}
