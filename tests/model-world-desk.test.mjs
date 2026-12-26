import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { ModelDesk } from '../features/model-world/desk.js';
import { modelWorldContract, deskLimits } from '../features/model-world/contract.js';
import { probeQuestion } from '../src/model-world-probe.js';

const contract = modelWorldContract(z);
const now = Date.UTC(2026, 10, 12, 4, 0), today = '2026-11-12';
const catalog = { default: { provider: 'direct', model: 'flash', reasoningEffort: 'high' }, failures: [{ id: 'bad', name: '坏渠道', message: '没登录' }], groups: [
  { id: 'direct', name: '直连', models: [{ id: 'flash', name: 'Flash', reasoning: { efforts: [{ id: 'high', name: '高' }], defaultEffort: 'high' } }] },
  { id: 'relay', name: '转发站', models: [{ id: 'sonnet', name: 'Sonnet' }] }] };

/** 一套假的 DSH 服务：记下谁被调用，模型流按给定的分片回放。 */
async function desk({ chunks, list = [], readCatalog = async () => catalog } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-')), calls = { saved: [], selected: [], prepared: [], prompts: [] };
  let current = { ...catalog.default };
  const services = () => ({
    modelController: { catalog: readCatalog },
    sessionController: { list: async () => ({ items: list }), resolveAgent: async id => ({ agent: { model: { select: value => calls.selected.push([id, value]) } } }) },
    agentDefaultModel: { currentSelection: () => current, saveSelection: async value => { calls.saved.push(value); current = value; } },
    // DSH 的设置服务只有 describe()（没有 get）：每节一项，value 是这一节能在设置页改的配置；渠道在哪一节、哪条路径由 llm 的渠道目录给出。
    settings: { describe: () => [{ ns: 'ui-settings', value: {} }, { ns: 'llm-pi-ai', value: { providers: { relay: { baseURL: 'https://relay.example.com/v1', apiKeyEnv: 'SECRET_NAME' }, direct: { baseURL: 'https://api.deepseek.com' } } } }] },
    llm: { listConfigurableProviders: () => [{ provider: 'direct', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'direct'] }, { provider: 'relay', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'relay'] }], async prepareCall(config) { calls.prepared.push(config); return { config, async *stream(options) { calls.prompts.push(options.messages[0].content[0].text); for await (const chunk of typeof chunks === 'function' ? chunks(config, options) : chunks ?? []) yield chunk; } }; } },
  });
  const make = () => new ModelDesk({ root, services, stored: contract.desk.stored, now: () => now, flushMs: 60000 });
  const instance = make();
  const run = async (target, input) => contract.desk.result.parse({ action: input.action, ...await target.execute(contract.desk.input.parse(input), AbortSignal.timeout(5000)) });
  return { root, calls, desk: instance, make, run: input => run(instance, input), runOn: run, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
const reply = (text, usage = { inputTokens: 40, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 60 }) => [{ type: 'text-delta', index: 0, text }, { type: 'usage', usage }, { type: 'finish', reason: { kind: 'stop' } }];
const session = id => ({ id });

test('读配好的模型：渠道、型号、思考档位和默认模型照 DSH 的目录给；渠道按接口地址分官方和转发站，不带出 Key 的名字', async () => {
  const d = await desk(); const mine = await d.run({ action: 'mine' });
  assert.deepEqual(mine.supported, { catalog: true, setDefault: true, probe: true, selectModel: true });
  assert.deepEqual(mine.defaultModel, { provider: 'direct', model: 'flash', effort: 'high' });
  assert.deepEqual(mine.groups.map(group => [group.id, group.kind, group.host, group.models.map(model => [model.id, model.defaultEffort])]), [['direct', 'official', 'api.deepseek.com', [['flash', 'high']]], ['relay', 'relay', 'relay.example.com', [['sonnet', null]]]]);
  assert.deepEqual(mine.issues, ['坏渠道：没登录']); assert.equal(JSON.stringify(mine).includes('SECRET_NAME'), false);
  await d.cleanup();
});

test('用量逐次记：会话报出渠道和型号后，每条模型回复记一笔到当天；退出前落盘，下次读回；读不懂的事件不影响会话', async () => {
  const d = await desk(); await d.desk.load();
  const chat = session('s1');
  d.desk.observe(chat, { type: 'assistant/message', data: { usage: { inputTokens: 9 } } });
  d.desk.observe(chat, { type: 'request/header', data: { header: { config: { provider: 'direct', model: 'flash' } } } });
  d.desk.observe(chat, { type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 30, cacheReadTokens: 500, cacheWriteTokens: 0 } } });
  d.desk.observe(chat, { type: 'request/context', data: { provider: 'relay', model: 'sonnet' } });
  d.desk.observe(chat, { type: 'assistant/message', data: { usage: { inputTokens: 7, outputTokens: 3 } } });
  d.desk.observe(chat, null); d.desk.observe(chat, { type: 'assistant/message', data: {} });
  const usage = await d.run({ action: 'usage', days: 2 });
  assert.equal(usage.today, today); assert.equal(usage.since, today);
  assert.deepEqual(usage.days.map(day => [day.day, day.inputTokens, day.calls]), [['2026-11-11', 0, 0], [today, 107, 2]], '没报渠道之前的那条不记');
  assert.deepEqual(usage.rows.map(row => [row.provider, row.model, row.cacheReadTokens, row.calls]), [['direct', 'flash', 500, 1], ['relay', 'sonnet', 0, 1]]);
  await d.desk.dispose();
  const again = d.make(); assert.deepEqual((await d.runOn(again, { action: 'usage', days: 1 })).rows.length, 2, '落盘后重开读得回');
  assert.deepEqual((await d.runOn(again, { action: 'mine' })).used.map(row => [row.provider, row.model, row.calls, row.lastDay]), [['direct', 'flash', 1, today], ['relay', 'sonnet', 1, today]]);
  await d.cleanup();
});

