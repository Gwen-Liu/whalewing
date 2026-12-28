import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { appendEntry, sectionLines, touch } from '../../experts/memory.js';
import { beijingDate } from '../../../src/beijing-date.js';
import { frontmatter } from '../../../src/vault.js';
import { newsMeLimit, readingLimits } from '../contract.js';

/**
 * 每日阅读自己的本机数据（2026-11-14 改版）：阅读设置的开关、书里的划线、存过哪些资讯和技巧。
 *   whalewing-library/reading.json   和书架同一个目录，持文件锁读改写、原子替换
 * 划的原文只留在这里，不进知识库（知识库规则：书摘留在库外）；员工写的那句话才记进这本书的来源笔记。
 * “存一条”照知识库的“网页剪藏”模板在收件箱建一篇，只记链接和说明，不抄原文。
 * 知识库的读写由调用方给：read(path) 读已有笔记（没有返回 null），write(path, content, expectedHash) 新建或带指纹改写，
 * peek(path) 不初始化知识库、只看有没有这篇（给每日资讯读《关于我》和日记用）。
 */
export const readingDefaults = Object.freeze({ personal: true, diary: false, usage: true, weekly: true, review: 2 });
/** 划线后第几天到期回顾一次。 */
export const reviewOffsets = Object.freeze([1, 7, 30]);
export const aboutMePath = '30-领域/个人管理/关于我.md';
export const readingError = (code, message) => Object.assign(new Error(message), { code });

const dayMs = 86400000;
/** 北京时间的日期；知识库规则写明日期按北京时间，和电脑设的时区无关。 */
export const beijingDay = beijingDate;
export const addDays = (date, count) => new Date(Date.parse(`${date}T00:00:00Z`) + count * dayMs).toISOString().slice(0, 10);
const empty = () => ({ version: 1, settings: { ...readingDefaults }, highlights: [], captures: [] });
const normalize = content => content.replace(/^﻿/, '').replace(/\r\n/g, '\n');
const bodyOf = content => normalize(content).replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '');
const clip = (text, max) => [...text].length > max ? [...text].slice(0, max).join('') : text;
/** 文件名里不能有的字符换成空格；结尾不留点和空格。 */
const cleanName = (text, max) => String(text).replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[. ]+$/, '');

/** 这条划线下一次该回顾的日期；三次都看过了返回 null。到期没看的一直算到期，直到点了“看过了”。 */
export function dueDate(highlight) {
  const start = beijingDay(Date.parse(highlight.at));
  for (const offset of reviewOffsets) {
    const due = addDays(start, offset);
    if (!highlight.seen.some(day => day >= due)) return due;
  }
  return null;
}

/** 今天要回顾的：到期的排前面（最早到期的在前），今天已经看过的不算。 */
export function dueToday(highlights, today, count) {
  return highlights.map(highlight => ({ highlight, due: dueDate(highlight) }))
    .filter(entry => entry.due && entry.due <= today && !entry.highlight.seen.includes(today))
    .sort((a, b) => a.due.localeCompare(b.due) || a.highlight.at.localeCompare(b.highlight.at))
    .slice(0, count).map(entry => entry.highlight);
}

/** 到期的看完了“再来几条”：今天划的、今天看过的不拿，最久没看的在前。 */
export function moreToReview(highlights, today, count) {
  const last = highlight => highlight.seen.at(-1) ?? '';
  return highlights.filter(highlight => beijingDay(Date.parse(highlight.at)) < today && !highlight.seen.includes(today))
    .sort((a, b) => last(a).localeCompare(last(b)) || a.at.localeCompare(b.at)).slice(0, count);
}

/** 上一个周一到周日（北京日期）。 */
export function lastWeekRange(today) {
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(today, -weekday - 7);
  return { start: monday, end: addDays(monday, 6) };
}

export const captureNoteName = title => `网页 - ${cleanName(title, 40) || '没有标题'}`;
/** 照“网页剪藏”模板：只记链接、为什么存和鲸翼给的那句说明，不抄原文。 */
export function captureNote({ name, url, why, brief, captured, date }) {
  return [
    '---', 'type: capture', 'status: inbox', 'source_type: web', `captured: ${JSON.stringify(captured)}`, `url: ${JSON.stringify(url)}`, `created: ${date}`, `updated: ${date}`, 'aliases: []', '---', '',
    `# ${name}`, '',
    '## 为什么保存', '', ...(why ? [why, ''] : []),
    '## 原始网页或库外副本链接', '', url, '',
    '## 用自己的话概括', '', ...(brief ? [`> 每日阅读给的说明（不是你的话，读过原文后可以改）：${brief.replace(/\s+/g, ' ')}`, ''] : []),
    '## 我的第一反应', '',
    '## 后续处理', '', '- [ ] 删除', '- [ ] 转为来源笔记', '- [ ] 提炼原子笔记', '- [ ] 关联到项目', '',
  ].join('\n');
}

