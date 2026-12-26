import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { parseLinks, resolveLinks } from './links.js';
import { wikiLinks } from './linear-scan.js';

export const zones = ['00-系统', '10-收件箱', '20-项目', '30-领域', '40-知识', '50-来源', '60-时间线', '70-作品', '80-外部索引', '90-归档'];
export const digest = value => createHash('sha256').update(value).digest('hex');
const types = new Set(['capture', 'timeline', 'project', 'area', 'source', 'atomic', 'moc', 'output', 'asset-index']);
const states = { capture: ['inbox', 'processed', 'archived'], source: ['unread', 'reading', 'processed'], atomic: ['seedling', 'evergreen'], project: ['active', 'paused', 'completed', 'archived'], output: ['draft', 'reviewing', 'published', 'delivered'] };
/** 初始化预建的通用二级目录；员工可在各区内按需新建同级目录。 */
// 任务记录 2026-11-01 起放在 60-时间线/任务（照第二大脑的改版）；早先建好的 00-系统/索引/任务 保留不动，只是新库不再建。
export const layout = ['20-项目/工作', '20-项目/学习', '30-领域/个人管理', '30-领域/职业发展', '40-知识/产品与业务', '40-知识/工作方法', '40-知识/工程与工具', '40-知识/人工智能', '40-知识/学习与成长', '50-来源/书籍', '50-来源/网页', '50-来源/课程与视频', '50-来源/对话与会议', '60-时间线/日记', '60-时间线/周记', '60-时间线/月记', '60-时间线/任务', '60-时间线/人生事件', '70-作品/报告', '70-作品/文章', '70-作品/PPT', '80-外部索引/代码项目', '80-外部索引/工作文件', '80-外部索引/数字资产', '90-归档/已完成项目', '90-归档/收件箱结案'];
const templateRoot = fileURLToPath(new URL('../content/vault/', import.meta.url));
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
// 首个随包版本未写 bundle.json；只认这些原样内容（日期还原为 __DATE__）为员工未改动。
const legacyBundle = new Set(['c9770da34452c86f4a31fa919540da7c75d8a9dc8d120a8822aad41ee14307e4', '69f4777784f8315f716ea7c91103f5705493b4044ebaa710923f8e4fde848b66', '953ad741f9838e278f9f0096e995763068c467bffe2dac4d8cfd95200da2e28c', '08cba17b369e0ff458a7b62e3c29a36b2912c94bed865bd596c568b4482dd47e']);
const localDate = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
let bundleSource;

/**
 * 随包内容分两种：
 * - 随包文件：00-系统 下的规则、首页、模板、视图和根目录入口，插件维护，升级时更新（首页员工改过就保留，其余一律换新版，见 maintained）；
 * - 起步笔记：其他分区里的骨架（如 30-领域/个人管理 的关于我），只在第一次建一次，之后归员工，插件不再改，删了也不再补。
 */
const isSeed = name => name.includes('/') && !name.startsWith('00-系统/');

/**
 * 插件维护的地方：规则、模板、视图和根目录入口。2026-11-02 用户定“只用新版”：升级时这里一律换成新版，
 * 员工改过的和从别处带进来的（比如整套复制进来的旧第二大脑规则）先挪到 .whalewing/replaced/ 另存。
 * 首页不算：员工本来就会往首页加入口，改过就保留。
 */
const maintained = name => !name.includes('/') || ['00-系统/规则/', '00-系统/模板/', '00-系统/Bases/'].some(prefix => name.startsWith(prefix));
/** 只放插件文件的文件夹：里面别的文件升级时挪走。视图文件夹不扫，员工在 Obsidian 里常自己加视图。 */
const pluginFolders = ['00-系统/规则', '00-系统/模板'];
const timeStamp = (now = new Date()) => `${localDate(now)}-${[now.getHours(), now.getMinutes(), now.getSeconds()].map(value => String(value).padStart(2, '0')).join('')}`;

