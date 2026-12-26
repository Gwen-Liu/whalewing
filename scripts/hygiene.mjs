#!/usr/bin/env node
/**
 * 鲸翼静态卫生门禁（秒级体检）：
 * - 阻断级（errors，命中即退出码 1）：本机绝对路径防回潮、文档/技能相对死链、测试 .skip/.only/t.skip 作弊黑名单。
 * - 预警级（warnings，列文件行号供清债与瘦身）：裸 assert.rejects/throws（含尾逗号与字符串第 2 参陷阱）、巨无霸 SKILL.md（英文加权 + 显式上限）与专家技能超载、源码无注释空/静默兜底 catch 与 AI 波次注释。
 *
 * 用法：node scripts/hygiene.mjs [--strict-warnings] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { parseExpertTemplate } from '../features/experts/template.js';

export const DEFAULT_LIMITS = Object.freeze({
  skillMaxWeightedChars: 12000,
  skillMaxChars: 12000,
  asciiWeight: 0.3,
  skillCaps: Object.freeze({
    // frontend-slides 保留上游 MIT 原文（约 28.5K 英文字符，加权约 8.7K），单设 30K 硬顶防后续膨胀。
    'frontend-slides': 30000,
  }),
  expertMaxSkills: 10,
});

// Windows 盘符与 Users 目录不区分大小写，占位用户名仅按完整路径段排除（不把 user王 这类含 Unicode 尾缀误当占位）；Unix 分支在 scanPrivatePaths 中按语义仅排除单盘符前缀（如 C:/home/）。
const PRIVATE_PATH_RE = /(?<![A-Za-z0-9_])[A-Za-z]:(?:\\\\|[\\/])(?:[Uu][Ss][Ee][Rr][Ss](?:\\\\|[\\/])(?!(?:name|user|username|you|yourname|example|ABCDEF~1|\.\.\.|…)(?:\\\\|[\\/]|$|[\s"'`<>|）)]))[^\s"'`<>|）)\\/][^\s"'`<>|）)]*|(?:gwenliu|AIGC|Tools|workstation|WhaleWing|workspace|models|个人|媒体库)(?:(?:\\\\|[\\/])[^\s"'`<>|）)]*)?)|(?<![A-Za-z0-9_])(?:\/Users|\/home)\/(?!(?:name|user|username|you|yourname|example|\.\.\.|…)(?:\/|$|[\s"'`<>|）)]))[^\s"'`<>|）)\\/][^\s"'`<>|）)\/]*\/[^\s"'`<>|）)]*/g;
const WAVE_COMMENT_RE = /(?:\b(?:Phase|Wave|Step)\s*\d+\b|阶段[一二三四五\d]|修复刚才|临时兜底)/gi;
const REGEX_PREFIX_KEYWORDS = new Set(['return', 'throw', 'case', 'yield', 'await', 'typeof', 'void', 'delete', 'in', 'instanceof', 'of', 'new', 'else', 'do']);
const TEST_ENTRY_NAMES = new Set(['test', 'it', 'describe']);
const TRIVIAL_RETURN_IDENTS = new Set(['null', 'undefined', 'false', 'true']);

function toPosix(filePath) {
  return filePath.replaceAll('\\', '/');
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function walkFiles(dir, predicate, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.artifacts') continue;
      walkFiles(full, predicate, results);
    } else if (predicate(full, entry.name)) {
      results.push(full);
    }
  }
  return results;
}

/**
 * 轻量 JS 词法切分器：剥离注释、字符串、模板字符串与正则字面量，
 * 让门禁只审真实可执行代码，不把测试反例字符串或注释里的示例当成真代码误报。
 */