export const bookNotePath = (title, book) => {
  const name = cleanName(title, 60).replace(/[\uD800-\uDBFF]$/, '') || '没有书名';
  return `50-来源/书籍/书籍 - ${name}${book ? `（${book}）` : ''}.md`;
};

function bookOwner(note) {
  const { data } = frontmatter(note.content);
  return data.type === 'source' && data.source_type === 'book' ? data.whalewing_book_id : null;
}

async function bookTarget(title, book, read, signal) {
  const plain = bookNotePath(title), separate = bookNotePath(title, book);
  const own = await read(separate, signal);
  if (own && bookOwner(own) !== book) throw readingError('READING_NOTE_UNKNOWN', `《${path.posix.basename(separate, '.md')}》归属不明，请先核对，原笔记未修改`);
  const existing = await read(plain, signal);
  const owner = existing && bookOwner(existing);
  if (!own && (!existing || owner === book)) return { path: plain, current: existing };
  // 没有编号的旧笔记可能混有多个版本。只能用它核对原划线，绝不补编号或追加内容。
  const legacy = existing && owner === undefined ? { path: plain, content: existing.content } : null;
  return { path: separate, current: own, legacy };
}

const annotationEntry = (highlight, note, date) => `- ${date} 第 ${highlight.chapter + 1} 章${highlight.chapterTitle ? `《${highlight.chapterTitle}》` : ''}：${note.replace(/\s+/g, ' ')}`;
const annotationHash = entry => createHash('sha256').update(entry).digest('hex');
const annotationLabel = id => `whalewing-reading-${id}`;
const annotationDefinition = (id, date, entry, count) => `[${annotationLabel(id)}]: #${date}-${annotationHash(entry)}-${count}`;

/** 标志是 Markdown 引用定义，阅读时不显示；它与批注正文一起写入，重试时两者都须对得上。 */
function annotationMarker(content, id) {
  const label = annotationLabel(id), lines = normalize(content).split('\n');
  const candidates = lines.filter(line => line.toLowerCase().startsWith(`[${label}]:`));
  if (!candidates.length) return null;
  const definitions = fromMarkdown(normalize(content)).children.filter(node => node.type === 'definition');
  const own = definitions.filter(node => node.identifier === label);
  const match = candidates.length === 1 && /^\[[^\]]+\]: #(\d{4}-\d{2}-\d{2})-([0-9a-f]{64})-([1-9]\d*)$/.exec(candidates[0]);
  if (!match || !Number.isSafeInteger(Number(match[3])) || own.length !== 1 || own[0].url !== `#${match[1]}-${match[2]}-${match[3]}`) throw readingError('READING_NOTE_UNKNOWN', '这条划线的同步标记已变化，请先打开来源笔记核对，原笔记未修改');
  return { line: candidates[0], date: match[1], hash: match[2], count: Number(match[3]) };
}

function annotationLines(content) {
  return sectionLines(content, '我的理解与批注')?.lines ?? [];
}

function synced(content, highlight, note, marker) {
  // 相同行可能来自其他划线，或来自这条划线更早的修改；只看是否存在会误判成功。
  const count = annotationLines(content).filter(line => annotationHash(line) === marker.hash).length;
  if (count < marker.count) throw readingError('READING_NOTE_UNKNOWN', '同步标记对应的批注已被修改或缺失，请先打开来源笔记核对，原笔记未修改');
  return marker.hash === annotationHash(annotationEntry(highlight, note, marker.date));
}

function hasLegacyAnnotation(content, highlight, note) {
  // 旧版没有划线身份标记；同章同句可能来自另一条划线，只能提示员工自行确认。
  const suffix = annotationEntry(highlight, note, '0000-00-00').slice(12);
  return annotationLines(content).some(line => /^- \d{4}-\d{2}-\d{2}/.test(line) && line.slice(12) === suffix);
}

