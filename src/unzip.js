import { inflateRawSync } from 'node:zlib';
import { fail } from './vault.js';

/** 系统自动加的垃圾文件和版本库目录，不算包里的内容。 */
export const zipJunk = name => /(^|\/)(__MACOSX|\.git)(\/|$)/.test(name) || /(^|\/)(\.DS_Store|Thumbs\.db)$/.test(name);
// 压缩包目录最多看这么多条。整个仓库的压缩包可能有几千上万个文件（只取其中一个文件夹），再多就不是正常的包了。
const maxEntries = 100000;
const u16 = (bytes, at) => bytes[at] | (bytes[at + 1] << 8);
const u32 = (bytes, at) => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
const utf8 = new TextDecoder('utf-8');

/**
 * 解压缩包，解之前和解压中双把关：
 * - 先扫中央目录：跳过目录、垃圾文件与单个超限项，按条目数和声明大小拦截超限；
 * - Stored（method=0）强制核对压缩大小等于声明大小，防伪造头多吐字节；
 * - Deflate（method=8）用原生 zlib 的 maxOutputLength 硬上限解压，实际超出声明或配额立即中止，
 *   避免压缩炸弹锁死 CPU 或静默截断，解压后再复核真实字节与总和。
 * 返回 [{ path, bytes }]，path 已把反斜杠换成斜杠并去掉开头的 ./。
 * 打不开或头伪造抛 ZIP_FORMAT；个数或总大小超了抛 ZIP_LIMIT（kind 为 'files' 或 'bytes'）。
 */
export function unzipLimited(rawBytes, { maxFiles, maxBytes, maxFileBytes, select = () => true }) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : Buffer.from(rawBytes);
  const normalize = name => name.replaceAll('\\', '/').replace(/^\.\//, '');
  const over = kind => Object.assign(new Error(`ZIP_LIMIT: ${kind}`), { code: 'ZIP_LIMIT', kind });
  if (bytes.length < 22) fail('ZIP_FORMAT', '压缩包打不开');
  let eocd = -1;
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p -= 1) {
    if (u32(bytes, p) === 0x06054b50) { eocd = p; break; }
  }
  if (eocd < 0) fail('ZIP_FORMAT', '压缩包打不开');
  const count = u16(bytes, eocd + 10), cdStart = u32(bytes, eocd + 16), cdSize = u32(bytes, eocd + 12);
  if (count === 0xffff || cdStart === 0xffffffff || cdSize === 0xffffffff || cdStart + cdSize > eocd) fail('ZIP_FORMAT', '压缩包打不开');
  if (count > maxEntries) throw over('files');

  const chosen = [];
  let files = 0, declaredTotal = 0, p = cdStart;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > eocd || u32(bytes, p) !== 0x02014b50) fail('ZIP_FORMAT', '压缩包打不开');
    const flags = u16(bytes, p + 8), method = u16(bytes, p + 10);
    const compressed = u32(bytes, p + 20), originalSize = u32(bytes, p + 24);
    const nameLen = u16(bytes, p + 28), extraLen = u16(bytes, p + 30), commentLen = u16(bytes, p + 32);
    const local = u32(bytes, p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > eocd) fail('ZIP_FORMAT', '压缩包打不开');
    const rawName = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (rawName.endsWith('/') || zipJunk(rawName)) continue;
    const normalized = normalize(rawName);
    if (method === 0 && compressed !== originalSize) fail('ZIP_FORMAT', '压缩包打不开');
    if (originalSize > maxFileBytes || (method === 0 && compressed > maxFileBytes) || !select(normalized)) continue;
    if ((files += 1) > maxFiles) throw over('files');
    if ((declaredTotal += originalSize) > maxBytes) throw over('bytes');
    chosen.push({ path: normalized, flags, method, compressed, originalSize, local });
  }

  const out = [];
  let actualTotal = 0;
  for (const entry of chosen) {
    if (entry.flags & 1) fail('ZIP_FORMAT', '压缩包打不开');
    if (entry.local + 30 > bytes.length || u32(bytes, entry.local) !== 0x04034b50) fail('ZIP_FORMAT', '压缩包打不开');
    const dataAt = entry.local + 30 + u16(bytes, entry.local + 26) + u16(bytes, entry.local + 28);
    if (dataAt + entry.compressed > bytes.length) fail('ZIP_FORMAT', '压缩包打不开');
    const source = bytes.subarray(dataAt, dataAt + entry.compressed);
    let data;
    if (entry.method === 0) {
      data = Buffer.from(source);
    } else if (entry.method === 8) {
      const cap = Math.min(entry.originalSize, maxFileBytes, maxBytes - actualTotal);
      if (entry.compressed === 0 && entry.originalSize === 0) data = Buffer.alloc(0);
      else {
        try { data = inflateRawSync(source, { maxOutputLength: cap }); }
        catch (error) {
          if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
            if (entry.originalSize <= maxFileBytes && actualTotal + entry.originalSize <= maxBytes) fail('ZIP_FORMAT', '压缩包打不开');
            throw over('bytes');
          }
          fail('ZIP_FORMAT', '压缩包打不开');
        }
      }
      if (data.length !== entry.originalSize) fail('ZIP_FORMAT', '压缩包打不开');
    } else {
      fail('ZIP_FORMAT', '压缩包打不开');
    }
    if (data.length > maxFileBytes) fail('ZIP_FORMAT', '压缩包打不开');
    if ((actualTotal += data.length) > maxBytes) throw over('bytes');
    out.push({ path: entry.path, bytes: data });
  }
  return out;
}