export function tokenizeJs(text) {
  const tokens = [];
  let lastCode = null;
  let braceDepth = 0;
  const templateBraces = [];
  let i = 0;

  const push = (type, value, start, end) => {
    const token = { type, value, start, end };
    tokens.push(token);
    if (type !== 'comment') lastCode = token;
    return token;
  };

  const canStartRegex = () => {
    if (!lastCode) return true;
    if (lastCode.type === 'ident') return REGEX_PREFIX_KEYWORDS.has(lastCode.value);
    if (lastCode.type === 'punct') return ![']', ')', '++', '--'].includes(lastCode.value);
    return false;
  };

  const scanTemplateChunk = (start, isHead) => {
    i++; // 跳过开头 ` 或 }
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`') {
        i++;
        push(isHead ? 'string' : 'template-tail', text.slice(start, i), start, i);
        return;
      }
      if (ch === '$' && text[i + 1] === '{') {
        i += 2;
        push(isHead ? 'template-head' : 'template-middle', text.slice(start, i), start, i);
        templateBraces.push(braceDepth);
        braceDepth++;
        return;
      }
      i++;
    }
    push(isHead ? 'string' : 'template-tail', text.slice(start, i), start, i);
  };

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch <= ' ') { i++; continue; }

    // 行注释
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < text.length && text[i] !== '\n') i++;
      push('comment', text.slice(start, i), start, i);
      continue;
    }
    // 块注释
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      if (i < text.length) i += 2;
      push('comment', text.slice(start, i), start, i);
      continue;
    }
    // 普通字符串
    if (ch === '\'' || ch === '"') {
      const start = i;
      const quote = ch;
      i++;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === quote) { i++; break; }
        i++;
      }
      push('string', text.slice(start, i), start, i);
      continue;
    }
    // 模板字符串
    if (ch === '`') {
      scanTemplateChunk(i, true);
      continue;
    }
    // 模板表达式闭合 }
    if (ch === '}' && templateBraces.length > 0 && braceDepth - 1 === templateBraces.at(-1)) {
      braceDepth--;
      templateBraces.pop();
      scanTemplateChunk(i, false);
      continue;
    }
    // 正则字面量
    if (ch === '/' && canStartRegex()) {
      const start = i;
      i++;
      let inClass = false;
      while (i < text.length) {
        const c = text[i];
        if (c === '\\') { i += 2; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) { i++; break; }
        else if (c === '\n') break;
        i++;
      }
      while (i < text.length && /[a-z]/i.test(text[i])) i++;
      push('regex', text.slice(start, i), start, i);
      continue;
    }
    // 标识符 / 关键字
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < text.length && /[A-Za-z0-9_$]/.test(text[i])) i++;
      push('ident', text.slice(start, i), start, i);
      continue;
    }
    // 数字字面量
    if (/[0-9]/.test(ch)) {
      const start = i;
      i++;
      while (i < text.length && /[0-9A-Za-z_.]/.test(text[i])) i++;
      push('number', text.slice(start, i), start, i);
      continue;
    }
    // 标点与运算符
    const start = i;
    if ((ch === next && '+-?&|'.includes(ch)) || (ch === '=' && next === '>') || (ch === '?' && next === '.')) {
      i += 2;
      push('punct', text.slice(start, i), start, i);
      continue;
    }
    if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;
    i++;
    push('punct', ch, start, i);
  }
  return tokens;
}

/** 遍历 mdast 节点，收集所有本地相对链接与图片目标。 */
function collectMarkdownLinks(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if ((node.type === 'link' || node.type === 'image' || node.type === 'definition') && typeof node.url === 'string') {
    out.push({ url: node.url.trim(), line: node.position?.start?.line ?? 1 });
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectMarkdownLinks(child, out);
  }
  return out;
}

/** 使用 CommonMark/GFM 解析器扫描 Markdown 本地相对链接，支持尖括号带空格路径并安全拦截非法 URI 编码。 */
export function scanDeadLinks(files, baseDir) {
  const findings = [];
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const tree = fromMarkdown(raw, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
    for (const { url, line } of collectMarkdownLinks(tree)) {
      if (!url || url.startsWith('#') || /^(?:https?|mailto|file|data|javascript):/i.test(url)) continue;
      const rawPath = url.split('#')[0].split('?')[0];
      if (!rawPath) continue;
      let cleanPath;
      try {
        cleanPath = decodeURIComponent(rawPath);
      } catch {
        findings.push({
          rule: 'dead-link',
          file: toPosix(path.relative(baseDir, file)),
          line,
          detail: `相对链接 URI 编码无效：${url}`,
        });
        continue;
      }
      if (!cleanPath) continue;
      const resolved = path.resolve(path.dirname(file), cleanPath);
      if (!fs.existsSync(resolved)) {
        findings.push({
          rule: 'dead-link',
          file: toPosix(path.relative(baseDir, file)),
          line,
          detail: `相对链接目标不存在：${url}`,
        });
      }
    }
  }
  return findings;
}

