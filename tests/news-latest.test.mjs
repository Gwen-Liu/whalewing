import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as StorageJson from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { News, newsDomain, newsLimits, newsWindow, parseNewsFeed, candidatesForModel } from '../features/cards/news.js';

const source = { name: '合成订阅', url: 'https://example.com/feed', kind: 'primary', region: 'domestic' };
const now = '2026-10-12T05:00:00.000Z';
const window = newsWindow(Date.parse(now));
const article = (index, extra = {}) => ({ title: `合成资讯 ${index}`, url: `https://example.com/article-${index}`, time: extra.time ?? new Date(Date.parse(window.start) + index * 60000).toISOString(), ...extra });
const entries = count => Array.from({ length: count }, (_, index) => article(index));
const xml = (kind, items) => kind === 'rss'
  ? `<rss><channel>${items.map(item => `<item><title>${item.title}</title><link>${item.url}</link><pubDate>${item.time}</pubDate><description>合成正文。</description></item>`).join('')}</channel></rss>`
  : `<feed xmlns="http://www.w3.org/2005/Atom">${items.map(item => `<entry><title>${item.title}</title><link href="${item.url}"/><published>${item.time}</published><summary>合成正文。</summary></entry>`).join('')}</feed>`;
const parse = (kind, items, limit = 12, collectedAt = now) => parseNewsFeed(xml(kind, items), source, window, collectedAt, limit);

for (const kind of ['rss', 'atom']) {
  test(`${kind}：13 条从旧到新的本期资讯取最新 12 条`, () => {
    const result = parse(kind, entries(13));
    assert.deepEqual(result.map(item => item.url), entries(13).slice(1).reverse().map(item => item.url));
    assert.equal(result[0].publishedAt, article(12).time);
  });

  test(`${kind}：先过滤日期和去重，再择新；相同发布时间保持订阅顺序`, () => {
    const tied = entries(13).map(item => ({ ...item, time: article(1).time }));
    const invalid = [
      article('old', { time: '2026-10-10T23:59:59.999Z' }),
      article('cutoff', { time: window.cutoff }),
      article('future', { time: '2026-10-13T00:00:00.000Z' }),
      article('unknown', { time: '' }),
      article('invalid', { time: '2026-10-11T25:00:00Z' }),
      article('url', { time: article(1).time, url: 'http://example.com/insecure' }),
    ];
    const duplicate = { ...tied[0], url: `${tied[0].url}?utm_source=synthetic#section`, title: '重复链接' };
    assert.deepEqual(parse(kind, [...invalid, tied[0], duplicate, ...tied.slice(1)]).map(item => item.title), tied.slice(0, 12).map(item => item.title));
    assert.deepEqual(parse(kind, [...invalid, article(0), article(2)], 12, article(1).time).map(item => item.url), [article(0).url], '采集时刻之后的条目不补入候选');
    assert.equal(parse(kind, invalid).length, 0, '没有本期有效条目时保持为空');
  });

  test(`${kind}：倒序和乱序均保留最新条目，不因重复链接挤掉候选`, () => {
    const items = entries(13), expected = items.slice(1).reverse().map(item => item.url);
    for (const ordered of [items.toReversed(), [...items.slice(6), ...items.slice(0, 6)]]) {
      const duplicate = { ...ordered[0], url: `${ordered[0].url}?utm_campaign=synthetic` };
      assert.deepEqual(parse(kind, [ordered[0], duplicate, ...ordered.slice(1)]).map(item => item.url), expected);
    }
  });
}

test('择新仍遵守响应大小、条目数量和字段长度上限，满额后仍验证完整 XML', () => {
  assert.equal(newsLimits.maxCandidates, 200);
  assert.equal(newsLimits.maxResponseBytes, 2 * 1024 * 1024);
  assert.equal(newsLimits.maxBodyChars, 2 * 1024 * 1024);
  assert.throws(() => parseNewsFeed(' '.repeat(newsLimits.maxResponseBytes + 1), source, window, now, 1), { code: 'NEWS_FEED' });
  assert.throws(() => parse('rss', Array.from({ length: 5001 }, () => article(0)), 1), { code: 'NEWS_FEED' });
  const broken = xml('rss', entries(13)).replace('</channel></rss>', '<item></rss>');
  assert.throws(() => parseNewsFeed(broken, source, window, now, 1), /unexpected close tag|unclosed/i);
  const long = xml('rss', [article(0, { title: '长'.repeat(4000) })]).replace('合成正文。', '文'.repeat(22000));
  const result = parseNewsFeed(long, source, window, now, 1);
  assert.equal(result[0].title.length, 240);
  assert.equal(result[0].excerpt.length, 500);
});

