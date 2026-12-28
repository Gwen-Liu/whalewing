#!/usr/bin/env node
/**
 * 鲸翼扩展任务存储降级工具：将 0.3.0-rc.5.2+ 写入的 whalewing_extension_tasks_<hash>.json
 * 备份原文件后，保守转换为上一正式版（0.3.0-rc.5.1）严格校验可读取的格式，绝不放宽暂停期间的读取保护。
 *
 * 用法（请先完全退出 DSH 后执行）：
 *   node features/automation/extension-tasks-downgrade.js <DSH_HOME|storages目录|任务文件> [--dry-run] [--backup-dir <目录>]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { downgradeTaskRecord, legacyTaskRecord } from './extension-tasks.js';

const DOMAIN_FILE_RE = /^whalewing_extension_tasks_[a-f0-9]{64}\.json$/;
const DOMAIN_NAME_RE = /^whalewing_extension_tasks_[a-f0-9]{64}$/;

/** 在目标文件、storages 目录或 DSH_HOME 下定位扩展任务存储文件（跳过备份文件）。 */
export async function findExtensionTaskFiles(targetPath) {
  const resolved = path.resolve(targetPath);
  const stat = await fs.stat(resolved);
  if (stat.isFile()) {
    const base = path.basename(resolved);
    if (!DOMAIN_FILE_RE.test(base)) {
      throw new Error(`目标文件不是鲸翼扩展任务存储文件（应匹配 whalewing_extension_tasks_<64位hex>.json）：${base}`);
    }
    return [resolved];
  }
  if (!stat.isDirectory()) throw new Error(`目标路径既不是文件也不是目录：${resolved}`);
  const storagesDir = path.join(resolved, 'storages');
  let searchDir = resolved;
  try {
    if ((await fs.stat(storagesDir)).isDirectory()) searchDir = storagesDir;
  } catch { /* 直接传入的就是 storages 目录时按原目录扫描 */ }
  const entries = await fs.readdir(searchDir, { withFileTypes: true });
  return entries
    .filter(entry => entry.isFile() && DOMAIN_FILE_RE.test(entry.name))
    .map(entry => path.join(searchDir, entry.name))
    .sort();
}