const parseVaultJson = (text, code, message) => {
  let value;
  try { value = JSON.parse(text); } catch { fail(code, message); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(code, message);
  return value;
};

/** 随包规则、模板、根级入口与 Obsidian 视图；.base 只接受 00-系统/Bases 下的文件。 */
async function bundleFiles(date) {
  bundleSource ??= (async () => {
    const files = [];
    const walk = async (folder, relative = '') => {
      for (const entry of (await fs.readdir(folder, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const name = path.posix.join(relative, entry.name);
        if (entry.isDirectory()) await walk(path.join(folder, entry.name), name);
        else if (entry.isFile() && (name.endsWith('.md') ? readableName(name) : /^00-系统\/Bases\/[^/]+\.base$/.test(name))) files.push({ name, raw: decoder.decode(await fs.readFile(path.join(folder, entry.name))) });
      }
    };
    await walk(templateRoot);
    return { version: digest(JSON.stringify(files)), files };
  })().catch(error => { bundleSource = undefined; throw error; });
  const source = await bundleSource;
  const all = source.files.map(({ name, raw }) => {
    const content = raw.replaceAll('__DATE__', date);
    if (name.includes('/') && name.endsWith('.md')) validateNote(content, name);
    return { name, content };
  });
  return { version: source.version, files: all.filter(file => !isSeed(file.name)), seeds: all.filter(file => isSeed(file.name)) };
}

const undated = text => text.replace(/^(created|updated): \d{4}-\d{2}-\d{2}$/gm, '$1: __DATE__');
// seeded：已经建过的起步笔记，之后不再补建（员工删了也不补）。
const manifest = (version, files, seeded = []) => JSON.stringify({ schema: 1, version, files, seeded: [...seeded].sort() }, null, 2) + '\n';
const keepCreated = (content, previous) => {
  const created = /^---\n[\s\S]*?^created: (\d{4}-\d{2}-\d{2})$/m.exec(previous.replace(/\r\n/g, '\n'))?.[1];
  return created ? content.replace(/^created: \d{4}-\d{2}-\d{2}$/m, `created: ${created}`) : content;
};
export const defaultLimits = Object.freeze({ maxNoteBytes: 262144, maxFiles: 10000, maxResults: 100, maxSources: 32, maxEvents: 100, maxSourceEvents: 20000, maxSourceBytes: 16777216, maxIndexBytes: 33554432, maxLinks: 50000, maxGraphNodes: 300, operationMs: 60000 });

export function fail(code, message) {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  throw error;
}

export function abort(signal) { signal?.throwIfAborted(); }

/**
 * 属性里有没有用 YAML 锚点和别名（&名字、*名字）。别名读进来是同一个对象被引用多次：
 * 引用自己会让之后每一次转 JSON（索引、图谱、校验、传给界面）都抛错；一层套一层地引用，几百字节就能展开成上亿个节点卡住主进程。
 * 笔记属性用不着这种写法，一律不收。只走不重复的节点，耗时和属性区大小成正比。
 */
function sharesNodes(root) {
  const seen = new Set(), stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (seen.has(node)) return true;
    seen.add(node);
    for (const value of Array.isArray(node) ? node : Object.values(node)) stack.push(value);
  }
  return false;
}

export function frontmatter(content) {
  // 入口拒绝孤立代理码元，避免 UTF-8 落盘时静默替换后才发现原文已丢失。
  if (typeof content !== 'string' || content.includes('\uFFFD') || content.includes('\0') || Buffer.from(content, 'utf8').toString('utf8') !== content) fail('INVALID_TEXT', '内容必须是有效 UTF-8 文本');
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) fail('METADATA', '缺少 YAML 属性区');
  let data;
  try { data = yaml.load(match[1], { schema: yaml.JSON_SCHEMA, json: false }); }
  catch (error) { fail('METADATA', `属性格式错误：${error.message}`); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('METADATA', '属性必须是对象');
  if (sharesNodes(data)) fail('METADATA', '属性里不能用 YAML 的锚点和别名（&名字、*名字），请把内容直接写出来');
  return { data, body: normalized.slice(match[0].length), normalized };
}

export function validateNote(content, relativePath) {
  const { data, body } = frontmatter(content);
  if (!types.has(data.type)) fail('NOTE_TYPE', 'type 必须使用知识库的九种主类型');
  if (typeof data.status !== 'string' || !data.status.trim()) fail('NOTE_STATUS', 'status 必填');
  if (states[data.type] && !states[data.type].includes(data.status)) fail('NOTE_STATUS', `${data.type} 的状态不匹配`);
  for (const key of ['created', 'updated']) {
    if (typeof data[key] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data[key]) || !Number.isFinite(Date.parse(data[key])) || new Date(data[key]).toISOString().slice(0, 10) !== data[key]) fail('NOTE_DATE', `${key} 应为有效 YYYY-MM-DD`);
  }
  if (data.updated < data.created) fail('NOTE_DATE', 'updated 早于 created');
  if (!Array.isArray(data.aliases) || data.aliases.some(x => typeof x !== 'string')) fail('NOTE_ALIASES', 'aliases 应为字符串数组');
  const title = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  if (!title || title !== path.posix.basename(relativePath, '.md')) fail('NOTE_TITLE', '标题须与文件名一致');
  return { ...data, title };
}

/** 文风检查不看的分区：系统文件、别人的来源、自己的作品、归档。 */
const styleSkipped = ['00-系统/', '50-来源/', '70-作品/', '90-归档/'];
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 从知识库规则“用词对照”表取左列的词。这张表是唯一的一份，员工改了表，检查就按新表数。 */
export function styleWords(rules) {
  const at = rules.indexOf('用词对照');
  if (at < 0) return [];
  const words = [];
  let inTable = false;
  for (const line of rules.slice(at).split('\n')) {
    if (!line.startsWith('|')) { if (inTable) break; continue; }
    inTable = true;
    const cell = line.split('|')[1]?.trim();
    if (!cell || cell === '别用' || /^:?-+:?$/.test(cell)) continue;
    words.push(...cell.split('、').map(word => word.trim()).filter(Boolean));
  }
  return [...new Set(words)];
}

/** 数正文里的审计腔。不数：代码、「」里的原话、引用块、链接地址、双链（那是别的笔记的标题），以及员工自己写的“随手记录”“我说过的话”。 */
export function styleHits(body, words) {
  const prose = body
    .replace(/^## (随手记录|我说过的话)\n[\s\S]*?(?=^## |(?![\s\S]))/gm, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]*`/g, '')
    .replace(/「[^」]*」/g, '')
    .replace(/^>.*$/gm, '')
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/\[\[[^\]]*\]\]/g, '');
  const hits = {};
  for (const word of words) {
    const count = (prose.match(new RegExp(escapeRegExp(word), /[a-z]/i.test(word) ? 'gi' : 'g')) || []).length;
    if (count) hits[word] = count;
  }
  return hits;
}