function addAnnotation(content, highlight, note, date, marker) {
  const lines = normalize(content).split('\n');
  const entry = annotationEntry(highlight, note, date);
  const count = annotationLines(content).filter(line => line === entry).length + 1;
  // 同一行再追加时，所有对应的标记都记住新的总数。以后即使另一条划线改写，
  // 它留在正文里的历史批注也不能代替被删的这一条。只改解析到的顶层定义，不碰代码示例。
  if (count > 1) {
    const prefix = `#${date}-${annotationHash(entry)}-`;
    for (const node of fromMarkdown(normalize(content)).children) {
      if (node.type !== 'definition' || !/^whalewing-reading-[0-9a-f-]+$/.test(node.identifier) || !node.url.startsWith(prefix)) continue;
      const index = node.position.start.line - 1, previous = Number(node.url.slice(prefix.length));
      if (!Number.isSafeInteger(previous) || previous < 1 || previous >= count || lines[index] !== `[${node.identifier}]: ${prefix}${previous}`) {
        throw readingError('READING_NOTE_UNKNOWN', '相同内容的批注或标记已变化，请先打开来源笔记核对，原笔记未修改');
      }
      lines[index] = `[${node.identifier}]: ${prefix}${count}`;
    }
  }
  if (marker) lines.splice(lines.indexOf(marker.line), 1);
  const body = touch(appendEntry(lines.join('\n'), '我的理解与批注', entry), date);
  // 引用定义放在笔记末尾，与用户写的连续批注列表分开。
  return `${body}${body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n'}${annotationDefinition(highlight.id, date, entry, count)}\n`;
}
/** 照“书籍来源”模板建一篇，状态“在读”；原文和划线不抄进来。 */
export function bookNote({ title, date, book, relative = bookNotePath(title) }) {
  return [
    '---', 'type: source', 'source_type: book', 'status: reading', ...(book ? [`whalewing_book_id: ${book}`] : []), `created: ${date}`, `updated: ${date}`, 'aliases: []', '---', '',
    `# ${path.posix.basename(relative, '.md')}`, '',
    '## 为什么读这本书', '', '## 一句话总结', '', '## 我梳理的全书结构', '',
    '## 库外原件或书摘入口', '', '原文和划线在鲸翼每日阅读的书架里，这里不抄。', '',
    '## 章节与页码定位', '', '## 我的理解与批注', '', '## 改变了我的哪些认识', '', '## 可以采取的行动', '', '## 提炼出的原子笔记', '', '## 相关主题', '',
  ].join('\n');
}