/** 找到从 openIdx（指向 '('、'[' 或 '{'）开始的配对闭括号索引。 */
function findMatchingClose(tokens, openIdx) {
  const open = tokens[openIdx].value;
  const close = open === '(' ? ')' : open === '[' ? ']' : '}';
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === open) depth++;
    else if (t.type === 'punct' && t.value === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 按括号配平切分一次函数调用的顶层实参列表（忽略尾逗号后的空槽）。 */
function splitCallArgs(codeTokens, openParenIdx) {
  const closeIdx = findMatchingClose(codeTokens, openParenIdx);
  if (closeIdx < 0) return null;
  const args = [];
  let current = [];
  let depth = 0;
  for (let i = openParenIdx + 1; i < closeIdx; i++) {
    const t = codeTokens[i];
    if (t.type === 'punct' && (t.value === '(' || t.value === '[' || t.value === '{')) depth++;
    else if (t.type === 'punct' && (t.value === ')' || t.value === ']' || t.value === '}')) depth--;
    else if (t.type === 'template-head') depth++;
    else if (t.type === 'template-tail') depth--;
    if (t.type === 'punct' && t.value === ',' && depth === 0) {
      if (current.length > 0) args.push(current);
      current = [];
      continue;
    }
    current.push(t);
  }
  if (current.length > 0) args.push(current);
  return { args, closeIdx };
}

/** 剥掉包住整段表达式的外层成对小括号，如 ('原因') → '原因'。 */
function stripOuterParens(tokens) {
  let out = tokens;
  while (out.length >= 2 && out[0].type === 'punct' && out[0].value === '(' && out.at(-1).type === 'punct' && out.at(-1).value === ')') {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < out.length; i++) {
      if (out[i].type === 'punct' && out[i].value === '(') depth++;
      else if (out[i].type === 'punct' && out[i].value === ')') {
        depth--;
        if (depth === 0 && i < out.length - 1) { wrapsAll = false; break; }
      }
    }
    if (!wrapsAll || depth !== 0) break;
    out = out.slice(1, -1);
  }
  return out;
}

