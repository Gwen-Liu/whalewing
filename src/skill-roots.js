import { realpathSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { stat } from './skill-files.js';

const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const absentCodes = new Set(['ENOENT', 'ENOTDIR', 'FS_NOT_FOUND', 'FS_NOT_DIRECTORY']);

/**
 * 同一个目录可能有几种写法：Windows 短文件名（如 C:\Users\ABCDEF~1）、经过联接或符号链接。
 * DSH 报上来的技能位置是真实路径，扩展登记的目录却可能是别的写法，比较前两边都换成真实路径。
 * 路径不存在时，换算还存在的那一级上级目录，后面原样接上。
 */
export function canonicalPath(target) {
  const absolute = path.resolve(target);
  try { return realpathSync.native(absolute); } catch { /* 不存在，换算上级目录 */ }
  const parent = path.dirname(absolute);
  if (parent === absolute) return absolute;
  return path.join(canonicalPath(parent), path.basename(absolute));
}

const within = (directory, location) => {
  const child = path.relative(directory, location);
  return Boolean(child) && child !== '..' && !child.startsWith('..' + path.sep) && !path.isAbsolute(child);
};

/**
 * location 是否在 directory 里面（不含 directory 本身）。
 * 大多数时候两边写法本来一致，先直接比；对不上再换成真实路径比，免得技能列表每次都要读文件系统。
 */
export function isInside(directory, location) {
  const plainDirectory = path.resolve(directory), plainLocation = path.resolve(location);
  if (within(plainDirectory, plainLocation)) return true;
  const realDirectory = canonicalDirectory(plainDirectory);
  // DSH 报的技能位置本来就是真实路径，多数时候换算目录这一边就够了。
  return within(realDirectory, plainLocation) || within(realDirectory, canonicalPath(plainLocation));
}

// 目录就那几个（随包目录、各扩展的技能目录），真实路径缓存 5 秒；联接改了指向，最多 5 秒后跟上。
const directories = new Map();
function canonicalDirectory(directory) {
  const cached = directories.get(directory), now = Date.now();
  if (cached && now - cached.at < 5000) return cached.value;
  const value = canonicalPath(directory);
  if (directories.size > 64) directories.clear();
  directories.set(directory, { value, at: now });
  return value;
}

/**
 * 给临时建的 DSH 文件技能发现器用的上下文：只读本机目录。
 * DSH 0.3.0 起发现器一建好就向宿主登记一个执行主机（execHosts）注册，没有对应的注销；
 * 鲸翼每列一次技能、每换一个扩展技能目录都会新建发现器，直接给插件上下文会越积越多。
 * 这些目录都在本机，用不着执行主机，所以只把日志和服务查询转过去，登记这一步不做。
 */
export function localSkillContext(ctx, fsOverride) {
  return {
    get logger() { return ctx.logger; },
    get: name => name === 'fs' && fsOverride ? fsOverride : ctx.get?.(name),
    inject() {},
  };
}

/**
 * 供 DSH 文件技能发现器使用的只读边界包装，统一覆盖三种场景：
 * 1. 受控目录模式（传 root，如 projectSkills 扫描 ~/.dsh/skills、WhalewingSkillProvider 扫描 builtinDir 与 activeDir）：
 *    - 同时校验 displayPath 与宿主实际 I/O 的 targetKey，逐段 lstat 不跟随任何链接；
 *    - 可传入 catalog() 预检白名单 allowed 与累计读取上限 maxReadBytes（复用宿主限量 readBytes），在读取正文前同时受路径与规模双重约束；
 *    - 无链接且无白名单裁剪时直接委托宿主 baseFs.listDir，保留宿主取消与超时行为；含链接或白名单裁剪时按 lstat 跳过链接。
 * 2. 排除目录模式（传可变 skipRoots，如 listScopedSkills 跳过 ~/.dsh/skills 并在首查共用后跳过默认共用根）：
 *    - 命中 skipRoots 的路径零 I/O 返回 FS_NOT_FOUND，其余路径（如 .agents/skills 与项目根）透明透传给 DSH 原生机制。
 */
export function safeSkillDiscoveryFs(baseFsOrGetter, options = {}) {
  const { root, allowed, maxReadBytes, skipRoots = [] } = options;
  const resolveBaseFs = () => typeof baseFsOrGetter === 'function' ? baseFsOrGetter() : baseFsOrGetter;
  const absent = target => Object.assign(new Error(`skipped: ${target}`), { code: 'FS_NOT_FOUND' });
  const sizeExceeded = () => Object.assign(new Error('SKILL_SIZE: 用户技能目录正文总量超出投影限制'), { code: 'SKILL_SIZE' });
  const normCase = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const normalizedRoot = root ? path.resolve(root) : null;
  const realRoot = normalizedRoot ? canonicalPath(normalizedRoot) : null;
  const matchBase = (base, realBase, candidate) => {
    const resolved = path.resolve(candidate);
    for (const anchor of realBase === base ? [base] : [base, realBase]) {
      const rel = path.relative(anchor, resolved);
      if (rel === '' || within(anchor, resolved)) return { anchor, rel };
    }
    return null;
  };
  const inSkippedRoot = candidate => {
    if (!candidate || !skipRoots.length) return false;
    for (const dir of skipRoots) {
      const plain = path.resolve(dir);
      if (matchBase(plain, canonicalPath(plain), candidate)) return true;
    }
    return false;
  };
  // 预检通过的相对路径白名单（POSIX 形式，Windows 下与相对路径身份判断统一按小写比对）。
  const allowedRel = allowed ? new Set([...allowed].map(item => normCase(String(item).replaceAll('\\', '/')))) : null;
  const allowedDirs = allowedRel ? new Set([...allowedRel].filter(item => item.includes('/')).map(item => item.split('/')[0])) : null;
  const isAllowedRel = rel => {
    if (!allowedRel || !rel) return true;
    const posixRel = normCase(rel.split(path.sep).join('/'));
    if (allowedRel.has(posixRel)) return true;
    return !posixRel.includes('/') && allowedDirs.has(posixRel);
  };
  const checkManagedPath = async candidate => {
    const rootInfo = await stat(normalizedRoot);
    if (rootInfo?.isSymbolicLink()) return null;
    const matched = matchBase(normalizedRoot, realRoot, candidate);
    if (!matched || !isAllowedRel(matched.rel)) return null;
    if (!matched.rel) return matched;
    let cursor = matched.anchor;
    for (const segment of matched.rel.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, segment);
      const info = await stat(cursor);
      if (info?.isSymbolicLink()) return null;
      if (!info) return matched;
    }
    return matched;
  };
  // 同时核验展示路径与宿主实际 I/O 路径（targetKey），防止过期解析或路径别名绕过根目录或链接检查。
  const verifyTarget = async (target, fsApi) => {
    const display = target?.displayPath;
    const real = target ? fsApi.processPath(target) : undefined;
    if (!normalizedRoot) return !inSkippedRoot(display) && !inSkippedRoot(real);
    if (!display || !real) return false;
    const displayMatch = await checkManagedPath(display);
    if (!displayMatch) return false;
    const realMatch = await checkManagedPath(real);
    if (!realMatch) return false;
    return normCase(displayMatch.rel) === normCase(realMatch.rel);
  };
  // 累计实际交给发现器读取的原始字节数：优先复用宿主限量 readBytes 按剩余预算一次读取，超限时停止本轮后续读取。
  let readBytes = 0;
  let budgetExhausted = false;
  const decodeCheckedText = (bytes, display) => {
    if (bytes.subarray(0, 8192).includes(0)) throw Object.assign(new Error(`cannot read "${display}": binary file`), { code: 'FS_NOT_TEXT' });
    try { return utf8Fatal.decode(bytes); }
    catch (cause) { throw Object.assign(new Error(`cannot read "${display}": invalid UTF-8 text`), { code: 'FS_NOT_TEXT', cause }); }
  };
  // Whalewing 未强制注入 fs 服务且部分单测不挂载 LocalFileSystem，无宿主 fs 时保留同语义的本机限量只读兜底。
  const createFallback = () => ({
    async resolve(filePath, opts) {
      opts?.signal?.throwIfAborted();
      const display = path.resolve(filePath);
      const real = await fs.realpath(display).catch(error => { if (absentCodes.has(error?.code)) return display; throw error; });
      return { displayPath: display, targetKey: real };
    },
    processPath: target => String(target.targetKey),
    async stat(target, signal) {
      signal?.throwIfAborted();
      const targetPath = target.targetKey ?? target.displayPath;
      const info = await (normalizedRoot ? stat(targetPath) : fs.stat(targetPath).catch(error => { if (absentCodes.has(error?.code)) return null; throw error; }));
      if (!info || (normalizedRoot && info.isSymbolicLink())) return undefined;
      return { type: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other', size: info.size, version: `${info.mtimeMs}:${info.size}` };
    },
    async readBytes(target, signal, maxBytes) {
      signal?.throwIfAborted();
      const targetPath = target.targetKey ?? target.displayPath;
      const display = target.displayPath ?? targetPath ?? '';
      const handle = await fs.open(targetPath, 'r');
      try {
        const info = await handle.stat();
        if (!info.isFile()) throw Object.assign(new Error(`cannot read "${display}": not a regular file`), { code: 'FS_NOT_REGULAR_FILE' });
        if (maxBytes !== undefined && info.size > maxBytes) throw Object.assign(new Error(`cannot read "${display}": ${info.size} bytes exceeds the ${maxBytes}-byte limit`), { code: 'FS_TOO_LARGE' });
        const chunks = [];
        let total = 0;
        while (maxBytes === undefined || total <= maxBytes) {
          signal?.throwIfAborted();
          const want = maxBytes === undefined ? 64 * 1024 : Math.min(64 * 1024, maxBytes - total + 1);
          const chunk = Buffer.allocUnsafe(want);
          const { bytesRead } = await handle.read(chunk, 0, want, null);
          if (bytesRead === 0) break;
          total += bytesRead;
          if (maxBytes !== undefined && total > maxBytes) throw Object.assign(new Error(`cannot read "${display}": exceeds the ${maxBytes}-byte limit`), { code: 'FS_TOO_LARGE' });
          chunks.push(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
        }
        return Buffer.concat(chunks, total);
      } finally {
        await handle.close();
      }
    },
    async readText(target, signal) {
      const bytes = await this.readBytes(target, signal);
      return decodeCheckedText(bytes, target.displayPath ?? target.targetKey ?? '');
    },
    async listDir(target, signal) {
      signal?.throwIfAborted();
      const dir = path.resolve(target.displayPath ?? target.targetKey);
      const names = (await fs.readdir(dir, { encoding: 'utf8' })).sort((a, b) => a.localeCompare(b));
      const entries = [];
      for (const name of names) {
        signal?.throwIfAborted();
        const childTarget = await this.resolve(path.join(dir, name), signal ? { signal } : undefined);
        const info = await this.stat(childTarget, signal);
        entries.push({ name, type: info?.type ?? 'other', target: childTarget, ...(info?.version === undefined ? {} : { version: info.version }), ...(info?.type === 'file' && info?.size !== undefined ? { size: info.size } : {}) });
      }
      return entries;
    },
  });
  let fallback;
  const currentFs = () => resolveBaseFs() ?? (fallback ??= createFallback());
  const listManagedDirect = async (dir, dirents, fsApi, signal) => {
    const entries = [];
    for (const item of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
      signal?.throwIfAborted();
      if (item.isSymbolicLink()) continue;
      if (!matchBase(normalizedRoot, realRoot, dir)?.rel && item.name === '.system') continue;
      const childPath = path.join(dir, item.name);
      if (!(await checkManagedPath(childPath))) continue;
      try {
        const childTarget = await fsApi.resolve(childPath, signal ? { signal } : undefined);
        if (!(await verifyTarget(childTarget, fsApi))) continue;
        const info = await fsApi.stat(childTarget, signal);
        entries.push({ name: item.name, type: info?.type ?? 'other', target: childTarget, ...(info?.version === undefined ? {} : { version: info.version }), ...(info?.type === 'file' && info?.size !== undefined ? { size: info.size } : {}) });
      } catch (error) {
        signal?.throwIfAborted();
        if (absentCodes.has(error?.code)) continue;
        throw error;
      }
    }
    return entries;
  };
  return {
    processPath: target => currentFs().processPath(target),
    async resolve(filePath, opts) {
      opts?.signal?.throwIfAborted();
      const fsApi = currentFs();
      const candidate = path.resolve(filePath);
      if (inSkippedRoot(candidate)) throw absent(candidate);
      if (normalizedRoot && !(await checkManagedPath(candidate))) throw absent(candidate);
      const target = await fsApi.resolve(filePath, opts);
      if (!(await verifyTarget(target, fsApi))) throw absent(candidate);
      return target;
    },
    async stat(target, signal) {
      signal?.throwIfAborted();
      const fsApi = currentFs();
      if (!(await verifyTarget(target, fsApi))) return undefined;
      if (maxReadBytes !== undefined && budgetExhausted) throw sizeExceeded();
      const info = await fsApi.stat(target, signal);
      if (maxReadBytes !== undefined && info?.type === 'file' && readBytes + (info.size ?? 0) > maxReadBytes) {
        budgetExhausted = true;
        throw sizeExceeded();
      }
      return info;
    },
    async readText(target, signal) {
      signal?.throwIfAborted();
      const fsApi = currentFs();
      if (!(await verifyTarget(target, fsApi))) throw absent(target?.displayPath ?? '');
      if (maxReadBytes === undefined) return fsApi.readText(target, signal);
      if (budgetExhausted) throw sizeExceeded();
      const info = await fsApi.stat(target, signal);
      if (!info || info.type !== 'file') throw absent(target?.displayPath ?? '');
      const reserved = info.size ?? 0;
      if (readBytes + reserved > maxReadBytes) {
        budgetExhausted = true;
        throw sizeExceeded();
      }
      if (typeof fsApi.readBytes !== 'function') throw Object.assign(new Error('fsApi.readBytes unavailable'), { code: 'FS_UNSUPPORTED' });
      let bytes;
      try {
        bytes = await fsApi.readBytes(target, signal, maxReadBytes - readBytes);
      } catch (error) {
        if (error?.code === 'FS_TOO_LARGE') { budgetExhausted = true; throw sizeExceeded(); }
        throw error;
      }
      readBytes += bytes.byteLength;
      if (readBytes > maxReadBytes) { budgetExhausted = true; throw sizeExceeded(); }
      return decodeCheckedText(bytes, target?.displayPath ?? '');
    },
    async listDir(target, signal) {
      signal?.throwIfAborted();
      const fsApi = currentFs();
      if (!(await verifyTarget(target, fsApi))) throw absent(target?.displayPath ?? '');
      if (!normalizedRoot) return fsApi.listDir(target, signal);
      const dir = path.resolve(target.displayPath);
      const dirents = await fs.readdir(dir, { withFileTypes: true });
      signal?.throwIfAborted();
      const baseFs = resolveBaseFs();
      // 无链接且无白名单裁剪时直接走宿主 listDir（保留宿主取消/超时等既有行为），含链接或白名单裁剪时直接按 lstat 过滤。
      if (!allowedRel && baseFs && !dirents.some(item => item.isSymbolicLink())) {
        const listed = await baseFs.listDir(target, signal);
        const safe = [];
        for (const entry of listed) {
          signal?.throwIfAborted();
          if (await verifyTarget(entry.target, fsApi)) safe.push(entry);
        }
        return safe;
      }
      return listManagedDirect(dir, dirents, fsApi, signal);
    },
  };
}
