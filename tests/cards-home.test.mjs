// 每日阅读首页（2026-11-14 改版）在员工眼前的样子和几条主要流程：头条怎么选、存一条、告诉它想看什么、回顾；
// 以及首页用到的几个算法（怎么排、认是哪一条、逐级收紧、鲸翼的用法怎么轮、划线怎么认位置）。真的界面排版在 e2e/specs/reading.test.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './client-fixture.mjs';
import { parts } from '../features/index.js';
import { defaultNewsField } from '../features/cards/news.js';
import { tipIndex } from '../features/cards/tip-index.js';
import { arrange, newsKey, tipKey, tipOf, fitRegion, tabsBelow, newsIssueDate, resolveNewsPlan, resolveNewsTodayState } from '../features/cards/home.js';
import { usageTips, usageOfDay } from '../features/cards/usage-tips.js';
import { locate } from '../features/cards/highlights.js';
import { zh, en } from '../features/cards/client-presentation.js';

const ok = value => ({ ok: true, value });
const source = defaultNewsField.sources[0];
/** 一期新格式的日报：related 是写了关联的那几条的序号。 */
function report({ fieldId = defaultNewsField.id, fieldName = 'AI 与科技', date = '2026-10-12', items = 4, personal = false, related = [], week } = {}) {
  const cutoff = `${date}T00:00:00.000Z`;
  return { fieldId, fieldName, fieldRevision: 1, start: new Date(Date.parse(cutoff) - 86400000).toISOString(), cutoff, sessionId: 'news-session', completedAt: cutoff, status: 'complete', coverage: '按实际订阅覆盖',
    sourceStatus: [{ ...source, status: 'ok', candidates: items }], ...(personal ? { personal: true } : {}), ...(week ? { week } : {}),
    items: Array.from({ length: items }, (_, i) => ({ category: 'model', label: 'official', title: `${fieldName} 第 ${i + 1} 条`, link: `https://example.org/news/${i}`, brief: `第 ${i + 1} 条的说明`, relevance: related.includes(i) ? `第 ${i + 1} 条和你有关` : '', eventKey: `${fieldId}-${date}-${i}`,
      sources: [{ id: String(i).padStart(64, 'a'), title: `原文 ${i + 1}`, url: `https://example.org/news/${i}`, publishedAt: '2026-10-11T06:00:00.000Z', eventTime: null, collectedAt: cutoff, excerpt: '有限摘要', source }] })) };
}
const home = (reports = []) => ({ reports, learning: { date: '2026-10-12', total: 0, daily: 0, books: [], tip: null, tipRecent: [], tipField: { name: 'AI 使用技巧', enabled: true, deleted: false } } });
const settings = { personal: true, diary: false, usage: true, weekly: true, review: 2 };
const readingHome = (extra = {}) => ({ date: '2026-10-12', settings, review: [], byBook: {}, counts: { highlights: 0, captures: 0 }, lastWeek: { highlights: 0, captures: 0 }, captures: [], ...extra });
const highlight = (id, text, extra = {}) => ({ id: `0000000${id}-0000-4000-8000-000000000000`, book: '11111111-1111-4111-8111-111111111111', bookTitle: '把话说短', chapter: 3, chapterTitle: '先说结论', text, before: '', note: '', at: '2026-10-10T02:00:00.000Z', seen: [], ...extra });

function nodes(tree) {
  if (tree === null || tree === undefined || tree === false) return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}
const textOf = node => nodes(node).length ? [node.props?.children].flat(Infinity).map(child => typeof child === 'object' ? textOf(child) : child === false || child === null || child === undefined ? '' : String(child)).join('') : '';
const classed = (tree, name) => nodes(tree).filter(node => String(node.props?.className ?? '').split(' ').includes(name));
const byText = (tree, type, label) => { const found = nodes(tree).find(node => node.type === type && textOf(node).trim() === label); assert.ok(found, `${type}「${label}」存在`); return found; };
// 副作用在渲染时登记：先渲染、再执行副作用、等它的请求回来，重复几轮直到稳定。
const settle = async f => { for (let i = 0; i < 4; i++) { f.render(); f.flushEffects(); await new Promise(setImmediate); } return f.render(); };
/** 进每日阅读首页，等首页和划线、设置都读回来。 */
async function open(overrides) {
  const f = await fixture(overrides);
  await byText(f.render(), 'button', '每日阅读').props.onClick();
  return { f, tree: await settle(f) };
}

test('今天这一期没生成出来：照实说原因，能现在重新生成一期；发出去以后显示正在整理', async () => {
  const delivery = { scheduledAt: '2026-10-12T00:00:00.000Z', deliveredAt: '2026-10-12T00:00:01.000Z', messageId: 'm1' };
  const task = status => ({ id: 'news-1', kind: 'daily', title: '每日资讯', prompt: '每日资讯', scheduledAt: '2026-10-13T00:00:00.000Z', time: '08:00:00', timeZone: 'Asia/Shanghai', sessionId: 'whalewing-news-1', status: 'active', purpose: 'news', displayPrompt: '每日资讯', lastDelivery: delivery,
    lastRun: { ...delivery, status, ...(status === 'error' ? { error: { code: 'QUOTA', message: 'Insufficient balance', status: 402 } } : {}) } });
  let state = 'error';
  const ran = [];
  const { f, tree } = await open({ news: async input => ok(input.action === 'home' ? home() : { fields: [] }), reading: async () => ok({ home: readingHome() }), automation: async input => {
    if (input.action === 'catalog') return ok({ available: true, tasks: [task(state)], legacyTasks: [], issues: [] });
    if (input.action === 'run') { ran.push(input); state = 'waiting'; return ok({ id: input.id, ran: true }); }
    throw new Error('unexpected automation action ' + input.action);
  } });
  const notice = classed(tree, 'ww-read-today')[0];
  assert.ok(textOf(notice).includes('本期日报未能生成：模型的余额或额度用完了'), textOf(notice));
  assert.equal(textOf(notice).includes('尚未生成'), false, '失败了不再写“尚未生成”');
  await byText(notice, 'button', '现在生成一期').props.onClick();
  const after = await settle(f);
  assert.deepEqual(ran, [{ action: 'run', sessionId: 'whalewing-news-1', id: 'news-1' }]);
  assert.ok(textOf(classed(after, 'ww-read-today')[0]).includes('正在整理今天这一期'));
  f.unmount();
  // 新装当天还没跑过：照旧说几点整理，也能手动生成一期。
  const fresh = await open({ news: async input => ok(input.action === 'home' ? home() : { fields: [] }), reading: async () => ok({ home: readingHome() }), automation: async input => {
    if (input.action === 'catalog') { const { lastDelivery: _d, lastRun: _r, ...rest } = task('error'); return ok({ available: true, tasks: [rest], legacyTasks: [], issues: [] }); }
    throw new Error('unexpected automation action ' + input.action);
  } });
  const blank = classed(fresh.tree, 'ww-read-today')[0];
  assert.ok(textOf(blank).includes('今日日报尚未生成'));
  byText(blank, 'button', '现在生成一期');
  fresh.f.unmount();
});