test('装这一版之前的用量按会话累计数补记一次：归到会话最后活动那天和最后用的型号，本次启动后已逐次记的部分扣掉', async () => {
  const list = [
    { sessionId: 's1', updatedAt: Date.UTC(2026, 10, 10, 20, 0), projections: { values: { modelSelection: { lastUsed: { provider: 'direct', model: 'flash' } }, tokenUsage: { uncachedInputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 } } } },
    { sessionId: 's2', updatedAt: '2026-11-01T02:00:00.000Z', projections: { values: { modelSelection: { lastUsed: { provider: 'relay', model: 'sonnet' } }, tokenUsage: { uncachedInputTokens: 50, outputTokens: 5 } } } },
    { sessionId: 's3', updatedAt: 1, projections: { values: {} } }];
  const d = await desk({ list }); await d.desk.load();
  const live = session('s1');
  d.desk.observe(live, { type: 'request/header', data: { header: { config: { provider: 'direct', model: 'flash' } } } });
  d.desk.observe(live, { type: 'assistant/message', data: { usage: { inputTokens: 300, outputTokens: 0 } } });
  const usage = await d.run({ action: 'usage', days: 30 });
  assert.equal(usage.backfilled, true);
  const by = Object.fromEntries(usage.days.filter(day => day.inputTokens).map(day => [day.day, day.inputTokens]));
  assert.deepEqual(by, { '2026-11-01': 50, '2026-11-11': 700, [today]: 300 }, '北京时间 11-11 04:00 的会话补 1000 − 300，今天的 300 是逐次记的');
  assert.equal((await d.run({ action: 'usage', days: 30 })).days.reduce((sum, day) => sum + day.inputTokens, 0), 1050, '再问不重复补记');
  await d.cleanup();
});

test('改默认模型和给会话选模型：目标必须在 DSH 目录里；改默认走默认模型服务，给会话选模型只动这个会话', async () => {
  const d = await desk();
  assert.deepEqual(await d.run({ action: 'setDefault', provider: 'relay', model: 'sonnet' }), { action: 'setDefault', defaultModel: { provider: 'relay', model: 'sonnet' } });
  assert.deepEqual(d.calls.saved, [{ provider: 'relay', model: 'sonnet' }]);
  await assert.rejects(d.run({ action: 'setDefault', provider: 'relay', model: 'gone' }), { code: 'DESK_MODEL_MISSING' });
  await assert.rejects(d.run({ action: 'setDefault', provider: 'relay', model: 'sonnet', effort: 'max' }), { code: 'DESK_MODEL_MISSING' }, '这个型号没有的思考档位不收');
  assert.deepEqual(await d.run({ action: 'selectModel', sessionId: 'abc', provider: 'direct', model: 'flash', effort: 'high' }), { action: 'selectModel', sessionId: 'abc', selected: { provider: 'direct', model: 'flash', effort: 'high' } });
  assert.deepEqual(d.calls.selected, [['abc', { provider: 'direct', model: 'flash', reasoningEffort: 'high' }]]); assert.equal(d.calls.saved.length, 1, '给会话选模型不改默认');
  await d.cleanup();
});

test('手动对应只记在鲸翼这边：存、取消都落盘', async () => {
  const d = await desk();
  assert.deepEqual((await d.run({ action: 'setMapping', provider: 'relay', model: 'x:7b', modelId: 'alibaba/qwen' })).mapping, { 'relay\nx:7b': 'alibaba/qwen' });
  assert.deepEqual((await d.runOn(d.make(), { action: 'mine' })).mapping, { 'relay\nx:7b': 'alibaba/qwen' });
  assert.deepEqual((await d.run({ action: 'setMapping', provider: 'relay', model: 'x:7b', modelId: null })).mapping, {});
  await d.cleanup();
});

test('模型测智直接调一次模型：发的是按种子现出的题，回答判分后记进这一轮；用量也记进账本；记录能回看、标最佳、删除', async () => {
  const question = probeQuestion('candy', 77);
  const d = await desk({ chunks: config => reply(config.model === 'flash' ? `推理……\n答案：${question.expect}` : '答案：999') });
  const input = { action: 'probe', runId: 'r-abc123', testId: 'candy', seed: 77, classic: false };
  const right = await d.run({ ...input, provider: 'direct', model: 'flash', effort: 'high' }), wrong = await d.run({ ...input, provider: 'relay', model: 'sonnet' });
  assert.deepEqual(d.calls.prepared, [{ provider: 'direct', model: 'flash', reasoningEffort: 'high' }, { provider: 'relay', model: 'sonnet' }]);
  assert.deepEqual(d.calls.prompts, [question.prompt, question.prompt], '两个模型答同一道现出的题');
  assert.deepEqual([right.grade.pass, right.grade.answer, right.finish, right.error, right.usage.outputTokens], [true, question.expect, 'stop', null, 20]);
  assert.deepEqual([wrong.grade.pass, wrong.grade.expect], [false, question.expect]); assert.match(wrong.grade.note, /正确答案是/);
  assert.deepEqual((await d.run({ action: 'usage', days: 1 })).rows.map(row => [row.provider, row.calls, row.outputTokens]), [['direct', 1, 20], ['relay', 1, 20]], '测智不走会话，用量由这里补记');
  const runs = (await d.run({ action: 'probes' })).runs;
  assert.deepEqual(runs.map(run => [run.runId, run.records.length, run.records.some(record => 'reply' in record)]), [['r-abc123', 2, false]], '摘要里不带回答原文');
  assert.deepEqual((await d.run({ action: 'probeRun', runId: 'r-abc123' })).records.map(record => record.reply), [`推理……\n答案：${question.expect}`, '答案：999']);
  assert.deepEqual((await d.run({ action: 'probeStar', runId: 'r-abc123', row: 'candy|0', key: 'direct\nflash' })).stars, { 'candy|0': 'direct\nflash' });
  assert.deepEqual((await d.runOn(d.make(), { action: 'probes' })).runs[0].stars, { 'candy|0': 'direct\nflash' }, '重开读得回');
  assert.deepEqual((await d.run({ action: 'probeDelete', runId: 'r-abc123' })).runs, []);
  await assert.rejects(fs.stat(path.join(d.root, 'probes', 'r-abc123.json')), { code: 'ENOENT' }, '回答原文一起删');
  await assert.rejects(d.run({ action: 'probeRun', runId: 'r-abc123' }), { code: 'DESK_RUN_MISSING' });
  await d.cleanup();
});

