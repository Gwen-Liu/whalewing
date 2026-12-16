import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

/**
 * 这个 IP 是不是本机或内网的：回环、私有网段、链路本地（含云主机的元数据地址 169.254.169.254）、运营商内网、组播和保留段。
 * 198.18.0.0/15 不算：开着代理软件的“假 IP”模式时，所有域名都会解析到这一段。
 */
export function privateAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (version !== 6) return false;
  const text = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (mapped) return privateAddress(mapped);
  // ::ffff:7f00:1 这种写法的 IPv4：一律按内网算，正常的公网地址不会这样写。
  if (text.startsWith('::ffff:')) return true;
  return text === '::' || text === '::1' || /^f[cd]/.test(text) || /^fe[89ab]/.test(text) || text.startsWith('ff');
}

/**
 * 检查一个别人给的下载地址能不能去取（2026-12-11 安全审查）：只收 http 和 https，不带账号密码，不指向本机和内网。
 * 域名要查一下解析到哪：解析到内网地址的不取。查不出来（员工靠代理上网、本机解析不了）时放行，由代理去连。
 * sameOrigin 是员工自己配的接口地址的来源：图片和接口在同一个地方（比如本机跑的中转站）时照常取。
 * 能取返回 URL 对象，不能取返回一句原因。
 */
export async function downloadable(input, { sameOrigin, lookup = dnsLookup } = {}) {
  let url;
  try { url = new URL(input); } catch { return '地址格式不对'; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '只能是 http 或 https 地址';
  if (url.username || url.password) return '地址里带了账号密码';
  if (sameOrigin && url.origin === sameOrigin) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(?:localhost|local|internal|lan|home|intranet|corp)$/.test(host)) return '地址指向本机或内网';
  if (isIP(host)) return privateAddress(host) ? '地址指向本机或内网' : url;
  let addresses;
  try { addresses = await lookup(host, { all: true }); } catch { return url; }
  return addresses.some(row => privateAddress(row.address)) ? '地址指向本机或内网' : url;
}
