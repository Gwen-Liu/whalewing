import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

/** 把任意合法 IPv6 文本（含全展开、压缩、混合 IPv4 尾段）解析成 8 组 16-bit 数值。 */
function parseIpv6(address) {
  const clean = address.toLowerCase().split('%')[0];
  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const parsePart = part => {
    if (!part) return [];
    const tokens = part.split(':'), out = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1 || isIP(token) !== 4) return null;
        const [a, b, c, d] = token.split('.').map(Number);
        out.push((a << 8) | b, (c << 8) | d);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };
  const left = parsePart(halves[0]), right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

const ipv4From = (hi, lo) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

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
  const g = parseIpv6(address);
  if (!g) return true;
  const zero5 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // 未指定 ::、回环 ::1、已弃用的 IPv4-compatible ::/96
  if (zero5 && g[5] === 0) return true;
  // IPv4-mapped ::ffff:0:0/96（含全展开 0:0:0:0:0:ffff:7f00:1 与混合 IPv4 写法）
  if (zero5 && g[5] === 0xffff) return true;
  // IPv4-translated ::ffff:0:0:0/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return true;
  // NAT64 64:ff9b::/96 与 64:ff9b:1::/48：内嵌 IPv4 若为内网或专用段一律拒收
  if (g[0] === 0x0064 && g[1] === 0xff9b && ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && privateAddress(ipv4From(g[6], g[7]))) || g[2] === 1)) return true;
  // 6to4 2002::/16 内嵌私有 IPv4
  if (g[0] === 0x2002 && privateAddress(ipv4From(g[1], g[2]))) return true;
  // 丢弃段 100::/64、Teredo 2001::/32、文档 2001:db8::/32、唯一本地 fc00::/7、链路/站点本地 fe80::/9、组播 ff00::/8
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8 || (g[1] === 2 && g[2] === 0))) return true;
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xff80) === 0xfe80 || (g[0] & 0xff00) === 0xff00;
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