test('首页排法：照员工情况挑的一期把第一条写了关联的提到最前，其余顺序不变；不是的保持原样；超过 8 条只留前 8 条', () => {
  const personal = report({ items: 5, personal: true, related: [2, 4] });
  assert.deepEqual(arrange(personal).map(item => item.title), [3, 1, 2, 4, 5].map(n => `AI 与科技 第 ${n} 条`));
  assert.deepEqual(arrange(report({ items: 3, personal: true })).map(item => item.title), [1, 2, 3].map(n => `AI 与科技 第 ${n} 条`), '都没写关联就不动');
  assert.deepEqual(arrange(report({ items: 3, related: [2] })).map(item => item.title), [1, 2, 3].map(n => `AI 与科技 第 ${n} 条`), '不是照员工情况挑的不动');
  assert.equal(arrange(report({ items: 12 })).length, 8);
});

test('存一条认是哪一条：资讯按领域、期次和事件，技巧按期次和第几条；首页技巧和后端同一个算法', () => {
  const value = report({ items: 3 });
  assert.equal(newsKey(value, value.items[1]), 'news:ai-technology:2026-10-12T00:00:00.000Z:ai-technology-2026-10-12-1');
  const tips = report({ fieldId: 'ai-tips', fieldName: 'AI 使用技巧', items: 3 }), tip = tipOf(tips);
  assert.equal(tip.index, tipIndex('2026-10-12', 3));
  assert.equal(tip.title, `AI 使用技巧 第 ${tip.index + 1} 条`);
  assert.equal(tipKey(tip), `tip:2026-10-12T00:00:00.000Z:${tip.index}`);
  assert.equal(tipOf(report({ items: 0 })), null); assert.equal(tipOf(undefined), null);
});

test('放不下逐级收紧：从第 0 级试起，收到放得下为止；第 3 级还放不下就到第 4 级，让这一块里的列表自己滚', () => {
  const region = need => ({ dataset: {}, clientHeight: 400, get scrollHeight() { return need[Number(this.dataset.d)]; } });
  assert.equal(fitRegion(region([380, 380, 380, 380, 380])), 0);
  assert.equal(fitRegion(region([460, 430, 400, 380, 380])), 2);
  assert.equal(fitRegion(region([460, 440, 420, 400, 400])), 3);
  assert.equal(fitRegion(region([900, 800, 700, 600, 400])), 4, '收到最紧还放不下，改成列表自己滚');
  assert.equal(tabsBelow, 780);
});

test('鲸翼的用法：每条去的功能都是真有的页签或“全部功能”，编号不重复；每天轮一条，“换一条”接着往下', () => {
  const tabs = new Set(parts.filter(feature => feature.tab).map(feature => feature.id));
  for (const tip of usageTips) {
    assert.ok(tip.feature === 'launcher' || tabs.has(tip.feature), `${tip.id} 去的功能 ${tip.feature} 存在`);
    assert.ok(tip.title.length <= 30 && tip.how.length <= 80 && tip.where, `${tip.id} 一句标题、一两句做法`);
    assert.doesNotMatch(tip.title + tip.how, /卡片设置|今日学习|个人知识|工具台/, '不用已经废止的名字');
  }
  assert.equal(new Set(usageTips.map(tip => tip.id)).size, usageTips.length);
  const days = Array.from({ length: usageTips.length }, (_, i) => usageOfDay(new Date(Date.UTC(2026, 10, 14 + i)).toISOString().slice(0, 10)).id);
  assert.equal(new Set(days).size, usageTips.length, '一轮里每条各出现一次');
  assert.equal(usageOfDay('2026-11-14', 1).id, usageOfDay('2026-11-15').id);
  assert.equal(usageOfDay('2026-11-14', usageTips.length).id, usageOfDay('2026-11-14').id);
});

test('划线认位置：同一句在本章出现几次时，挑前面几个字对得上的那一处；对不上用第一处；这一章没有这句就不画', () => {
  const text = '先说结论。很多人不这样做。先说结论。最后再说一遍。';
  assert.equal(locate(text, { text: '先说结论。', before: '' }), 0);
  assert.equal(locate(text, { text: '先说结论。', before: '不这样做。' }), 13);
  assert.equal(locate(text, { text: '先说结论。', before: '别处的字' }), 0);
  assert.equal(locate(text, { text: '书里没有的话', before: '' }), -1);
});

