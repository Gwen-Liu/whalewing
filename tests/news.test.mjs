import test from 'node:test';
import { sessionSchedule } from '../src/schedule-compat.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as StorageJson from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import Schedule from '@deepseek-ai/dsh-schedule';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import Tools, { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import * as NativeExecutor from '@deepseek-ai/dsh-tool-registry-native';
import SessionDataPersisted from '@deepseek-ai/dsh-session-data-persisted';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { z } from 'zod';
import { newsContract, newsItemLimit, newsSubmitLimit, newsExcerptLimit, newsTipsExcerptLimit } from '../features/cards/contract.js';
import { newsExcerpt, headlineBrief } from '../features/cards/news-evidence.js';
import * as NewsTool from '../features/cards/tool.js';
import { News, newsDomain, defaultNewsField, defaultTipsField, dailyTip, newsWindow, parseNewsFeed, newsUrl, candidatesForModel, newsModelBudget, newsShortId, movedSources, movedSourcesVersion } from '../features/cards/news.js';
import { beijingDate, tipIndex } from '../features/cards/tip-index.js';

const source = { name: '测试源', url: 'https://example.com/feed', kind: 'primary', region: 'domestic' };
const signal = () => new AbortController().signal;
const item = (title = '新模型', time = 'Sun, 11 Oct 2026 12:00:00 +0000', url = 'https://example.com/one') => `<item><title>${title}</title><link>${url}</link><pubDate>${time}</pubDate><description>短摘要。</description></item>`;
const feed = entries => `<?xml version="1.0"?><rss version="2.0"><channel>${entries}</channel></rss>`;
const response = (xml, url = source.url) => ({ statusCode: 200, url, body: { kind: 'text', content: xml }, truncated: false });
const field = { name: '测试领域', focus: 'AI 模型与企业工作', enabled: true, sources: [source] };
const selection = (candidates, extra = {}) => ({ sourceIds: [candidates[0].id], category: 'model', label: 'official', title: '厂商发布新模型「Model-1」', link: candidates[0].url, brief: '发布了新模型。', relevance: '', eventKey: '主体发布新模型版本', ...extra });

async function harness(t, overrides = {}, { tips = false } = {}) {
  const ctx = new Context(), directory = await mkdtemp(path.join(os.tmpdir(), 'whalewing-news-'));
  new TypertRegistry(ctx);
  await ctx.plugin(Storage); await ctx.plugin(StorageJson, { root: directory }); await ctx.plugin(StorageDomain, { backend: 'json' });
  const domain = await ctx.storageDomain.open(newsDomain);
  // 多数用例验证内置 AI 单领域的语义，预先记下“技巧领域已处理”；技巧领域另有专门用例。
  if (!tips) await domain.table('lifecycle').put('ai-tips', { accepted: true });
  let now = Date.parse('2026-10-12T05:00:00Z'), tasks = [], cancelError;
  const dependencies = {
    now: () => now, identity: async id => id === 'news-session' || id === 'other-news' ? 'news' : 'knowledge',
    catalog: async () => ({ available: true, tasks, issues: [] }),
    pause: async input => { if (cancelError) throw cancelError; tasks = tasks.map(t => t.id === input.id ? { ...t, status: 'paused' } : t); },
    fetch: async url => response(feed(item()), url), ...overrides,
  };
  const news = new News(domain, dependencies);
  t.after(async () => { await news.dispose(); await ctx.fiber.dispose(); await rm(directory, { force: true, recursive: true }); });
  const manage = input => news.manage(input, signal());
  const run = (input, sessionId = 'news-session') => news.execute(input, { sessionId, signal: signal() });
  const enable = () => manage({ action: 'save', id: 'custom-one', expectedRevision: 0, field });
  return { ctx, news, domain, manage, run, enable, dependencies, setNow: value => { now = Date.parse(value); }, setTasks: value => { tasks = value; }, failCancel: error => { cancelError = error; } };
}

test('实际原生工具注册与模型schema只声明最多8条，不凑数且允许空结果', async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  // DSH 0.3.0 起系统提示词要靠会话投影（会话投影又要会话数据）记下各段的准入。
  await ctx.plugin(SessionDataPersisted); await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false });
  await ctx.plugin(Tools); await ctx.plugin(NativeExecutor);
  const fiber = await ctx.plugin({ inject: ['tools'], apply: NewsTool.apply });
  // 核对实际注册及发给模型的schema，不用自行拼出的工具描述代替消费者。
  const tool = ctx.tools.get('whalewing_news');
  // DSH 0.2.2 起发给模型的 schema 由执行器在系统提示词组装时给出。
  const schema = (await ctx.systemPrompt.assemble()).tools.find(value => value.name === 'whalewing_news');
  assert.equal(newsSubmitLimit, 8);
  assert.equal(schema.description, tool.description);
  assert.match(schema.description, new RegExp(`最多${newsSubmitLimit}个去重事件`));
  assert.match(schema.description, /不足按实际数量、不凑数/);
  assert.match(schema.description, /没有相关内容可提交空数组/);
  assert.doesNotMatch(schema.description, /8到15|已核来源/);
  const ordinary = selection([{ id: 'a'.repeat(64), url: 'https://example.com/item' }]);
  const headline = { sourceIds: ['b'.repeat(64)], category: 'research', label: 'headline' };
  const submit = value => ({ action: 'submit', receipt: 'receipt', items: [value] });
  assert.equal(schema.parameters.properties.items.items.oneOf.length, 2);
  for (const value of [ordinary, headline]) assert.deepEqual(validateJsonSchemaValue(schema.parameters, submit(value)), []);
  for (const key of ['title', 'brief', 'link', 'relevance', 'eventKey']) {
    assert.ok(validateJsonSchemaValue(schema.parameters, submit({ ...headline, [key]: ordinary[key] })).length, `原生 wire 拒收 headline 混入 ${key}`);
  }
  assert.ok(validateJsonSchemaValue(schema.parameters, submit({ ...ordinary, label: 'headline' })).length);
  assert.ok(validateJsonSchemaValue(schema.parameters, submit({ ...headline, label: 'official' })).length);
  await fiber.dispose();
  assert.equal(ctx.tools.get('whalewing_news'), undefined);
});

test('北京时间 08:00 半开窗口、晚启动和严格发布时间', () => {
  assert.equal(newsWindow(Date.parse('2026-10-12T07:59:59+08:00')).cutoff, '2026-10-11T00:00:00.000Z');
  const window = newsWindow(Date.parse('2026-10-12T08:00:00+08:00'));
  assert.equal(window.cutoff, '2026-10-12T00:00:00.000Z');
  assert.deepEqual(window, newsWindow(Date.parse('2026-10-12T23:00:00+08:00')));
  const entries = [
    item('前界', '2026-10-11T00:00:00Z', 'https://example.com/start'),
    item('后界', '2026-10-12T00:00:00Z', 'https://example.com/end'),
    item('无时区', '2026-10-11T12:00:00', 'https://example.com/unknown'),
    item('仅日期', '2026-10-11', 'https://example.com/date'),
    item('未来', '2026-10-13T00:00:00Z', 'https://example.com/future'),
  ].join('');
  assert.deepEqual(parseNewsFeed(feed(entries), source, window, '2026-10-12T00:00:00.000Z').map(c => c.title), ['前界']);
});

test('频道日期和榜单刷新不替代条目发布时间，缺日期及仅更新时间均跳过', () => {
  const window = newsWindow(Date.parse('2026-10-12T05:00:00Z'));
  const undated = '<item><title>无日期榜单项目</title><link>https://github.com/owner/repo</link></item>';
  for (const channelTag of ['pubDate', 'lastBuildDate', 'updated']) {
    const xml = feed(`<${channelTag}>2026-10-11T12:00:00Z</${channelTag}>${undated}${item('空日期', '', 'https://example.com/empty')}${item('过期', '2020-01-01T00:00:00Z', 'https://example.com/old')}${item('前界', window.start, 'https://example.com/start')}${item('后界', window.cutoff, 'https://example.com/end')}`);
    assert.deepEqual(parseNewsFeed(xml, source, window, window.cutoff).map(c => [c.title, c.publishedAt]), [['前界', window.start]], channelTag);
  }
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><updated>2026-10-11T12:00:00Z</updated><entry><title>仅更新</title><link href="https://example.com/updated"/><updated>2026-10-11T12:00:00Z</updated></entry><entry><title>明确发布</title><link href="https://example.com/published"/><published>2026-10-11T10:00:00Z</published></entry></feed>';
  assert.deepEqual(parseNewsFeed(atom, source, window, window.cutoff).map(c => [c.title, c.publishedAt]), [['明确发布', '2026-10-11T10:00:00.000Z']]);
});

test('RSS先过滤时间再限制，Atom链接/正文解析，拒绝DTD/坏XML', () => {
  const window = newsWindow(Date.parse('2026-10-12T05:00:00Z'));
  assert.equal(parseNewsFeed(feed(item('旧闻', '2020-01-01T00:00:00Z') + item('新闻', undefined, 'https://example.com/new')), source, window, window.cutoff, 1)[0].title, '新闻');
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>模型研究</title><link href="https://example.com/atom"/><published>2026-10-11T10:00:00+08:00</published><summary><![CDATA[<p>研究摘要</p>]]></summary></entry></feed>';
  const result = parseNewsFeed(atom, source, window, window.cutoff);
  assert.equal(result[0].excerpt, '研究摘要'); assert.equal(result[0].eventTime, null);
  assert.throws(() => parseNewsFeed('<!DOCTYPE rss><rss/>', source, window, window.cutoff), { code: 'NEWS_FEED' });
  assert.throws(() => parseNewsFeed('<rss><item></rss>', source, window, window.cutoff), /unexpected close tag|unclosed/i);
  assert.throws(() => parseNewsFeed('<html/>', source, window, window.cutoff), { code: 'NEWS_FEED' });
});

test('来源URL规范化并拒绝本机、凭据和协议越界', () => {
  assert.equal(newsUrl('https://example.com/a?utm_source=x&b=2&a=1#x'), 'https://example.com/a?a=1&b=2');
  for (const url of ['http://example.com/a', 'https://127.0.0.1/a', 'https://[::1]/', 'https://localhost/x', 'https://host.local/x', 'https://user:pass@example.com']) assert.throws(() => newsUrl(url), { code: 'NEWS_URL' });
});

test('默认启用、读取不访问网络，启用领域生成唯一可信08:00计划', async t => {
  const h = await harness(t, { fetch: async () => { throw new Error('禁止读取配置时访问网络'); } });
  const result = await h.manage({ action: 'list' });
  assert.equal(result.fields.length, 1); assert.equal(result.fields[0].enabled, true);
  assert.ok(result.defaults.sources.some(s => s.region === 'domestic')); assert.ok(result.defaults.sources.some(s => s.region === 'overseas'));
  assert.equal(result.dependencies.scheduleAvailable, true);
  await h.enable();
  const spec = await h.news.scheduleSpec('news-session', signal());
  assert.deepEqual(spec.daily, { time: '08:00:00', time_zone: 'Asia/Shanghai' }); assert.match(spec.prompt, /whalewing_news fields/);
  await assert.rejects(h.news.scheduleSpec('ordinary', signal()), { code: 'NEWS_IDENTITY' });
});