test('模型没答完或调用失败记成这一格的结果，不让整轮失败；画图题发回别的图标成不像现做的', async () => {
  const failed = await desk({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message: '没有 Key' } } }] });
  const record = await failed.run({ action: 'probe', runId: 'r-fail01', testId: 'decimal', seed: 1, classic: false, provider: 'relay', model: 'sonnet' });
  assert.deepEqual([record.finish, record.grade.pass, record.usage], ['error', false, null]); assert.match(record.error, /MISSING_CREDENTIAL）：没有 Key/); assert.match(record.grade.note, /模型没有答完/);
  await failed.cleanup();
  const thrown = await desk({ chunks: () => { throw new Error('连不上'); } });
  assert.match((await thrown.run({ action: 'probe', runId: 'r-fail02', testId: 'decimal', seed: 1, classic: false, provider: 'relay', model: 'sonnet' })).error, /调用没有成功：连不上/);
  await thrown.cleanup();
  const canned = await desk({ chunks: reply('<svg viewBox="0 0 9 9"><circle r="2"/></svg>') });
  const drawn = await canned.run({ action: 'probe', runId: 'r-canned', testId: 'pelican', seed: 5, classic: false, provider: 'relay', model: 'sonnet' });
  assert.deepEqual([drawn.grade.made, drawn.grade.pass], [false, null]); assert.match(drawn.grade.note, /可能不是按这次的题现做的/);
  await canned.cleanup();
});

const probeInput = (runId, model = 'flash') => ({ action: 'probe', runId, provider: model === 'flash' ? 'direct' : 'relay', model, testId: 'pelican', classic: false, seed: 77 });

test('测智删除满 200 轮后，仍在读目录或等待慢流的请求都不得重建已删记录', async t => {
  const reading = Promise.withResolvers(), catalogReady = Promise.withResolvers();
  const streaming = Promise.withResolvers(), streamReady = Promise.withResolvers();
  let pauseCatalog = false;
  const d = await desk({
    readCatalog: async () => {
      if (pauseCatalog) { reading.resolve(); await catalogReady.promise; }
      return catalog;
    },
    async *chunks(config) {
      if (config.model === 'sonnet') { streaming.resolve(); await streamReady.promise; }
      yield* reply('迟到的回答');
    },
  });
  t.after(async () => { catalogReady.resolve(); streamReady.resolve(); if (!d.desk.disposing) await d.desk.dispose(); await d.cleanup(); });
  await d.run(probeInput('r-catalog'));
  await d.run(probeInput('r-stream'));
  const slow = d.run(probeInput('r-stream', 'sonnet'));
  await streaming.promise;
  pauseCatalog = true;
  const pending = d.run(probeInput('r-catalog', 'sonnet'));
  await reading.promise;
  for (const runId of ['r-catalog', 'r-stream']) await d.run({ action: 'probeDelete', runId });
  // 请求被删除后故意不放行；后续删除使用与界面相同的入口，不能直接改内部集合。
  for (let i = 0; i < 200; i++) await d.run({ action: 'probeDelete', runId: `r-other-${i}` });
  catalogReady.resolve();
  streamReady.resolve();
  const results = await Promise.all([pending, slow]);
  assert.equal(d.desk.activeProbes.size, 0);
  assert.ok(d.desk.deletedRuns.size <= 200, '在途请求结束后回收超出的删除标记');
  assert.deepEqual((await d.run({ action: 'probes' })).runs, []);
  await d.desk.dispose();
  assert.deepEqual((await d.runOn(d.make(), { action: 'probes' })).runs, []);
  assert.deepEqual(await fs.readdir(path.join(d.root, 'probes')), []);
  assert.deepEqual(results.map(item => item.finish), ['aborted', 'aborted']);
  assert.equal(d.calls.prepared.length, 3, '目录返回时已经删除，不应再发起调用');
});

test('同轮两个模型错峰结束，删除期间卡在准备阶段的模型不再请求回答', async t => {
  const preparing = Promise.withResolvers(), resume = Promise.withResolvers();
  const d = await desk({ chunks: reply('不应发出的回答') });
  t.after(async () => { resume.resolve(); await d.desk.dispose(); await d.cleanup(); });
  const services = d.desk.services();
  const prepare = services.llm.prepareCall;
  services.llm.prepareCall = async config => {
    if (config.model === 'sonnet') { preparing.resolve(); await resume.promise; }
    return prepare(config);
  };
  d.desk.services = () => services;
  const runId = 'r-prepare';
  const late = d.run(probeInput(runId, 'sonnet'));
  await preparing.promise;
  await d.run(probeInput(runId));
  await d.run({ action: 'probeDelete', runId });
  for (let i = 0; i < 200; i++) await d.run({ action: 'probeDelete', runId: 'r-next-' + i });
  resume.resolve();
  assert.equal((await late).finish, 'aborted');
  assert.equal(d.calls.prompts.length, 1, '删除后不应启动第二条模型流');
  assert.deepEqual((await d.runOn(d.make(), { action: 'probes' })).runs, []);
  await assert.rejects(fs.stat(path.join(d.root, 'probes', runId + '.json')), { code: 'ENOENT' });
});

test('测智回答已在删除操作后排队时，轮到写入仍须检查删除结果', async t => {
  const writing = Promise.withResolvers(), resume = Promise.withResolvers();
  const d = await desk({ chunks: reply('回答') });
  t.after(async () => { resume.resolve(); if (!d.desk.disposing) await d.desk.dispose(); await d.cleanup(); });
  const runId = 'r-queued';
  await d.run(probeInput(runId));
  const write = d.desk.writeAtomic;
  d.desk.writeAtomic = async (...args) => {
    if (args[0] === d.desk.file) { writing.resolve(); await resume.promise; }
    return write(...args);
  };
  const deletion = d.run({ action: 'probeDelete', runId });
  await writing.promise;
  // 在同一条写队列中跨过删除标记上限，覆盖模型返回后、真正写入前的窗口。
  const otherDeletes = Array.from({ length: 200 }, (_, i) => d.run({ action: 'probeDelete', runId: 'r-wait-' + i }));
  await new Promise(setImmediate);
  const before = d.desk.saving;
  const late = d.run(probeInput(runId, 'sonnet'));
  // 模型和目录都只经过微任务；下个事件循环再核对写队列，确保没误测成删除完成后才发请求。
  await new Promise(setImmediate);
  assert.notEqual(d.desk.saving, before, '回答已排在删除之后');
  resume.resolve();
  await Promise.all([deletion, ...otherDeletes, late]);
  assert.deepEqual((await d.run({ action: 'probes' })).runs, []);
  await d.desk.dispose();
  assert.deepEqual((await d.runOn(d.make(), { action: 'probes' })).runs, []);
  await assert.rejects(fs.stat(path.join(d.root, 'probes', `${runId}.json`)), { code: 'ENOENT' });
});