/** 判断是否为静态字符串常量表达式（兼容任意层括号包裹与 + 拼接）。 */
function evalStaticString(tokens) {
  const inner = stripOuterParens(tokens);
  if (inner.length === 0) return null;
  if (inner.length === 1) return inner[0].type === 'string' ? inner[0].value.slice(1, -1) : null;
  const parts = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const tok = inner[i];
    if (tok.type === 'punct' && (tok.value === '(' || tok.value === '[' || tok.value === '{')) depth++;
    else if (tok.type === 'punct' && (tok.value === ')' || tok.value === ']' || tok.value === '}')) depth--;
    else if (depth === 0 && tok.type === 'punct' && tok.value === '+') {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  if (parts.length === 0) return null;
  parts.push(inner.slice(start));
  let combined = '';
  for (const part of parts) {
    const piece = evalStaticString(part);
    if (piece === null) return null;
    combined += piece;
  }
  return combined;
}

/** 判断属性值是否为可静态判定的真值常量（true、非零数、非空字符串或纯字符串拼接；条件表达式如 !hasEnv && '原因' 放行）。 */
function isStaticTruthyLiteral(tokens) {
  const inner = stripOuterParens(tokens);
  if (inner.length === 0) return false;
  if (inner.length === 1) {
    const only = inner[0];
    return (only.type === 'ident' && only.value === 'true')
      || (only.type === 'string' && only.value.length > 2)
      || (only.type === 'number' && Number(only.value) !== 0);
  }
  const str = evalStaticString(inner);
  return str !== null && str.length > 0;
}

/** 判断第 2 个实参是否为必为空值的表达式（null / undefined / 纯 void 表达式；排除 void 0 ?? /regex/ 这类含兜底运算的组合）。 */
function isNullishMatcher(argTokens) {
  const inner = stripOuterParens(argTokens || []);
  if (inner.length === 0) return true;
  if (inner.length === 1 && inner[0].type === 'ident' && (inner[0].value === 'undefined' || inner[0].value === 'null')) return true;
  if (inner.length >= 2 && inner[0].type === 'ident' && inner[0].value === 'void') {
    let depth = 0;
    for (let i = 1; i < inner.length; i++) {
      const tok = inner[i];
      if (tok.type === 'template-head') { depth++; continue; }
      if (tok.type === 'template-tail') { depth--; continue; }
      if (tok.type === 'punct' && (tok.value === '(' || tok.value === '[' || tok.value === '{')) { depth++; continue; }
      if (tok.type === 'punct' && (tok.value === ')' || tok.value === ']' || tok.value === '}')) { depth--; continue; }
      if (depth !== 0 || tok.type !== 'punct') continue;
      // void 的结果为 undefined：&& 会短路，只有 || 和 ?? 才会采用右侧匹配器。
      if (tok.value === '||' || tok.value === '??') return isNullishMatcher(inner.slice(i + 1));
      if (['?', ':', ','].includes(tok.value)) return false;
    }
    return depth === 0;
  }
  return false;
}

/** 判断第 2 个实参是否只是纯字符串 / 模板字符串 / null / undefined（Node assert.throws/rejects 会把字符串当失败提示而非错误匹配器）。 */
function isNonMatcherSecondArg(argTokens) {
  const inner = stripOuterParens(argTokens || []);
  if (inner.length === 0) return true;
  if (isNullishMatcher(inner)) return true;
  if (inner.length === 1) return inner[0].type === 'string';
  if (inner[0].type === 'template-head' && inner.at(-1).type === 'template-tail') {
    let depth = 0;
    let spansAll = true;
    for (let i = 0; i < inner.length; i++) {
      if (inner[i].type === 'template-head') depth++;
      else if (inner[i].type === 'template-tail') {
        depth--;
        if (depth === 0 && i < inner.length - 1) { spansAll = false; break; }
      }
    }
    if (spansAll && depth === 0) return true;
  }
  if (evalStaticString(inner) !== null) return true;
  return false;
}

/** 扫描可执行测试代码中的 .skip / .only / t.skip 与 test/t.test(..., { ..., skip: ... }) 作弊标记。 */
export function scanTestCheats(files, baseDir) {
  const findings = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const code = tokenizeJs(text).filter(t => t.type !== 'comment');
    for (let i = 0; i < code.length; i++) {
      const t = code[i];
      const prev = code[i - 1];
      const prev2 = code[i - 2];
      const prev3 = code[i - 3];
      const next1 = code[i + 1];
      const next2 = code[i + 2];
      const next3 = code[i + 3];
      const isDirectEntry = !(prev?.type === 'punct' && (prev.value === '.' || prev.value === '?.'));
      const isSubtestEntry = prev?.type === 'punct' && prev.value === '.' && prev2?.type === 'ident' && prev2.value === 't'
        && !(prev3?.type === 'punct' && (prev3.value === '.' || prev3.value === '?.'));
      // test.skip(...) / it.only(...) / describe.skip(...) / t.test(...)
      if (t.type === 'ident' && TEST_ENTRY_NAMES.has(t.value) && (isDirectEntry || isSubtestEntry)) {
        if (next1?.type === 'punct' && next1.value === '.' && next2?.type === 'ident' && (next2.value === 'skip' || next2.value === 'only') && next3?.type === 'punct' && next3.value === '(') {
          findings.push({
            rule: 'test-cheat',
            file: toPosix(path.relative(baseDir, file)),
            line: lineNumberAt(text, t.start),
            detail: `测试含跳过或独占标记：${isSubtestEntry ? 't.' : ''}${t.value}.${next2.value}(`,
          });
          continue;
        }
        // test('...', { timeout: 100, skip: true }, fn) 或 t.test('child', { skip: '原因' }, fn)
        if (next1?.type === 'punct' && next1.value === '(') {
          const parsed = splitCallArgs(code, i + 1);
          if (!parsed) continue;
          for (const rawArg of parsed.args) {
            const arg = stripOuterParens(rawArg);
            if (arg.length < 4 || arg[0].type !== 'punct' || arg[0].value !== '{') continue;
            let depth = 0;
            for (let k = 1; k < arg.length - 1; k++) {
              const cur = arg[k];
              if (cur.type === 'punct' && (cur.value === '{' || cur.value === '[' || cur.value === '(')) { depth++; continue; }
              if (cur.type === 'punct' && (cur.value === '}' || cur.value === ']' || cur.value === ')')) { depth--; continue; }
              if (depth !== 0) continue;
              const atPropStart = k === 1 || (arg[k - 1].type === 'punct' && arg[k - 1].value === ',');
              const propName = cur.type === 'ident' ? cur.value : (cur.type === 'string' ? cur.value.slice(1, -1) : null);
              if (atPropStart && (propName === 'skip' || propName === 'only') && arg[k + 1]?.type === 'punct' && arg[k + 1].value === ':') {
                // 收集到本属性末尾（下一个顶层逗号或对象右花括号），兼容 ('原因')、'暂'+'停' 等静态常量。
                let end = k + 2;
                let vDepth = 0;
                while (end < arg.length - 1) {
                  const tok = arg[end];
                  if (tok.type === 'punct' && (tok.value === '{' || tok.value === '[' || tok.value === '(')) vDepth++;
                  else if (tok.type === 'punct' && (tok.value === '}' || tok.value === ']' || tok.value === ')')) vDepth--;
                  else if (vDepth === 0 && tok.type === 'punct' && tok.value === ',') break;
                  end++;
                }
                const valTokens = arg.slice(k + 2, end);
                if (isStaticTruthyLiteral(valTokens)) {
                  findings.push({
                    rule: 'test-cheat',
                    file: toPosix(path.relative(baseDir, file)),
                    line: lineNumberAt(text, cur.start),
                    detail: `测试选项含固定跳过或独占标记：${propName}: ${valTokens.map(tok => tok.value).join('')}`,
                  });
                }
              }
            }
          }
        }
      }
      // t.skip(...) 动态跳过
      if (t.type === 'ident' && t.value === 't' && isDirectEntry
        && next1?.type === 'punct' && next1.value === '.'
        && next2?.type === 'ident' && next2.value === 'skip'
        && next3?.type === 'punct' && next3.value === '(') {
        findings.push({
          rule: 'test-cheat',
          file: toPosix(path.relative(baseDir, file)),
          line: lineNumberAt(text, t.start),
          detail: '测试内调用 t.skip() 跳过断言',
        });
      }
    }
  }
  return findings;
}