test('首页：四块是今日资讯、今日一招、接着读、回顾；照员工情况挑的一期，头条是第一条写了关联的并写“和你的关系”，有关的快讯标“和你有关”', async () => {
  const { f, tree } = await open({ news: async () => ok(home([report({ personal: true, related: [1, 3] })])), reading: async () => ok({ home: readingHome() }) });
  assert.deepEqual(classed(tree, 'ww-read-head').map(head => textOf(nodes(head).find(node => node.type === 'h3'))), ['今日资讯', '今日一招', '接着读', '回顾']);
  const lead = classed(tree, 'ww-read-lead')[0];
  assert.equal(textOf(classed(lead, 'ww-read-lead-t')[0]), 'AI 与科技 第 2 条');
  assert.equal(textOf(classed(lead, 'ww-read-rel')[0]), '和你的关系第 2 条和你有关');
  const rows = classed(tree, 'ww-read-q');
  assert.deepEqual(rows.map(row => textOf(classed(row, 'ww-read-q-t')[0])), [1, 3, 4].map(n => `AI 与科技 第 ${n} 条`));
  assert.deepEqual(rows.map(row => classed(row, 'ww-read-tag-me').map(textOf)), [[], [], ['和你有关']]);
  assert.equal(textOf(classed(tree, 'ww-pagehead')[0]).includes('本期 4 条资讯 · 已读 0 条 · 已剪藏 0 条 · 划线 0 条'), true);
  assert.equal(JSON.stringify(tree).includes('卡片设置') || JSON.stringify(tree).includes('今日学习'), false, '旧名字不再出现');
  f.unmount();
});

test('存一条：点头条的“存一条”弹出居中小弹窗，写一句为什么存后提交，请求里带这一条的标题、说明、链接和这句话；存好后按钮变“已存”', async () => {
  const value = report({ items: 2 });
  let captures = [];
  const { f, tree } = await open({ news: async () => ok(home([value])), reading: async input => {
    if (input.action === 'home') return ok({ home: readingHome({ captures, counts: { highlights: 0, captures: captures.length } }) });
    if (input.action === 'capture') { const capture = { key: input.key, path: '10-收件箱/网页 - AI 与科技 第 1 条.md', name: '网页 - AI 与科技 第 1 条', at: '2026-10-12T02:00:00.000Z' }; captures = [capture]; return ok({ capture }); }
    throw new Error('unexpected reading action ' + input.action);
  } });
  byText(classed(tree, 'ww-read-lead')[0], 'button', '剪藏到收件箱').props.onClick();
  let dialog = f.render();
  assert.ok(JSON.stringify(dialog).includes('剪藏到收件箱'), '弹窗标题');
  const input = nodes(dialog).find(node => node.type === 'input' && node.props.placeholder === '例如：下周核对交付表时参考');
  input.props.onChange({ target: { value: ' 下周周会上试试 ' } });
  dialog = f.render();
  await nodes(dialog).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  const sent = f.calls.filter(([kind, item]) => kind === 'reading' && item.action === 'capture').map(([, item]) => item);
  assert.deepEqual(sent, [{ action: 'capture', key: newsKey(value, value.items[0]), title: 'AI 与科技 第 1 条', brief: '第 1 条的说明', url: 'https://example.org/news/0', why: '下周周会上试试' }]);
  const after = await settle(f), text = JSON.stringify(after);
  assert.ok(text.includes('已剪藏到知识积累收件箱：《网页 - AI 与科技 第 1 条》') && text.includes('打开知识积累'), '右上角提示带“打开知识积累”');
  assert.equal(textOf(nodes(classed(after, 'ww-read-lead')[0]).find(node => node.type === 'button' && node.props['aria-pressed'] === true)), '已剪藏');
  assert.ok(textOf(classed(after, 'ww-pagehead')[0]).includes('已剪藏 1 条'));
  f.unmount();
});

test('告诉它想看什么：小弹窗里说明这一期怎么挑的，写的那句话追加到这个领域关注描述的末尾再保存；关注描述写满时不保存并说明', async () => {
  const field = { ...defaultNewsField, revision: 3, focus: '每天的 AI 大事' };
  let saved = null;
  const listed = () => ok({ fields: [saved ?? field], historyFields: [], defaults: defaultNewsField, window: { start: '2026-10-11T00:00:00.000Z', cutoff: '2026-10-12T00:00:00.000Z' }, errors: {}, limits: { maxFields: 21, maxResponseBytes: 1024, maxBodyChars: 1024, maxCandidates: 10, deadlineMs: 1000, receiptMs: 1000 }, schedules: [], dependencies: { scheduleAvailable: true, issues: [], collection: 'rss', model: '默认模型' } });
  const { f, tree } = await open({ reading: async () => ok({ home: readingHome() }), news: async input => {
    if (input.action === 'home') return ok(home([report({ personal: true, related: [0] })]));
    if (input.action === 'list') return listed();
    if (input.action === 'save') { saved = { ...input.field, id: input.id, revision: input.expectedRevision + 1, deleted: false }; return ok({ field: saved }); }
    throw new Error('unexpected news action ' + input.action);
  } });
  byText(tree, 'button', '个性化推荐已开启').props.onClick();
  let dialog = f.render();
  assert.ok(JSON.stringify(dialog).includes('本期已按你的《关于我》进行筛选和排序'));
  nodes(dialog).find(node => node.type === 'input' && node.props.placeholder === '例如：多关注排产、质检相关动态').props.onChange({ target: { value: '多来点排产' } });
  dialog = f.render();
  await nodes(dialog).filter(node => node.type === 'form').at(-1).props.onSubmit({ preventDefault() {} });
  assert.equal(saved.focus, '每天的 AI 大事\n另外想多看：多来点排产');
  assert.equal(saved.revision, 4);
  assert.ok(JSON.stringify(f.render()).includes('已保存关注偏好，已追加到“AI 与科技”的关注描述，下一期开始生效'));
  // 反例：关注描述已经快写满，再加就超过 2000 字。
  saved = { ...saved, focus: '满'.repeat(1998) };
  const calls = f.calls.filter(([kind, item]) => kind === 'news' && item.action === 'save').length;
  byText(f.render(), 'button', '个性化推荐已开启').props.onClick();
  nodes(f.render()).find(node => node.type === 'input' && node.props.placeholder === '例如：多关注排产、质检相关动态').props.onChange({ target: { value: '再多一点' } });
  await nodes(f.render()).filter(node => node.type === 'form').at(-1).props.onSubmit({ preventDefault() {} });
  assert.equal(f.calls.filter(([kind, item]) => kind === 'news' && item.action === 'save').length, calls, '没有保存');
  assert.ok(JSON.stringify(f.render()).includes('“AI 与科技”的关注描述已达 2000 字上限，请到阅读设置整理后再添加'));
  f.unmount();
});

