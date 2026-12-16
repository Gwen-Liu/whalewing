import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { wikiLinks, backslashesBefore, stripMarkdownLinks, stripMarkdownImages, stripTags, stripAngles, stripAnchors, withoutClosingHashes, looksLikeSvg } from '../src/linear-scan.js';
import { parseLinks } from '../src/links.js';
import { Vault, frontmatter } from '../src/vault.js';
import { newsExcerpt } from '../features/cards/news-evidence.js';
import { bookExcerpt } from '../features/cards/library/view.js';
import { plainTitle, splitMarkdown } from '../features/cards/library/text.js';
import { imageType } from '../features/cards/library/formats.js';

// 2026-12-11 安全审查：几处“找一对括号”的正则遇到只有开头没有结尾的内容会按长度的平方变慢，卡住 DSH 主进程。
// 换成一趟扫完的函数后，结果要和原来的正则一模一样（下面拿原正则逐条对），特制的长内容要能正常跑完。
// 这里不量时间：原来的写法在这些输入上要跑几分钟到几小时，没改好会被测试的 5 分钟上限结束。

// 固定种子的随机数：失败了能照原样重跑。
function random(seed) { let state = seed; return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; }; }
function samples(alphabet, count, maxLength, seed) {
  const next = random(seed), out = [];
  for (let i = 0; i < count; i += 1) {
    let text = '';
    for (let n = Math.floor(next() * maxLength); n > 0; n -= 1) text += alphabet[Math.floor(next() * alphabet.length)];
    out.push(text);
  }
  return out;
}

test('双链：和原来的正则结果一样（位置、整段、括号里的内容），反斜杠个数也一样', () => {
  const original = text => [...text.matchAll(/!?\[\[([^\]\n]+)\]\]/g)].map(match => ({ index: match.index, whole: match[0], inner: match[1] }));
  const fixed = ['[[目标]]', '![[图.png]]', '!![[a]]', '[[a]][[b]]', '[[a]]![[b]]', '[[[a]]', '[[]]', '[[a]b]]', '[[a\n]]', '[[a|别名]] 和 [[b#节]]', '[[', ']]', '', '[[a]', 'x![[a]]![[b]]!'];
  for (const text of [...fixed, ...samples(['[', ']', '!', 'a', '|', '\n', '\\', ' '], 4000, 24, 7)]) assert.deepEqual(wikiLinks(text), original(text), JSON.stringify(text));
  for (const text of samples(['\\', 'a', '['], 500, 12, 11)) for (let index = 0; index <= text.length; index += 1) assert.equal(backslashesBefore(text, index), text.slice(0, index).match(/\\+$/)?.[0].length || 0, JSON.stringify([text, index]));
});

test('Markdown 图片和链接、HTML 标签和注释、链接整段、标题收尾井号：和原来的正则结果一样', () => {
  const markdown = [...samples(['[', ']', '(', ')', '!', 'a', ' ', '\n'], 4000, 24, 3), '![图](a.png)文字[链接](http://x)', '[![图](a)](b)', '[a](b', '![a]', '[[a](b)', '[a]()(b)'];
  for (const text of markdown) {
    assert.equal(stripMarkdownImages(text), text.replace(/!\[[^\]]*\]\([^)]*\)/g, ''), JSON.stringify(text));
    assert.equal(stripMarkdownLinks(text), text.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'), JSON.stringify(text));
  }
  const html = [...samples(['<', '>', '!', '-', 'a', ' ', '/', 'A', '\n'], 6000, 28, 5), '<p>正文<!-- 注释 > 还是注释 -->后面</p>', '<!-->', '<!---->', '<a href="x">链</a>外<A HREF=y>二</A >', '<a>没关', '<abbr>不是链接</abbr><a>是</a>', '<a\nhref="x">跨行\n</a\n>'];
  for (const text of html) {
    assert.equal(stripAngles(text), text.replace(/<[^>]*>/g, ' '), JSON.stringify(text));
    assert.equal(stripTags(text), text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, ' '), JSON.stringify(text));
    const pattern = /<a\b[^>]*>[\s\S]*?<\/a\s*>/gi;
    assert.deepEqual(stripAnchors(text), { count: (text.match(pattern) ?? []).length, text: text.replace(pattern, ' ') }, JSON.stringify(text));
  }
  for (const text of [...samples(['#', ' ', 'a', '\t', '\n'], 3000, 14, 9), '标题 ##', '标题##', '## ', ' #', '#', '', 'C# ', 'a # # #']) assert.equal(withoutClosingHashes(text), text.replace(/\s+#+\s*$/, ''), JSON.stringify(text));
});

test('SVG 开头：前面可以有 xml 声明、注释、DOCTYPE；不是 svg 的不认', () => {
  for (const head of ['<svg>', '  <svg xmlns="x">', '<?xml version="1.0"?>\n<svg>', '<?xml version="1.0"?><!-- a --> <!-- b -->\n<!DOCTYPE svg PUBLIC "x">\n<SVG >', '<!-- 说明 --><svg\n']) assert.equal(looksLikeSvg(head), true, head);
  for (const head of ['', '<html>', '<svgx>', '<?xml version="1.0"?><html>', '<!-- 没关 <svg>', '<?xml <svg>', '<!DOCTYPE html><svg>', 'x<svg>', '<!DOCTYPE svg <svg']) assert.equal(looksLikeSvg(head), false, head);
  const bytes = text => new TextEncoder().encode(text.padEnd(16, ' '));
  assert.deepEqual(imageType(bytes('<?xml version="1.0"?><svg xmlns="x">')), ['image/svg+xml', 'svg']);
  // 一百多段注释后面没有 <svg：原来的正则要成倍地试，跑不完。
  assert.equal(imageType(bytes('<!---->'.repeat(146))), null);
});