/** 扫描裸 assert.rejects / assert.throws（含单参数、尾逗号、void 0/undefined/null 与字符串第 2 参陷阱）。 */
export function scanBareRejects(files, baseDir) {
  const findings = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const code = tokenizeJs(text).filter(t => t.type !== 'comment');
    for (let i = 0; i < code.length; i++) {
      const t = code[i];
      if (t.type !== 'ident' || t.value !== 'assert') continue;
      if (code[i + 1]?.type !== 'punct' || code[i + 1].value !== '.') continue;
      const method = code[i + 2];
      if (method?.type !== 'ident' || (method.value !== 'rejects' && method.value !== 'throws')) continue;
      if (code[i + 3]?.type !== 'punct' || code[i + 3].value !== '(') continue;
      const parsed = splitCallArgs(code, i + 3);
      if (!parsed) continue;
      if (parsed.args.length <= 1) {
        findings.push({
          rule: 'bare-rejects',
          file: toPosix(path.relative(baseDir, file)),
          line: lineNumberAt(text, t.start),
          detail: `裸 assert.${method.value} 未校验具体错误码或错误特征（存在假绿风险）`,
        });
      } else if (isNullishMatcher(parsed.args[1])) {
        findings.push({
          rule: 'bare-rejects',
          file: toPosix(path.relative(baseDir, file)),
          line: lineNumberAt(text, t.start),
          detail: `assert.${method.value} 第 2 参数为空值/未定义，未校验错误特征（存在假绿风险）`,
        });
      } else if (parsed.args.length === 2 && isNonMatcherSecondArg(parsed.args[1])) {
        findings.push({
          rule: 'bare-rejects',
          file: toPosix(path.relative(baseDir, file)),
          line: lineNumberAt(text, t.start),
          detail: `assert.${method.value} 第 2 参数为纯字符串/空值，Node 仅作失败说明而不校验错误特征（存在假绿风险）`,
        });
      }
    }
  }
  return findings;
}

/** 判断无注释 catch 体是否只是静默吞错（空块或直接 return 常量/空容器）。 */
function describeSilentCatch(bodyCode) {
  if (bodyCode.length === 0) return '源码存在无说明注释的空 catch {}（疑似吞错）';
  const trimmed = bodyCode.at(-1)?.type === 'punct' && bodyCode.at(-1).value === ';' ? bodyCode.slice(0, -1) : bodyCode;
  if (trimmed.length === 0) return '源码存在无说明注释的空 catch {}（疑似吞错）';
  if (trimmed[0].type !== 'ident' || trimmed[0].value !== 'return') return null;
  if (trimmed.length === 1) return '源码存在无说明注释的静默 catch { return; }（疑似吞错）';
  const rest = trimmed.slice(1);
  if (rest.length === 1) {
    const v = rest[0];
    if ((v.type === 'ident' && TRIVIAL_RETURN_IDENTS.has(v.value)) || (v.type === 'string' && v.value.length === 2) || (v.type === 'number' && v.value === '0')) {
      return `源码存在无说明注释的静默兜底 catch { return ${v.value}; }（疑似吞错）`;
    }
  }
  if (rest.length === 2 && rest[0].type === 'punct' && rest[1].type === 'punct') {
    const pair = rest[0].value + rest[1].value;
    if (pair === '[]' || pair === '{}') {
      return `源码存在无说明注释的静默兜底 catch { return ${pair}; }（疑似吞错）`;
    }
  }
  return null;
}