test('回顾：到期的划线一次显示一条、能翻；点“看过了”告诉后端并换成剩下的；没有划线时说明怎么划', async () => {
  let review = [highlight(1, '结论是一句能单独成立的话。', { note: '写不出结论先别汇报' }), highlight(2, '一个数字顶得上三句形容。')];
  const { f, tree } = await open({ news: async () => ok(home()), reading: async input => {
    if (input.action === 'home') return ok({ home: readingHome({ review, counts: { highlights: 2, captures: 0 } }) });
    if (input.action === 'looked') { review = review.filter(item => item.id !== input.id); return ok({ review }); }
    throw new Error('unexpected reading action ' + input.action);
  } });
  const pane = () => classed(f.render(), 'ww-read-rv')[0];
  assert.ok(textOf(pane()).includes('历史划线 · 今日待回顾 2 条'));
  assert.equal(classed(pane(), 'ww-read-quote').length, 1, '一次显示一条');
  assert.equal(textOf(nodes(pane()).find(node => node.type === 'blockquote')), '结论是一句能单独成立的话。');
  assert.equal(textOf(classed(pane(), 'ww-read-mine')[0]), '我的批注：写不出结论先别汇报');
  assert.equal(textOf(classed(pane(), 'ww-read-from')[0]), '《把话说短》第 4 章 · 10/10划线');
  nodes(pane()).find(node => node.type === 'button' && node.props['aria-label'] === '下一条').props.onClick();
  assert.equal(textOf(nodes(pane()).find(node => node.type === 'blockquote')), '一个数字顶得上三句形容。');
  await byText(pane(), 'button', '看过了').props.onClick();
  assert.deepEqual(f.calls.filter(([kind, item]) => kind === 'reading' && item.action === 'looked').map(([, item]) => item.id), [review[0] ? highlight(2, '').id : null].filter(Boolean));
  await settle(f);
  assert.equal(textOf(nodes(pane()).find(node => node.type === 'blockquote')), '结论是一句能单独成立的话。', '剩下的那一条');
  f.unmount();
  const empty = await open({ news: async () => ok(home()), reading: async () => ok({ home: readingHome() }) });
  assert.ok(textOf(classed(empty.tree, 'ww-read-rv')[0]).includes('暂无划线记录。阅读电子书时选中文本即可划线，后续将按间隔推送至此回顾。'));
  empty.f.unmount();
});

test('划线和阅读设置没读出来时：首页照常显示，页头说明没读出来，“存一条”先不能点，回顾那一块不显示', async () => {
  const { f, tree } = await open({ news: async () => ok(home([report({ items: 2 })])), reading: async () => ({ ok: false, error: { code: 'READING_STORAGE', message: '记录文件已损坏', details: {} } }) });
  assert.ok(textOf(classed(tree, 'ww-pagehead')[0]).includes('划线和阅读设置未能读取'));
  assert.equal(byText(classed(tree, 'ww-read-lead')[0], 'button', '剪藏到收件箱').props.disabled, true);
  assert.equal(classed(tree, 'ww-read-rv').length, 0);
  assert.equal(classed(tree, 'ww-read-q').length, 1, '资讯照常显示');
  f.unmount();
});

test('新加的词条都有中文，开关的说明写清楚把什么交给谁', () => {
  for (const key of ['homeNews', 'homeTip', 'homeBook', 'homeReview', 'homeSaveHelp', 'markPanelHelp', 'readingPersonalHelp', 'readingDiaryHelp', 'readingUsageHelp', 'readingWeeklyHelp', 'readingReviewHelp']) assert.ok(zh[key]?.trim(), key);
  assert.equal(zh.newsSettings, '阅读设置');
  assert.match(zh.readingPersonalHelp, /将《关于我》正文发送给你在 DSH 中配置的对话模型/);
  assert.match(zh.readingPersonalHelp, /不会发往其他位置/);
  assert.match(zh.markPanelHelp, /划线原文保留在每日阅读中，不复制进知识库/);
});

// 2026-11-14 真模型跑的那一期：AI 使用技巧这一期模型交了空的，首页技巧卡还写“今天的技巧 08:00 后整理好”。
test('今日一招：今天的技巧这一期已经整理过但一条都没挑出来时，卡上照实说今天没有，并按真实计划状态说明下次整理方式', async () => {
  const activeNewsTask = (time = '08:00:00') => ({
    id: 'news-1', kind: 'daily', title: '每日资讯', prompt: '每日资讯', scheduledAt: '2026-10-13T00:00:00.000Z',
    time, timeZone: 'Asia/Shanghai', sessionId: 'whalewing-news-1', status: 'active', purpose: 'news', displayPrompt: '每日资讯',
  });
  const catalogWith = tasks => async input => {
    if (input.action === 'catalog') return ok({ available: true, tasks, legacyTasks: [], issues: [] });
    throw new Error('unexpected automation action ' + input.action);
  };
  const waiting = await open({ news: async input => ok(input.action === 'home' ? home() : { fields: [] }), automation: catalogWith([activeNewsTask('08:00:00')]) });
  const card = tree => classed(tree, 'ww-read-tipcard')[0];
  assert.ok(textOf(card(waiting.tree)).includes('今天的技巧按「每天 08:00」随每日资讯整理'), textOf(card(waiting.tree)));
  waiting.f.unmount();

  const emptyHome = home();
  emptyHome.learning.tipRecent = [{ date: '2026-10-12', cutoff: '2026-10-12T00:00:00.000Z', count: 0, status: 'partial' }, { date: '2026-10-11', cutoff: '2026-10-11T00:00:00.000Z', count: 3, status: 'complete' }];
  const empty = await open({ news: async input => ok(input.action === 'home' ? emptyHome : { fields: [] }), automation: catalogWith([activeNewsTask('09:30:00')]) });
  const text = textOf(card(empty.tree));
  assert.ok(text.includes('今天没有可照着做的技巧') && text.includes('下次按「每天 09:30」再整理'), text);
  assert.equal(text.includes('明天 08:00'), false);
  byText(card(empty.tree), 'button', '往期');
  empty.f.unmount();

  // 暂停态下今日为空：不再说“明天 08:00 再整理”。
  const pausedEmpty = await open({
    news: async input => ok(input.action === 'home' ? emptyHome : { fields: [] }),
    automation: catalogWith([{ ...activeNewsTask('08:00:00'), status: 'paused' }]),
  });
  const pausedText = textOf(card(pausedEmpty.tree));
  assert.ok(pausedText.includes('今天没有可照着做的技巧') && pausedText.includes('每日资讯当前未在自动运行'), pausedText);
  assert.equal(pausedText.includes('08:00'), false);
  pausedEmpty.f.unmount();

  // 昨天那一期为空、今天的还没出：显示真实计划时间。
  const yesterday = home();
  yesterday.learning.tipRecent = [{ date: '2026-10-11', cutoff: '2026-10-11T00:00:00.000Z', count: 0, status: 'empty' }];
  const still = await open({ news: async input => ok(input.action === 'home' ? yesterday : { fields: [] }), automation: catalogWith([activeNewsTask('08:00:00')]) });
  assert.ok(textOf(card(still.tree)).includes('今天的技巧按「每天 08:00」随每日资讯整理'));
  still.f.unmount();
});