test('原生storageDomain修订/CAS、完成日报及历史读回', async t => {
  const h = await harness(t); await h.enable();
  await assert.rejects(h.enable(), { code: 'CONFLICT' });
  const candidates = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  assert.equal(candidates.candidates.length, 1);
  const result = await h.run({ action: 'submit', receipt: candidates.receipt, items: [selection(candidates.candidates)] });
  assert.equal(result.completed, true); assert.equal(result.report.items[0].sources[0].url, 'https://example.com/one');
  assert.equal((await h.run({ action: 'submit', receipt: candidates.receipt, items: [] })).recovered, true);
  assert.deepEqual((await h.manage({ action: 'report', fieldId: 'custom-one', cutoff: candidates.cutoff })).report, result.report);
  assert.equal((await h.manage({ action: 'reports', fieldId: 'custom-one' })).reports.length, 1);
  const reopened = new News(h.domain, h.dependencies); t.after(() => reopened.dispose());
  assert.equal((await reopened.manage({ action: 'list' }, signal())).fields.find(f => f.id === 'custom-one').revision, 1);
  assert.equal((await reopened.execute({ action: 'candidates', fieldId: 'custom-one' }, { sessionId: 'news-session', signal: signal() })).completed, true);
});

test('跨会话、伪造来源、重复事件、过量提交及模型配置写全部拒收', async t => {
  const h = await harness(t); await h.enable();
  await assert.rejects(h.run({ action: 'candidates', fieldId: 'custom-one' }, 'ordinary'), { code: 'NEWS_IDENTITY' });
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [] }, 'other-news'), { code: 'NEWS_RECEIPT' });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [selection(c.candidates, { sourceIds: ['invented'] })] }), { code: 'NEWS_SOURCE' });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: Array.from({ length: 9 }, (_, i) => selection(c.candidates, { title: `厂商发布新模型「Model-${i}」`, eventKey: `主体发布新模型版本${i}` })) }), { code: 'NEWS_TOO_MANY' }, '每期最多 8 条');
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [selection(c.candidates), selection(c.candidates)] }), { code: 'NEWS_DUPLICATE' });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: Array(16).fill(selection(c.candidates)) }), { name: 'ZodError', message: /items|too_big/i });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [selection(c.candidates, { link: 'https://invented.example.org/post' })] }), { code: 'NEWS_SOURCE' }, '链接须取自候选');
  await assert.rejects(h.run({ action: 'save', id: 'custom-one', field }), { name: 'ZodError', message: /action|save/i });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [], fieldId: 'another' }), { name: 'ZodError', message: /fieldId|unrecognized/i });
});

test('跨过08:00仍保存原期次；凭据到期拒收', async t => {
  const h = await harness(t); await h.enable(); h.setNow('2026-10-12T23:59:00Z');
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  h.setNow('2026-10-13T00:01:00Z');
  assert.equal((await h.run({ action: 'submit', receipt: c.receipt, items: [] })).report.cutoff, '2026-10-12T00:00:00.000Z');
  const next = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  h.setNow('2026-10-13T01:00:00Z');
  await assert.rejects(h.run({ action: 'submit', receipt: next.receipt, items: [] }), { code: 'NEWS_RECEIPT' });
});

test('领域修订/删除使旧凭据失效，删除保留历史', async t => {
  const h = await harness(t); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  await h.manage({ action: 'save', id: 'custom-one', expectedRevision: 1, field: { ...field, focus: '新关注描述' } });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [] }), { code: 'NEWS_RECEIPT' });
  const latest = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  await h.run({ action: 'submit', receipt: latest.receipt, items: [] });
  await h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 2 });
  assert.equal((await h.manage({ action: 'reports', fieldId: 'custom-one' })).reports.length, 1);
  await assert.rejects(h.run({ action: 'candidates', fieldId: 'custom-one' }), { code: 'NEWS_DISABLED' });
});

test('最后领域先确认和原生暂停readback；暂停失败保留配置，迟到结果拒收', async t => {
  const h = await harness(t); await h.enable();
  await h.manage({ action: 'save', id: defaultNewsField.id, expectedRevision: 1, field: { ...field, enabled: false } });
  h.setTasks([{ id: 'schedule-one', sessionId: 'news-session', purpose: 'news', status: 'active' }]);
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  await assert.rejects(h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1 }), { code: 'NEWS_CANCEL_CONFIRM' });
  h.failCancel(new Error('取消接受未知'));
  await assert.rejects(h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1, confirmCancel: true }), /取消接受未知/);
  assert.equal(h.news.record('custom-one').enabled, true);
  h.failCancel(null); h.setTasks([]);
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [] }), { code: 'NEWS_CANCELLED' });
  await h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1, confirmCancel: true });
  assert.equal(h.news.record('custom-one').deleted, true);
});

test('部分来源失败可保存带缺口日报，全失败不能伪造空日报', async t => {
  const h = await harness(t, { fetch: async url => { if (url.includes('fail')) throw new Error('网络失败'); return response(feed(item()), url); } });
  await h.manage({ action: 'save', id: 'custom-one', expectedRevision: 0, field: { ...field, sources: [source, { ...source, url: 'https://example.com/fail' }] } });
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  assert.equal(c.sources[1].status, 'failed');
  assert.equal((await h.run({ action: 'submit', receipt: c.receipt, items: [] })).report.status, 'partial');
  await h.manage({ action: 'save', id: 'custom-two', expectedRevision: 0, field: { ...field, sources: [{ ...source, url: 'https://example.com/fail' }] } });
  await assert.rejects(h.run({ action: 'candidates', fieldId: 'custom-two' }), { code: 'NEWS_FETCH_FAILED' });
});

test('截断/跨源响应拒收，配置变化及时取消在途下载并释放运行锁', async t => {
  const h = await harness(t); await h.enable();
  h.news.fetch = async () => ({ ...response(feed(item())), truncated: true });
  await assert.rejects(h.run({ action: 'candidates', fieldId: 'custom-one' }), { code: 'NEWS_FETCH_FAILED' });
  h.news.fetch = async () => response(feed(item()), 'https://different.example.com/feed');
  await assert.rejects(h.run({ action: 'candidates', fieldId: 'custom-one' }), { code: 'NEWS_FETCH_FAILED' });
  let started; const ready = new Promise(resolve => { started = resolve; });
  h.news.fetch = (_url, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); started(); });
  const pending = h.run({ action: 'candidates', fieldId: 'custom-one' }); await ready;
  await h.manage({ action: 'save', id: 'custom-one', expectedRevision: 1, field: { ...field, focus: '采集中修改' } });
  await assert.rejects(pending, /配置已变化/); assert.equal(h.news.running.size, 0);
});

test('单写并发保护与保存未知按期次恢复不覆盖', async t => {
  const h = await harness(t); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const original = h.news.reports;
  h.news.reports = { get: key => original.get(key), put: async (key, value) => { await original.put(key, value); throw new Error('回执丢失'); } };
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [] }), /回执丢失/);
  const recovered = await h.run({ action: 'submit', receipt: c.receipt, items: [] });
  assert.equal(recovered.recovered, true);
  h.news.reports = original;
  const outcomes = await Promise.allSettled([h.manage({ action: 'save', id: 'custom-two', expectedRevision: 0, field }), h.manage({ action: 'save', id: 'custom-three', expectedRevision: 0, field })]);
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
});

test('候选所属原生轮次取消后，后续新signal也不能复用旧凭据', async t => {
  const h = await harness(t); await h.enable(); const controller = new AbortController();
  const c = await h.news.execute({ action: 'candidates', fieldId: 'custom-one' }, { sessionId: 'news-session', signal: controller.signal });
  controller.abort(new Error('员工取消生成'));
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [] }), { code: 'NEWS_RECEIPT' });
});

test('资讯owner生成的08:00:00被目标版原生Schedule真实接纳并取消读回', async t => {
  const h = await harness(t); await h.enable();
  // 夹具没有已挂载 Agent；新版 Schedule 会查询 get 来排除子代理。
  h.ctx.provide('agents', { roots: () => [], get: () => undefined, withoutInitiator: fn => fn() });
  h.ctx.provide('sessions', { flush: async () => true });
  // DSH 0.2.2 起建任务前用 stat 核对投递会话存在、不是子代理；这里的会话都当作已保存的普通会话。
  h.ctx.provide('tools', {}); h.ctx.provide('sessionPersistence', { async stat() { return { header: {} }; } });
  h.ctx.provide('sessionController', { resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() { throw new Error('本测试不触发模型'); }, whenIdle: async () => {} } }) });
  // 经鲸翼的转换层提交，和实际走的路径一样。
  const native = sessionSchedule(new Schedule(h.ctx, {}));
  const spec = await h.news.scheduleSpec('news-session', signal());
  const accepted = await native.create('news-session', spec, signal());
  assert.equal(accepted.kind, 'daily'); assert.equal(accepted.time, '08:00:00.000'); assert.equal(accepted.timeZone, 'Asia/Shanghai');
  assert.equal((await native.catalog()).length, 1);
  assert.equal((await native.delete({ sessionId: 'news-session', id: accepted.id }, signal())).deleted, true);
  assert.equal((await native.catalog()).length, 0);
});

test('创建提交及原生回读期间领域写锁保留；模型伪造/不完整结果拒收', async t => {
  const h = await harness(t); await h.enable();
  await h.manage({ action: 'save', id: defaultNewsField.id, expectedRevision: 1, field: { ...field, enabled: false } });
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const creating = h.news.withScheduleSpec('news-session', async spec => { started.resolve(spec); await finish.promise; return { task: '已持久化并回读' }; }, signal());
  assert.equal((await started.promise).daily.time, '08:00:00');
  await assert.rejects(h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1 }), { code: 'BUSY' });
  finish.resolve(); assert.deepEqual(await creating, { task: '已持久化并回读' });
  await h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1 });
  await assert.rejects(h.news.withScheduleSpec('news-session', () => { throw new Error('不应提交'); }, signal()), { code: 'NEWS_DISABLED' });
  const contract = newsContract(z);
  for (const response of [{}, { fields: [] }, { report: {} }, { reports: [] }, { field: {} }]) assert.equal(contract.result.safeParse(response).success, false);
  for (const response of [{}, { completed: true }, { completed: true, report: { items: [] } }, { receipt: 'forged', candidates: [] }]) assert.equal(contract.executionResult.safeParse(response).success, false);
});

test('原生暂停成立而领域存储失败，保持真实可恢复的启用配置', async t => {
  const h = await harness(t); await h.enable();
  await h.manage({ action: 'save', id: defaultNewsField.id, expectedRevision: 1, field: { ...field, enabled: false } });
  h.setTasks([{ id: 'schedule-one', sessionId: 'news-session', purpose: 'news', status: 'active' }]);
  const original = h.news.fields;
  h.news.fields = { get: id => original.get(id), keys: () => original.keys(), update: async () => { throw new Error('保存失败'); } };
  await assert.rejects(h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1, confirmCancel: true }), /保存失败/);
  assert.equal(h.news.record('custom-one').enabled, true); assert.equal((await h.dependencies.catalog()).tasks[0].status, 'paused');
  h.news.fields = original;
  await h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1, confirmCancel: true });
});

