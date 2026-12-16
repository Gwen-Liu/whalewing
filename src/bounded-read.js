/**
 * 把一次下载的内容读进内存，最多 limit 字节；超了返回 null，并且不再往下读（2026-12-11 安全审查）。
 *
 * 原来是 response.arrayBuffer() 整个读完再量大小：对方不报长度（分块传输）时，多大都会先读进内存。
 * 这里先看对方报的长度，再边读边数。测试里手写的假响应没有可以边读的正文时，退回整个读再量。
 */
export async function readBounded(response, limit) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) { try { await response.body?.cancel?.(); } catch { /* 连接已经断了 */ } return null; }
  const body = response.body;
  if (!body || typeof body[Symbol.asyncIterator] !== 'function') {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.length > limit ? null : bytes;
  }
  const chunks = [];
  let total = 0;
  // 中途跳出循环会把这次下载取消掉。
  for await (const chunk of body) {
    total += chunk.length;
    if (total > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
