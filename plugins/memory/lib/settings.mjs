// 插件设置（contributes.configuration 里的三项 memory.*）、记忆目录写法的校验，以及机器层设置的落盘。
// 只碰状态目录（<stateDir>/machine-settings.json），不碰研究仓。
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { DEFAULT_MEMORY_DIR, KNOBS, WAKE_LINES_MAX, WAKE_LINES_MIN } from './definitions.mjs';

const text = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);

/** @typedef {{enabled: boolean, wakeLines: number, memoryDir: string}} Settings  只由 readSettings 构造 */

// memoryDir 只能是仓库内的相对目录。
// 抛出的是不带 code 的 Error：store.mjs 的 openStore 把它转成 memory_dir_invalid，instructions.mjs 只取 message。
export function normalizeMemoryDir(memoryDir) {
  if (typeof memoryDir !== 'string' || !memoryDir.trim() || memoryDir.includes('\\') || posix.isAbsolute(memoryDir)) throw new Error(`memoryDir 必须是仓库内的相对目录：${JSON.stringify(memoryDir)}`);
  const dir = posix.normalize(memoryDir.trim()).replace(/\/+$/, '');
  if (dir === '.' || dir === '..' || dir.startsWith('../')) throw new Error(`memoryDir 必须是仓库内的相对目录：${JSON.stringify(memoryDir)}`);
  return dir;
}

/**
 * raw 是宿主给的扁平设置（键为 memory.xxx），缺的、写错的补默认值。
 * wakeLines 不是 WAKE_LINES_MIN–WAKE_LINES_MAX 的整数时取 KNOBS.WAKE_LINES；memoryDir 在这里不校验，只去掉首尾空白，
 * 校验留给 normalizeMemoryDir（用的时候才报错，报错的人知道怎么告诉用户）。
 * @param {Record<string, unknown>} [raw]
 * @returns {Settings}
 */
export function readSettings(raw = {}) {
  const lines = raw['memory.wakeLines'];
  return {
    enabled: raw['memory.enabled'] === true,
    wakeLines: Number.isInteger(lines) && lines >= WAKE_LINES_MIN && lines <= WAKE_LINES_MAX ? lines : KNOBS.WAKE_LINES,
    memoryDir: text(raw['memory.memoryDir'], DEFAULT_MEMORY_DIR),
  };
}

// 机器层设置落在 <stateDir>/machine-settings.json：会话工具（main.mjs）与开场指令（scripts/instructions.mjs）读同一份，
// 不会因为某个目录覆盖了 memory.memoryDir 而一个写这个目录、一个报那个目录。
// memory.enabled 与 memory.wakeLines 不在其中：前者按目录生效，后者由 main.mjs 直接从本机插件层的设置里读。
export const MACHINE_KEYS = ['memoryDir'];
const MACHINE_FILE = 'machine-settings.json';

// 先写临时文件再改名：读的一方要么看到旧的整份，要么看到新的整份。写失败时抛出，临时文件不留。
export async function writeMachineSettings(stateDir, settings) {
  const file = join(stateDir, MACHINE_FILE), temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await mkdir(stateDir, { recursive: true });
  try {
    await writeFile(temp, JSON.stringify(Object.fromEntries(MACHINE_KEYS.map(key => [key, settings[key]]))), 'utf8');
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

// 返回扁平的 memory.xxx 设置，可直接叠在目录级设置上；文件不存在或损坏时返回空对象。
export function readMachineSettings(stateDir) {
  try {
    const saved = JSON.parse(readFileSync(join(stateDir, MACHINE_FILE), 'utf8'));
    return Object.fromEntries(MACHINE_KEYS.filter(key => saved?.[key] !== undefined).map(key => [`memory.${key}`, saved[key]]));
  } catch { return {}; }
}