test('删除后重载仍从日报发现历史领域，多期去重且无历史删除不制造入口', async t => {
  const h = await harness(t); await h.enable();
  assert.deepEqual((await h.manage({ action: 'list' })).historyFields, []);
  const first = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  await h.run({ action: 'submit', receipt: first.receipt, items: [] });
  h.setNow('2026-10-13T05:00:00Z');
  const second = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  await h.run({ action: 'submit', receipt: second.receipt, items: [] });
  assert.deepEqual((await h.manage({ action: 'list' })).historyFields, [{ id: 'custom-one', name: field.name, deleted: false }]);
  await h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1 });
  await h.manage({ action: 'save', id: 'no-history', expectedRevision: 0, field: { ...field, enabled: false } });
  await h.manage({ action: 'remove', id: 'no-history', expectedRevision: 1 });
  const reloaded = new News(h.domain, h.dependencies); t.after(() => reloaded.dispose());
  const list = await reloaded.manage({ action: 'list' }, signal());
  assert.equal(list.fields.some(f => f.id === 'custom-one'), false);
  assert.deepEqual(list.historyFields, [{ id: 'custom-one', name: field.name, deleted: true }]);
  const history = await reloaded.manage({ action: 'reports', fieldId: list.historyFields[0].id }, signal());
  assert.equal(history.reports.length, 2);
  const read = await reloaded.manage({ action: 'report', fieldId: list.historyFields[0].id, cutoff: first.cutoff }, signal());
  assert.equal(read.report.cutoff, first.cutoff);
  const { historyFields: _historyFields, ...incomplete } = list;
  assert.equal(newsContract(z).result.safeParse(incomplete).success, false);
});

test('删除领域恢复按新增活动身份检查容量；拒收保留历史且释放容量后正常恢复', async t => {
  const h = await harness(t); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  await h.run({ action: 'submit', receipt: c.receipt, items: [] });
  await h.manage({ action: 'remove', id: 'custom-one', expectedRevision: 1 });
  // 20个自定义领域另加受保护的系统AI；删除记录保留身份，不占活动名额。
  for (let i = 0; i < 20; i++) await h.manage({ action: 'save', id: `capacity-${i}`, expectedRevision: 0, field: { ...field, enabled: false } });
  assert.equal((await h.manage({ action: 'list' })).fields.length, 21);
  await assert.rejects(h.manage({ action: 'save', id: 'custom-one', expectedRevision: 2, field }), { code: 'NEWS_LIMIT' });
  assert.equal(h.news.record('custom-one').deleted, true);
  assert.equal(h.news.record('custom-one').revision, 2);
  const full = await h.manage({ action: 'list' });
  assert.equal(full.fields.length, 21);
  assert.deepEqual(full.historyFields, [{ id: 'custom-one', name: field.name, deleted: true }]);
  assert.equal((await h.manage({ action: 'report', fieldId: 'custom-one', cutoff: c.cutoff })).report.cutoff, c.cutoff);
  await h.manage({ action: 'save', id: 'capacity-1', expectedRevision: 1, field: { ...field, name: '在容量内编辑', enabled: false } });
  await h.manage({ action: 'remove', id: 'capacity-0', expectedRevision: 1 });
  const restored = await h.manage({ action: 'save', id: 'custom-one', expectedRevision: 2, field });
  assert.equal(restored.field.deleted, false); assert.equal(restored.field.revision, 3);
  const after = await h.manage({ action: 'list' });
  assert.equal(after.fields.length, 21);
  assert.deepEqual(after.historyFields, [{ id: 'custom-one', name: field.name, deleted: false }]);
});

test('提交等待原生目录期间候选取消或凭据过期，落盘前再次拒收', async t => {
  for (const kind of ['cancel', 'expire']) await t.test(kind, async t => {
    const h = await harness(t); await h.enable(); const controller = new AbortController();
    const c = await h.news.execute({ action: 'candidates', fieldId: 'custom-one' }, { sessionId: 'news-session', signal: controller.signal });
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    h.dependencies.catalog = async () => { entered.resolve(); await release.promise; return { available: true, tasks: [], issues: [] }; };
    const pending = h.run({ action: 'submit', receipt: c.receipt, items: [] });
    await entered.promise;
    if (kind === 'cancel') controller.abort(new Error('员工取消原生成轮次'));
    else h.setNow('2026-10-12T05:31:00Z');
    release.resolve();
    await assert.rejects(pending, { code: 'NEWS_RECEIPT' });
    assert.equal([...h.news.reports.keys()].length, 0);
    assert.equal(h.news.writing, false);
  });
});

test('发布时间拒绝无效日历、时钟、时区值，禁止Date.parse跨月修正', () => {
  const window = { start: '2026-10-01T00:00:00.000Z', cutoff: '2026-10-02T00:00:00.000Z' };
  for (const time of ['2026-09-31T12:00:00Z', 'Thu, 31 Sep 2026 12:00:00 +0000', '2026-09-30T24:00:00Z', '2026-10-01T12:60:00Z', '2026-10-01T12:00:60Z', '2026-10-01T12:00:00+0060', '2026-10-01T12:00:00+2400', 'Thu, 01 Oct 2026 12:00:00 +0060', '2026-10-01T12:00:00-00:00', 'Thu, 01 Oct 2026 12:00:00 -0000', 'Fri, 01 Oct 2026 12:00:00 GMT']) {
    assert.equal(parseNewsFeed(feed(item('无效日期', time)), source, window, window.cutoff).length, 0, time);
  }
});

test('严格日期保留真实RSS格式、闰年/月末和时区跨窗边界', () => {
  const parse = (time, start, cutoff) => parseNewsFeed(feed(item('有效日期', time)), source, { start, cutoff }, cutoff);
  for (const time of ['Thu, 01 Oct 2026 12:00:00 +0000', '01 Oct 2026 12:00 GMT', 'Thu, 01 Oct 2026 20:00:00 +0800', 'Thu, 01 Oct 2026 12:00:00 UTC', '2026-10-01T12:00:00Z', '2026-10-01T20:00+08:00', '2026-10-01T20:00:00+0800']) {
    assert.equal(parse(time, '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z')[0].publishedAt, '2026-10-01T12:00:00.000Z', time);
  }
  assert.equal(parse('2024-02-29T23:59:59.123456Z', '2024-02-29T00:00:00.000Z', '2024-03-01T00:00:00.000Z')[0].publishedAt, '2024-02-29T23:59:59.123Z');
  assert.equal(parse('2026-02-29T12:00:00Z', '2026-03-01T00:00:00.000Z', '2026-03-02T00:00:00.000Z').length, 0);
  assert.equal(parse('1900-02-29T12:00:00Z', '1900-03-01T00:00:00.000Z', '1900-03-02T00:00:00.000Z').length, 0);
  assert.equal(parse('2000-02-29T12:00:00Z', '2000-02-29T00:00:00.000Z', '2000-03-01T00:00:00.000Z').length, 1);
  assert.equal(parse('2026-09-30T23:59:59Z', '2026-09-30T00:00:00.000Z', '2026-10-01T00:00:00.000Z').length, 1);
  for (const time of ['2026-10-01T08:00:00+08:00', 'Thu, 01 Oct 2026 08:00:00 +0800', '2026-09-30T19:00:00-05:00']) {
    assert.equal(parse(time, '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z')[0].publishedAt, '2026-10-01T00:00:00.000Z', time);
    assert.equal(parse(time, '2026-09-30T00:00:00.000Z', '2026-10-01T00:00:00.000Z').length, 0, time);
  }
});


test('旧v1领域升级只恢复固定AI身份一次，保留关注来源与已完成历史', async t => {
  const h = await harness(t);
  await h.domain.table('fields').put(defaultNewsField.id, { ...defaultNewsField, deleted: true, enabled: false, revision: 4, focus: '保留的关注内容', sources: [source] });
  const result = await h.manage({ action: 'list' });
  const ai = result.fields.find(f => f.id === defaultNewsField.id);
  assert.equal(ai.enabled, true); assert.equal(ai.revision, 5); assert.equal(ai.focus, '保留的关注内容'); assert.deepEqual(ai.sources, [source]);
  await assert.rejects(h.manage({ action: 'remove', id: ai.id, expectedRevision: 5 }), { code: 'NEWS_PROTECTED' });
  await h.manage({ action: 'save', id: ai.id, expectedRevision: 5, field: { name: ai.name, focus: ai.focus, sources: ai.sources, enabled: false } });
  const reopened = new News(h.domain, h.dependencies); t.after(() => reopened.dispose());
  assert.equal((await reopened.manage({ action: 'list' }, signal())).fields[0].enabled, false);
  await h.manage({ action: 'save', id: 'same-name', expectedRevision: 0, field: { ...field, name: ai.name } });
  await h.manage({ action: 'remove', id: 'same-name', expectedRevision: 1 });
});

test('每日阅读首页：技巧领域的日报只进学习区不进资讯栏，每日一章来自书架；书架读失败不影响资讯', async t => {
  const daily = { date: '2026-10-14', total: 1, daily: 1, books: [{ id: '00000000-0000-4000-8000-000000000001', title: '书', author: '', cover: false, chapters: 3, finished: false, chapter: { index: 0, title: '第一章', excerpt: '摘要', chars: 900 }, next: [{ index: 1, title: '第二章', chars: 800 }, { index: 2, title: '第三章', chars: 700 }] }] };
  let learning = async () => daily;
  const h = await harness(t, { learning: signal => learning(signal) }, { tips: true }); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  await h.run({ action: 'submit', receipt: c.receipt, items: [selection(c.candidates)] });
  const tips = await h.run({ action: 'candidates', fieldId: defaultTipsField.id });
  const tip = selection(tips.candidates);
  await h.run({ action: 'submit', receipt: tips.receipt, items: [tip] });
  h.setNow('2026-10-14T05:00:00Z');
  const home = await h.manage({ action: 'home' });
  assert.deepEqual(home.reports.map(report => report.fieldId), ['custom-one'], '技巧日报不进资讯栏');
  assert.equal(home.learning.tip.fieldId, defaultTipsField.id); assert.equal(home.learning.tip.title, tip.title); assert.equal(home.learning.tip.brief, tip.brief);
  assert.deepEqual([home.learning.tip.index, home.learning.tip.count, home.learning.tip.cutoff], [0, 1, tips.cutoff], '技巧带当期序号、条数和截点，技巧历史据此定位同一条');
  assert.deepEqual(home.learning.tipRecent, [{ date: '2026-10-12', cutoff: tips.cutoff, count: 1, status: 'complete' }], '近 14 天只列技巧领域有日报的日子');
  assert.deepEqual(home.learning.tipField, { name: 'AI 使用技巧', enabled: true, deleted: false });
  assert.deepEqual(home.learning.books, daily.books); assert.equal(home.learning.date, '2026-10-14');
  assert.equal(Object.hasOwn(home, 'errors'), false); assert.equal(Object.hasOwn(home, 'fields'), false);
  learning = async () => { throw new Error('磁盘读不到'); };
  const failed = await h.manage({ action: 'home' });
  assert.match(failed.learning.issue, /书架读取失败：磁盘读不到/); assert.deepEqual(failed.learning.books, []);
  assert.equal(failed.reports.length, 1); assert.equal(failed.learning.tip.title, tip.title);
  assert.equal(failed.learning.tipRecent.length, 1, '书架读失败不影响技巧卡');
});