/** 扫描源码无注释空 catch 与无注释静默兜底 catch。 */
export function scanBareCatch(files, baseDir) {
  const findings = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const tokens = tokenizeJs(text);
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.type !== 'ident' || t.value !== 'catch') continue;
      let j = i + 1;
      while (j < tokens.length && tokens[j].type === 'comment') j++;
      if (tokens[j]?.type === 'punct' && tokens[j].value === '(') {
        let depth = 0;
        while (j < tokens.length) {
          if (tokens[j].type === 'punct' && tokens[j].value === '(') depth++;
          else if (tokens[j].type === 'punct' && tokens[j].value === ')') { depth--; if (depth === 0) { j++; break; } }
          j++;
        }
        while (j < tokens.length && tokens[j].type === 'comment') j++;
      }
      if (tokens[j]?.type !== 'punct' || tokens[j].value !== '{') continue;
      let depth = 0;
      let closeIdx = -1;
      for (let k = j; k < tokens.length; k++) {
        if (tokens[k].type === 'punct' && tokens[k].value === '{') depth++;
        else if (tokens[k].type === 'punct' && tokens[k].value === '}') { depth--; if (depth === 0) { closeIdx = k; break; } }
      }
      if (closeIdx < 0) continue;
      const inner = tokens.slice(j + 1, closeIdx);
      if (inner.some(item => item.type === 'comment')) continue;
      const detail = describeSilentCatch(inner);
      if (detail) {
        findings.push({
          rule: 'bare-catch',
          file: toPosix(path.relative(baseDir, file)),
          line: lineNumberAt(text, t.start),
          detail,
        });
      }
    }
  }
  return findings;
}

/** 仅在源码注释中扫描 AI 波次过程注释残留。 */
export function scanWaveComments(files, baseDir) {
  const findings = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const token of tokenizeJs(text)) {
      if (token.type !== 'comment') continue;
      WAVE_COMMENT_RE.lastIndex = 0;
      const match = WAVE_COMMENT_RE.exec(token.value);
      if (match) {
        findings.push({
          rule: 'wave-comment',
          file: toPosix(path.relative(baseDir, file)),
          line: lineNumberAt(text, token.start + match.index),
          detail: `疑似 AI 修改过程注释残留：${token.value.trim().slice(0, 60)}`,
        });
      }
    }
  }
  return findings;
}

function scanPrivatePaths(files, baseDir) {
  const findings = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    PRIVATE_PATH_RE.lastIndex = 0;
    for (const match of text.matchAll(PRIVATE_PATH_RE)) {
      const hit = match[0];
      // 仅排除像 C:/home/.agents/skills 这种紧跟在单个 Windows 盘符后的 /home/，不排除 link:/home/... 或 file:/Users/...。
      if (hit.startsWith('/') && match.index >= 2 && text[match.index - 1] === ':' && /[A-Za-z]/.test(text[match.index - 2]) && (match.index === 2 || !/[A-Za-z0-9_]/.test(text[match.index - 3]))) {
        continue;
      }
      findings.push({
        rule: 'private-path',
        file: toPosix(path.relative(baseDir, file)),
        line: lineNumberAt(text, match.index),
        detail: `疑似本机绝对路径泄露：${hit}`,
      });
    }
  }
  return findings;
}

/** 计算技能文本的加权体积：非 ASCII（中文等）按 1 计，ASCII（英文/符号）按 asciiWeight（默认 0.3）计，贴近实际 Token 占用。 */
export function weightedSkillSize(text, asciiWeight = DEFAULT_LIMITS.asciiWeight) {
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else nonAscii++;
  }
  return nonAscii + Math.ceil(Number((ascii * asciiWeight).toFixed(6)));
}