test('测智删除写入失败不取消同轮请求，主动停止仍保存已停止记录，目录失败释放登记', async t => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const stop = new AbortController();
  let stopping = false;
  const d = await desk({ async *chunks(config) {
    if (stopping) stop.abort();
    if (config.model === 'sonnet') { started.resolve(); await resume.promise; }
    yield* reply('正常回答');
  } });
  t.after(async () => { resume.resolve(); if (!d.desk.disposing) await d.desk.dispose(); await d.cleanup(); });
  const runId = 'r-keep';
  await assert.rejects(d.run(probeInput(runId, 'missing')), { code: 'DESK_MODEL_MISSING' });
  assert.equal(d.desk.activeProbes.size, 0);
  await d.run(probeInput(runId));
  const pending = d.run(probeInput(runId, 'sonnet'));
  await started.promise;
  const write = d.desk.writeAtomic;
  d.desk.writeAtomic = async () => { throw Object.assign(new Error('索引写入失败'), { code: 'ENOSPC' }); };
  await assert.rejects(d.run({ action: 'probeDelete', runId }), { code: 'ENOSPC' });
  d.desk.writeAtomic = write;
  assert.equal((await d.runOn(d.make(), { action: 'probeRun', runId })).records[0].reply, '正常回答');
  resume.resolve();
  assert.equal((await pending).finish, 'stop');
  stopping = true;
  assert.equal((await d.desk.execute(probeInput('r-stop'), stop.signal)).finish, 'aborted');
  assert.equal((await d.runOn(d.make(), { action: 'probeRun', runId: 'r-stop' })).records[0].finish, 'aborted');
  assert.equal((await d.runOn(d.make(), { action: 'probeRun', runId })).records.length, 2);
});

test('测智记录最多留三十轮，旧的连同回答一起删；账本文件读不懂时另存原文件、从空的开始，不覆盖', async () => {
  const d = await desk({ chunks: reply('答案：1') });
  for (let index = 0; index < deskLimits.runs + 2; index++) await d.run({ action: 'probe', runId: `r-many-${String(index).padStart(3, '0')}`, testId: 'strawberry', seed: index, classic: false, provider: 'relay', model: 'sonnet' });
  const runs = (await d.run({ action: 'probes' })).runs;
  assert.equal(runs.length, deskLimits.runs); assert.equal(runs[0].runId, `r-many-${String(deskLimits.runs + 1).padStart(3, '0')}`, '新的在前');
  assert.deepEqual((await fs.readdir(path.join(d.root, 'probes'))).length, deskLimits.runs);
  await d.desk.dispose();
  await fs.writeFile(path.join(d.root, 'desk.json'), '{"version":9,"oops":true}');
  const fresh = d.make(); assert.deepEqual((await d.runOn(fresh, { action: 'probes' })).runs, []);
  assert.ok((await fs.readdir(d.root)).some(name => /^desk\.unreadable-\d+\.json$/.test(name)), '原文件改名留着');
  await d.cleanup();
});