test('回归 B1：书架划线 offsetOf 落在元素节点且与前一段文字末尾重合（comparePoint === 0）时正确计入该段长度', async () => {
  const { offsetOf } = await import('../features/cards/highlights.js');
  const first = { data: '你好世界' }, second = { data: '继续正文' };
  const flow = { nodes: [first, second], starts: [0, 4], text: '你好世界继续正文' };
  // 模拟浏览器选区落点在 first 与 second 之间：comparePoint(first, 4) === 0，comparePoint(second, 4) === 1。
  const container = {
    ownerDocument: {
      createRange: () => ({
        setStart() {},
        collapse() {},
        comparePoint: node => (node === first ? 0 : 1),
      }),
    },
  };
  assert.equal(offsetOf(flow, container, 1), 4);
});

test('资讯分期在 07:30 和 08:00 北京时间分别验收：提前执行对应上一期且展示实际执行时间，不把上一期当成今天', async () => {
  const { newsWindow } = await import('../features/cards/news.js');
  // 北京时间 2026-10-12 07:30 = UTC 2026-10-11T23:30:00.000Z → 仍属 2026-10-11 期
  const at0730 = '2026-10-11T23:30:00.000Z';
  // 北京时间 2026-10-12 08:00 = UTC 2026-10-12T00:00:00.000Z → 属于 2026-10-12 期
  const at0800 = '2026-10-12T00:00:00.000Z';
  assert.equal(newsWindow(Date.parse(at0730)).cutoff, '2026-10-11T00:00:00.000Z');
  assert.equal(newsWindow(Date.parse(at0800)).cutoff, '2026-10-12T00:00:00.000Z');
  assert.equal(newsIssueDate(at0730), '2026-10-11');
  assert.equal(newsIssueDate(at0800), '2026-10-12');

  const format = {
    day: value => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(value)),
    time: value => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value)),
  };
  const prevReport = report({ date: '2026-10-11', items: 2 });
  const todayReport = report({ date: '2026-10-12', items: 2 });

  // 07:30 跑完并生成了上一期（10/11）：不能当成 10/12 已生成，也不误报“今天跑完没交日报”，而是说明 07:30 对应 10/11 期并保留真实计划态。
  const earlyDone = resolveNewsTodayState({
    back: null, shown: prevReport, today: '2026-10-12',
    newsRun: { scheduledAt: at0730, deliveredAt: at0730, status: 'completed' }, format,
  });
  assert.deepEqual(earlyDone, { kind: 'early', time: '07:30', issue: '2026-10-11', plan: { state: 'loading', schedule: '' } });

  // 07:30 跑失败：标 early_failed，对应 10/11 期。
  const earlyFailed = resolveNewsTodayState({
    back: null, shown: prevReport, today: '2026-10-12',
    newsRun: { scheduledAt: at0730, deliveredAt: at0730, status: 'error', error: { code: 'QUOTA', message: 'Insufficient balance', status: 402 } }, format,
  });
  assert.equal(earlyFailed.kind, 'early_failed');
  assert.equal(earlyFailed.time, '07:30');
  assert.equal(earlyFailed.issue, '2026-10-11');

  // 08:00 跑完且交出今日（10/12）日报：todayState 为 null（今日期次已出）。
  assert.equal(resolveNewsTodayState({
    back: null, shown: todayReport, today: '2026-10-12',
    newsRun: { scheduledAt: at0800, deliveredAt: at0800, status: 'completed' }, format,
  }), null);

  // 08:00 跑完但没交出今日日报：标 missing 且时间 08:00、期次 2026-10-12。
  assert.deepEqual(resolveNewsTodayState({
    back: null, shown: prevReport, today: '2026-10-12',
    newsRun: { scheduledAt: at0800, deliveredAt: at0800, status: 'completed' }, format,
  }), { kind: 'missing', time: '08:00', issue: '2026-10-12', plan: { state: 'loading', schedule: '' } });

  // 界面渲染：07:30 跑完、展示昨天 10/11 期时，首页区分“资讯按北京时间 08:00 分期”和真实执行计划“每天 07:30”，且不把昨天当成今天。
  const task0730 = { id: 'news-1', kind: 'daily', title: '每日资讯', prompt: '每日资讯', scheduledAt: '2026-10-12T23:30:00.000Z', time: '07:30:00', timeZone: 'Asia/Shanghai', sessionId: 'whalewing-news-1', status: 'active', purpose: 'news', displayPrompt: '每日资讯',
    lastDelivery: { scheduledAt: at0730, deliveredAt: at0730, messageId: 'm-0730' },
    lastRun: { scheduledAt: at0730, deliveredAt: at0730, messageId: 'm-0730', status: 'completed' } };
  const { f, tree } = await open({
    news: async () => ok(home([prevReport])),
    reading: async () => ok({ home: readingHome() }),
    automation: async input => input.action === 'catalog' ? ok({ available: true, tasks: [task0730], legacyTasks: [], issues: [] }) : ok({}),
  });
  const notice = classed(tree, 'ww-read-today')[0];
  assert.equal(notice.props['data-kind'], 'early');
  assert.ok(textOf(notice).includes('07:30') && textOf(notice).includes('10/11 期'), textOf(notice));
  assert.ok(textOf(notice).includes('资讯按北京时间 08:00 分期') && textOf(notice).includes('当前计划：每天 07:30'), textOf(notice));
  assert.equal(textOf(notice).includes('今天这一期 08:00 后生成'), false, '07:30 计划不再谎称 08:00 后自动生成');
  assert.ok(textOf(classed(tree, 'ww-pagehead')[0]).includes('本期尚未生成，当前显示 10/11 期'));
  f.unmount();
});