test('内置“AI 使用技巧”领域：首次初始化建一次并纳入每日采集，员工删除后重启也不恢复', async t => {
  const h = await harness(t, {}, { tips: true });
  const list = await h.manage({ action: 'list' });
  assert.deepEqual(list.fields.map(field => field.id), [defaultNewsField.id, defaultTipsField.id]);
  const tips = list.fields.find(field => field.id === defaultTipsField.id);
  assert.equal(tips.enabled, true); assert.equal(tips.name, 'AI 使用技巧'); assert.deepEqual(tips.sources, defaultTipsField.sources);
  assert.deepEqual((await h.run({ action: 'fields' })).fields.map(field => field.id), [defaultNewsField.id, defaultTipsField.id]);
  await h.manage({ action: 'remove', id: defaultTipsField.id, expectedRevision: tips.revision });
  const restarted = new News(h.domain, h.dependencies);
  t.after(() => restarted.dispose());
  await restarted.initialize();
  assert.equal(restarted.all().some(field => field.id === defaultTipsField.id), false);
  assert.equal(restarted.record(defaultTipsField.id).deleted, true);
});

test('新增lifecycle表直接重开旧v1域，原字段与日报保持可读', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'whalewing-news-v1-')), ctx = new Context();
  new TypertRegistry(ctx); await ctx.plugin(Storage); await ctx.plugin(StorageJson, { root: directory }); await ctx.plugin(StorageDomain, { backend: 'json' });
  t.after(async () => { await ctx.fiber.dispose(); await rm(directory, { recursive: true, force: true }); });
  const { lifecycle: _, ...tables } = newsDomain.tables;
  const old = await ctx.storageDomain.open({ ...newsDomain, tables });
  await old.table('fields').put(defaultNewsField.id, { ...defaultNewsField, enabled: false, revision: 2 });
  await old.close();
  const domain = await ctx.storageDomain.open(newsDomain), owner = new News(domain, { identity: async () => 'news', catalog: async () => ({ tasks: [], available: true, issues: [] }) });
  t.after(() => owner.dispose());
  await owner.initialize();
  assert.equal(owner.record(defaultNewsField.id).revision, 3); assert.equal(domain.table('lifecycle').get('ai-protected').aiProtected, true);
});


test('当日 AI 技巧：取技巧领域最新一期里按日报自己的日期轮换出的那条，和技巧历史的“当天首页”同源', () => {
  const item = (title, extra = {}) => ({ category: 'research', label: 'media', title, link: `https://example.org/${encodeURIComponent(title)}`, brief: `${title}的做法`, relevance: '', eventKey: title, sources: [{ source: { name: '宝玉' }, url: 'https://baoyu.io/a' }], ...extra });
  const report = { fieldId: defaultTipsField.id, cutoff: '2026-10-12T00:00:00.000Z', items: [item('技巧一'), item('技巧二'), item('技巧三')] };
  const tip = dailyTip(report), next = dailyTip({ ...report, cutoff: '2026-10-13T00:00:00.000Z' });
  assert.notEqual(tip.title, next.title, '换一期日报换一条');
  assert.deepEqual(tip, dailyTip(structuredClone(report)), '同一期稳定，不随打开首页的时刻变化（当天日报没出时首页与历史仍指同一条）');
  assert.deepEqual(Object.keys(tip).sort(), ['brief', 'count', 'cutoff', 'date', 'fieldId', 'index', 'link', 'source', 'title']);
  assert.equal(tip.source, '宝玉'); assert.equal(tip.date, '2026-10-12'); assert.equal(tip.brief, `${tip.title}的做法`);
  // 序号与共享的 tipIndex 同源：首页、技巧历史“当天首页”和详情计数算出同一条。
  for (const value of [tip, next]) {
    assert.equal(value.index, tipIndex(value.date, 3)); assert.equal(value.title, report.items[value.index].title);
    assert.equal(value.count, 3); assert.equal(value.cutoff, `${value.date}T00:00:00.000Z`);
  }
  assert.equal(beijingDate(Date.parse('2026-10-12T16:00:00Z')), '2026-10-13'); assert.equal(tipIndex('2026-10-13', 0), 0);
  assert.equal(dailyTip({ ...report, items: [] }), null); assert.equal(dailyTip(undefined), null);
  const legacy = dailyTip({ ...report, items: [{ title: '旧格式', summary: '旧摘要', sources: [{ source: { name: '来源' }, url: 'https://example.org/old' }] }] });
  assert.equal(legacy.brief, '旧摘要'); assert.equal(legacy.link, 'https://example.org/old');
  assert.equal(defaultTipsField.sources.length, 9);
  for (const source of defaultTipsField.sources) assert.equal(newsUrl(source.url), source.url);
});


test('AI迁移标记落盘失败可重试同身份，已保存自定义来源不丢失', async t => {
  const h = await harness(t), original = h.news.lifecycleTable;
  await h.domain.table('fields').put(defaultNewsField.id, { ...defaultNewsField, revision: 2, enabled: false, deleted: true, focus: '保留关注', sources: [source] });
  h.news.lifecycleTable = { get: key => original.get(key), put: async () => { throw new Error('迁移标记落盘失败'); } };
  await assert.rejects(h.manage({ action: 'list' }), /迁移标记落盘失败/);
  assert.equal(original.get('ai-protected'), undefined);
  h.news.lifecycleTable = original;
  const list = await h.manage({ action: 'list' });
  assert.equal(list.fields.length, 1); assert.equal(list.fields[0].focus, '保留关注'); assert.deepEqual(list.fields[0].sources, [source]);
  assert.equal(original.get('ai-protected').aiProtected, true);
});


test('旧v1满20个自定义领域并已删除AI时，升级完整保留21领域及全部日报，所有消费者可读', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'whalewing-news-full-v1-')), ctx = new Context();
  new TypertRegistry(ctx); await ctx.plugin(Storage); await ctx.plugin(StorageJson, { root: directory }); await ctx.plugin(StorageDomain, { backend: 'json' });
  t.after(async () => { await ctx.fiber.dispose(); await rm(directory, { recursive: true, force: true }); });
  const { lifecycle: _, ...tables } = newsDomain.tables;
  const old = await ctx.storageDomain.open({ ...newsDomain, tables });
  const originalFields = Array.from({ length: 20 }, (_, index) => ({ ...field, id: `full-${index}`, revision: 2, deleted: false }));
  originalFields.push({ ...defaultNewsField, deleted: true, enabled: false, revision: 3, focus: '原AI关注描述', sources: [source] });
  const originalReports = originalFields.map(record => ({ fieldId: record.id, fieldName: record.name, fieldRevision: 2, start: '2026-10-11T00:00:00.000Z', cutoff: '2026-10-12T00:00:00.000Z', sessionId: 'news-session', completedAt: '2026-10-12T01:00:00.000Z', items: [], sourceStatus: [{ ...source, status: 'ok', candidates: 0 }], status: 'empty', coverage: '此期订阅没有窗口内文章' }));
  for (const record of originalFields) await old.table('fields').put(record.id, record);
  for (const report of originalReports) await old.table('reports').put(`${report.fieldId}/${report.cutoff}`, report);
  await old.close();
  const domain = await ctx.storageDomain.open(newsDomain);
  const owner = new News(domain, { identity: async () => 'news', catalog: async () => ({ tasks: [], available: true, issues: [] }) });
  t.after(() => owner.dispose());
  const list = await owner.manage({ action: 'list' }, signal());
  assert.equal(list.fields.length, 21); assert.equal(list.limits.maxFields, 21); assert.equal(list.historyFields.length, 21);
  assert.deepEqual(domain.table('lifecycle').get('ai-protected'), { aiProtected: true });
  for (const original of originalFields.filter(f => f.id !== defaultNewsField.id)) assert.deepEqual(owner.record(original.id), original);
  const ai = owner.record(defaultNewsField.id);
  assert.equal(ai.enabled, true); assert.equal(ai.deleted, false); assert.equal(ai.focus, '原AI关注描述'); assert.deepEqual(ai.sources, [source]);
  for (const report of originalReports) assert.deepEqual((await owner.manage({ action: 'report', fieldId: report.fieldId, cutoff: report.cutoff }, signal())).report, report);
  assert.equal((await owner.manage({ action: 'home' }, signal())).reports.length, 21);
  assert.equal((await owner.execute({ action: 'fields' }, { sessionId: 'news-session', signal: signal() })).fields.length, 21);
  for (const record of list.fields) owner.errors.set(record.id, { code: 'NEWS_FETCH_FAILED', message: '此领域采集失败' });
  assert.equal(Object.keys((await owner.manage({ action: 'list' }, signal())).errors).length, 21);
  await assert.rejects(owner.manage({ action: 'save', id: 'overflow', expectedRevision: 0, field }, signal()), { code: 'NEWS_LIMIT' });
  assert.equal(owner.record('overflow'), undefined);
  await owner.manage({ action: 'save', id: 'full-0', expectedRevision: 2, field: { ...field, focus: '容量满时仍可编辑' } }, signal());
  assert.equal(owner.record('full-0').focus, '容量满时仍可编辑');
  assert.equal((await owner.manage({ action: 'list' }, signal())).fields.length, 21);
  assert.equal([...domain.table('reports').keys()].length, 21);
});

test('新版日报：正文链接作为可选来源，条目按分类排序', async t => {
  const decoder = 'https://media.example.com/feed';
  const body = '<p>Read <a href="https://www.anthropic.com/news/haiku">the post</a>, <a href="https://media.example.com/other">ours</a>, <a href="https://twitter.com/intent/tweet?u=1">share</a>.</p>';
  const xml = feed(`<item><title>Haiku 5.5</title><link>https://media.example.com/haiku</link><pubDate>Sun, 11 Oct 2026 12:00:00 +0000</pubDate><description><![CDATA[${body}]]></description></item>${item('开源项目', 'Sun, 11 Oct 2026 13:00:00 +0000', 'https://example.com/repo')}`);
  const h = await harness(t, { fetch: async url => response(xml, url) });
  await h.manage({ action: 'save', id: 'custom-one', expectedRevision: 0, field: { ...field, sources: [{ ...source, url: decoder, kind: 'media' }] } });
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const haiku = c.candidates.find(x => x.title === 'Haiku 5.5'), repo = c.candidates.find(x => x.title === '开源项目');
  assert.deepEqual(haiku.links, ['https://www.anthropic.com/news/haiku'], '同站与分享链接不算来源');
  const originalItems = [
    { sourceIds: [repo.id], category: 'opensource', label: 'official', title: '研究员开源项目「Repo」', link: repo.url, brief: '一个开源项目。', relevance: '', eventKey: '开源 Repo' },
    { sourceIds: [haiku.id], category: 'model', label: 'official', title: 'Anthropic 发布小模型「Claude Haiku 5.5」', link: 'https://www.anthropic.com/news/haiku', brief: '新的小模型。', relevance: '', eventKey: 'Haiku 5.5 发布' },
  ];
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: originalItems }), { code: 'NEWS_EVIDENCE' }, '导航链接不证明发布主体、小模型或官方归因');
  assert.equal((await h.manage({ action: 'report', fieldId: 'custom-one', cutoff: c.cutoff })).report, null);
  assert.equal(haiku.excerpt, '');
  // 另建明确标注的合成正文；不改写原导航反例或放宽原外链、排序断言。
  const supported = xml.replace(body, 'Anthropic 发布小模型 Claude Haiku 5.5。' + body).replace('短摘要。', '研究员开源项目 Repo。');
  h.news.fetch = async url => response(supported, url);
  const supportedCandidates = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const result = await h.run({ action: 'submit', receipt: supportedCandidates.receipt, items: originalItems.map(value => ({ ...value, label: 'media' })) });
  assert.deepEqual(result.report.items.map(x => x.label), ['media', 'media'], '外链不自动将媒体候选升级成官方发布');
  assert.deepEqual(result.report.items.map(x => x.category), ['model', 'opensource'], '模型大事排在前面');
  assert.equal(result.report.items[0].link, 'https://www.anthropic.com/news/haiku', '链接可取正文里的官方地址');
});

