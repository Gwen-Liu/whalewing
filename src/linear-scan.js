/**
 * 几种“找一对括号”的文本处理，一趟扫完、不回溯（2026-12-11 安全审查）。
 *
 * 原来用正则写：/\[\[([^\]\n]+)\]\]/、/\[[^\]]*\]\([^)]*\)/、/<[^>]*>/ 这类写法遇到只有开头没有结尾的内容
 * （几万个 "[[" 、"<" 或 "![" 连在一起），每个开头都要一直扫到末尾才知道配不上，耗时按长度的平方涨，
 * 一篇特制的笔记、一本书或一条订阅就能把 DSH 主进程卡住几十秒。这里每个函数都记住“下一个结尾在哪”，
 * 结尾没有了就不再找，耗时和文本长度成正比。结果和原来的正则一致（测试里拿原正则对过）。
 */

/**
 * 文本里的双链 [[目标]]、![[目标]]，和 /!?\[\[([^\]\n]+)\]\]/g 的匹配结果一样：
 * index 是开头的位置（含前面的 !），whole 是整段，inner 是括号里的内容（不含 ] 和换行，至少一个字）。
 */
export function wikiLinks(text) {
  const found = [];
  const stopper = /[\]\n]/g;
  let at = 0, stop = -1, floor = 0;
  for (;;) {
    const open = text.indexOf('[[', at);
    if (open < 0) break;
    const start = open + 2;
    if (stop < start) {
      stopper.lastIndex = start;
      const hit = stopper.exec(text);
      // 后面再没有 ] 和换行：这一个和之后的 [[ 都配不上。
      if (!hit) break;
      stop = hit.index;
    }
    if (stop > start && text[stop] === ']' && text[stop + 1] === ']') {
      const index = open > floor && text[open - 1] === '!' ? open - 1 : open;
      found.push({ index, whole: text.slice(index, stop + 2), inner: text.slice(start, stop) });
      at = floor = stop + 2;
    } else at = open + 1;
  }
  return found;
}

/** index 前面紧挨着几个反斜杠（判断这一处是不是被转义了）。 */
export function backslashesBefore(text, index) {
  let count = 0;
  while (index - count > 0 && text[index - count - 1] === '\\') count += 1;
  return count;
}

/** 一种括号写法 ![文字](地址) 或 [文字](地址) 扫一遍：图片整个去掉，链接留下文字。 */
function scanBracketLinks(text, image) {
  const opener = image ? '![' : '[';
  let out = '', from = 0, at = 0, close = -1, paren = -1;
  for (;;) {
    const open = text.indexOf(opener, at);
    if (open < 0) break;
    const start = open + opener.length;
    if (close < start) { close = text.indexOf(']', start); if (close < 0) break; }
    if (text[close + 1] !== '(') { at = open + 1; continue; }
    if (paren < close + 2) { paren = text.indexOf(')', close + 2); if (paren < 0) break; }
    out += text.slice(from, open) + (image ? '' : text.slice(start, close));
    from = at = paren + 1;
  }
  return out + text.slice(from);
}

/**
 * 去掉 Markdown 图片、把链接换成它的文字。
 * 等于 .replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')。
 */
export const stripMarkdownImages = text => scanBracketLinks(text, true);
export const stripMarkdownLinks = text => scanBracketLinks(scanBracketLinks(text, true), false);

/** 从 opener 到它后面第一个 closer 的每一段换成一个空格。 */
function blankSpans(source, opener, closer) {
  let out = '', from = 0, at = 0, close = -1;
  for (;;) {
    const open = source.indexOf(opener, at);
    if (open < 0) break;
    const start = open + opener.length;
    if (close < start) { close = source.indexOf(closer, start); if (close < 0) break; }
    out += `${source.slice(from, open)} `;
    from = at = close + closer.length;
  }
  return out + source.slice(from);
}

/** 把 HTML 标签各换成一个空格。等于 .replace(/<[^>]*>/g, ' ')。 */
export const stripAngles = text => blankSpans(text, '<', '>');

/**
 * 把 HTML 注释和标签各换成一个空格。
 * 等于 .replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, ' ')。
 */
export const stripTags = text => blankSpans(blankSpans(text, '<!--', '-->'), '<', '>');

/**
 * 把 <a …>…</a> 整段各换成一个空格，count 是换掉了几段。
 * 等于 .replace(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi, ' ')。
 */
export function stripAnchors(html) {
  const opener = /<a\b/gi, closer = /<\/a\s*>/gi;
  let out = '', from = 0, gt = -1, closeAt = -1, closeEnd = -1, count = 0;
  for (;;) {
    const open = opener.exec(html);
    if (!open) break;
    const start = open.index + 2;
    if (gt < start) { gt = html.indexOf('>', start); if (gt < 0) break; }
    if (closeAt < gt + 1) {
      closer.lastIndex = gt + 1;
      const hit = closer.exec(html);
      if (!hit) break;
      closeAt = hit.index; closeEnd = hit.index + hit[0].length;
    }
    out += `${html.slice(from, open.index)} `;
    count += 1;
    from = opener.lastIndex = closeEnd;
  }
  return { count, text: out + html.slice(from) };
}

/** 标题末尾的收尾井号（“## 标题 ##”里后面那两个）连同前面的空白去掉。等于 .replace(/\s+#+\s*$/, '')。 */
export function withoutClosingHashes(value) {
  const trimmed = value.trimEnd();
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === '#') end -= 1;
  if (end === trimmed.length || end === 0 || trimmed[end - 1].trim() !== '') return value;
  return trimmed.slice(0, end).trimEnd();
}

/**
 * 开头这段文字像不像 SVG：可以先有 <?xml …>、几段注释、<!DOCTYPE svg …>，然后是 <svg。
 * 原来的正则里“若干段注释”那一截，遇到一串没有 <svg 结尾的注释会成倍地试（一百来段就跑不完）。
 */
export function looksLikeSvg(head) {
  let rest = head.trimStart();
  const skip = end => { rest = rest.slice(end).trimStart(); };
  if (/^<\?xml/i.test(rest)) { const end = rest.indexOf('>'); if (end < 0) return false; skip(end + 1); }
  while (rest.startsWith('<!--')) { const end = rest.indexOf('-->', 4); if (end < 0) return false; skip(end + 3); }
  if (/^<!DOCTYPE svg/i.test(rest)) { const end = rest.indexOf('>'); if (end < 0) return false; skip(end + 1); }
  return /^<svg[\s>]/i.test(rest);
}