test('只有开头没有结尾的长内容能正常跑完：双链、图片链接、标签、注释、链接、井号', () => {
  const n = 200000;
  assert.deepEqual(wikiLinks('[['.repeat(n)), []);
  assert.deepEqual(wikiLinks(`${'[['.repeat(n)}a]]`).length, 1);
  assert.equal(backslashesBefore(`${'\\'.repeat(n)}x`, n), n);
  assert.equal(stripMarkdownLinks('!['.repeat(n)).length, 2 * n);
  assert.equal(stripMarkdownLinks(`${'[a]('.repeat(n)}`).length, 4 * n);
  assert.equal(stripMarkdownLinks(`${'['.repeat(n)}]`).length, n + 1);
  assert.equal(stripTags('<'.repeat(n)).length, n);
  assert.equal(stripTags('<!--'.repeat(n)).length, 4 * n);
  assert.equal(stripAnchors('<a>'.repeat(n)).count, 0);
  assert.equal(stripAnchors(`${'<a '.repeat(n)}></a>`).count, 1);
  assert.equal(withoutClosingHashes(`${' '.repeat(n)}x`).length, n + 1);
  // 走到用这些函数的地方：笔记正文和标题、订阅正文、书的摘要和章节标题。
  assert.deepEqual(parseLinks(`${'[['.repeat(n)}\n\n# 标题${' '.repeat(5000)}x\n\n${'\\'.repeat(n)}[[a]]`).links.map(link => link.target), ['a'], '偶数个反斜杠不算转义');
  assert.equal(newsExcerpt('标题', [`${'<'.repeat(n)}正文${'<a '.repeat(n)}`]).length, 500);
  assert.equal(bookExcerpt(`正文 ${'!['.repeat(n)} ${'[a]('.repeat(n)}`).length, 161);
  assert.equal(plainTitle('['.repeat(n)).length, n);
  assert.equal(splitMarkdown(`# 书名\n\n## ${'[a]('.repeat(20000)}\n\n正文\n\n## 第二章\n\n正文`, '书').chapters.length, 2);
});

test('笔记属性不收 YAML 锚点和别名：引用自己的、一层套一层的都报属性错误，照常写的不受影响', async t => {
  const fm = body => `---\n${body}\n---\n# 标题\n`;
  assert.throws(() => frontmatter(fm('a: &x\n  self: *x')), { code: 'METADATA', message: /锚点和别名/ });
  assert.throws(() => frontmatter(fm('a: &a [x]\nb: *a')), { code: 'METADATA' });
  // 成倍展开的那种：读进来只有三十来个节点，转成 JSON 要上亿个。
  const bomb = ['l0: &l0 [x, x]', ...Array.from({ length: 30 }, (_, i) => `l${i + 1}: &l${i + 1} [*l${i}, *l${i}]`)].join('\n');
  assert.throws(() => frontmatter(fm(bomb)), { code: 'METADATA' });
  assert.deepEqual(frontmatter(fm('tags: [甲, 甲]\n来源: { 书: 同名, 作者: 同名 }\n空: null\n数: [1, 1, 1]\n链: "[[a]] *强调* &不是锚点"')).data.tags, ['甲', '甲'], '重复的字符串、数字不是别名');
  // 写不进知识库；库里已经有这种文件（别的软件写的）时，搜索把它标成待修复，别的笔记照常。
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-alias-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const vault = new Vault(path.join(directory, 'vault'));
  await vault.initialize();
  const good = '---\ntype: atomic\nstatus: seedling\ncreated: 2026-12-11\nupdated: 2026-12-11\naliases: []\npath: 00-系统/假路径.md\nhash: 假\n---\n# 好\n\n正文关键词\n';
  const bad = '---\ntype: atomic\nstatus: seedling\ncreated: 2026-12-11\nupdated: 2026-12-11\naliases: &x [*x]\n---\n# 坏\n\n正文关键词\n';
  await assert.rejects(vault.write('40-知识/坏.md', bad, ''), { code: 'METADATA' });
  await vault.write('40-知识/好.md', good, '');
  await fs.writeFile(await vault.resolve('40-知识/坏.md'), bad);
  vault.clearIndex();
  const found = (await vault.search('正文关键词')).notes;
  JSON.stringify(found);
  assert.deepEqual(found.map(row => [row.path, row.type]).sort(), [['40-知识/坏.md', 'invalid'], ['40-知识/好.md', 'atomic']]);
  // 搜索结果的路径是真实路径：笔记属性里写一个 path 盖不掉。
  assert.notEqual(found.find(row => row.path === '40-知识/好.md').hash, '假');
  JSON.stringify(await vault.document('40-知识/好.md'));
});
