import { realpathSync } from 'node:fs';
import path from 'node:path';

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
export function localSkillContext(ctx) {
  return { get logger() { return ctx.logger; }, get: name => ctx.get?.(name), inject() {} };
}