test('新提交8条与旧日报15条只读兼容分别守住边界', async t => {
  const xml = feed(Array.from({ length: newsSubmitLimit }, (_, i) => item(`条目${i}`, undefined, `https://example.com/item-${i}`)).join(''));
  const h = await harness(t, { fetch: async url => response(xml, url) }); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const result = await h.run({ action: 'submit', receipt: c.receipt, items: c.candidates.map((candidate, i) => selection([candidate], { title: `厂商发布「Model-${i}」`, eventKey: `发布${i}` })) });
  assert.equal(result.report.items.length, newsSubmitLimit);
  // 原生存储中已有的15条日报保持原样；不通过放宽新提交来兼容历史。
  assert.equal(newsItemLimit, 15);
  const legacy = { ...result.report, items: Array.from({ length: newsItemLimit }, (_, i) => ({ title: `历史条目${i}`, summary: '旧格式摘要', importance: '旧格式影响说明', relevance: '旧格式关联', workImpact: '旧格式推断', eventKey: `历史${i}`, sources: result.report.items[i % newsSubmitLimit].sources })) };
  await h.domain.table('reports').put(`custom-one/${c.cutoff}`, legacy);
  const reloaded = new News(h.domain, h.dependencies); t.after(() => reloaded.dispose());
  assert.deepEqual((await reloaded.manage({ action: 'report', fieldId: 'custom-one', cutoff: c.cutoff }, signal())).report, legacy);
});

test('内置 AI 领域：员工没改过的旧默认来源升级为新版，改过的保持原样', async t => {
  const legacy = ['https://www.infoq.cn/feed', 'https://www.oschina.net/news/rss', 'https://blog.google/innovation-and-ai/technology/ai/rss/', 'https://huggingface.co/blog/feed.xml', 'https://openai.com/news/rss.xml'];
  const old = { ...structuredClone(defaultNewsField), revision: 3, sources: legacy.map(url => ({ name: url.slice(8, 20), url, kind: 'media', region: 'overseas' })) };
  for (const [sources, upgraded] of [[old.sources, true], [old.sources.slice(0, 2), false]]) {
    const h = await harness(t);
    await h.domain.table('fields').put(defaultNewsField.id, { ...old, sources });
    await h.domain.table('lifecycle').put('ai-protected', { aiProtected: true });
    const ai = (await h.manage({ action: 'list' })).fields.find(f => f.id === defaultNewsField.id);
    assert.equal(ai.sources.length, upgraded ? defaultNewsField.sources.length : 2);
    if (upgraded) assert.equal(ai.revision, 4);
  }
});


test('正文逐槽选择：跳过导航、链接壳及原标题，不按长度丢弃有效短正文', () => {
  const title = '模型 X';
  for (const shell of ['点击查看原文>', '点击查看原文&gt;', '点击查看原文&#62;', '<p><a href="https://example.com/post">阅读全文</a></p>', '<a href="https://example.com/post">模型 X</a>', '模型 X', '<p>Read <a href="https://example.com/post">the post</a>.</p>', '<a href="https://example.com/post">Arbitrary destination text</a>']) {
    assert.equal(newsExcerpt(title, [shell]), '', shell);
    assert.equal(newsExcerpt(title, [shell, '<p>已开源。</p>']), '已开源。', '后槽有效短正文不被前槽挡住');
  }
  assert.equal(newsExcerpt(title, ['文章讨论了“查看原文”按钮的实现。']), '文章讨论了“查看原文”按钮的实现。', '不使用关键词黑名单');
  assert.equal(newsExcerpt(title, ['<p>模型 X 已开源，见<a href="https://example.com/post">代码</a>。</p>']), '模型 X 已开源，见 代码 。');
  const rss = feed('<item><title>模型 X</title><link>https://example.com/one</link><pubDate>2026-10-11T12:00:00Z</pubDate><description>点击查看原文&gt;</description><content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[<p>已开源。</p>]]></content:encoded></item>');
  const window = newsWindow(Date.parse('2026-10-12T05:00:00Z'));
  assert.equal(parseNewsFeed(rss, source, window, window.cutoff)[0].excerpt, '已开源。');
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>模型 X</title><link href="https://example.com/one"/><published>2026-10-11T12:00:00Z</published><summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><a href="https://example.com/post">任意链接标题</a></div></summary><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>已开源。</p></div></content></entry></feed>';
  assert.equal(parseNewsFeed(atom, source, window, window.cutoff)[0].excerpt, '已开源。');
});

test('headline 严格输入只允许三个字段和一个来源，普通标题仍保持120字上限', () => {
  const contract = newsContract(z), headline = { sourceIds: ['a'.repeat(64)], category: 'model', label: 'headline' };
  const submit = value => ({ action: 'submit', receipt: 'receipt', items: [value] });
  assert.deepEqual(contract.execute.parse(submit(headline)).items[0], headline);
  for (const key of ['title', 'brief', 'link', 'relevance', 'eventKey']) assert.throws(() => contract.execute.parse(submit({ ...headline, [key]: '模型补写' })), { name: 'ZodError', message: new RegExp(`${key}|unrecognized`, 'i') });
  for (const sourceIds of [[], ['a'.repeat(64), 'b'.repeat(64)]]) assert.throws(() => contract.execute.parse(submit({ ...headline, sourceIds })), { name: 'ZodError', message: /sourceIds|too_small|too_big/i });
  const ordinary = selection([{ id: 'a'.repeat(64), url: 'https://example.com/one' }]);
  assert.equal(contract.execute.parse(submit({ ...ordinary, title: '字'.repeat(120) })).items[0].title.length, 120);
  assert.throws(() => contract.execute.parse(submit({ ...ordinary, title: '字'.repeat(121) })), { name: 'ZodError', message: /title|too_big/i });
});

test('证据按每条自身来源核对，headline和普通分支反向拒收后可用同receipt重试', async t => {
  const title = 'Source headline ' + 'x'.repeat(224);
  const xml = feed(item(title, undefined, 'https://example.com/title').replace('短摘要。', '点击查看原文&gt;') + item('正文模型', undefined, 'https://example.com/body').replace('短摘要。', '厂商发布了 Model-1。'));
  const h = await harness(t, { fetch: async url => response(xml, url) }); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const noBody = c.candidates[0], body = c.candidates[1];
  assert.equal(noBody.title.length, 240); assert.equal(noBody.excerpt, '');
  const headline = { sourceIds: [noBody.id], category: 'research', label: 'headline' };
  const ordinary = selection([body]);
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [ordinary, selection([noBody], { title: '凭空生成标题', eventKey: '无正文事件' })] }), { code: 'NEWS_EVIDENCE' });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [{ ...headline, sourceIds: [body.id] }] }), { code: 'NEWS_EVIDENCE' });
  assert.equal([...h.domain.table('reports').keys()].length, 0);
  const report = (await h.run({ action: 'submit', receipt: c.receipt, items: [headline, ordinary] })).report;
  assert.deepEqual(report.items.map(item => item.category), ['model', 'research']);
  assert.deepEqual(report.items[1], { category: 'research', label: 'headline', title, link: noBody.url, brief: headlineBrief, relevance: '', eventKey: `headline:${noBody.id}`, sources: [noBody] });
  assert.deepEqual((await h.manage({ action: 'report', fieldId: 'custom-one', cutoff: c.cutoff })).report, report);
  const restored = new News(h.domain, h.dependencies); t.after(() => restored.dispose());
  assert.deepEqual((await restored.manage({ action: 'home' }, signal())).reports[0], report);
});

test('普通条目可以合并同事件的标题来源与有效正文，来源和链接不自动升级标签', async t => {
  const xml = feed(item('模型 X', undefined, 'https://example.com/title').replace('短摘要。', '') + item('模型 X 已开源', undefined, 'https://example.com/body').replace('短摘要。', '报道：模型 X 已开源。'));
  const h = await harness(t, { fetch: async url => response(xml, url) }); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const submitted = selection(c.candidates, { sourceIds: c.candidates.map(candidate => candidate.id), label: 'media', title: '模型「X」已开源', brief: '报道指出模型 X 已开源。', eventKey: 'X 开源' });
  const report = (await h.run({ action: 'submit', receipt: c.receipt, items: [submitted] })).report;
  assert.equal(report.items[0].label, 'media'); assert.equal(report.items[0].sources.length, 2); assert.equal(report.items[0].link, c.candidates[0].url);
});

test('headline共用来源身份、来源单次使用、标题/事件去重及八条上限', async t => {
  const xml = feed(Array.from({ length: 9 }, (_, i) => item(i === 1 ? '原标题0' : `原标题${i}`, undefined, `https://example.com/title-${i}`).replace('短摘要。', '')).join('') + item('普通正文', undefined, 'https://example.com/body'));
  const h = await harness(t, { fetch: async url => response(xml, url) }); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const headline = index => ({ sourceIds: [c.candidates[index].id], category: 'research', label: 'headline' });
  const submit = items => h.run({ action: 'submit', receipt: c.receipt, items });
  await assert.rejects(submit([{ ...headline(0), sourceIds: ['f'.repeat(64)] }]), { code: 'NEWS_SOURCE' });
  await assert.rejects(submit([headline(0), headline(0)]), { code: 'NEWS_DUPLICATE' });
  await assert.rejects(submit([headline(0), headline(1)]), { code: 'NEWS_DUPLICATE' });
  await assert.rejects(submit([headline(0), selection([c.candidates[9]], { title: '原标题0' })]), { code: 'NEWS_DUPLICATE' });
  await assert.rejects(submit([headline(0), selection([c.candidates[9]], { eventKey: `headline:${c.candidates[0].id}` })]), { code: 'NEWS_DUPLICATE' });
  await assert.rejects(submit(Array.from({ length: 9 }, (_, i) => headline(i))), { code: 'NEWS_TOO_MANY' });
  assert.equal([...h.domain.table('reports').keys()].length, 0);
  assert.equal((await submit([0, 2, 3, 4, 5, 6, 7, 8].map(headline))).report.items.length, 8);
});

test('headline凭据取消及提交前过期仍拒收且不写报告', async t => {
  const h = await harness(t, { fetch: async url => response(feed(item().replace('短摘要。', '')), url) }); await h.enable();
  const controller = new AbortController();
  const c = await h.news.execute({ action: 'candidates', fieldId: 'custom-one' }, { sessionId: 'news-session', signal: controller.signal });
  const headline = candidate => ({ sourceIds: [candidate.id], category: 'model', label: 'headline' });
  controller.abort();
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [headline(c.candidates[0])] }), { code: 'NEWS_RECEIPT' });
  const retry = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  h.dependencies.catalog = async () => { h.setNow('2026-10-12T06:00:00Z'); return { available: true, tasks: [], issues: [] }; };
  await assert.rejects(h.run({ action: 'submit', receipt: retry.receipt, items: [headline(retry.candidates[0])] }), { code: 'NEWS_RECEIPT' });
  assert.equal([...h.domain.table('reports').keys()].length, 0);
});

