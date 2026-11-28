import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function temporary(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'memory-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

export const fileHash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

// 同时比对目录项、链接目标、文件内容和修改时间，包括空目录和原样重写。
export function snapshot(root) {
  const entries = new Map();
  function visit(rel) {
    const path = join(root, rel);
    const info = lstatSync(path, { bigint: true });
    if (info.isDirectory()) {
      entries.set(rel, ['目录', info.mtimeNs]);
      for (const name of readdirSync(path).sort()) visit(join(rel, name));
    } else {
      entries.set(rel, info.isSymbolicLink()
        ? ['链接', readlinkSync(path), info.mtimeNs] : ['文件', fileHash(path), info.mtimeNs]);
    }
  }
  visit('.');
  return entries;
}
