import { unzipSync } from 'fflate';
import { fail } from './vault.js';

/** 系统自动加的垃圾文件和版本库目录，不算包里的内容。 */
export const zipJunk = name => /(^|\/)(__MACOSX|\.git)(\/|$)/.test(name) || /(^|\/)(\.DS_Store|Thumbs\.db)$/.test(name);
// 压缩包目录最多看这么多条。整个仓库的压缩包可能有几千上万个文件（只取其中一个文件夹），再多就不是正常的包了。
const maxEntries = 100000;

/**
 * 解压缩包，解之前就把关（2026-12-11 安全审查）。
 *
 * 原来是先把每个不超过 16 MB 的文件都解出来，再数个数和总大小：一个几百 KB 的压缩包可以写几万个各 16 MB 的文件，
 * 没数到上限内存就先用完了，DSH 主进程跟着崩。现在按压缩包目录里写的大小边看边数，超了就不解——
 * 解压库是照目录里写的大小分配空间的，实际内容比写的多会直接报错，所以按写的大小数就够了。
 *
 * 只解 select 选中的文件（整个仓库的压缩包里只要一个文件夹时，别的不解）。目录、垃圾文件、单个超过 maxFileBytes 的照旧跳过、不计数。
 * 返回 [{ path, bytes }]，path 已经把反斜杠换成斜杠、去掉开头的 ./。
 * 打不开抛 ZIP_FORMAT；个数或总大小超了抛 ZIP_LIMIT（kind 是 'files' 或 'bytes'），由调用的地方换成自己的说法。
 */
export function unzipLimited(bytes, { maxFiles, maxBytes, maxFileBytes, select = () => true }) {
  let seen = 0, files = 0, total = 0;
  const normalize = name => name.replaceAll('\\', '/').replace(/^\.\//, '');
  const over = kind => Object.assign(new Error(`ZIP_LIMIT: ${kind}`), { code: 'ZIP_LIMIT', kind });
  let entries;
  try {
    entries = unzipSync(bytes, { filter: file => {
      if ((seen += 1) > maxEntries) throw over('files');
      if (typeof file.name !== 'string' || file.name.endsWith('/') || zipJunk(file.name)) return false;
      if (!(file.originalSize <= maxFileBytes) || !select(normalize(file.name))) return false;
      if ((files += 1) > maxFiles) throw over('files');
      if ((total += file.originalSize) > maxBytes) throw over('bytes');
      return true;
    } });
  } catch (error) {
    if (error?.code === 'ZIP_LIMIT') throw error;
    fail('ZIP_FORMAT', '压缩包打不开');
  }
  return Object.entries(entries).map(([name, data]) => ({ path: normalize(name), bytes: Buffer.from(data) }));
}