// 真实验收中两条失败输入与输出的逐值摘录；保持原文，不把改写后的样本当原失败复验。
const originalEvidenceFailures = [
  {
    "candidate": {
      "id": "55667de4f4afc6e7729669612911a02e3a0bb995bbeab794db22b847121b6056",
      "title": "Gemini 4 Argon：为您解决最棘手的问题",
      "url": "https://www.infoq.cn/article/LkxBOvOJWmQGMQemUOrX",
      "publishedAt": "2026-10-19T11:10:27.000Z",
      "eventTime": null,
      "collectedAt": "2026-10-20T07:30:05.622Z",
      "excerpt": "点击查看原文>",
      "links": [],
      "source": {
        "name": "InfoQ 中国",
        "url": "https://www.infoq.cn/feed",
        "kind": "media",
        "region": "domestic"
      }
    },
    "output": {
      "sourceIds": [
        "55667de4f4afc6e7729669612911a02e3a0bb995bbeab794db22b847121b6056"
      ],
      "category": "model",
      "label": "media",
      "eventKey": "Google 发布 Gemini 4 Argon",
      "title": "谷歌发布模型「Gemini 4 Argon」",
      "link": "https://www.infoq.cn/article/LkxBOvOJWmQGMQemUOrX",
      "brief": "名为「Gemini 4 Argon」的谷歌新模型，主打处理最棘手的问题；候选未提供参数与上线时间等细节。",
      "relevance": ""
    }
  },
  {
    "candidate": {
      "id": "df978cfab948a254c72933bbf9aa304e33c9d74f889cf9fb6e4af4f5f4bb1b48",
      "title": "OpenCode 2.0 正式发布：一次“重大改造”，旧插件全部报废",
      "url": "https://www.infoq.cn/article/IK5AWDwovCu5lx3e3mhc",
      "publishedAt": "2026-10-19T09:51:45.000Z",
      "eventTime": null,
      "collectedAt": "2026-10-20T07:30:05.622Z",
      "excerpt": "点击查看原文>",
      "links": [],
      "source": {
        "name": "InfoQ 中国",
        "url": "https://www.infoq.cn/feed",
        "kind": "media",
        "region": "domestic"
      }
    },
    "output": {
      "sourceIds": [
        "df978cfab948a254c72933bbf9aa304e33c9d74f889cf9fb6e4af4f5f4bb1b48"
      ],
      "category": "agent",
      "label": "media",
      "eventKey": "OpenCode 发布 2.0",
      "title": "OpenCode 发布「2.0」，旧插件全部报废",
      "link": "https://www.infoq.cn/article/IK5AWDwovCu5lx3e3mhc",
      "brief": "OpenCode 2.0 正式发布，官方称这是一次重大改造，旧插件全部失效；候选未提供更多迁移细节。",
      "relevance": ""
    }
  }
];

test('原Gemini补发布主体与OpenCode补官方称均写前NEWS_EVIDENCE拒收，历史保留', async t => {
  for (const { candidate, output } of originalEvidenceFailures) await t.test(candidate.title, async t => {
    const xml = feed(`<item><title><![CDATA[${candidate.title}]]></title><link>${candidate.url}</link><pubDate>${candidate.publishedAt}</pubDate><description><![CDATA[${candidate.excerpt}]]></description></item>`);
    const h = await harness(t, { fetch: async url => response(xml, url) }); await h.enable();
    const previous = await h.run({ action: 'candidates', fieldId: 'custom-one' });
    const previousReport = (await h.run({ action: 'submit', receipt: previous.receipt, items: [] })).report;
    h.setNow(candidate.collectedAt);
    const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
    assert.equal(c.candidates[0].id, candidate.id); assert.equal(c.candidates[0].excerpt, '');
    const unchanged = structuredClone(output);
    await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [output] }), { code: 'NEWS_EVIDENCE' });
    assert.deepEqual(output, unchanged);
    assert.equal((await h.manage({ action: 'report', fieldId: 'custom-one', cutoff: c.cutoff })).report, null);
    assert.deepEqual((await h.manage({ action: 'report', fieldId: 'custom-one', cutoff: previous.cutoff })).report, previousReport);
    // 后续合法选择是独立的恢复路径，不声称原模型输出已经变为正确。
    const report = (await h.run({ action: 'submit', receipt: c.receipt, items: [{ sourceIds: [candidate.id], category: output.category, label: 'headline' }] })).report;
    assert.equal(report.items[0].title, candidate.title); assert.equal(report.items[0].brief, headlineBrief);
    assert.equal(report.items[0].link, candidate.url); assert.equal(report.items[0].label, 'headline');
  });
});


// 同一 XHTML URI 的不同 XML 拼写必须在唯一 SAX 边界得到相同证据，不绕过保存准入。
const xhtmlEvidenceFeed = (prefixed, withBody) => {
  const prefix = prefixed ? 'x:' : '', namespace = prefixed ? 'xmlns:x' : 'xmlns';
  const wrap = content => `<${prefix}div ${namespace}="http://www.w3.org/1999/xhtml">${content}</${prefix}div>`;
  const link = `<${prefix}a href="https://upstream.example.org/release">任意链接标题</${prefix}a>`;
  const body = `<${prefix}p>已开源，<${prefix}a href="https://code.example.org/repo">代码</${prefix}a>可下载。</${prefix}p>`;
  return `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>模型 X</title><link href="https://example.com/one"/><published>2026-10-11T12:00:00Z</published><summary type="xhtml">${wrap(link)}</summary>${withBody ? `<content type="xhtml">${wrap(body)}</content>` : ''}</entry></feed>`;
};

test('Atom XHTML默认与前缀命名空间：纯链接不挡后槽正文，来源链接保持相同', () => {
  const window = newsWindow(Date.parse('2026-10-12T05:00:00Z'));
  for (const withBody of [false, true]) {
    const variants = [false, true].map(prefixed => parseNewsFeed(xhtmlEvidenceFeed(prefixed, withBody), source, window, window.cutoff));
    assert.deepEqual(variants[1], variants[0], 'XML前缀不是证据强度差异');
    assert.equal(variants[0][0].excerpt, withBody ? '已开源， 代码 可下载。' : '');
    assert.deepEqual(variants[0][0].links, withBody ? ['https://upstream.example.org/release', 'https://code.example.org/repo'] : ['https://upstream.example.org/release']);
  }
});

test('Atom XHTML前缀链接壳普通提交拒收，headline投影与默认命名空间一致，有正文仍正常概括', async t => {
  for (const withBody of [false, true]) {
    const saved = [];
    for (const prefixed of [false, true]) {
      const h = await harness(t, { fetch: async url => response(xhtmlEvidenceFeed(prefixed, withBody), url) }); await h.enable();
      const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
      const headline = { sourceIds: [c.candidates[0].id], category: 'model', label: 'headline' };
      const ordinary = selection(c.candidates, { title: '模型「X」已开源', label: 'media', brief: '已开源，代码可下载。', eventKey: '模型X开源', link: 'https://code.example.org/repo' });
      await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [withBody ? headline : ordinary] }), { code: 'NEWS_EVIDENCE' }, `prefixed=${prefixed}, withBody=${withBody}`);
      assert.equal([...h.domain.table('reports').keys()].length, 0);
      const report = (await h.run({ action: 'submit', receipt: c.receipt, items: [withBody ? ordinary : headline] })).report;
      saved.push(report.items[0]);
      if (!withBody) {
        assert.equal(report.items[0].title, c.candidates[0].title);
        assert.equal(report.items[0].link, c.candidates[0].url);
        assert.equal(report.items[0].brief, headlineBrief);
      } else {
        assert.equal(report.items[0].brief, ordinary.brief);
        assert.equal(report.items[0].link, ordinary.link);
      }
    }
    assert.deepEqual(saved[1], saved[0], '保存投影不随XML命名空间前缀变化');
  }
});

// 直接落盘的已完成日报：count 条技巧，partial 表示有来源失败；只用于读取侧用例，不经模型提交。
const storedReport = (fieldId, date, count, status = count ? 'complete' : 'empty') => {
  const cutoff = `${date}T00:00:00.000Z`, start = new Date(Date.parse(cutoff) - 86400000).toISOString();
  const items = Array.from({ length: count }, (_, i) => {
    const url = `https://example.com/${fieldId}/${date}/${i}`;
    return { category: 'research', label: 'media', title: `${date} 第 ${i + 1} 条技巧`, link: url, brief: `第 ${i + 1} 条的做法`, relevance: '', eventKey: `${date}-${i}`, sources: [{ id: createHash('sha256').update(url).digest('hex'), title: `原文 ${i + 1}`, url, publishedAt: start, eventTime: null, collectedAt: cutoff, excerpt: '正文', source }] };
  });
  const sourceStatus = [status === 'partial' ? { ...source, status: 'failed', message: '网络失败' } : { ...source, status: 'ok', candidates: count }];
  return { fieldId, fieldName: fieldId === defaultTipsField.id ? defaultTipsField.name : field.name, fieldRevision: 1, start, cutoff, sessionId: 'news-session', completedAt: cutoff, items, sourceStatus, status, coverage: '测试日报' };
};
const putReports = async (h, reports) => { for (const report of reports) await h.domain.table('reports').put(`${report.fieldId}/${report.cutoff}`, report); };
const dayRow = (date, count, status) => ({ date, cutoff: `${date}T00:00:00.000Z`, count, status });

test('技巧历史日期索引：只回日期、截点、条数和状态，日期倒序，first 是第一期；停用、删除后仍只读可用且不联网', async t => {
  let fetches = 0;
  const h = await harness(t, { fetch: async () => { fetches++; throw new Error('读历史不应联网'); } }, { tips: true });
  await putReports(h, [storedReport(defaultTipsField.id, '2026-10-01', 3), storedReport(defaultTipsField.id, '2026-10-04', 2, 'partial'), storedReport('custom-one', '2026-10-02', 1), storedReport(defaultTipsField.id, '2026-10-03', 0)]);
  const expected = { fieldId: defaultTipsField.id, first: '2026-10-01', days: [dayRow('2026-10-04', 2, 'partial'), dayRow('2026-10-03', 0, 'empty'), dayRow('2026-10-01', 3, 'complete')] };
  assert.deepEqual(await h.manage({ action: 'days', fieldId: defaultTipsField.id }), expected, '其它领域的日报不混入，不带正文');
  assert.deepEqual(await h.manage({ action: 'days', fieldId: 'never-used' }), { fieldId: 'never-used', first: null, days: [] });
  const readAll = async () => {
    assert.deepEqual(await h.manage({ action: 'days', fieldId: defaultTipsField.id }), expected);
    assert.deepEqual((await h.manage({ action: 'reports', fieldId: defaultTipsField.id })).reports.map(r => r.cutoff.slice(0, 10)), ['2026-10-04', '2026-10-03', '2026-10-01']);
    assert.deepEqual((await h.manage({ action: 'reports', fieldId: defaultTipsField.id, after: '2026-10-01T00:00:00.000Z' })).reports.map(r => r.cutoff.slice(0, 10)), ['2026-10-03', '2026-10-04']);
    assert.equal((await h.manage({ action: 'report', fieldId: defaultTipsField.id, cutoff: '2026-10-04T00:00:00.000Z' })).report.items.length, 2);
  };
  const tips = h.news.record(defaultTipsField.id);
  await h.manage({ action: 'save', id: tips.id, expectedRevision: tips.revision, field: { name: tips.name, focus: tips.focus, sources: tips.sources, enabled: false } });
  await readAll();
  await h.manage({ action: 'remove', id: tips.id, expectedRevision: tips.revision + 1 });
  assert.equal(h.news.record(tips.id).deleted, true);
  await readAll();
  const reopened = new News(h.domain, h.dependencies); t.after(() => reopened.dispose());
  assert.deepEqual(await reopened.manage({ action: 'days', fieldId: defaultTipsField.id }, signal()), expected, '重开后从已存日报重建索引');
  assert.equal(fetches, 0, '只读已保存的日报，不发起采集');
});