/** 扫描随包技能体积（英文加权预算 + 单项硬顶）与专家绑定上限（复用正式模板解析器）。 */
export function scanSkillBudgets(pluginRoot, baseDir, limits = DEFAULT_LIMITS) {
  const findings = [];
  const maxWeighted = limits.skillMaxWeightedChars ?? limits.skillMaxChars ?? DEFAULT_LIMITS.skillMaxWeightedChars;
  const asciiWeight = limits.asciiWeight ?? DEFAULT_LIMITS.asciiWeight;
  const skillCaps = limits.skillCaps ?? DEFAULT_LIMITS.skillCaps;

  const skillsDir = path.join(pluginRoot, 'content/skills');
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = path.join(skillsDir, entry.name, 'SKILL.md');
      if (!fs.existsSync(file)) continue;
      const body = fs.readFileSync(file, 'utf8');
      const rawChars = body.length;
      const weighted = weightedSkillSize(body, asciiWeight);
      const explicitCap = skillCaps?.[entry.name];
      if (weighted > maxWeighted) {
        findings.push({
          rule: 'skill-budget',
          file: toPosix(path.relative(baseDir, file)),
          line: 1,
          detail: `技能 ${entry.name} 加权体积 ${weighted}（原文 ${rawChars} 字），超过建议上限 ${maxWeighted}`,
        });
      } else if (typeof explicitCap === 'number' && rawChars > explicitCap) {
        findings.push({
          rule: 'skill-budget',
          file: toPosix(path.relative(baseDir, file)),
          line: 1,
          detail: `技能 ${entry.name} 原文体积 ${rawChars} 字，超过单设硬顶 ${explicitCap} 字`,
        });
      }
    }
  }
  for (const folder of ['content/experts', 'content/expert-templates']) {
    const dir = path.join(pluginRoot, folder);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter(item => item.endsWith('.md') && item !== 'common.md')) {
      const file = path.join(dir, name);
      const text = fs.readFileSync(file, 'utf8');
      let count = 0;
      let title = name;
      try {
        const parsed = parseExpertTemplate(text);
        count = parsed.skills.length;
        title = parsed.name;
      } catch {
        // 模板不完整时仍按任意空白缩进统计 skills 项，避免因缺少其他字段漏检超载。
        const block = text.match(/^skills:\r?\n((?:[ \t]+-[ \t]+.+\r?\n?)+)/m);
        count = block ? block[1].trim().split(/\r?\n/).length : 0;
        title = text.match(/^name:\s*(.+)$/m)?.[1]?.trim() || name;
      }
      if (count > limits.expertMaxSkills) {
        findings.push({
          rule: 'expert-skill-overload',
          file: toPosix(path.relative(baseDir, file)),
          line: 1,
          detail: `专家「${title}」绑定了 ${count} 项技能，超过建议上限 ${limits.expertMaxSkills} 项`,
        });
      }
    }
  }
  return findings;
}