async function writeExclusiveBackup(sourcePath, rawText, backupDir, stamp) {
  const base = path.basename(sourcePath, '.json');
  const dir = backupDir ? path.resolve(backupDir) : path.dirname(sourcePath);
  await fs.mkdir(dir, { recursive: true });
  for (let suffix = 0; suffix < 100; suffix += 1) {
    const name = suffix === 0 ? `${base}.bak-rc52-${stamp}.json` : `${base}.bak-rc52-${stamp}-${suffix}.json`;
    const candidate = path.join(dir, name);
    try {
      await fs.writeFile(candidate, rawText, { encoding: 'utf8', flag: 'wx' });
      return candidate;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`无法在目录中创建不重名的备份文件：${dir}`);
}

async function writeFileAtomic(targetPath, text) {
  const tempPath = `${targetPath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  await fs.writeFile(tempPath, text, 'utf8');
  try {
    await fs.rename(tempPath, targetPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/** 备份并保守降级单个 whalewing_extension_tasks_<hash>.json 文件。 */
export async function downgradeExtensionTasksFile(filePath, { now = Date.now(), dryRun = false, backupDir = null } = {}) {
  const resolved = path.resolve(filePath);
  const base = path.basename(resolved);
  if (!DOMAIN_FILE_RE.test(base)) {
    throw new Error(`拒绝修改非扩展任务存储文件：${base}`);
  }
  const raw = await fs.readFile(resolved, 'utf8');
  const doc = JSON.parse(raw);
  const expectedUnitName = path.basename(resolved, '.json');
  const unitName = doc?.unit?.name;
  if (typeof unitName !== 'string' || !DOMAIN_NAME_RE.test(unitName) || unitName !== expectedUnitName || doc?.unit?.version !== 1) {
    throw new Error(`扩展任务存储头身份不匹配（文件名=${expectedUnitName}，unit=${JSON.stringify(doc?.unit)}）：${resolved}`);
  }
  const tasks = doc?.tables?.tasks;
  if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) {
    throw new Error(`扩展任务存储缺少 tables.tasks 对象：${resolved}`);
  }
  const nextTasks = {};
  let converted = 0, alreadyCompatible = 0;
  const keys = Object.keys(tasks);
  for (const key of keys) {
    const record = tasks[key];
    const legacy = downgradeTaskRecord(record, { now });
    if (legacyTaskRecord.safeParse(record).success && JSON.stringify(record) === JSON.stringify(legacy)) {
      alreadyCompatible += 1;
    } else {
      converted += 1;
    }
    nextTasks[key] = legacy;
  }
  let backupPath = null;
  if (!dryRun) {
    const stamp = new Date(now).toISOString().replaceAll(':', '').replaceAll('-', '').replace(/\.\d+Z$/, 'Z');
    backupPath = await writeExclusiveBackup(resolved, raw, backupDir, stamp);
    const nextDoc = { unit: doc.unit, global: doc.global ?? null, tables: { ...doc.tables, tasks: nextTasks } };
    await writeFileAtomic(resolved, `${JSON.stringify(nextDoc, null, 2)}\n`);
  }
  return { file: resolved, backupPath, total: keys.length, converted, alreadyCompatible, keys };
}

/** 批量降级目标路径下的全部鲸翼扩展任务存储文件；正式转换前先全量预检，避免单个坏文件导致前序文件部分转换。 */
export async function downgradeExtensionTasks(targetPath, options = {}) {
  const files = await findExtensionTaskFiles(targetPath);
  const now = options.now ?? Date.now();
  const normalized = { ...options, now };
  if (!normalized.dryRun && files.length > 1) {
    for (const file of files) await downgradeExtensionTasksFile(file, { ...normalized, dryRun: true });
  }
  const results = [];
  for (const file of files) results.push(await downgradeExtensionTasksFile(file, normalized));
  return results;
}

export function parseArgs(argv) {
  let target = '', dryRun = false, backupDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') { dryRun = true; continue; }
    if (arg === '--backup-dir') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) throw new Error('--backup-dir 缺少有效的目录参数');
      backupDir = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--backup-dir=')) {
      const value = arg.slice('--backup-dir='.length);
      if (!value || value.startsWith('-')) throw new Error('--backup-dir 缺少有效的目录参数');
      backupDir = value;
      continue;
    }
    if (arg.startsWith('-')) throw new Error(`未知参数：${arg}`);
    if (target) throw new Error(`只能指定一个目标路径，多余参数：${arg}`);
    target = arg;
  }
  if (!target) throw new Error('用法：node features/automation/extension-tasks-downgrade.js <DSH_HOME|storages目录|任务文件> [--dry-run] [--backup-dir <目录>]');
  return { target, dryRun, backupDir };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { target, dryRun, backupDir } = parseArgs(process.argv.slice(2));
    const results = await downgradeExtensionTasks(target, { dryRun, backupDir });
    if (!results.length) {
      console.log(`未在 ${path.resolve(target)} 找到鲸翼扩展任务存储文件（无需转换）。`);
      process.exit(0);
    }
    for (const item of results) {
      if (dryRun) {
        console.log(`[预检] ${item.file}：共 ${item.total} 条记录（需降级 ${item.converted} 条，已兼容 ${item.alreadyCompatible} 条）`);
      } else {
        console.log(`[完成] ${item.file}：共 ${item.total} 条记录（已降级 ${item.converted} 条，已兼容 ${item.alreadyCompatible} 条），原件已备份至 ${item.backupPath}`);
      }
    }
  } catch (error) {
    console.error(`扩展任务降级失败：${error?.message || error}`);
    process.exit(1);
  }
}