test('每日阅读首页统一读取真实任务状态并区分执行时间与 08:00 分期：暂停/改时间/已结束/未启用/待核对/不可用/读取失败均不再写死 08:00 自动整理', async () => {
  const baseTask = (extra = {}) => ({
    id: 'news-1', kind: 'daily', title: '每日资讯', prompt: '每日资讯', scheduledAt: '2026-10-13T01:30:00.000Z',
    time: '09:30:00', timeZone: 'Asia/Shanghai', sessionId: 'whalewing-news-1', status: 'active', purpose: 'news', displayPrompt: '每日资讯',
    ...extra,
  });
  const tipCardOf = tree => classed(tree, 'ww-read-tipcard')[0];

  // 1) DSH 暂停每日资讯后：首页今日资讯与今日一招均如实显示已暂停，不再提示每天 08:00 自动整理；仍可手动补跑并给出暂停态完成提示。
  {
    const ran = [];
    const pausedTask = baseTask({ time: '08:00:00', status: 'paused' });
    const { f, tree } = await open({
      news: async input => ok(input.action === 'home' ? home() : { fields: [] }),
      reading: async () => ok({ home: readingHome() }),
      automation: async input => {
        if (input.action === 'catalog') return ok({ available: true, tasks: [pausedTask], legacyTasks: [], issues: [] });
        if (input.action === 'run') { ran.push(input); return ok({ id: input.id, ran: true }); }
        throw new Error('unexpected automation action ' + input.action);
      },
    });
    const notice = classed(tree, 'ww-read-today')[0];
    assert.equal(notice.props['data-kind'], 'paused');
    const noticeText = textOf(notice);
    assert.ok(noticeText.includes('每日资讯已暂停，不会自动整理'), noticeText);
    assert.ok(noticeText.includes('资讯按北京时间 08:00 分期'), noticeText);
    assert.equal(noticeText.includes('每天北京时间 08:00 整理'), false, '暂停后绝不得写死每天 08:00 自动整理');
    byText(notice, 'button', '在 DSH 管理');
    const tipText = textOf(tipCardOf(tree));
    assert.ok(tipText.includes('每日资讯已暂停，暂不自动整理技巧'), tipText);
    await byText(notice, 'button', '现在生成一期').props.onClick();
    const after = await settle(f);
    assert.equal(ran.length, 1);
    const serialized = JSON.stringify(after);
    assert.ok(serialized.includes('每日资讯当前已暂停，不会自动整理'), '暂停态手动补跑不得提示 08:00 那次照常运行');
    assert.equal(serialized.includes('08:00 那次照常运行'), false);
    f.unmount();
  }

  // 2) 昨天还有旧日报、今天每日资讯被暂停：首页在旧日报上方展示暂停提示横条，提醒不会自动整理。
  {
    const prevReport = report({ date: '2026-10-11', items: 2 });
    const { f, tree } = await open({
      news: async input => ok(input.action === 'home' ? home([prevReport]) : { fields: [] }),
      reading: async () => ok({ home: readingHome() }),
      automation: async input => input.action === 'catalog'
        ? ok({ available: true, tasks: [baseTask({ time: '08:00:00', status: 'paused' })], legacyTasks: [], issues: [] })
        : ok({}),
    });
    const notice = classed(tree, 'ww-read-today')[0];
    assert.equal(notice.props['data-kind'], 'paused');
    assert.ok(textOf(notice).includes('每日资讯已暂停，不会自动整理'));
    assert.equal(classed(tree, 'ww-read-lead').length, 1, '上一期日报仍保留可读');
    f.unmount();
  }

  // 3) 用户在 DSH 将每日资讯改为每天 09:30：首页展示真实执行规则“每天 09:30”，并与“资讯按北京时间 08:00 分期”明确区分。
  {
    const { f, tree } = await open({
      news: async input => ok(input.action === 'home' ? home() : { fields: [] }),
      reading: async () => ok({ home: readingHome() }),
      automation: async input => input.action === 'catalog'
        ? ok({ available: true, tasks: [baseTask({ time: '09:30:00', status: 'active' })], legacyTasks: [], issues: [] })
        : ok({}),
    });
    const notice = classed(tree, 'ww-read-today')[0];
    assert.equal(notice.props['data-kind'], 'none');
    const text = textOf(notice);
    assert.ok(text.includes('当前按「每天 09:30」自动整理') && text.includes('资讯按北京时间 08:00 分期'), text);
    assert.ok(textOf(tipCardOf(tree)).includes('今天的技巧按「每天 09:30」随每日资讯整理'));
    f.unmount();
  }

  // 4) 已结束（inactive）、未启用（disabled）、身份待核对（issues）、服务未就绪（unavailable）、目录读取失败（task_error）
  for (const scenario of [
    { name: 'inactive', reply: ok({ available: true, tasks: [baseTask({ status: 'inactive' })], legacyTasks: [], issues: [] }), kind: 'inactive', match: /原每日资讯计划已结束，不会自动整理/, tipMatch: /原每日资讯计划已结束/, hasGenerate: false },
    { name: 'disabled', reply: ok({ available: true, tasks: [], legacyTasks: [], issues: [] }), kind: 'disabled', match: /每日资讯计划尚未启用，不会自动整理/, tipMatch: /每日资讯计划尚未启用/, hasGenerate: false },
    { name: 'issues', reply: ok({ available: true, tasks: [], legacyTasks: [], issues: [{ sessionId: 's-1', message: '旧会话待核对' }] }), kind: 'issues', match: /原每日资讯计划身份待核对/, tipMatch: /原每日资讯计划待核对/, hasGenerate: false },
    { name: 'unavailable', reply: ok({ available: false, tasks: [], legacyTasks: [], issues: [] }), kind: 'unavailable', match: /DSH 定时服务尚未就绪/, tipMatch: /暂无法确认每日资讯计划状态/, hasGenerate: false },
    { name: 'task_error', reply: { ok: false, error: { code: 'SCHEDULE_DISABLED', message: '读取目录超时', details: {} } }, kind: 'task_error', match: /每日资讯计划状态没读出来：.*定时/, tipMatch: /每日资讯计划状态没读出来/, hasGenerate: false },
  ]) {
    const { f, tree } = await open({
      news: async input => ok(input.action === 'home' ? home() : { fields: [] }),
      reading: async () => ok({ home: readingHome() }),
      automation: async input => input.action === 'catalog' ? scenario.reply : ok({}),
    });
    const notice = classed(tree, 'ww-read-today')[0];
    assert.equal(notice.props['data-kind'], scenario.kind, scenario.name);
    assert.match(textOf(notice), scenario.match, scenario.name);
    assert.ok(textOf(notice).includes('资讯按北京时间 08:00 分期'), `${scenario.name} 明确标注 08:00 分期规则`);
    assert.match(textOf(tipCardOf(tree)), scenario.tipMatch, `${scenario.name} 今日一招与今日资讯状态一致`);
    assert.equal(nodes(notice).some(n => n.type === 'button' && textOf(n).trim() === '现在生成一期'), scenario.hasGenerate, `${scenario.name} 不应显示现在生成一期`);
    f.unmount();
  }

  // 5) 07:30 提前执行完后任务被暂停：early 提示明确告知已暂停，不谎称今天 08:00 后会自动生成。
  const at0730 = '2026-10-11T23:30:00.000Z';
  const prevReport = report({ date: '2026-10-11', items: 2 });
  const pausedEarlyTask = baseTask({
    time: '07:30:00', status: 'paused',
    lastDelivery: { scheduledAt: at0730, deliveredAt: at0730, messageId: 'm-p' },
    lastRun: { scheduledAt: at0730, deliveredAt: at0730, messageId: 'm-p', status: 'completed' },
  });
  assert.equal(resolveNewsPlan({ available: true, task: pausedEarlyTask, issues: [] }).state, 'paused');
  const { f, tree } = await open({
    news: async () => ok(home([prevReport])),
    reading: async () => ok({ home: readingHome() }),
    automation: async input => input.action === 'catalog' ? ok({ available: true, tasks: [pausedEarlyTask], legacyTasks: [], issues: [] }) : ok({}),
  });
  const earlyPausedNotice = classed(tree, 'ww-read-today')[0];
  assert.equal(earlyPausedNotice.props['data-kind'], 'early');
  assert.ok(textOf(earlyPausedNotice).includes('今天 07:30 已执行，对应 10/11 期') && textOf(earlyPausedNotice).includes('每日资讯当前已暂停，不会自动整理'), textOf(earlyPausedNotice));
  f.unmount();

  // 6) 回归 B4 / R9-2：手动点「现在生成一期」严格使用本次真实送达时间 deliveredAt 与刷新后的最新任务状态；
  //    覆盖 07:30 提前执行、07:59:59.999 跨 08:00 送达、请求期间启停反转，以及无可靠送达时间/目录失败时不瞎猜期次或状态（中英文双验）。
  const realNow = Date.now;
  try {
    // 6a) 07:30 点击且 07:30 送达：提示 10/11 期与 08:00 分期说明，不把上一期说成今天这一期。
    Date.now = () => Date.parse(at0730);
    for (const status of ['paused', 'active']) {
      let running = false;
      const makeTask = () => baseTask({
        time: '08:00:00', status,
        ...(running ? { lastDelivery: { scheduledAt: at0730, deliveredAt: at0730, messageId: 'm-early-manual' }, lastRun: { scheduledAt: at0730, deliveredAt: at0730, messageId: 'm-early-manual', status: 'waiting' } } : {}),
      });
      const env = await open({
        news: async () => ok(home()),
        reading: async () => ok({ home: readingHome() }),
        automation: async input => {
          if (input.action === 'catalog') return ok({ available: true, tasks: [makeTask()], legacyTasks: [], issues: [] });
          if (input.action === 'run') { running = true; return ok({ id: input.id, ran: true, deliveredAt: at0730, messageId: 'm-early-manual' }); }
          throw new Error('unexpected automation action ' + input.action);
        },
      });
      const beforeNotice = classed(env.tree, 'ww-read-today')[0];
      await byText(beforeNotice, 'button', '现在生成一期').props.onClick();
      const after = await settle(env.f);
      const serialized = JSON.stringify(after);
      assert.ok(serialized.includes('已开始整理 10/11 期（资讯按北京时间 08:00 分期'), `${status} 07:30 手动生成应提示整理 10/11 期`);
      assert.equal(serialized.includes('已经开始整理今天这一期'), false, `${status} 07:30 不得把上一期说成今天这一期`);
      assert.ok(serialized.includes(status === 'paused' ? '每日资讯当前已暂停，不会自动整理' : '原定时计划照常运行'));
      assert.equal(classed(after, 'ww-read-today')[0].props['data-kind'], 'early_working');
      env.f.unmount();
    }

    // 6b) 回归 R9-2 反例一：点击在北京时间 07:59:59.999，但实际送达落在 08:00:00.000 → 成功提示与首页一致指向 10/12 期，绝不错报 10/11 期。
    const clickBefore08 = '2026-10-11T23:59:59.999Z';
    const deliverAt08 = '2026-10-12T00:00:00.000Z';
    Date.now = () => Date.parse(clickBefore08);
    for (const status of ['active', 'paused']) {
      let running = false;
      const makeTask = () => baseTask({
        time: '08:00:00', status,
        ...(running ? { lastDelivery: { scheduledAt: deliverAt08, deliveredAt: deliverAt08, messageId: 'm-cross-08' }, lastRun: { scheduledAt: deliverAt08, deliveredAt: deliverAt08, messageId: 'm-cross-08', status: 'waiting' } } : {}),
      });
      const env = await open({
        news: async () => ok(home()),
        reading: async () => ok({ home: readingHome() }),
        automation: async input => {
          if (input.action === 'catalog') return ok({ available: true, tasks: [makeTask()], legacyTasks: [], issues: [] });
          if (input.action === 'run') { running = true; return ok({ id: input.id, ran: true, deliveredAt: deliverAt08, messageId: 'm-cross-08' }); }
          throw new Error('unexpected automation action ' + input.action);
        },
      });
      await byText(classed(env.tree, 'ww-read-today')[0], 'button', '现在生成一期').props.onClick();
      const after = await settle(env.f);
      const serialized = JSON.stringify(after);
      assert.ok(serialized.includes('已开始整理 10/12 期，好了首页会显示'), `${status} 跨 08:00 送达必须按 deliveredAt 提示 10/12 期`);
      assert.equal(serialized.includes('10/11 期'), false, `${status} 跨 08:00 送达绝不得用点击时间错报 10/11 期`);
      assert.equal(classed(after, 'ww-read-today')[0].props['data-kind'], 'working');
      env.f.unmount();
    }

    // 6c) 回归 R9-2 反例二：请求期间任务状态由启用变为暂停（及由暂停变为启用），成功提示必须采用刷新后的最新状态。
    Date.now = () => Date.parse(at0730);
    for (const [beforeStatus, afterStatus, expectPhrase, forbidPhrase] of [
      ['active', 'paused', '每日资讯当前已暂停，不会自动整理', '原定时计划照常运行'],
      ['paused', 'active', '原定时计划照常运行', '每日资讯当前已暂停'],
    ]) {
      let currentStatus = beforeStatus, delivered = false;
      const env = await open({
        news: async () => ok(home()),
        reading: async () => ok({ home: readingHome() }),
        automation: async input => {
          if (input.action === 'catalog') {
            return ok({
              available: true,
              tasks: [baseTask({
                time: '08:00:00', status: currentStatus,
                ...(delivered ? { lastDelivery: { scheduledAt: at0730, deliveredAt: at0730, messageId: 'm-flip' }, lastRun: { scheduledAt: at0730, deliveredAt: at0730, messageId: 'm-flip', status: 'waiting' } } : {}),
              })],
              legacyTasks: [], issues: [],
            });
          }
          if (input.action === 'run') { currentStatus = afterStatus; delivered = true; return ok({ id: input.id, ran: true, deliveredAt: at0730, messageId: 'm-flip' }); }
          throw new Error('unexpected automation action ' + input.action);
        },
      });
      await byText(classed(env.tree, 'ww-read-today')[0], 'button', '现在生成一期').props.onClick();
      const after = await settle(env.f);
      const serialized = JSON.stringify(after);
      assert.ok(serialized.includes(expectPhrase), `${beforeStatus}->${afterStatus} 必须按刷新后状态提示：${expectPhrase}`);
      assert.equal(serialized.includes(forbidPhrase), false, `${beforeStatus}->${afterStatus} 不得沿用点击前旧状态：${forbidPhrase}`);
      env.f.unmount();
    }

    // 6d) 回归 R9-2 无可靠回执与目录刷新失败：不瞎猜期次、不承诺原计划照常运行或已暂停；核对英文词条齐全且一致。
    {
      let ran = false;
      const env = await open({
        news: async () => ok(home()),
        reading: async () => ok({ home: readingHome() }),
        automation: async input => {
          if (input.action === 'catalog') {
            if (ran) return { ok: false, error: { code: 'SCHEDULE_DISABLED', message: '目录临时不可读', details: {} } };
            return ok({ available: true, tasks: [baseTask({ time: '08:00:00', status: 'active' })], legacyTasks: [], issues: [] });
          }
          if (input.action === 'run') { ran = true; return ok({ id: input.id, ran: true }); }
          throw new Error('unexpected automation action ' + input.action);
        },
      });
      await byText(classed(env.tree, 'ww-read-today')[0], 'button', '现在生成一期').props.onClick();
      const after = await settle(env.f);
      const serialized = JSON.stringify(after);
      assert.ok(serialized.includes('已开始整理这一期，好了首页会显示'));
      assert.equal(serialized.includes('原定时计划照常运行'), false, '目录刷新失败时不得承诺原定时计划照常运行');
      assert.equal(serialized.includes('每日资讯当前已暂停'), false, '目录刷新失败时不得猜测已暂停');
      assert.equal(serialized.includes('10/11 期'), false, '无 deliveredAt 时不得按点击时间猜测期次');
      env.f.unmount();
    }
    for (const key of [
      'homeNewsGenerating', 'homeNewsGeneratingPaused', 'homeNewsGeneratingGeneric',
      'homeNewsGeneratingEarly', 'homeNewsGeneratingEarlyPaused', 'homeNewsGeneratingEarlyGeneric',
      'homeNewsGeneratingUnknown', 'homeNewsGeneratingUnknownPaused', 'homeNewsGeneratingUnknownGeneric',
    ]) {
      assert.ok(zh[key]?.trim() && en[key]?.trim(), `中英文成功提示词条齐全：${key}`);
      assert.equal(en[key].includes("today's issue"), false, `英文词条 ${key} 不得写死 today's issue`);
    }
  } finally {
    Date.now = realNow;
  }
});