test('日期索引在内存里复用，新日报写入后作废；写入报错但已落盘时也不留旧索引', async t => {
  const h = await harness(t, {}, { tips: true });
  await putReports(h, [storedReport(defaultTipsField.id, '2026-10-10', 2)]);
  assert.deepEqual((await h.manage({ action: 'days', fieldId: defaultTipsField.id })).days.map(d => d.date), ['2026-10-10']);
  const original = h.news.reports; let reads = 0, failPut = true;
  h.news.reports = { keys: () => { reads++; return original.keys(); }, get: key => { reads++; return original.get(key); }, put: async (key, value) => { await original.put(key, value); if (failPut) throw new Error('回执丢失'); } };
  assert.equal((await h.manage({ action: 'days', fieldId: defaultTipsField.id })).days.length, 1);
  assert.equal(reads, 0, '索引已在内存里，不再扫日报');
  assert.equal((await h.manage({ action: 'home' })).learning.tipRecent.length, 1);
  const homeReads = reads;
  assert.equal((await h.manage({ action: 'days', fieldId: defaultTipsField.id })).days.length, 1);
  assert.equal(reads, homeReads, '刻度尺复用首页已建好的索引，不逐期重读');
  const c = await h.run({ action: 'candidates', fieldId: defaultTipsField.id });
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [selection(c.candidates)] }), /回执丢失/);
  assert.deepEqual((await h.manage({ action: 'days', fieldId: defaultTipsField.id })).days, [dayRow('2026-10-12', 1, 'complete'), dayRow('2026-10-10', 2, 'complete')]);
  failPut = false; h.setNow('2026-10-13T05:00:00Z');
  const next = await h.run({ action: 'candidates', fieldId: defaultTipsField.id });
  await h.run({ action: 'submit', receipt: next.receipt, items: [] });
  const index = await h.manage({ action: 'days', fieldId: defaultTipsField.id });
  assert.deepEqual(index.days.map(d => [d.date, d.status]), [['2026-10-13', 'empty'], ['2026-10-12', 'complete'], ['2026-10-10', 'complete']]);
  assert.equal(index.first, '2026-10-10');
});

test('首页技巧：当天那条与 report 原文同源，近 14 天含今天往前 13 天、新的在前，领域状态随记录变化', async t => {
  const learning = async () => ({ date: '2026-10-24', total: 0, daily: 0, books: [] });
  const h = await harness(t, { learning }, { tips: true });
  h.setNow('2026-10-24T05:00:00Z');
  await putReports(h, [
    storedReport(defaultTipsField.id, '2026-10-09', 4), storedReport(defaultTipsField.id, '2026-10-10', 4), storedReport(defaultTipsField.id, '2026-10-11', 5),
    storedReport(defaultTipsField.id, '2026-10-15', 0), storedReport(defaultTipsField.id, '2026-10-23', 3, 'partial'), storedReport(defaultTipsField.id, '2026-10-24', 6),
    storedReport('custom-one', '2026-10-22', 2),
  ]);
  const home = await h.manage({ action: 'home' });
  assert.deepEqual(home.learning.tipRecent, [dayRow('2026-10-24', 6, 'complete'), dayRow('2026-10-23', 3, 'partial'), dayRow('2026-10-15', 0, 'empty'), dayRow('2026-10-11', 5, 'complete')], '10-10 已超出近 14 天，其它领域不算');
  const { tip } = home.learning;
  assert.equal(tip.cutoff, '2026-10-24T00:00:00.000Z'); assert.equal(tip.count, 6); assert.equal(tip.index, tipIndex('2026-10-24', 6));
  const full = (await h.manage({ action: 'report', fieldId: tip.fieldId, cutoff: tip.cutoff })).report;
  assert.equal(full.items[tip.index].title, tip.title, '用 cutoff 取整期后，index 指向首页那一条');
  assert.deepEqual(home.learning.tipField, { name: 'AI 使用技巧', enabled: true, deleted: false });
  // 每天都有日报时最多 14 天；用新实例重建索引，不依赖上一个实例的缓存。
  await putReports(h, Array.from({ length: 24 }, (_, i) => storedReport(defaultTipsField.id, `2026-10-${String(i + 1).padStart(2, '0')}`, 2)));
  const busy = new News(h.domain, h.dependencies); t.after(() => busy.dispose());
  const recent = (await busy.manage({ action: 'home' }, signal())).learning.tipRecent;
  assert.equal(recent.length, 14); assert.equal(recent[0].date, '2026-10-24'); assert.equal(recent.at(-1).date, '2026-10-11');
  const tips = h.news.record(defaultTipsField.id);
  await h.manage({ action: 'save', id: tips.id, expectedRevision: tips.revision, field: { name: '用 AI 的小技巧', focus: tips.focus, sources: tips.sources, enabled: false } });
  assert.deepEqual((await h.manage({ action: 'home' })).learning.tipField, { name: '用 AI 的小技巧', enabled: false, deleted: false }, '区块标题跟随领域名，停用时界面显示已停用');
  await h.manage({ action: 'remove', id: tips.id, expectedRevision: tips.revision + 1 });
  assert.deepEqual((await h.manage({ action: 'home' })).learning.tipField, { name: '用 AI 的小技巧', enabled: false, deleted: true });
  const missing = await harness(t, { learning });
  assert.equal((await missing.manage({ action: 'home' })).learning.tipField, null, '技巧领域记录不存在');
});