/** 《关于我》的正文：去掉待填的整行括注和引用说明；只剩标题时算还没写，返回空串。 */
export function aboutText(content) {
  const lines = bodyOf(content).split('\n').filter(line => !/^（[^）]*）$/.test(line.trim()) && !line.trim().startsWith('>'));
  const written = lines.filter(line => line.trim() && !/^#{1,6}\s/.test(line)).join('').replace(/\s+/g, '');
  return [...written].length < 20 ? '' : lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export class Reading {
  constructor({ directory, library, knowledge, validate, now = () => Date.now() }) {
    Object.assign(this, { directory, library, knowledge, validate, now });
  }

  async file(signal) {
    signal?.throwIfAborted();
    const root = path.join(await this.directory(signal), 'whalewing-library');
    await fs.mkdir(root, { recursive: true });
    return path.join(root, 'reading.json');
  }

  async load(file) {
    let text;
    try { text = await fs.readFile(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return empty(); throw error; }
    try { return this.validate.state(JSON.parse(text)); }
    catch { throw readingError('READING_STORAGE', '划线和阅读设置的记录文件（reading.json）已损坏，未做任何修改；请从备份恢复或联系维护者'); }
  }

  async read(signal) { return this.load(await this.file(signal)); }

  /** 读改写整份记录，持文件锁，写入是原子替换。 */
  async change(signal, update) {
    const file = await this.file(signal);
    return withFileLock(file, async () => {
      const state = await this.load(file);
      const result = await update(state);
      await writeFileAtomic(file, JSON.stringify(this.validate.state(state)), { mode: 0o600 });
      return result;
    }, { signal, waitMs: 10000 });
  }

  find(state, id) {
    const highlight = state.highlights.find(item => item.id === id);
    if (!highlight) throw readingError('READING_NOT_FOUND', '这条划线已经不在了，请关掉再打开这本书看看');
    return highlight;
  }

  async home(_input, signal) {
    const state = await this.read(signal), today = beijingDay(this.now()), week = lastWeekRange(today);
    const inWeek = at => { const day = beijingDay(Date.parse(at)); return day >= week.start && day <= week.end; };
    const byBook = {};
    for (const highlight of state.highlights) byBook[highlight.book] = (byBook[highlight.book] ?? 0) + 1;
    return { home: {
      date: today, settings: state.settings, review: dueToday(state.highlights, today, state.settings.review), byBook,
      counts: { highlights: state.highlights.length, captures: state.captures.length },
      lastWeek: { highlights: state.highlights.filter(item => inWeek(item.at)).length, captures: state.captures.filter(item => inWeek(item.at)).length },
      captures: state.captures.slice(-400),
    } };
  }

  async settings({ settings }, signal) {
    // 日记开关跟着“按我的情况来挑”：上一项关了，这一项也关。
    const next = { ...settings, diary: settings.personal && settings.diary };
    return this.change(signal, state => { state.settings = next; return { settings: next }; });
  }

  async highlights({ book }, signal) {
    const state = await this.read(signal);
    return { highlights: state.highlights.filter(item => item.book === book) };
  }

  async source({ book, bookTitle }, signal) {
    const title = await this.library.sourceTitle(book, bookTitle, false, signal);
    const target = await bookTarget(title, book, this.knowledge.peek, signal);
    if (target.current) return { source: { path: target.path } };
    return { source: target.legacy ? { path: target.legacy.path, legacy: true } : null };
  }

  async highlight(input, signal) {
    return this.change(signal, state => {
      if (state.highlights.length >= readingLimits.highlights) throw readingError('READING_FULL', `划线已经有 ${readingLimits.highlights} 条了，请先取消一些不要的`);
      const highlight = { id: randomUUID(), ...input, note: '', at: new Date(this.now()).toISOString(), seen: [] };
      state.highlights.push(highlight);
      return { highlight };
    });
  }

  /** 员工写的那句话：存在划线上，并记进知识库里这本书的来源笔记（没有就照模板建）。知识库没写成时划线上的那句照样留着。 */
  async note({ id, note }, signal) {
    const file = await this.file(signal);
    return withFileLock(file, async () => {
      const state = await this.load(file), item = this.find(state, id), changed = note !== item.note;
      item.note = note;
      const highlight = { ...item };
      if (changed) await writeFileAtomic(file, JSON.stringify(this.validate.state(state)), { mode: 0o600 });
      if (!note) return { highlight };
      const date = beijingDay(this.now());
      let title;
      try { title = await this.library.sourceTitle(item.book, item.bookTitle, true, signal); }
      catch (error) { throw readingError('READING_NOTE', `这句话已经记在划线上，但未能确认来源笔记的位置：${error.message}`); }
      for (let attempt = 0; ; attempt += 1) {
        let relative = bookNotePath(title);
        try {
          const target = await bookTarget(title, item.book, this.knowledge.read, signal);
          const { current, legacy } = target;
          relative = target.path;
          const base = current?.content ?? bookNote({ title, date, book: item.book, relative });
          const marker = annotationMarker(base, id);
          if (marker && synced(base, highlight, note, marker)) return { highlight, note: { path: relative, created: false } };
          if (!marker && legacy) {
            relative = legacy.path;
            const old = annotationMarker(legacy.content, id);
            if (old && synced(legacy.content, highlight, note, old)) return { highlight, note: { path: relative, created: false, legacy: true } };
            relative = target.path;
          }
          if (!marker && !changed && hasLegacyAnnotation(base, highlight, note)) {
            throw readingError('READING_NOTE_UNKNOWN', '旧版批注没有划线身份标记，无法确认同章同句是否属于这条划线，请先打开来源笔记核对，原笔记未修改');
          }
          await this.knowledge.write(relative, addAnnotation(base, highlight, note, date, marker), current?.hash ?? '', signal);
          return { highlight, note: { path: relative, created: !current, ...(!current && legacy ? { legacy: true } : {}) } };
        } catch (error) {
          if (error.code === 'READING_NOTE_UNKNOWN') throw readingError('READING_NOTE_UNKNOWN', `这句话已经记在划线上；知识积累的《${path.posix.basename(relative, '.md')}》：${String(error.message).replace(/^[A-Z_]+: /, '')}`);
          // 只在指纹冲突时重读；其他错误即使发生在写入之后，也保留划线并让员工重试核对。
          if (error.code !== 'CONFLICT' || attempt) throw readingError('READING_NOTE', `这句话已经记在划线上，但没能确认写进知识积累的《${path.posix.basename(relative, '.md')}》：${String(error.message).replace(/^[A-Z_]+: /, '')}`);
        }
      }
    }, { signal, waitMs: 10000 });
  }

  async unhighlight({ id }, signal) {
    return this.change(signal, state => {
      const removed = this.find(state, id);
      state.highlights = state.highlights.filter(item => item.id !== id);
      return { removed };
    });
  }

  async restore({ highlight }, signal) {
    return this.change(signal, state => {
      if (!state.highlights.some(item => item.id === highlight.id)) {
        if (state.highlights.length >= readingLimits.highlights) throw readingError('READING_FULL', `划线已经有 ${readingLimits.highlights} 条了，请先取消一些不要的`);
        state.highlights.push(highlight);
      }
      state.highlights.sort((a, b) => a.at.localeCompare(b.at));
      return { highlight };
    });
  }

  async looked({ id }, signal) {
    const today = beijingDay(this.now());
    return this.change(signal, state => {
      const highlight = this.find(state, id);
      if (!highlight.seen.includes(today)) highlight.seen = [...highlight.seen, today].slice(-400);
      return { review: dueToday(state.highlights, today, state.settings.review) };
    });
  }

  async more(_input, signal) {
    const state = await this.read(signal), today = beijingDay(this.now());
    return { review: moreToReview(state.highlights, today, state.settings.review || 2) };
  }

  /** 存一条：在收件箱建一篇网页剪藏；同名不覆盖，另起“名字 2”。存过的直接告诉是哪一篇。 */
  async capture({ key, title, brief, url, why }, signal) {
    const saved = (await this.read(signal)).captures.find(item => item.key === key);
    if (saved) return { capture: saved };
    const now = this.now(), date = beijingDay(now), captured = `${date} ${new Date(now + 8 * 3600000).toISOString().slice(11, 16)}`, base = captureNoteName(title);
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      const name = attempt === 1 ? base : `${base} ${attempt}`;
      try {
        const written = await this.knowledge.write(`10-收件箱/${name}.md`, captureNote({ name, url, why, brief, captured, date }), '', signal);
        const capture = { key, path: written.path, name, at: new Date(now).toISOString() };
        await this.change(signal, state => { state.captures = [...state.captures.filter(item => item.key !== key), capture].slice(-readingLimits.captures); });
        return { capture };
      } catch (error) { if (error.code !== 'CONFLICT') throw error; }
    }
    throw readingError('READING_NAME_TAKEN', '收件箱里同名的笔记太多了，请先去知识积累整理一下');
  }

  /** 书从书架删掉时，这本书的划线一起删。 */
  async dropBook(id, signal) {
    return this.change(signal, state => { state.highlights = state.highlights.filter(item => item.book !== id); });
  }

  /**
   * 给每日资讯用：阅读设置“按我的情况来挑”开着、《关于我》有内容时返回 { about, diary? }，否则 null。
   * 日记只在另一个开关开着时带，最近 7 天、新的在前，和《关于我》合计不超过上限。读不到按没有处理，不让资讯任务失败。
   */
  async me(signal) {
    let settings;
    try { settings = (await this.read(signal)).settings; }
    catch (error) {
      if (signal?.aborted) throw error;
      if (error?.code === 'READING_STORAGE') globalThis.console?.warn?.(`[鲸翼] 阅读记录损坏，本次按未开启个性化处理：${error.message}`);
      return null;
    }
    if (!settings.personal) return null;
    const peek = async relative => {
      try { return await this.knowledge.peek(relative, signal); }
      catch (error) { if (signal?.aborted) throw error; return null; }
    };
    const note = await peek(aboutMePath);
    const about = note ? clip(aboutText(note.content), newsMeLimit) : '';
    if (!about) return null;
    if (!settings.diary) return { about };
    const today = beijingDay(this.now()), days = [];
    let room = newsMeLimit - [...about].length;
    for (let back = 0; back < 7 && room > 80; back += 1) {
      const date = addDays(today, -back), entry = await peek(`60-时间线/日记/${date.slice(0, 4)}/${date}.md`);
      const text = entry ? clip(bodyOf(entry.content).replace(/\n{3,}/g, '\n\n').trim(), Math.min(700, room - 16)) : '';
      if (!text) continue;
      days.push(`【${date}】\n${text}`);
      room -= [...text].length + 16;
    }
    return days.length ? { about, diary: days.join('\n\n') } : { about };
  }

  /** 每日资讯要不要出上周回顾。 */
  async weekly(signal) {
    try { return (await this.read(signal)).settings.weekly; }
    catch (error) { if (signal?.aborted) throw error; return false; }
  }
}