export function relativeName(value, internal = false) {
  if (typeof value !== 'string' || !value || value.length > 240) fail('PATH', '请提供库内相对路径');
  const name = value.replaceAll('\\', '/');
  const parts = name.split('/');
  if (path.isAbsolute(name) || parts.some(x => !x || x === '.' || x === '..' || /[<>:"|?*\x00-\x1f]/.test(x) || /[. ]$/.test(x) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x))) fail('PATH', '路径含越界或无效名称');
  if (!internal && (!zones.includes(parts[0]) || !name.endsWith('.md') || parts.some(x => x.startsWith('.')))) fail('PATH', '只接受十区内的 Markdown 笔记');
  return name;
}

// 员工填的笔记路径不合规时，改报个人知识的填写类错误 NOTE_PATH（原句直接给员工看），说清只能放在十个分区里，
// 不归成“本机文件问题”。relativeName、readableName 本身仍报 PATH：技能目录校验和链接解析也用它们。
const noteRule = '笔记只能放在知识库的十个分区里（00-系统 到 90-归档），以 .md 结尾，不能用绝对路径或“..”，例如 40-知识/笔记名.md';
const readRule = '只能打开知识库十个分区里或根目录下的 Markdown 笔记，例如 40-知识/笔记名.md';
function notePath(check, message) {
  try { return check(); } catch (error) { if (error?.code === 'PATH') fail('NOTE_PATH', message); throw error; }
}

/** 读取额外接受非隐藏根级 Markdown；写入仍只使用 relativeName 的十区规则。 */
export function readableName(value) {
  const name = relativeName(value, true);
  if (!/\.md$/i.test(name) || name.split('/').some(part => part.startsWith('.')) || (name.includes('/') && !zones.includes(name.split('/')[0]))) fail('PATH', '只读取十区内或根级的 Markdown 笔记');
  return name;
}

const readOnlyNote = name => !name.includes('/') || name.startsWith('00-系统/规则/') || name.startsWith('00-系统/模板/') || !name.endsWith('.md');

/**
 * \u5C5E\u6027\u91CC\u7684 [[\u94FE\u63A5]] \u548C\u6B63\u6587\u94FE\u63A5\u4E00\u6837\u7B97\u51FA\u94FE\u3001\u53CD\u94FE\u548C\u56FE\u8C31\uFF08Obsidian \u4E5F\u8FD9\u6837\u7B97\uFF09\uFF0C\u6392\u5728\u6B63\u6587\u94FE\u63A5\u4E4B\u540E\uFF0C\u4E0D\u6539\u6B63\u6587\u94FE\u63A5\u7684\u5E8F\u53F7\u3002
 * \u540C\u65F6\u6309\u539F\u987A\u5E8F\u6574\u7406\u5C5E\u6027\u7ED9\u9605\u8BFB\u533A\u5C55\u793A\uFF1B\u94FE\u63A5\u503C\u5E26\u4E0A\u5B83\u5728 links \u91CC\u7684\u5E8F\u53F7\uFF0C\u884C\u53F7\u53D6\u5B83\u5728\u5C5E\u6027\u533A\u91CC\u51FA\u73B0\u7684\u90A3\u4E00\u884C\u3002
 */
function propertyLinks(fm, start) {
  const lines = fm.normalized.split('\n'), end = Math.max(1, lines.indexOf('---', 1));
  let cursor = 1;
  const lineOf = token => { for (let i = cursor; i < end; i += 1) if (lines[i].includes(token)) { cursor = i; return i + 1; } return 1; };
  const show = value => value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const links = [], properties = [];
  for (const [key, raw] of Object.entries(fm.data)) {
    const values = [];
    for (const item of Array.isArray(raw) ? raw : [raw]) {
      const text = show(item);
      let last = 0;
      for (const match of wikiLinks(text)) {
        const [target, ...alias] = match.inner.split('|');
        if (!target.trim()) continue;
        const label = alias.join('|').trim() || target.trim();
        if (match.index > last) values.push({ text: text.slice(last, match.index) });
        values.push({ text: label, link: start + links.length });
        links.push({ target: target.trim(), label, kind: 'wiki', line: lineOf(match.whole), property: key });
        last = match.index + match.whole.length;
      }
      if (last < text.length) values.push({ text: text.slice(last) });
    }
    properties.push({ key, values });
  }
  return { links, properties };
}

// 关系图谱用的标签：属性里的 tags 加正文里的 #标签（跳过代码块和行内代码；纯数字、网址里的 # 不算），最多 50 个。
const inlineTag = /(^|[\s(（，。、；：！？])#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu;
function noteTags(value, body) {
  const tags = new Set();
  const add = tag => { const clean = String(tag).trim().replace(/^#/, ''); if (clean && clean.length <= 60 && !/^\d+$/.test(clean)) tags.add(clean); };
  if (typeof value === 'string') value.split(/[,\s]+/).forEach(add);
  else if (Array.isArray(value)) value.filter(item => typeof item === 'string' || typeof item === 'number').forEach(add);
  let fenced = false;
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    for (const match of line.replace(/`[^`]*`/g, ' ').matchAll(inlineTag)) add(match[2]);
  }
  return [...tags].slice(0, 50);
}

// 建立日期：属性 created，没有就取文件名里的日期；生长动画按它一篇篇长出来。
function noteCreated(value, file) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return /(\d{4}-\d{2}-\d{2})/.exec(path.posix.basename(file))?.[1] ?? '';
}

function parseRecord(record) {
  let body = record.content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'), metadata = {}, lineOffset = 0, fm = null;
  try {
    fm = frontmatter(record.content);
    metadata = fm.data; body = fm.body;
    lineOffset = fm.normalized.slice(0, fm.normalized.length - body.length).split('\n').length - 1;
  } catch (error) { if (error.code !== 'METADATA') throw error; }
  const parsed = parseLinks(body, lineOffset);
  parsed.properties = [];
  if (fm) { const extra = propertyLinks(fm, parsed.links.length); parsed.links.push(...extra.links); parsed.properties = extra.properties; }
  return { ...record, title: path.posix.basename(record.path, '.md'), aliases: Array.isArray(metadata.aliases) ? metadata.aliases.filter(item => typeof item === 'string') : [], created: noteCreated(metadata.created, record.path), tags: noteTags(metadata.tags, body), parsed };
}

// \u53CD\u94FE\u65C1\u8FB9\u663E\u793A\u94FE\u63A5\u6240\u5728\u90A3\u4E00\u884C\u7684\u5927\u610F\uFF1A\u53BB\u6389\u5217\u8868\u3001\u6807\u9898\u7B49\u8BB0\u53F7\uFF0C\u94FE\u63A5\u53EA\u7559\u663E\u793A\u6587\u5B57\uFF08\u6CA1\u5199\u522B\u540D\u7684\u53EA\u7559\u7B14\u8BB0\u540D\uFF0C\u6807\u9898\u5B9A\u4F4D\u5199\u6210\u201C\u7B14\u8BB0 \u203A \u6807\u9898\u201D\uFF09\u3002
const linkText = target => { const [file, ...rest] = target.split('#'); return [file.split('/').at(-1), ...rest].filter(Boolean).join(' \u203A '); };
function backlinkContext(content, line) {
  const text = (content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n')[line - 1] || '').trim()
    .replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
    .replace(/!?\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, '$2').replace(/!?\[\[([^\]\n]+)\]\]/g, (_, target) => linkText(target)).replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '').trim();
  return [...text].length > 160 ? `${[...text].slice(0, 159).join('')}\u2026` : text;
}

// 全库关系不可用时保留正文，不把尚未解析的目标伪装成缺失链接。
function unlinkedView(node) {
  if (node.type === 'knowledgeLink') return { type: 'text', value: node.value, line: node.line };
  return { ...node, ...(node.children ? { children: node.children.map(unlinkedView) } : {}) };
}

/** 扩展提供的只读笔记：解析正文和属性；链接不在本库的关系里，不解析，也没有反链。 */
export function sourceDocument(note) {
  const current = parseRecord(note);
  const properties = current.parsed.properties.map(({ key, values }) => ({ key, values: values.map(({ text }) => ({ text })) }));
  return { path: note.path, content: note.content, hash: note.hash, readOnly: note.readOnly !== false, source: note.source, view: unlinkedView(current.parsed.view), links: [], anchors: current.parsed.anchors, properties, backlinks: [], totalBacklinks: 0 };
}

async function exists(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

/** 文件真源；锁、候选和恢复材料只服务一次写入与恢复，不参与知识检索。 */
export class Vault {
  constructor(root, limits = defaultLimits) {
    if (!path.isAbsolute(root) || path.parse(root).root === path.resolve(root)) fail('ROOT', '知识库必须是独立的绝对目录');
    this.root = path.resolve(root);
    this.limits = Object.fromEntries(Object.entries(defaultLimits).map(([key, value]) => [key, limits[key] ?? value]));
    this.skillsDir = path.join(this.root, '.whalewing', 'skills');
    this.indexSnapshot = null;
  }

  async resolve(name, internal = false) {
    const clean = relativeName(name, internal);
    const target = path.join(this.root, ...clean.split('/'));
    const segments = path.relative(path.parse(target).root, target).split(path.sep);
    let current = path.parse(target).root;
    for (const segment of segments) {
      current = path.join(current, segment);
      const stat = await exists(current);
      if (stat?.isSymbolicLink()) fail('SYMLINK', '知识路径含链接或联接点，请使用实际目录');
    }
    return target;
  }

  async initialized() {
    const marker = await this.resolve('.whalewing/settings.json', true);
    if (!(await exists(marker))) return false;
    const settings = parseVaultJson((await this.readInternal('.whalewing/settings.json')).content, 'CONFIG', '知识库配置文件（settings.json）已损坏');
    if (settings.schema !== 1 || !Array.isArray(settings.sources)) fail('CONFIG', '知识库配置版本或来源列表损坏');
    return true;
  }

  async requireReady() {
    if (!(await this.initialized())) fail('NOT_INITIALIZED', '知识库尚未就绪；请在鲸翼页面重试并查看目录状态');
  }

  async initialize(signal) {
    abort(signal);
    if (await this.initialized()) return { initialized: true, root: this.root };
    await this.resolve('.whalewing/settings.json', true);
    const stat = await exists(this.root);
    const recovery = await this.readInternal('.whalewing/initializing.json');
    if (stat && (!stat.isDirectory() || ((await fs.readdir(this.root)).length && !recovery))) fail('ROOT_NOT_EMPTY', '目标目录已有内容；请选择新的独立目录，不覆盖既有知识库');
    abort(signal);
    await fs.mkdir(this.root, { recursive: true });
    await fs.mkdir(path.join(this.root, '.whalewing'), { recursive: true });
    const initLockPath = await this.resolve('.whalewing/init.lock', true);
    let initLock;
    try { initLock = await fs.open(initLockPath, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') fail('BUSY', '初始化正在进行；异常退出后请停止宿主并检查 init.lock 再恢复'); throw error; }
    const initializedFiles = [];
    try {
      const date = recovery ? parseVaultJson(recovery.content, 'RECOVERY', '初始化恢复记录损坏').date : localDate();
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('RECOVERY', '初始化恢复记录损坏');
      // 建好内部目录后必须先写完恢复标记，否则中途取消后，重试会把刚建的目录当成陌生目录。
      if (!recovery) await this.atomic('.whalewing/initializing.json', JSON.stringify({ date }) + '\n');
      abort(signal);
      for (const folder of [...zones, ...layout]) await fs.mkdir(path.join(this.root, ...folder.split('/')), { recursive: true });
      for (const folder of ['skills', 'candidates', 'disabled', 'recovery']) await fs.mkdir(path.join(this.root, '.whalewing', folder), { recursive: true });
      const bundle = await bundleFiles(date), hashes = {};
      for (const { name, content } of bundle.files) {
        abort(signal);
        const target = await this.resolve(name, true);
        await fs.mkdir(path.dirname(target), { recursive: true });
        const existing = await this.readInternal(name);
        if (existing && existing.content !== content) fail('CONFLICT', `初始化模板已有修改：${name}，保留现状，不覆盖`);
        if (!existing) await fs.writeFile(target, content, { flag: 'wx', encoding: 'utf8' });
        hashes[name] = digest(content);
        initializedFiles.push(name);
      }
      // 起步笔记：没有才建；初始化中断后重来时已有的那篇原样保留。
      const seeded = [];
      for (const { name, content } of bundle.seeds) {
        abort(signal);
        const target = await this.resolve(name, true);
        await fs.mkdir(path.dirname(target), { recursive: true });
        if (!(await this.readInternal(name))) await fs.writeFile(target, content, { flag: 'wx', encoding: 'utf8' });
        seeded.push(name);
        initializedFiles.push(name);
      }
      await this.atomic('.whalewing/bundle.json', manifest(bundle.version, hashes, seeded), signal);
      await this.atomic('.whalewing/settings.json', JSON.stringify({ schema: 1, sources: [] }, null, 2) + '\n', signal);
      await fs.unlink(await this.resolve('.whalewing/initializing.json', true));
      return { initialized: true, root: this.root, files: initializedFiles };
    } catch (error) {
      // 取消原因可能是只读的 DOMException；不改写原异常，也不清空可能已被其它进程使用的目录。
      if (signal?.aborted && error === signal.reason) throw error;
      throw Object.assign(new Error(`${error.message}；初始化未完成，保留目录 ${this.root}`, { cause: error }), { name: error.name, code: error.code });
    } finally {
      await initLock.close();
      await fs.unlink(initLockPath);
    }
  }

  /** 已初始化的库随插件补齐骨架：缺失的目录和随包文件补建，未改过的更新；规则、模板、视图、根入口改过的和不属于插件的另存后换新版，首页改过的保持原样；员工笔记不触碰。 */
  async upgrade(signal) {
    abort(signal);
    await this.requireReady();
    const date = localDate(), bundle = await bundleFiles(date);
    const recorded = await this.readInternal('.whalewing/bundle.json');
    if (recorded && parseVaultJson(recorded.content, 'CONFIG', '随包版本清单（bundle.json）已损坏').version === bundle.version) return { upgraded: false, added: [], updated: [], kept: [], retired: [], replaced: [] };
    return this.locked(async () => {
      const previous = (await this.readInternal('.whalewing/bundle.json'))?.content;
      const previousManifest = previous ? parseVaultJson(previous, 'CONFIG', '随包版本清单（bundle.json）已损坏') : null;
      const shipped = previousManifest ? previousManifest.files || {} : null;
      const seeded = new Set(previousManifest?.seeded ?? []);
      for (const folder of [...zones, ...layout]) await fs.mkdir(await this.resolve(folder, true), { recursive: true });
      const hashes = {}, added = [], updated = [], kept = [], retired = [], replaced = [];
      const aside = `.whalewing/replaced/${timeStamp()}`;
      for (const { name, content } of bundle.files) {
        abort(signal);
        // 员工另存成别的编码或写得过大，读不出来也照样换成新版。
        const current = await this.readInternal(name).catch(error => { if (maintained(name) && ['ENCODING', 'SIZE'].includes(error.code)) return { content: '', hash: '' }; throw error; });
        if (!current) {
          await this.atomic(name, content, signal);
          hashes[name] = digest(content); added.push(name);
          continue;
        }
        // 只差日期的视为同一版本，不为刷新 updated 改写文件。
        if (undated(current.content) === undated(content)) { hashes[name] = current.hash; continue; }
        const pristine = shipped ? shipped[name] === current.hash : legacyBundle.has(digest(undated(current.content)));
        if (!pristine && maintained(name)) {
          await this.setAside(name, aside, signal);
          await this.atomic(name, content, signal);
          hashes[name] = digest(content); replaced.push(name);
          continue;
        }
        if (!pristine) {
          if (shipped?.[name]) hashes[name] = shipped[name];
          kept.push(name);
          continue;
        }
        const next = keepCreated(content, current.content);
        await this.backup(name, current, signal);
        await this.atomic(name, next, signal);
        hashes[name] = digest(next); updated.push(name);
      }
      // 新版不再随包的文件（改名或删掉的模板）：员工没改过就收走（先留备份）；改过的由下面挪走另存。
      const stillShipped = new Set(bundle.files.map(file => file.name));
      for (const [name, hash] of Object.entries(shipped ?? {})) {
        abort(signal);
        if (stillShipped.has(name) || isSeed(name)) continue;
        const existing = await this.readInternal(name).catch(() => null);
        if (!existing || existing.hash !== hash) continue;
        await this.backup(name, existing, signal);
        await fs.unlink(await this.resolve(name, true));
        retired.push(name);
      }
      // 规则、模板文件夹和根目录里不属于插件的文件（员工改过的旧模板、带进来的别的规则）挪走另存。
      for (const name of await this.strays(stillShipped, signal)) {
        await this.setAside(name, aside, signal);
        replaced.push(name);
      }
      // 起步笔记只建一次：没建过、库里也没有同名文件时才建，员工后来删了不再补。
      for (const { name, content } of bundle.seeds) {
        abort(signal);
        if (seeded.has(name)) continue;
        if (!(await this.readInternal(name))) { await this.atomic(name, content, signal); added.push(name); }
        seeded.add(name);
      }
      await this.atomic('.whalewing/bundle.json', manifest(bundle.version, hashes, seeded), signal);
      return { upgraded: true, added, updated, kept, retired, replaced, ...(replaced.length ? { replacedTo: aside } : {}) };
    }, signal);
  }

  /** 规则、模板文件夹里和根目录 Markdown 中不是随包的文件，按路径排序；名字不合规的不碰。 */
  async strays(shipped, signal) {
    const found = [];
    const walk = async relative => {
      let entries;
      try { entries = await fs.readdir(await this.resolve(relative, true), { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      for (const entry of entries) {
        abort(signal);
        const name = `${relative}/${entry.name}`;
        if (entry.isDirectory()) await walk(name);
        else if (entry.isFile() && !shipped.has(name)) found.push(name);
      }
    };
    for (const folder of pluginFolders) await walk(folder);
    for (const entry of await fs.readdir(this.root, { withFileTypes: true })) if (entry.isFile() && /\.md$/i.test(entry.name) && !shipped.has(entry.name)) found.push(entry.name);
    return found.filter(name => { try { relativeName(name, true); return name.length <= 180; } catch { /* 不合规文件名不纳入根级笔记列表 */ return false; } }).sort();
  }

  /** 原样挪进另存文件夹（同一个盘，直接改名），保留原来的路径层级。 */
  async setAside(name, folder, signal) {
    abort(signal);
    const from = await this.resolve(name, true), to = await this.resolve(`${folder}/${name}`, true);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.rename(from, to);
  }

  /**
   * 插件维护的地方（规则、模板、视图、根目录入口）现在和新版不一样的文件，加上那里不属于插件的文件：
   * 下次升级会换成新版、原来的另存。只读，重启后也能列出。首页员工本来就会改，不列。
   */
  async editedBundle(signal) {
    abort(signal);
    await this.requireReady();
    const edited = [], files = (await bundleFiles(localDate())).files;
    edited.push(...await this.strays(new Set(files.map(file => file.name)), signal));
    for (const { name, content } of files) {
      abort(signal);
      if (!maintained(name)) continue;
      let current;
      // 员工用别的编码另存或写得过大，同样算改过。
      try { current = await this.readInternal(name); }
      catch (error) { if (!['ENCODING', 'SIZE'].includes(error.code)) throw error; edited.push(name); continue; }
      if (current && undated(current.content) !== undated(content)) edited.push(name);
    }
    return edited.sort();
  }

  async locked(operation, signal) {
    abort(signal);
    await this.requireReady();
    const lockPath = await this.resolve('.whalewing/write.lock', true);
    let lock;
    try { lock = await fs.open(lockPath, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') fail('BUSY', '另一次知识写入尚未结束；回读后重试。异常退出遗留锁请在停止宿主后检查清理'); throw error; }
    try { await lock.writeFile(`${process.pid}\n`); return await operation(); }
    finally { await lock.close(); await fs.unlink(lockPath); }
  }

  async atomic(relative, content, signal) {
    abort(signal);
    const target = await this.resolve(relative, true);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.pending-${randomUUID()}`;
    try {
      await fs.writeFile(temp, content, { flag: 'wx', mode: 0o600 });
      abort(signal);
      await this.resolve(relative, true);
      await fs.rename(temp, target);
    } finally {
      try { await fs.unlink(temp); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }

  fileByteLimit(relative) {
    return relative.startsWith('.whalewing/') && relative.endsWith('.json') ? this.limits.maxNoteBytes * 6 + 4096 : this.limits.maxNoteBytes;
  }

  async readInternal(relative) {
    const target = await this.resolve(relative, true);
    const stat = await exists(target);
    if (!stat) return null;
    const limit = this.fileByteLimit(relative);
    if (!stat.isFile() || stat.size > limit) fail('SIZE', `${relative}：文件类型或大小超出限制`);
    const bytes = await fs.readFile(target);
    if (bytes.length > limit) fail('SIZE', '读取期间文件超出大小限制');
    let content;
    try { content = decoder.decode(bytes); }
    catch { fail('ENCODING', `${relative}：不是有效 UTF-8；请在外部编辑器检查编码，原文件未修改`); }
    return { content, hash: digest(bytes), bytes };
  }

  async read(name) {
    await this.requireReady();
    const clean = notePath(() => readableName(name), readRule);
    const result = await this.readInternal(clean);
    if (!result) fail('NOT_FOUND', '笔记已不存在');
    return { path: clean, content: result.content, hash: result.hash, readOnly: readOnlyNote(clean) };
  }

  editable(name) {
    const clean = notePath(() => relativeName(name), noteRule);
    if (clean.startsWith('00-系统/规则/') || clean.startsWith('00-系统/模板/')) fail('FIXED_RULE', '固定知识规则及模板由插件维护，不由日常生成修改');
    return clean;
  }

  async checkExpected(name, expectedHash) {
    if (typeof expectedHash !== 'string') fail('EXPECTED_HASH', '先读取当前文件；新建时 expectedHash 传空字符串');
    const current = await this.readInternal(name);
    if ((current?.hash ?? '') !== expectedHash) fail('CONFLICT', '文件已变化，请回读并合并，不覆盖新内容');
    return current;
  }

  async backup(name, previous, signal) {
    if (previous) await this.atomic(`.whalewing/recovery/${digest(name)}.json`, JSON.stringify({ path: name, content: previous.content, hash: previous.hash }) + '\n', signal);
  }

  async write(name, content, expectedHash, signal) {
    const clean = this.editable(name);
    if (Buffer.byteLength(content ?? '', 'utf8') > this.limits.maxNoteBytes) fail('SIZE', '笔记超出大小限制');
    validateNote(content, clean);
    return this.locked(async () => {
      const current = await this.checkExpected(clean, expectedHash);
      // 既有文件保留换行风格；新文件统一 UTF-8/LF。
      let output = content.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
      if (current?.bytes.includes(Buffer.from('\r\n'))) output = output.replace(/\n/g, '\r\n');
      if (current?.bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) output = '\uFEFF' + output;
      await this.backup(clean, current, signal);
      await this.checkExpected(clean, expectedHash);
      await this.atomic(clean, output, signal);
      const readback = await this.read(clean);
      if (readback.hash !== digest(output)) fail('READBACK', '保存后文件被改动，请回读实际内容');
      return { path: clean, hash: readback.hash };
    }, signal);
  }

  async remove(name, expectedHash, signal) {
    const clean = this.editable(name);
    return this.locked(async () => {
      const current = await this.checkExpected(clean, expectedHash);
      if (!current) fail('NOT_FOUND', '笔记已不存在');
      await this.backup(clean, current, signal);
      await this.checkExpected(clean, expectedHash);
      abort(signal);
      await fs.unlink(await this.resolve(clean));
      return { path: clean, removed: true };
    }, signal);
  }

  async restore(name, expectedHash, signal) {
    const clean = this.editable(name);
    return this.locked(async () => {
      await this.checkExpected(clean, expectedHash);
      const backup = await this.readInternal(`.whalewing/recovery/${digest(clean)}.json`);
      if (!backup) fail('NO_RECOVERY', '没有该笔记的恢复内容');
      const recovered = parseVaultJson(backup.content, 'RECOVERY', '恢复内容文件已损坏');
      if (recovered.path !== clean || digest(recovered.content) !== recovered.hash) fail('RECOVERY', '恢复内容校验失败');
      validateNote(recovered.content, clean);
      await this.atomic(clean, recovered.content, signal);
      const readback = await this.read(clean);
      if (readback.hash !== recovered.hash) fail('READBACK', '恢复后文件被改动，请回读实际内容；恢复材料保持不变');
      return { path: clean, hash: readback.hash };
    }, signal);
  }

  async files(signal) {
    await this.requireReady();
    const result = [];
    const walk = async name => {
      abort(signal);
      for (const entry of await fs.readdir(await this.resolve(name, true), { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isSymbolicLink()) fail('SYMLINK', `检索目录含链接：${name}/${entry.name}`);
        const child = `${name}/${entry.name}`;
        if (entry.isDirectory()) await walk(child);
        else if (entry.isFile() && /\.md$/i.test(child)) {
          result.push(child);
          if (result.length > this.limits.maxFiles) fail('FILE_LIMIT', '笔记数量超出本次检索上限，请调整插件配置或归档范围');
        }
      }
    };
    for (const zone of zones) await walk(zone);
    for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
      abort(signal);
      if (entry.name.startsWith('.') || !/\.md$/i.test(entry.name)) continue;
      if (entry.isSymbolicLink()) fail('SYMLINK', `根级笔记含链接：${entry.name}`);
      if (entry.isFile()) { readableName(entry.name); result.push(entry.name); }
      if (result.length > this.limits.maxFiles) fail('FILE_LIMIT', '笔记数量超出本次检索上限，请调整插件配置或归档范围');
    }
    return result.sort();
  }

  /** 目录只读取名称和文件类型；坏编码笔记不阻断导航，也不把正文带进左栏。 */
  async browse(directory = '', offset = 0, signal) {
    abort(signal);
    await this.requireReady();
    const directoryRule = '只能浏览知识库十个分区里的目录，例如 40-知识';
    if (typeof directory !== 'string') fail('NOTE_PATH', directoryRule);
    const clean = directory === '' ? '' : notePath(() => relativeName(directory, true), directoryRule);
    if (clean && (!zones.includes(clean.split('/')[0]) || clean.split('/').some(part => part.startsWith('.')))) fail('NOTE_PATH', directoryRule);
    if (!Number.isSafeInteger(offset) || offset < 0) fail('OFFSET', '目录分页位置无效');
    const entries = [];
    if (!clean) {
      // 根级 Markdown 仅可读；其它目录和内部恢复材料不进入导航。
      for (const name of zones) {
        abort(signal);
        const target = await this.resolve(name, true);
        const stat = await exists(target);
        if (stat?.isDirectory()) entries.push({ folder: true, path: name, name });
      }
      for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
        abort(signal);
        if (entry.name.startsWith('.') || !/\.md$/i.test(entry.name)) continue;
        if (entry.isSymbolicLink()) fail('SYMLINK', `根级笔记含链接：${entry.name}`);
        if (entry.isFile()) entries.push({ folder: false, path: readableName(entry.name), name: entry.name.replace(/\.md$/i, '') });
        if (entries.length > this.limits.maxFiles) fail('DIRECTORY_LIMIT', '当前目录条目超过扫描上限，请调整 maxFiles');
      }
    } else {
      let count = 0;
      const folder = await fs.opendir(await this.resolve(clean, true));
      for await (const entry of folder) {
        abort(signal);
        if (++count > this.limits.maxFiles) fail('DIRECTORY_LIMIT', '当前目录条目超过扫描上限，请缩小目录或调整 maxFiles');
        if (entry.name.startsWith('.')) continue;
        const name = `${clean}/${entry.name}`;
        if (entry.isSymbolicLink()) fail('SYMLINK', `目录含链接，请使用实际目录：${name}`);
        if (entry.isDirectory()) entries.push({ folder: true, path: name, name: entry.name });
        else if (entry.isFile() && /\.md$/i.test(entry.name)) entries.push({ folder: false, path: name, name: entry.name.replace(/\.md$/i, '') });
      }
    }
    abort(signal);
    entries.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true }) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const page = entries.slice(offset, offset + this.limits.maxResults);
    return {
      directory: clean,
      folders: page.filter(entry => entry.folder).map(({ path, name }) => ({ path, name })),
      notes: page.filter(entry => !entry.folder).map(({ path, name }) => ({ path, title: name, readOnly: readOnlyNote(path) })),
      total: entries.length, offset, truncated: offset + page.length < entries.length,
    };
  }

  async search(query = '', signal) {
    if (typeof query !== 'string' || query.length > 200) fail('QUERY', '搜索词最长 200 字');
    const tokens = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    const notes = [];
    let total = 0;
    const names = (await this.files(signal)).filter(name => !name.startsWith('90-归档/'));
    // 有界并行读（和建索引一样一批 8 个，整批读完才往下走，不留后台读取），仍按原顺序处理：
    // 大库边敲边搜时一次搜索不用等好几秒（2026-11-11）。
    const batches = [];
    for (let offset = 0; offset < names.length; offset += 8) batches.push(names.slice(offset, offset + 8));
    for (const batch of batches) {
      abort(signal);
      // files() 已校验知识库就绪并返回安全相对路径；直接走 readInternal 避免每篇重复读盘解析 settings.json。
      const results = await Promise.all(batch.map(name => this.readInternal(name).then(record => record ? { name, record } : { name, error: Object.assign(new Error('没有这篇笔记'), { code: 'NOT_FOUND' }) }, error => ({ name, error }))));
      abort(signal);
      for (const { name, record, error } of results) {
        if (error) {
          if (!['ENCODING', 'SIZE', 'NOT_FOUND'].includes(error.code)) throw error;
          if (!tokens.every(token => name.toLocaleLowerCase().includes(token))) continue;
          total++;
          if (notes.length < this.limits.maxResults) notes.push({ path: name, title: path.posix.basename(name, '.md'), type: 'invalid', status: readOnlyNote(name) ? '只读' : '待修复', excerpt: error.message, issue: error.message, hash: '', readOnly: readOnlyNote(name) });
          continue;
        }
        const haystack = `${name}\n${record.content}`.toLocaleLowerCase();
        if (!tokens.every(x => haystack.includes(x))) continue;
        total++;
        if (notes.length >= this.limits.maxResults) continue;
        let metadata;
        try { metadata = !name.includes('/') ? { title: name.replace(/\.md$/i, ''), type: 'root', status: '只读' } : validateNote(record.content, name); }
        catch (error) {
          // 保留损坏笔记的可发现性，便于员工原位修复。
          metadata = { title: path.posix.basename(name, '.md'), type: 'invalid', status: '待修复', issue: error.message };
        }
        const position = tokens.length ? Math.max(0, record.content.toLocaleLowerCase().indexOf(tokens[0]) - 50) : 0;
        // 路径放在属性后面：笔记属性里写一个 path 盖不掉真实路径。
        notes.push({ ...metadata, path: name, excerpt: record.content.slice(position, position + 240), hash: record.hash, readOnly: readOnlyNote(name) });
      }
    }
    return { notes, truncated: total > notes.length, total };
  }

  /** 服务等待在途读取结束后调用，释放本实例持有的正文及关系投影。 */
  clearIndex() {
    this.indexSnapshot = null;
  }

  /** 每次回读文件；仅复用哈希一致的解析投影，外部改动不等待 watcher 或 TTL。 */
  async index(signal) {
    const names = await this.files(signal);
    const previous = this.indexSnapshot;
    const known = new Map(previous?.map(record => [record.path, record]) || []);
    const records = [];
    let bytes = 0, links = 0;
    for (let offset = 0; offset < names.length; offset += 8) {
      abort(signal);
      // 有界并行只覆盖文件 I/O；全部读操作归结后才抛错，不留迟到后台读取。
      const batch = await Promise.allSettled(names.slice(offset, offset + 8).map(async name => {
        const record = await this.readInternal(name);
        if (!record) fail('NOT_FOUND', '笔记已不存在');
        return { path: name, content: record.content, hash: record.hash, readOnly: readOnlyNote(name) };
      }));
      abort(signal);
      for (const result of batch) {
        if (result.status === 'rejected') throw result.reason;
        const record = result.value;
        bytes += Buffer.byteLength(record.content);
        if (bytes > this.limits.maxIndexBytes) fail('INDEX_LIMIT', '知识链接扫描超过字节上限；保留文件，请调整 maxIndexBytes 后重试');
        const cached = known.get(record.path);
        const parsedRecord = cached?.hash === record.hash ? cached : parseRecord(record);
        links += parsedRecord.parsed.links.length;
        if (links > this.limits.maxLinks) fail('LINK_LIMIT', '知识链接数量超过上限；保留文件，请调整 maxLinks 后重试');
        records.push(parsedRecord);
      }
    }
    abort(signal);
    if (previous?.length === records.length && records.every((record, i) => record === previous[i])) return previous;
    // 单个有界快照随 Vault 生命周期释放；增删、改名、别名或正文变化均重解全库关系。
    const resolved = resolveLinks(records, readableName);
    this.indexSnapshot = resolved;
    return resolved;
  }

  async document(name, signal) {
    const clean = notePath(() => readableName(name), readRule);
    await this.read(clean);
    let records;
    try { records = await this.index(signal); }
    catch (error) {
      abort(signal);
      const current = parseRecord(await this.read(clean));
      const properties = current.parsed.properties.map(({ key, values }) => ({ key, values: values.map(({ text }) => ({ text })) }));
      return { path: current.path, content: current.content, hash: current.hash, readOnly: current.readOnly, view: unlinkedView(current.parsed.view), links: [], anchors: current.parsed.anchors, properties, backlinks: [], totalBacklinks: 0, relationsIssue: error.message };
    }
    const note = records.find(record => record.path === clean);
    if (!note) fail('NOT_FOUND', '笔记已不存在');
    const backlinks = records.flatMap(record => record.links.filter(link => link.path === clean).map(link => ({ record, link })));
    const shown = backlinks.slice(0, this.limits.maxResults).map(({ record, link }) => ({ path: record.path, title: record.title, line: link.line, ...(link.property ? { property: link.property } : { context: backlinkContext(record.content, link.line) }) }));
    return { path: note.path, content: note.content, hash: note.hash, readOnly: note.readOnly, view: note.parsed.view, links: note.links, anchors: note.parsed.anchors, properties: note.parsed.properties, backlinks: shown, totalBacklinks: backlinks.length };
  }

  /**
   * 关系图谱。界面上的图谱画全库（whole，2026-11-05 用户定：和 Obsidian 一样一张图画全部）；
   * 模型调用时按 maxGraphNodes 分页，免得一次拿到上千个点把对话塞满。
   */
  async graph(args, signal, { whole = false } = {}) {
    if (typeof (args.query ?? '') !== 'string' || (args.query || '').length > 200) fail('QUERY', '搜索词最长 200 字');
    const records = await this.index(signal);
    const pairs = new Map(), missing = new Map(), missingSources = new Map();
    for (const record of records) for (const link of record.links) {
      const target = link.path || link.missingId;
      if (!target) continue;
      if (link.missingId) {
        const node = missing.get(target) || { kind: 'missing', path: target, title: link.missingTitle, sources: [] };
        const seen = missingSources.get(target) || new Set(), sourceKey = JSON.stringify([record.path, link.line]);
        if (!seen.has(sourceKey)) node.sources.push({ path: record.path, title: record.title, line: link.line });
        seen.add(sourceKey); missingSources.set(target, seen);
        missing.set(target, node);
      }
      pairs.set(JSON.stringify([record.path, target]), { source: record.path, target });
    }
    // 员工在界面上看的全库图（2026-11-10 起）：什么都不替员工藏，归档、模板、没有连线的都给，
    // 另带建立日期、标签和附件，界面按图谱设置自己筛选、上色、播放生长动画。模型调用照旧分页、照旧藏。
    const full = whole && !args.path;
    const extra = record => full ? { created: record.created, tags: record.tags, attachments: [...new Set(record.links.filter(link => link.status === 'attachment').map(link => link.target))].slice(0, 50) } : {};
    const allNodes = [...records.map(record => ({ kind: 'note', path: record.path, title: record.title, readOnly: record.readOnly, aliases: record.aliases, ...extra(record) })), ...missing.values()];
    // 连接度来自完整索引，不随筛选或分页改变；重复、双向和同篇引用不增加邻居数。
    const neighbors = new Map(allNodes.map(record => [record.path, new Set()]));
    for (const edge of pairs.values()) {
      abort(signal);
      if (edge.source === edge.target) continue;
      neighbors.get(edge.source).add(edge.target);
      neighbors.get(edge.target).add(edge.source);
    }
    let selected = new Set(allNodes.map(record => record.path)), hidden;
    if (args.path) {
      const center = notePath(() => readableName(args.path), readRule);
      if (!selected.has(center)) fail('NOT_FOUND', '当前笔记已不存在，请回读后继续');
      selected = new Set([center]);
      for (const edge of pairs.values()) if (edge.source === center || edge.target === center) { selected.add(edge.source); selected.add(edge.target); }
    } else if (!full) {
      // 模型调用的全库图照第二大脑的 Obsidian 图谱（2026-10-30）：不画归档和模板，也不画在图上没有连线的笔记；
      // 当前笔记关系图不藏。藏了多少篇写进结果，界面和模型都不会把这张图当成全部。
      hidden = { archive: 0, templates: 0, orphans: 0 };
      for (const node of allNodes) {
        if (node.kind !== 'note') continue;
        const group = node.path.startsWith('90-归档/') ? 'archive' : node.path.startsWith('00-系统/模板/') ? 'templates' : '';
        if (group) { selected.delete(node.path); hidden[group]++; }
      }
      const linked = new Set();
      for (const edge of pairs.values()) if (edge.source !== edge.target && selected.has(edge.source) && selected.has(edge.target)) { linked.add(edge.source); linked.add(edge.target); }
      for (const node of allNodes) if (selected.has(node.path) && !linked.has(node.path)) { selected.delete(node.path); if (node.kind === 'note') hidden.orphans++; }
    }
    const query = (args.query || '').trim().toLocaleLowerCase();
    const filtered = allNodes.filter(record => selected.has(record.path) && (!query || `${record.path} ${record.title} ${(record.aliases || []).join(' ')}`.toLocaleLowerCase().includes(query)));
    const offset = args.offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0) fail('OFFSET', '图谱分页位置无效');
    const nodes = filtered.slice(offset, whole ? undefined : offset + this.limits.maxGraphNodes).map(({ aliases, ...node }) => ({ ...node, degree: neighbors.get(node.path).size }));
    const visible = new Set(nodes.map(node => node.path));
    const allEdges = [...pairs.values()].filter(edge => selected.has(edge.source) && selected.has(edge.target));
    const edges = allEdges.filter(edge => visible.has(edge.source) && visible.has(edge.target));
    return { version: 2, nodes, edges, total: filtered.length, offset, truncated: nodes.length < filtered.length, omittedEdges: allEdges.length - edges.length, unresolved: records.reduce((sum, record) => sum + record.links.filter(link => !['resolved', 'attachment'].includes(link.status)).length, 0), ...(hidden ? { hidden } : {}) };
  }

  /**
   * 知识积累的总览（2026-11-11）：全部笔记的名字、别名和建立日期（快速切换用），每个标签用在几篇、
   * 每个属性出现在几篇（右栏“标签”“属性”用）。只给员工的界面用；归档、模板也算，和关系图谱一样什么都不藏。
   */
  async overview(signal) {
    const records = await this.index(signal);
    const tags = new Map(), properties = new Map();
    const notes = records.map(record => {
      abort(signal);
      for (const tag of record.tags) {
        const entry = tags.get(tag) || { name: tag, count: 0, notes: [] };
        entry.count += 1;
        if (entry.notes.length < 50) entry.notes.push(record.path);
        tags.set(tag, entry);
      }
      for (const { key } of record.parsed.properties || []) properties.set(key, (properties.get(key) || 0) + 1);
      return { path: record.path, title: record.title, aliases: record.aliases.slice(0, 20), created: record.created };
    });
    const byCount = (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh');
    return { notes, tags: [...tags.values()].sort(byCount), properties: [...properties].map(([name, count]) => ({ name, count })).sort(byCount) };
  }

  async validate(signal) {
    const records = await this.index(signal);
    const issues = [];
    const titles = new Map();
    for (const record of records) {
      abort(signal);
      const name = record.path;
      try {
        const meta = !name.includes('/') ? { title: record.title } : validateNote(record.content, name);
        if (!name.startsWith('90-归档/')) {
          if (titles.has(meta.title)) issues.push(`重名主文件：${titles.get(meta.title)} 与 ${name}`);
          titles.set(meta.title, name);
        }
        for (const link of record.links) if (!['resolved', 'attachment'].includes(link.status)) issues.push(`${name}：${link.kind === 'markdown' ? '失效 Markdown 链接' : '失效知识链接'} ${link.target}（${link.status}）`);
      } catch (error) { issues.push(`${name}：${error.message}`); }
      if (issues.length >= this.limits.maxResults) break;
    }
    // 文风只提示，不算出错：按规则里的用词表数日记、任务记录、知识笔记这些员工自己的笔记。
    const rules = records.find(record => record.path === '00-系统/规则/知识库规则.md');
    const words = rules ? styleWords(rules.content) : [];
    const flagged = [];
    if (words.length) {
      for (const record of records) {
        abort(signal);
        if (!record.path.includes('/') || styleSkipped.some(prefix => record.path.startsWith(prefix))) continue;
        let body;
        try { ({ body } = frontmatter(record.content)); } catch { continue; }
        const hits = styleHits(body, words);
        if (Object.keys(hits).length) flagged.push({ path: record.path, words: hits });
      }
    }
    return {
      valid: issues.length === 0, issues: issues.slice(0, this.limits.maxResults), notes: records.length,
      style: { words: words.length, total: flagged.length, notes: flagged.slice(0, this.limits.maxResults) },
    };
  }

  async settings() {
    await this.requireReady();
    return parseVaultJson((await this.readInternal('.whalewing/settings.json')).content, 'CONFIG', '知识库配置文件（settings.json）已损坏');
  }

  async updateSettings(update, signal) {
    return this.locked(async () => {
      const current = await this.settings();
      const next = await update(current);
      const serialized = JSON.stringify(next, null, 2) + '\n';
      // 来源覆盖增长须在同一读写限额内；先拒收，避免提交后连原配置也读不回。
      if (Buffer.byteLength(serialized) > this.fileByteLimit('.whalewing/settings.json')) fail('SIZE', '来源覆盖配置超过当前读取容量；原配置保持，请调整容量后从原覆盖位置继续');
      await this.atomic('.whalewing/settings.json', serialized, signal);
      return next;
    }, signal);
  }
}