test('往期日报翻页：before 倒序配 nextBefore 保持原样，after 往更新补读、离 after 最近的在前配 nextAfter', async t => {
  const h = await harness(t, {}, { tips: true });
  const dates = Array.from({ length: 35 }, (_, i) => new Date(Date.parse('2026-09-01T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
  await putReports(h, [...dates.map(date => storedReport(defaultTipsField.id, date, 1)), storedReport('custom-one', '2026-09-20', 1)]);
  const read = input => h.manage({ action: 'reports', fieldId: defaultTipsField.id, ...input });
  const days = result => result.reports.map(r => r.cutoff.slice(0, 10));
  const latest = await read({});
  assert.deepEqual(days(latest), dates.slice(5).reverse()); assert.equal(latest.nextBefore, '2026-09-06T00:00:00.000Z');
  assert.equal(Object.hasOwn(latest, 'nextAfter'), false, '往下翻页的结果形状不变');
  const older = await read({ before: latest.nextBefore });
  assert.deepEqual(days(older), dates.slice(0, 5).reverse()); assert.equal(older.nextBefore, null);
  assert.deepEqual(days(await read({ before: '2026-09-10T00:00:00Z' })).slice(0, 2), ['2026-09-09', '2026-09-08'], '跳到某天：不带毫秒的截点也不含当天');
  const newer = await read({ after: '2026-09-01T00:00:00.000Z' });
  assert.deepEqual(days(newer), dates.slice(1, 31)); assert.equal(newer.nextAfter, '2026-10-01T00:00:00.000Z'); assert.equal(newer.nextBefore, null);
  const rest = await read({ after: newer.nextAfter });
  assert.deepEqual(days(rest), dates.slice(31)); assert.equal(rest.nextAfter, null);
  assert.deepEqual(await read({ after: '2026-10-05T00:00:00.000Z' }), { reports: [], nextBefore: null, nextAfter: null });
  assert.ok([latest, older, newer, rest].every(result => result.reports.every(r => r.fieldId === defaultTipsField.id)));
  await assert.rejects(read({ before: '2026-09-10T00:00:00.000Z', after: '2026-09-01T00:00:00.000Z' }), /before 和 after 只能给一个/);
});

// —— 2026-11-14 真模型跑了一期之后补的 ——
// 那一期模型把一个 64 位来源编号抄错了一个字符，整份提交被拒两次，报错只说“包含本轮未取得的来源”；它单拿一条去试，那一条存下后这一期就定了。
const twoItems = feed(item('模型甲发布', undefined, 'https://example.com/a') + item('工具乙开源', undefined, 'https://example.com/b'));
const secondItem = (candidate, id = candidate.id) => selection([candidate], { sourceIds: [id], title: '开发者开源工具「乙」', eventKey: '工具乙开源', category: 'opensource', label: 'media', link: candidate.url });

test('来源编号对不上时报错写明第几条、哪个编号，什么都不存；改掉后用同一 receipt 交完整列表，存下后这一期就定了', async t => {
  const h = await harness(t, { fetch: async url => response(twoItems, url) }); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const [first, second] = c.candidates;
  const wrong = second.id.slice(0, 20) + (second.id[20] === 'a' ? 'b' : 'a') + second.id.slice(21);
  await assert.rejects(h.run({ action: 'submit', receipt: c.receipt, items: [selection([first]), secondItem(second, wrong)] }), error => {
    assert.equal(error.code, 'NEWS_SOURCE');
    assert.ok(error.message.startsWith(`NEWS_SOURCE: 第 2 条的来源编号 ${wrong.slice(0, 24)} 不在本次候选里。`), error.message);
    assert.ok(error.message.endsWith('用同一 receipt 重新提交完整的列表；不要先交一两条试，提交成功这一期就定了'), error.message);
    return true;
  });
  assert.equal([...h.domain.table('reports').keys()].length, 0, '被拒的提交什么都不存');
  const saved = await h.run({ action: 'submit', receipt: c.receipt, items: [selection([first]), secondItem(second)] });
  assert.deepEqual([saved.completed, saved.recovered, saved.report.items.length], [true, false, 2]);
  const again = await h.run({ action: 'submit', receipt: c.receipt, items: [selection([first])] });
  assert.deepEqual([again.completed, again.recovered, again.report.items.length], [true, true, 2], '再交只拿回已存的那份，不覆盖');
});

test('别的报错也写明是第几条：重复用同一来源、同一事件、链接不是这一条的、有正文却走来源标题分支', async t => {
  const h = await harness(t, { fetch: async url => response(twoItems, url) }); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const [first, second] = c.candidates, submit = items => h.run({ action: 'submit', receipt: c.receipt, items });
  await assert.rejects(submit([selection([first]), secondItem(second, first.id)]), { code: 'NEWS_DUPLICATE', message: /^NEWS_DUPLICATE: 第 2 条：同一来源只可使用一次/ });
  await assert.rejects(submit([selection([first]), { ...secondItem(second), eventKey: selection([first]).eventKey }]), { code: 'NEWS_DUPLICATE', message: /^NEWS_DUPLICATE: 第 2 条和前面的条目是同一事件或同一标题/ });
  await assert.rejects(submit([selection([first]), { ...secondItem(second), link: first.url }]), { code: 'NEWS_SOURCE', message: /^NEWS_SOURCE: 第 2 条：条目链接须取自本条来源的地址/ });
  await assert.rejects(submit([selection([first]), { sourceIds: [second.id], category: 'research', label: 'headline' }]), { code: 'NEWS_EVIDENCE', message: /^NEWS_EVIDENCE: 第 2 条：此候选有有效正文/ });
  assert.equal([...h.domain.table('reports').keys()].length, 0);
});

test('来源编号认 12 位以上、只对上一个候选的前缀：不够 12 位不认，对上两个要求写全，短的和完整的引同一个算重复；存下的日报里是完整编号', async t => {
  const h = await harness(t); await h.enable();
  const c = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  const full = c.candidates[0].id, submit = sourceIds => h.run({ action: 'submit', receipt: c.receipt, items: [selection(c.candidates, { sourceIds })] });
  assert.equal(newsShortId, 12);
  await assert.rejects(submit([full.slice(0, 11)]), { code: 'NEWS_SOURCE', message: /^NEWS_SOURCE: 第 1 条的来源编号 .{11} 不在本次候选里/ });
  await assert.rejects(submit([full.slice(0, 12), full]), { code: 'NEWS_DUPLICATE' });
  // 凭据里再放一个前 12 位相同的候选：短编号对上两个，要求写全；写全了照样认。
  const run = h.news.receipts.get(c.receipt), twin = { ...c.candidates[0], id: full.slice(0, 12) + (full[12] === 'f' ? '0' : 'f') + full.slice(13), url: 'https://example.com/twin' };
  run.candidates.push(twin);
  await assert.rejects(submit([full.slice(0, 12)]), { code: 'NEWS_SOURCE', message: /对上了不止一个候选/ });
  run.candidates.pop();
  const saved = await submit([full.slice(0, 12)]);
  assert.equal(saved.completed, true); assert.equal(saved.report.items[0].sources[0].id, full);
});

test('交给模型的候选：短编号、不带重复的来源配置，上周清单和来源状态排在候选前面；超过预算就截短摘要，候选一条不丢、有正文的仍有正文；已完成的期次原样返回', () => {
  const id = index => createHash('sha256').update(`候选${index}`).digest('hex');
  const links = ['https://example.org/release', 'https://example.org/repo'];
  const candidate = index => ({ id: id(index), title: `候选标题 ${index}`, url: `https://example.com/post/${index}`, publishedAt: '2026-11-13T02:00:00.000Z', eventTime: null, collectedAt: '2026-11-14T00:00:05.000Z', excerpt: index % 5 ? '正'.repeat(500) : '', links, source });
  const result = (count, extra = {}) => ({ receipt: '00000000-0000-4000-8000-000000000001', field: { id: 'custom-one', revision: 1, deleted: false, ...field }, start: '2026-11-13T00:00:00.000Z', cutoff: '2026-11-14T00:00:00.000Z', candidates: Array.from({ length: count }, (_, index) => candidate(index)), sources: [{ ...source, status: 'ok', candidates: count }, { ...source, name: '坏源', url: 'https://example.com/bad', status: 'failed', message: '连接失败' }], coverage: '仅覆盖配置订阅。', ...extra });
  const lastWeek = [{ ref: '2026-11-09#1', date: '2026-11-09', title: '上周的一件事' }];
  const small = candidatesForModel(result(3, { lastWeek }));
  assert.deepEqual(Object.keys(small), ['receipt', 'field', 'start', 'cutoff', 'lastWeek', 'sources', 'coverage', 'candidates']);
  assert.deepEqual(small.field, { id: 'custom-one', name: field.name, focus: field.focus });
  assert.deepEqual(small.lastWeek, lastWeek);
  assert.deepEqual(small.sources, [{ name: source.name, status: 'ok', candidates: 3 }, { name: '坏源', status: 'failed', message: '连接失败' }]);
  assert.deepEqual(small.candidates[1], { id: id(1).slice(0, 12), source: source.name, kind: 'primary', title: '候选标题 1', url: 'https://example.com/post/1', publishedAt: '2026-11-13T02:00:00.000Z', excerpt: '正'.repeat(500), links });
  assert.equal(small.candidates[0].excerpt, '', '没有正文的还是空的');
  assert.equal(small.coverage, '仅覆盖配置订阅。', '没截短时不加说明');
  assert.equal(Object.hasOwn(candidatesForModel(result(1)), 'lastWeek'), false);
  // 120 条、多数带 500 字正文：原样九万多字，压到预算以内。
  const big = result(120), shown = candidatesForModel(big), text = JSON.stringify(shown);
  assert.ok(JSON.stringify(big).length > 2 * newsModelBudget);
  assert.ok(text.length <= newsModelBudget, `${text.length} 字`);
  assert.equal(shown.candidates.length, 120, '候选一条不丢');
  assert.equal(shown.candidates.filter(entry => entry.excerpt).length, big.candidates.filter(entry => entry.excerpt).length, '有正文的截短后仍有正文');
  const longest = Math.max(...shown.candidates.map(entry => [...entry.excerpt].length));
  assert.ok(longest < 500);
  assert.ok(shown.candidates.filter(entry => entry.excerpt).every(entry => entry.excerpt.endsWith('…')));
  assert.ok(shown.coverage.includes(`每条 excerpt 只给了前 ${longest} 字`), shown.coverage);
  // 预算再紧：不带正文里的外链，并在 coverage 里说明；实在放不下也把候选全给出去。
  const tight = candidatesForModel(big, 30000);
  assert.equal(tight.candidates.length, 120); assert.ok(tight.candidates.every(entry => !Object.hasOwn(entry, 'links')));
  assert.ok(tight.coverage.includes('没带正文里的外链，link 用候选的 url'));
  // 前 12 位撞了就加长到不撞。
  const twins = result(2); twins.candidates[0].id = 'a'.repeat(64); twins.candidates[1].id = 'a'.repeat(13) + 'b'.repeat(51);
  assert.deepEqual(candidatesForModel(twins).candidates.map(entry => entry.id), ['a'.repeat(16), 'a'.repeat(13) + 'bbb']);
  const done = { completed: true, report: { fieldId: 'custom-one' } };
  assert.equal(candidatesForModel(done), done);
});

// 2026-11-14 真模型跑的两期里“宝玉”都抓取失败：订阅整站搬到了 s.baoyu.io，鲸翼不跟跨域跳转。
test('订阅搬了家的来源：默认来源用新地址；员工的领域里原样留着旧地址的升级时换成新的，新旧都在就去掉旧的，没有旧地址的不动；只做一次', async t => {
  const old = 'https://baoyu.io/feed.xml', moved = movedSources[old];
  assert.equal(moved, 'https://s.baoyu.io/feed.xml');
  assert.equal(defaultTipsField.sources[0].url, moved);
  const h = await harness(t, {}, { tips: true }), fields = h.domain.table('fields');
  await fields.put('ai-tips', { ...structuredClone(defaultTipsField), revision: 3, sources: defaultTipsField.sources.map(entry => entry.url === moved ? { ...entry, url: old } : entry) });
  await fields.put('custom-both', { id: 'custom-both', revision: 1, deleted: false, ...field, sources: [{ ...source, name: '旧地址', url: old }, { ...source, name: '新地址', url: moved }, source] });
  await fields.put('custom-none', { id: 'custom-none', revision: 5, deleted: false, ...field });
  const byId = Object.fromEntries((await h.manage({ action: 'list' })).fields.map(entry => [entry.id, entry]));
  assert.deepEqual(byId['ai-tips'].sources, defaultTipsField.sources); assert.equal(byId['ai-tips'].revision, 4);
  assert.deepEqual(byId['custom-both'].sources.map(entry => entry.url), [moved, source.url], '新地址已经在了就只去掉旧的'); assert.equal(byId['custom-both'].revision, 2);
  assert.equal(byId['custom-none'].revision, 5, '没有旧地址的不动');
  assert.deepEqual(h.domain.table('lifecycle').get('moved-sources'), { sourcesVersion: movedSourcesVersion });
  // 只做一次：之后再出现旧地址（比如员工自己填回去）不再替他改。
  await fields.put('custom-none', { ...fields.get('custom-none'), sources: [{ ...source, url: old }] });
  const again = new News(h.domain, h.dependencies);
  t.after(() => again.dispose());
  assert.equal((await again.manage({ action: 'list' }, signal())).fields.find(entry => entry.id === 'custom-none').sources[0].url, old);
});

// 2026-11-14 “AI 使用技巧”两期都是空的：GitHub 博客 AI、One Useful Thing 这些订阅同时给了短摘要和全文，鲸翼只取了排在前面的短摘要（43 到 271 字），写不出做法。
test('技巧领域取订阅里最长的那段正文、给到 1500 字；别的领域照旧取第一段有效正文、500 字；存下的技巧日报里是长的那段', async t => {
  assert.deepEqual([newsExcerptLimit, newsTipsExcerptLimit], [500, 1500]);
  const short = '一句话导语。', long = '先让助手把任务拆成三步，再逐步执行并核对输出。' + '每一步都写清楚输入、输出和检查办法。'.repeat(120);
  assert.equal(newsExcerpt('怎么拆任务', [short, long]), short, '默认取第一段');
  assert.equal(newsExcerpt('怎么拆任务', [short, long], { max: 1500, longest: true }), long.slice(0, 1500), '技巧领域取最长的一段，截到 1500 字');
  assert.equal(newsExcerpt('怎么拆任务', ['怎么拆任务', '<a href="https://example.com/x">阅读全文</a>', short], { max: 1500, longest: true }), short, '原标题和链接壳照样不算正文');
  assert.equal(newsExcerpt('标题', ['It&rsquo;s here &mdash; &ldquo;done&rdquo;&hellip;']), 'It’s here — “done”…', '常见排版符号实体还原成字符');
  const xml = feed('<item><title>怎么拆任务</title><link>https://example.com/how</link><pubDate>Sun, 11 Oct 2026 12:00:00 +0000</pubDate><description>' + short + '</description><content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[<p>' + long + '</p>]]></content:encoded></item>');
  const window = newsWindow(Date.parse('2026-10-12T05:00:00Z'));
  assert.equal(parseNewsFeed(xml, source, window, '2026-10-12T05:00:00.000Z')[0].excerpt, short);
  assert.equal(parseNewsFeed(xml, source, window, '2026-10-12T05:00:00.000Z', 100, { max: 1500, longest: true })[0].excerpt, long.slice(0, 1500));
  // 走一遍真的读候选和提交：技巧领域拿到长的，自建领域拿到短的。
  const h = await harness(t, { fetch: async url => response(xml, url) }, { tips: true }); await h.enable();
  const tips = await h.run({ action: 'candidates', fieldId: defaultTipsField.id });
  assert.equal(tips.candidates.length, 1, '同一地址在几个来源里只算一条');
  assert.equal([...tips.candidates[0].excerpt].length, 1500);
  const custom = await h.run({ action: 'candidates', fieldId: 'custom-one' });
  assert.equal(custom.candidates[0].excerpt, short);
  // 交给模型时不截短（一条 1500 字远在预算以内），覆盖说明里也不提截短。
  const shown = candidatesForModel(tips);
  assert.equal([...shown.candidates[0].excerpt].length, 1500); assert.equal(shown.coverage, tips.coverage);
  const saved = await h.run({ action: 'submit', receipt: tips.receipt, items: [{ sourceIds: [tips.candidates[0].id.slice(0, 12)], category: 'research', label: 'media', title: '先让助手把任务拆成三步再执行', link: tips.candidates[0].url, brief: '每一步写清输入、输出和检查办法。', relevance: '', eventKey: '拆任务三步法' }] });
  assert.equal(saved.completed, true);
  assert.equal([...(await h.manage({ action: 'report', fieldId: defaultTipsField.id, cutoff: tips.cutoff })).report.items[0].sources[0].excerpt].length, 1500, '契约接受 1500 字的摘要');
});