/** 执行完整鲸翼静态卫生体检，返回 { errors, warnings, stats }。 */
export function runHygiene({ pluginRoot, repoRoot = null, limits = DEFAULT_LIMITS } = {}) {
  const baseDir = repoRoot || pluginRoot;
  const isText = (_full, name) => /\.(?:js|mjs|md|json|yml|yaml)$/i.test(name);
  const isOwnedJs = (_f, n) => /\.m?js$/i.test(n) && !/\.min\.m?js$/i.test(n);
  const pluginSrcFiles = [
    ...(fs.existsSync(path.join(pluginRoot, 'index.js')) ? [path.join(pluginRoot, 'index.js')] : []),
    ...walkFiles(path.join(pluginRoot, 'src'), isOwnedJs),
    ...walkFiles(path.join(pluginRoot, 'features'), isOwnedJs),
  ];
  const pluginTestFiles = [
    ...walkFiles(path.join(pluginRoot, 'tests'), (_f, n) => /\.test\.mjs$/i.test(n)),
    ...(fs.existsSync(path.join(pluginRoot, 'content/content.test.mjs')) ? [path.join(pluginRoot, 'content/content.test.mjs')] : []),
    ...walkFiles(path.join(pluginRoot, 'e2e'), (_f, n) => /\.test\.mjs$/i.test(n)),
    ...walkFiles(path.join(pluginRoot, 'examples'), (_f, n) => /\.test\.mjs$/i.test(n)),
  ];
  const pluginDocFiles = ['README.md', 'COMPATIBILITY.md', 'EXTENDING.md', 'MAINTAINING.md']
    .map(name => path.join(pluginRoot, name))
    .filter(file => fs.existsSync(file));

  const privateScanFiles = [
    ...pluginSrcFiles,
    ...walkFiles(path.join(pluginRoot, 'scripts'), isText),
    ...walkFiles(path.join(pluginRoot, 'content'), isText),
    ...walkFiles(path.join(pluginRoot, 'locale'), isText),
    ...walkFiles(path.join(pluginRoot, 'examples'), isText),
    ...walkFiles(path.join(pluginRoot, 'tests'), isText),
    ...walkFiles(path.join(pluginRoot, 'e2e'), isText),
    ...pluginDocFiles,
  ];
  const linkScanFiles = [
    ...pluginDocFiles,
    ...walkFiles(path.join(pluginRoot, 'content/skills'), (_f, n) => /\.md$/i.test(n)),
    ...walkFiles(path.join(pluginRoot, 'content/experts'), (_f, n) => /\.md$/i.test(n)),
    ...walkFiles(path.join(pluginRoot, 'content/expert-templates'), (_f, n) => /\.md$/i.test(n)),
    ...walkFiles(path.join(pluginRoot, 'src'), (_f, n) => /\.md$/i.test(n)),
    ...walkFiles(path.join(pluginRoot, 'features'), (_f, n) => /\.md$/i.test(n)),
    ...walkFiles(path.join(pluginRoot, 'examples'), (_f, n) => /\.md$/i.test(n)),
  ];

  if (repoRoot) {
    for (const rootDoc of ['AGENTS.md', 'CURRENT_STATE.md']) {
      const full = path.join(repoRoot, rootDoc);
      if (fs.existsSync(full)) {
        if (rootDoc === 'AGENTS.md') privateScanFiles.push(full);
        linkScanFiles.push(full);
      }
    }
    const agentSkills = walkFiles(path.join(repoRoot, '.agents/skills'), (_f, n) => /\.md$/i.test(n));
    privateScanFiles.push(...agentSkills);
    linkScanFiles.push(...agentSkills);

    const docsDir = path.join(repoRoot, 'docs');
    if (fs.existsSync(docsDir)) {
      for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.md')) linkScanFiles.push(path.join(docsDir, entry.name));
      }
    }
  }

  const errors = [
    ...scanPrivatePaths(privateScanFiles, baseDir),
    ...scanDeadLinks(linkScanFiles, baseDir),
    ...scanTestCheats(pluginTestFiles, baseDir),
  ];

  const warnings = [
    ...scanBareRejects(pluginTestFiles, baseDir),
    ...scanSkillBudgets(pluginRoot, baseDir, limits),
    ...scanBareCatch(pluginSrcFiles, baseDir),
    ...scanWaveComments(pluginSrcFiles, baseDir),
  ];

  return {
    errors,
    warnings,
    stats: {
      srcFiles: pluginSrcFiles.length,
      testFiles: pluginTestFiles.length,
      linkDocs: linkScanFiles.length,
    },
  };
}

function summarizeByRule(items) {
  const counts = {};
  for (const item of items) counts[item.rule] = (counts[item.rule] || 0) + 1;
  return counts;
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const maybeRepo = path.resolve(pluginRoot, '../..');
  const repoRoot = fs.existsSync(path.join(maybeRepo, 'AGENTS.md')) && fs.existsSync(path.join(maybeRepo, '.agents')) ? maybeRepo : null;
  const strictWarnings = process.argv.includes('--strict-warnings');
  const asJson = process.argv.includes('--json');

  const result = runHygiene({ pluginRoot, repoRoot });
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[鲸翼卫生门禁] 扫描源码 ${result.stats.srcFiles} 个、测试 ${result.stats.testFiles} 个、文档/技能 ${result.stats.linkDocs} 个`);
    console.log(`- 阻断项（Error）：${result.errors.length} 条`, result.errors.length ? summarizeByRule(result.errors) : '');
    for (const item of result.errors) console.log(`  [ERROR][${item.rule}] ${item.file}:${item.line} — ${item.detail}`);
    console.log(`- 预警项（Warning）：${result.warnings.length} 条`, result.warnings.length ? summarizeByRule(result.warnings) : '');
    for (const item of result.warnings) console.log(`  [WARN][${item.rule}] ${item.file}:${item.line} — ${item.detail}`);
  }
  if (result.errors.length > 0 || (strictWarnings && result.warnings.length > 0)) process.exit(1);
}