async function harness(t, sourceCount, items = entries(13)) {
  const ctx = new Context(), directory = await mkdtemp(path.join(os.tmpdir(), 'whalewing-news-latest-'));
  new TypertRegistry(ctx);
  await ctx.plugin(Storage); await ctx.plugin(StorageJson, { root: directory }); await ctx.plugin(StorageDomain, { backend: 'json' });
  const domain = await ctx.storageDomain.open(newsDomain), fetched = [];
  const sources = Array.from({ length: sourceCount }, (_, index) => ({ ...source, name: `合成源 ${index}`, url: `${source.url}-${index}` }));
  const news = new News(domain, {
    now: () => Date.parse(now), identity: async () => 'news', catalog: async () => ({ available: true, tasks: [], issues: [] }),
    fetch: async url => {
      const index = sources.findIndex(item => item.url === url);
      assert.notEqual(index, -1, '仅允许读取本用例的合成来源');
      fetched.push(url);
      return { statusCode: 200, url, truncated: false, body: { kind: 'text', content: xml(index % 2 ? 'atom' : 'rss', items.map(item => ({ ...item, url: `${item.url}-source-${index}` }))) } };
    },
  });
  t.after(async () => { await news.dispose(); await ctx.fiber.dispose(); await rm(directory, { recursive: true, force: true }); });
  await news.manage({ action: 'save', id: 'synthetic-latest', expectedRevision: 0, field: { name: '合成资讯', focus: '合成日期排序', enabled: true, sources } }, new AbortController().signal);
  const run = input => news.execute(input, { sessionId: 'synthetic-news', signal: new AbortController().signal });
  return { run, fetched, sources };
}

test('16 源真实候选流程每源保留最新 12 条，统计及模型输入一致', async t => {
  const h = await harness(t, 16), result = await h.run({ action: 'candidates', fieldId: 'synthetic-latest' });
  assert.deepEqual(h.fetched, h.sources.map(item => item.url));
  assert.equal(result.candidates.length, 192);
  assert.deepEqual(result.sources.map(item => item.candidates), Array(16).fill(12));
  for (const [index, source] of h.sources.entries()) {
    assert.deepEqual(result.candidates.filter(item => item.source.url === source.url).map(item => item.url), entries(13).slice(1).reverse().map(item => `${item.url}-source-${index}`));
  }
  assert.match(result.coverage, /每源最多 12 条/);
  assert.match(result.coverage, /发布时间.*新到旧/);
  assert.match(result.coverage, /16 个来源.*16 条.*未纳入/);
  const model = candidatesForModel(result);
  assert.deepEqual(model.candidates.map(item => item.url), result.candidates.map(item => item.url));
  assert.match(model.coverage, /每源最多 12 条/);
  const chosen = result.candidates[0];
  const saved = await h.run({ action: 'submit', receipt: result.receipt, items: [{ sourceIds: [chosen.id], category: 'research', label: 'official', title: '合成研究发布新结果', brief: '合成研究公布结果。', link: chosen.url, relevance: '', eventKey: '合成研究发布结果' }] });
  assert.equal(saved.report.items[0].sources[0].url, chosen.url);
  assert.deepEqual(saved.report.sourceStatus.map(item => item.candidates), Array(16).fill(12));
  assert.match(saved.report.coverage, /16 个来源.*16 条.*未纳入/);
});

test('过滤前超过额度、过滤后未满时不报截断，不用旧闻和无日期条目补数', async t => {
  const excluded = entries(20).map(item => ({ ...item, time: '2026-10-10T12:00:00Z' }));
  const h = await harness(t, 16, [...excluded, ...entries(20).map(item => ({ ...item, time: '' })), article(0), article(0), article(1)]);
  const result = await h.run({ action: 'candidates', fieldId: 'synthetic-latest' });
  assert.equal(result.candidates.length, 32);
  assert.deepEqual(result.sources.map(item => item.candidates), Array(16).fill(2));
  assert.doesNotMatch(result.coverage, /未纳入|已截断/);
});

test('单源按既有统计上限取最新 100 条，候选执行和提交均通过实际结果校验', async t => {
  const h = await harness(t, 1, entries(101)), result = await h.run({ action: 'candidates', fieldId: 'synthetic-latest' });
  assert.equal(result.candidates.length, 100);
  assert.equal(result.sources[0].candidates, 100);
  assert.equal(result.candidates[0].publishedAt, article(100).time);
  assert.equal(result.candidates.at(-1).publishedAt, article(1).time);
  assert.match(result.coverage, /1 个来源.*1 条.*未纳入/);
  const saved = await h.run({ action: 'submit', receipt: result.receipt, items: [] });
  assert.equal(saved.report.sourceStatus[0].candidates, 100);
  assert.equal(saved.report.status, 'empty');
});