test('回归 X6/B3/X12/R1/R6/R8：并发去重、共享补记取消与宿主关闭、写盘并发不漏记、测智事务回滚、空加载零写盘', async () => {
  const { writeFileAtomic } = await import('@deepseek-ai/dsh-atomic-write');
  let listCalls = 0, clock = Date.UTC(2026, 10, 12, 4, 0);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-reg-'));
  try {
    // 1) R8-B08 真并发去重：确认 usage 已进入 list() 且 mine 也走完 catalog() 后才放行，撤掉同飞去重必报 listCalls=2。
    const enteredList = Promise.withResolvers(), catalogDone = Promise.withResolvers(), release = Promise.withResolvers();
    const list = [{ sessionId: 's-hist', updatedAt: Date.UTC(2026, 10, 10, 20, 0), projections: { values: { modelSelection: { lastUsed: { provider: 'direct', model: 'flash' } }, tokenUsage: { uncachedInputTokens: 400, outputTokens: 100 } } } }];
    const services = () => ({
      modelController: { catalog: async () => { catalogDone.resolve(); return catalog; } },
      sessionController: { list: async () => { listCalls += 1; enteredList.resolve(); await release.promise; return { items: list }; } },
      agentDefaultModel: { currentSelection: () => catalog.default, saveSelection: async () => {} },
      settings: { describe: () => [] },
      llm: { listConfigurableProviders: () => [] },
    });
    const instance = new ModelDesk({ root, services, stored: contract.desk.stored, now: () => clock, flushMs: 60000 });
    const p1 = instance.execute({ action: 'usage', days: 30 }, AbortSignal.timeout(5000));
    await enteredList.promise;
    const p2 = instance.execute({ action: 'mine' }, AbortSignal.timeout(5000));
    await catalogDone.promise;
    await new Promise(setImmediate);
    release.resolve();
    const [usage] = await Promise.all([p1, p2]);
    assert.equal(listCalls, 1, '并发 mine/usage 共享单飞 backfill，不重复扫描与记账');
    assert.equal(usage.days.reduce((sum, day) => sum + day.inputTokens, 0), 400);
    assert.equal(instance.live.size, 0, 'backfill 完成后释放 live 映射');

    // B3：测智回答文件损坏或为数组时必须明确报 DESK_STORAGE，而非返回空对象覆盖。
    const probesDir = path.join(root, 'probes');
    await fs.mkdir(probesDir, { recursive: true });
    await fs.writeFile(path.join(probesDir, 'r-bad.json'), '{broken', 'utf8');
    await assert.rejects(instance.readReplies('r-bad'), { code: 'DESK_STORAGE' });
    await fs.writeFile(path.join(probesDir, 'r-arr.json'), '["not-a-map"]', 'utf8');
    await assert.rejects(instance.readReplies('r-arr'), { code: 'DESK_STORAGE' });

    // X12：跨日推进后超过保留天数的旧账被裁剪。
    clock += 400 * 86400000;
    const chat = session('s-future');
    instance.observe(chat, { type: 'request/header', data: { header: { config: { provider: 'direct', model: 'flash' } } } });
    instance.observe(chat, { type: 'assistant/message', data: { usage: { inputTokens: 10, outputTokens: 5 } } });
    assert.equal(Object.keys(instance.state.ledger.days).includes('2026-11-11'), false, '跨日后超过 365 天的旧账自动裁剪');
    await instance.dispose();

    // 2) R1(附带)：空账本加载且未裁剪旧账时不标脏、退出零写盘。
    const emptyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-empty-'));
    try {
      let writes = 0;
      const cleanDesk = new ModelDesk({
        root: emptyRoot, services, stored: contract.desk.stored, now: () => clock, flushMs: 60000,
        writeAtomic: async (...args) => { writes += 1; return writeFileAtomic(...args); },
      });
      await cleanDesk.load();
      assert.equal(cleanDesk.dirty, false, '空账本加载未裁剪旧账时不误标 dirty');
      await cleanDesk.dispose();
      assert.equal(writes, 0, '未改动账本退出时零写盘');
    } finally { await fs.rm(emptyRoot, { recursive: true, force: true }); }

    // 3) R1(1)：普通 save() 与 keep() 写入期间并发新增 5 token，不能把新变更标成已保存，退出重读必须落盘 10。
    for (const mode of ['save', 'keep']) {
      const concRoot = await fs.mkdtemp(path.join(os.tmpdir(), `whalewing-desk-${mode}-`));
      try {
        const writeStarted = Promise.withResolvers(), allowWrite = Promise.withResolvers();
        let pausedOnce = false;
        const d = new ModelDesk({
          root: concRoot, services, stored: contract.desk.stored, now: () => clock, flushMs: 60000,
          writeAtomic: async (target, content, opts) => {
            if (target.endsWith('desk.json') && !pausedOnce) {
              pausedOnce = true;
              writeStarted.resolve();
              await allowWrite.promise;
            }
            return writeFileAtomic(target, content, opts);
          },
        });
        await d.load();
        d.fold('direct', 'flash', { calls: 1, inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, null);
        const rec = { runId: 'r-conc', at: new Date(clock).toISOString(), testId: 'strawberry', seed: 1, classic: false, provider: 'direct', model: 'flash', effort: null, ms: 10, usage: null, finish: 'stop', error: null, grade: { made: true, pass: true, answer: '1', expect: '1', note: '对' } };
        const pendingWrite = mode === 'save' ? d.save() : d.keep(rec, '回答');
        await writeStarted.promise;
        // 首次写入在途时再记一笔 5 token。
        d.fold('direct', 'flash', { calls: 1, inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, null);
        allowWrite.resolve();
        await pendingWrite;
        assert.equal(d.dirty, true, `${mode} 写入期间新增用量后 dirty 必须保持 true`);
        await d.dispose();
        const persisted = JSON.parse(await fs.readFile(path.join(concRoot, 'desk.json'), 'utf8'));
        const dayKey = Object.keys(persisted.ledger.days)[0];
        assert.equal(persisted.ledger.days[dayKey].direct.flash.inputTokens, 10, `${mode} 退出冲刷后磁盘必须完整保留 10 token`);
      } finally { await fs.rm(concRoot, { recursive: true, force: true }); }
    }

    // 4) R1(2)：测智 readReplies 报 EBUSY 不留空记录；第 31 轮写 desk.json 失败不提前删除最老轮回答，且 dispose 上报最终写失败。
    const txRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-tx-'));
    try {
      let failRead = false, failDeskWrite = false;
      const customFs = {
        ...fs,
        readFile: async (target, enc) => {
          if (failRead && String(target).endsWith('run-000.json')) throw Object.assign(new Error('resource busy'), { code: 'EBUSY' });
          return fs.readFile(target, enc);
        },
      };
      const txDesk = new ModelDesk({
        root: txRoot, services, stored: contract.desk.stored, fileSystem: customFs, now: () => clock, flushMs: 60000,
        writeAtomic: async (target, content, opts) => {
          if (failDeskWrite && target.endsWith('desk.json')) throw new Error('disk full');
          return writeFileAtomic(target, content, opts);
        },
      });
      await txDesk.load();
      const makeRec = (runId, model = 'flash') => ({ runId, at: new Date(clock).toISOString(), testId: 'strawberry', seed: 1, classic: false, provider: 'direct', model, effort: null, ms: 10, usage: null, finish: 'stop', error: null, grade: { made: true, pass: true, answer: '1', expect: '1', note: '对' } });
      await txDesk.keep(makeRec('run-000', 'model-a'), '回答A');
      failRead = true;
      await assert.rejects(txDesk.keep(makeRec('run-000', 'model-b'), '回答B'), { code: 'DESK_STORAGE' });
      failRead = false;
      await txDesk.save();
      const run0 = await txDesk.probeRun({ runId: 'run-000' });
      assert.deepEqual(run0.records.map(r => [r.model, r.reply]), [['model-a', '回答A']], '读回答失败后绝不能在内存和索引里留下空回答 B');

      // F5④ & G3：同轮同格 A 改 B 时若 desk.json 写入失败，必须把回答文件回滚回 A；若回答回滚也失败，须以 DESK_STORAGE 合并上报两段错误。
      failDeskWrite = true;
      await assert.rejects(txDesk.keep(makeRec('run-000', 'model-a'), '回答A新版'), /disk full/);
      failDeskWrite = false;
      assert.equal((await txDesk.probeRun({ runId: 'run-000' })).records[0].reply, '回答A', '同格覆盖写索引失败后回答文件必须回滚为原回答 A');

      // G3：索引写失败且已有回答恢复写失败 / 新回答删除失败时，均须合并报错 DESK_STORAGE 并同时保留两段错误特征。
      const rbRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-rb-'));
      try {
        let mode = 'ok';
        const rbFs = {
          ...fs,
          rm: async (target, opts) => {
            if (mode === 'fail-rm' && String(target).endsWith('run-new.json')) throw new Error('REMOVE_BUSY');
            return fs.rm(target, opts);
          },
        };
        const rbDesk = new ModelDesk({
          root: rbRoot, services, stored: contract.desk.stored, fileSystem: rbFs, now: () => clock, flushMs: 60000,
          writeAtomic: async (target, content, opts) => {
            if (mode !== 'ok' && target.endsWith('desk.json')) throw new Error('INDEX_FULL');
            if (mode === 'fail-restore' && target.endsWith('run-old.json') && content.includes('回答旧')) throw new Error('RESTORE_BUSY');
            return writeFileAtomic(target, content, opts);
          },
        });
        await rbDesk.load();
        await rbDesk.keep(makeRec('run-old', 'model-a'), '回答旧');
        mode = 'fail-restore';
        await assert.rejects(rbDesk.keep(makeRec('run-old', 'model-a'), '回答新'), { code: 'DESK_STORAGE', message: /INDEX_FULL.*RESTORE_BUSY/ });
        mode = 'fail-rm';
        await assert.rejects(rbDesk.keep(makeRec('run-new', 'model-a'), '新轮回答'), { code: 'DESK_STORAGE', message: /INDEX_FULL.*REMOVE_BUSY/ });
        mode = 'ok';
        await rbDesk.dispose();
      } finally { await fs.rm(rbRoot, { recursive: true, force: true }); }

      // 填满 30 轮，再写第 31 轮但让 desk.json 写入失败：最老一轮（run-000）的回答文件不得被删除，新轮次回答文件被回滚清理。
      for (let i = 1; i < deskLimits.runs; i++) await txDesk.keep(makeRec(`run-${String(i).padStart(3, '0')}`), `回答${i}`);
      failDeskWrite = true;
      await assert.rejects(txDesk.keep(makeRec('run-030'), '回答30'), /disk full/);
      assert.equal(txDesk.state.runs.length, deskLimits.runs);
      assert.equal(txDesk.state.runs.some(r => r.runId === 'run-000'), true, '写索引失败后最老轮仍在内存索引中');
      assert.equal((await txDesk.probeRun({ runId: 'run-000' })).records[0].reply, '回答A', '最老轮回答文件未被提前删除');
      await assert.rejects(fs.stat(path.join(txRoot, 'probes', 'run-030.json')), { code: 'ENOENT' });
      // dispose 最终写盘失败时必须如实上抛。
      txDesk.fold('direct', 'flash', { calls: 1, inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, null);
      await assert.rejects(txDesk.dispose(), /disk full/);
      failDeskWrite = false;
      // 重启从磁盘读出：原 30 轮完整保留，最老轮回答可读。
      const reloaded = new ModelDesk({ root: txRoot, services, stored: contract.desk.stored, now: () => clock, flushMs: 60000 });
      await reloaded.load();
      assert.equal(reloaded.state.runs.length, deskLimits.runs);
      assert.equal((await reloaded.probeRun({ runId: 'run-000' })).records[0].reply, '回答A');
      await reloaded.dispose();
    } finally { await fs.rm(txRoot, { recursive: true, force: true }); }

    // 5) R6：共享 backfill 响应单调用者独立取消（不影响其他等待者）以及宿主关闭信号（立即中止 list 并释放卸载）。
    const cancelRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-cancel-'));
    try {
      const listEntered = Promise.withResolvers(), listRelease = Promise.withResolvers();
      let seenSignal = null;
      const cancelServices = () => ({
        modelController: { catalog: async () => catalog },
        sessionController: {
          list: async (_opts, sig) => {
            seenSignal = sig;
            listEntered.resolve();
            return new Promise((resolve, reject) => {
              const onAbort = () => reject(sig.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
              if (sig?.aborted) return onAbort();
              sig?.addEventListener('abort', onAbort, { once: true });
              listRelease.promise.then(() => { sig?.removeEventListener('abort', onAbort); resolve({ items: list }); });
            });
          },
        },
        agentDefaultModel: { currentSelection: () => catalog.default, saveSelection: async () => {} },
        settings: { describe: () => [] },
        llm: { listConfigurableProviders: () => [] },
      });
      const d1 = new ModelDesk({ root: cancelRoot, services: cancelServices, stored: contract.desk.stored, now: () => clock, flushMs: 60000 });
      const ac1 = new AbortController(), ac2 = new AbortController();
      const req1 = d1.execute({ action: 'usage', days: 30 }, ac1.signal);
      const req2 = d1.execute({ action: 'usage', days: 30 }, ac2.signal);
      await listEntered.promise;
      assert.ok(seenSignal instanceof AbortSignal, 'sessionController.list 必须收到受控取消信号');
      ac1.abort(Object.assign(new Error('调用者1取消'), { name: 'AbortError' }));
      await assert.rejects(req1, /调用者1取消/);
      assert.equal(seenSignal.aborted, false, '单个调用者取消不得中断其余有效等待者的共享补记');
      listRelease.resolve();
      const res2 = await req2;
      assert.equal(res2.backfilled, true, '其余等待者正常完成补记');
      await d1.dispose();

      // 宿主关闭信号：立即中止在途 list，usage 拒收，dispose 不被拖住，且未误标 backfilled。
      const closingRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-close-'));
      try {
        const closing = new AbortController();
        const hangEntered = Promise.withResolvers();
        let closingListSignal = null;
        const hangServices = () => ({
          modelController: { catalog: async () => catalog },
          sessionController: {
            list: async (_opts, sig) => {
              closingListSignal = sig;
              hangEntered.resolve();
              return new Promise((_resolve, reject) => {
                const onAbort = () => reject(sig.reason ?? Object.assign(new Error('host closing'), { name: 'AbortError' }));
                if (sig?.aborted) return onAbort();
                sig?.addEventListener('abort', onAbort, { once: true });
              });
            },
          },
          agentDefaultModel: { currentSelection: () => catalog.default, saveSelection: async () => {} },
          settings: { describe: () => [] },
          llm: { listConfigurableProviders: () => [] },
        });
        const d2 = new ModelDesk({ root: closingRoot, services: hangServices, stored: contract.desk.stored, now: () => clock, flushMs: 60000, closingSignal: closing.signal });
        const req = d2.execute({ action: 'usage', days: 30 }, closing.signal);
        await hangEntered.promise;
        closing.abort(Object.assign(new Error('宿主正在卸载'), { name: 'AbortError' }));
        await assert.rejects(req, /宿主正在卸载/);
        assert.equal(closingListSignal?.aborted, true, '宿主关闭须立即取消 sessionController.list');
        await d2.dispose();
        assert.equal(d2.state.ledger.backfilled, false, '被取消的补记不能标成已完成');
      } finally { await fs.rm(closingRoot, { recursive: true, force: true }); }

      // F3：即使底层 sessionController.list 收到取消信号后没有立即结束，宿主卸载 dispose() 也必须立刻完成且绝不落盘 backfilled=true。
      const stallRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-stall-'));
      try {
        const stallEntered = Promise.withResolvers(), lateListRelease = Promise.withResolvers();
        const stallClosing = new AbortController();
        const unresponsiveServices = () => ({
          modelController: { catalog: async () => catalog },
          sessionController: {
            list: async () => { stallEntered.resolve(); await lateListRelease.promise; return { items: list }; },
          },
          agentDefaultModel: { currentSelection: () => catalog.default, saveSelection: async () => {} },
          settings: { describe: () => [] },
          llm: { listConfigurableProviders: () => [] },
        });
        const d3 = new ModelDesk({ root: stallRoot, services: unresponsiveServices, stored: contract.desk.stored, now: () => clock, flushMs: 60000, closingSignal: stallClosing.signal });
        const req3 = d3.execute({ action: 'usage', days: 30 }, stallClosing.signal);
        await stallEntered.promise;
        stallClosing.abort(Object.assign(new Error('卸载中止'), { name: 'AbortError' }));
        await assert.rejects(req3, /卸载中止/);
        await d3.dispose();
        // 放行迟到返回后也不得把 backfilled 改回 true。
        lateListRelease.resolve();
        await new Promise(setImmediate);
        assert.equal(d3.state.ledger.backfilled, false, '不响应取消的迟到列表返回不得再写入 backfilled=true');
      } finally { await fs.rm(stallRoot, { recursive: true, force: true }); }
    } finally { await fs.rm(cancelRoot, { recursive: true, force: true }); }

    // 6) F1：保存新一轮 B 期间并发删除旧轮 A，删除返回与重启读盘均只剩 B；回答读取失败后不退出，定时保存仍按期把待写用量落盘。
    const f1Root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-f1-'));
    try {
      const pauseB = Promise.withResolvers(), releaseB = Promise.withResolvers();
      let pauseNextDeskWrite = false;
      const d = new ModelDesk({
        root: f1Root, services, stored: contract.desk.stored, now: () => clock, flushMs: 60000,
        writeAtomic: async (target, content, opts) => {
          if (pauseNextDeskWrite && target.endsWith('desk.json')) {
            pauseNextDeskWrite = false;
            pauseB.resolve();
            await releaseB.promise;
          }
          return writeFileAtomic(target, content, opts);
        },
      });
      await d.load();
      const mk = runId => ({ runId, at: new Date(clock).toISOString(), testId: 'strawberry', seed: 1, classic: false, provider: 'direct', model: 'flash', effort: null, ms: 10, usage: null, finish: 'stop', error: null, grade: { made: true, pass: true, answer: '1', expect: '1', note: '对' } });
      await d.keep(mk('round-a'), 'A');
      pauseNextDeskWrite = true;
      const savingB = d.keep(mk('round-b'), 'B');
      await pauseB.promise;
      const deletingA = d.execute({ action: 'probeDelete', runId: 'round-a' });
      await new Promise(setImmediate);
      releaseB.resolve();
      await savingB;
      const delRes = await deletingA;
      assert.deepEqual(delRes.runs.map(r => r.runId), ['round-b'], '保存 B 时删除 A，删除返回不得把 A 放回来');
      await d.dispose();
      const rebooted = new ModelDesk({ root: f1Root, services, stored: contract.desk.stored, now: () => clock, flushMs: 60000 });
      await rebooted.load();
      assert.deepEqual(rebooted.state.runs.map(r => r.runId), ['round-b'], '重启后索引只剩 B，不复活已删的 A');
      assert.equal((await rebooted.probeRun({ runId: 'round-b' })).records[0].reply, 'B');
      await assert.rejects(fs.stat(path.join(f1Root, 'probes', 'round-a.json')), { code: 'ENOENT' });
      await rebooted.dispose();

      // G3 & S4：独立验证普通 fold 自身的定时保存（不调用 keep 也不调用 dispose），并用写入完成信号替代脆弱睡眠，确保撤掉 fold -> scheduleSave 必红。
      const plainTimerRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-plain-timer-'));
      try {
        const plainSaved = Promise.withResolvers();
        const plainDesk = new ModelDesk({
          root: plainTimerRoot, services, stored: contract.desk.stored, now: () => clock, flushMs: 25,
          writeAtomic: async (target, content, opts) => {
            const out = await writeFileAtomic(target, content, opts);
            if (target.endsWith('desk.json')) plainSaved.resolve();
            return out;
          },
        });
        await plainDesk.load();
        plainDesk.fold('direct', 'flash', { calls: 1, inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, null);
        assert.ok(plainDesk.timer !== null, 'fold 记用量后必须立刻排上定时写盘');
        await plainSaved.promise;
        await plainDesk.saving;
        assert.equal(plainDesk.dirty, false, '普通 fold 定时保存完成后应清除 dirty');
        const plainDisk = JSON.parse(await fs.readFile(path.join(plainTimerRoot, 'desk.json'), 'utf8'));
        assert.equal(plainDisk.ledger.days[Object.keys(plainDisk.ledger.days)[0]].direct.flash.inputTokens, 5);
        await plainDesk.dispose();
      } finally { await fs.rm(plainTimerRoot, { recursive: true, force: true }); }

      // F1(2) & S4：fold 排好定时保存后，一次 keep 读回答报 EBUSY 失败，不得掐断定时器；无新事件且不调用 dispose 也须自动落盘用量（以显式落盘信号等待，不受磁盘写入慢 150ms 误红）。
      const timerRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-timer-'));
      try {
        let failOnce = true;
        const flushed = Promise.withResolvers();
        const flakyFs = {
          ...fs,
          readFile: async (target, enc) => {
            if (failOnce && String(target).endsWith('round-err.json')) { failOnce = false; throw Object.assign(new Error('busy'), { code: 'EBUSY' }); }
            return fs.readFile(target, enc);
          },
        };
        const td = new ModelDesk({
          root: timerRoot, services, stored: contract.desk.stored, fileSystem: flakyFs, now: () => clock, flushMs: 25,
          writeAtomic: async (target, content, opts) => {
            await new Promise(resolve => setTimeout(resolve, 40));
            const out = await writeFileAtomic(target, content, opts);
            if (target.endsWith('desk.json')) flushed.resolve();
            return out;
          },
        });
        try {
          await td.load();
          td.fold('direct', 'flash', { calls: 1, inputTokens: 7, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, null);
          await assert.rejects(td.keep(mk('round-err'), '答'), { code: 'DESK_STORAGE' });
          assert.ok(td.timer !== null, 'keep 失败后队尾必须立即恢复定时保存');
          await flushed.promise;
          await td.saving;
          assert.equal(td.dirty, false, 'keep 失败后应恢复定时保存并自动落盘用量');
          const savedDisk = JSON.parse(await fs.readFile(path.join(timerRoot, 'desk.json'), 'utf8'));
          const dayKey = Object.keys(savedDisk.ledger.days)[0];
          assert.equal(savedDisk.ledger.days[dayKey].direct.flash.inputTokens, 7);
        } finally { await td.dispose(); }
      } finally { await fs.rm(timerRoot, { recursive: true, force: true }); }

      // G1 & S1：同轮多模型探测中，慢模型尚未返回时确认删除该轮，即使慢流忽略取消并迟到完成，也不得重建已删轮次或残留回答文件；空账本业务错误后 dispose 不误报退出失败。
      const g1Root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-desk-g1-'));
      try {
        const slowEntered = Promise.withResolvers(), releaseSlow = Promise.withResolvers();
        const sigObserved = Promise.withResolvers();
        let sawAbortSignal = false;
        const multiCatalog = { groups: [{ id: 'direct', name: '直连', models: [{ id: 'flash', name: 'Flash', reasoning: { efforts: [] } }, { id: 'sonnet', name: 'Sonnet', reasoning: { efforts: [] } }, { id: 'aware', name: 'Aware', reasoning: { efforts: [] } }] }], default: null, failures: [] };
        const g1Services = () => ({
          modelController: { catalog: async () => multiCatalog },
          llm: {
            prepareCall: async config => ({
              config,
              async *stream({ signal }) {
                if (config.model === 'sonnet') {
                  // 故意忽略 signal，模拟迟到流在 probeDelete 之后才返回。
                  slowEntered.resolve();
                  await releaseSlow.promise;
                } else if (config.model === 'aware') {
                  signal?.addEventListener('abort', () => { sawAbortSignal = true; sigObserved.resolve(); }, { once: true });
                  await sigObserved.promise;
                  throw Object.assign(new Error('aborted'), { name: 'AbortError' });
                }
                yield { type: 'text-delta', index: 0, text: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>' };
                yield { type: 'finish', reason: { kind: 'stop' } };
              },
            }),
          },
        });
        const g1Desk = new ModelDesk({ root: g1Root, services: g1Services, stored: contract.desk.stored, now: () => clock, flushMs: 60000 });
        await g1Desk.load();
        // S1：空账本对不存在的轮次标最佳报错后，dirty 为 false，后续 dispose 不得把已返回的业务错误再抛成退出写盘失败。
        await assert.rejects(g1Desk.execute({ action: 'probeStar', runId: 'r-none', row: 'pelican|0', key: 'direct\nflash' }), { code: 'DESK_RUN_MISSING' });
        assert.equal(g1Desk.dirty, false);
        const s1Check = new ModelDesk({ root: g1Root, services: g1Services, stored: contract.desk.stored, now: () => clock, flushMs: 60000 });
        await s1Check.load();
        await assert.rejects(s1Check.execute({ action: 'probeStar', runId: 'r-none', row: 'pelican|0', key: 'direct\nflash' }), { code: 'DESK_RUN_MISSING' });
        await s1Check.dispose();

        const runId = 'r-same-run';
        const slowProbe = g1Desk.execute({ action: 'probe', provider: 'direct', model: 'sonnet', runId, testId: 'pelican', classic: false, seed: 77 });
        const awareProbe = g1Desk.execute({ action: 'probe', provider: 'direct', model: 'aware', runId, testId: 'pelican', classic: false, seed: 77 });
        await slowEntered.promise;
        await g1Desk.execute({ action: 'probe', provider: 'direct', model: 'flash', runId, testId: 'pelican', classic: false, seed: 77 });
        await g1Desk.execute({ action: 'probeStar', runId, row: 'pelican|0', key: 'direct\nflash' });
        assert.deepEqual((await g1Desk.execute({ action: 'probes' })).runs.map(r => r.runId), [runId]);
        const afterDelete = await g1Desk.execute({ action: 'probeDelete', runId });
        assert.deepEqual(afterDelete.runs, []);
        await sigObserved.promise;
        assert.equal(sawAbortSignal, true, 'probeDelete 应主动中止同轮在途探测');
        releaseSlow.resolve();
        await Promise.all([slowProbe, awareProbe]);
        assert.deepEqual((await g1Desk.execute({ action: 'probes' })).runs, [], '同轮迟到回答绝不得复活已删除轮次');
        await g1Desk.dispose();
        const g1Reboot = new ModelDesk({ root: g1Root, services: g1Services, stored: contract.desk.stored, now: () => clock, flushMs: 60000 });
        await g1Reboot.load();
        assert.deepEqual((await g1Reboot.execute({ action: 'probes' })).runs, [], '重启后已删除轮次仍不存在');
        await assert.rejects(fs.stat(path.join(g1Root, 'probes', `${runId}.json`)), { code: 'ENOENT' });
        await g1Reboot.dispose();
      } finally { await fs.rm(g1Root, { recursive: true, force: true }); }
    } finally { await fs.rm(f1Root, { recursive: true, force: true }); }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
