import Cards from '../features/cards/host.js';
import AutomationHost from '../features/automation/host.js';
import { sessionSchedule } from '../src/schedule-compat.js';
import { LockedDomain } from '../src/host/locked-domain.js';
import { newsContract } from '../features/cards/contract.js';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { Automation, legacySchedulePrefix, knowledgeTaskPrompt, thinkingTaskPrompt, previousKnowledgeTitle, builtInTask, automationPresentation, initializeBuiltIns, builtInDefaults } from '../features/automation/automation.js';
import { automationProjection } from '../src/identity.js';
import { automationContract } from '../features/automation/contract.js';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as StorageJson from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import Schedule from '@deepseek-ai/dsh-schedule';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

function fixture() {
  const records = [], purposes = new Map([['auto', 'custom'], ['knowledge', 'knowledge'], ['thinking', 'thinking'], ['news', 'news']]);
  const calls = [];
  const schedule = {
    async catalog() { calls.push('catalog'); return structuredClone(records); },
    async list({ sessionId }) { calls.push('list'); return records.filter(task => task.sessionId === sessionId && task.status === 'active').map(({ sessionId: _, status: __, purpose: ___, ...record }) => structuredClone(record)); },
    async create(sessionId, spec) { calls.push('create'); const record = { id: 'schedule-' + records.length, kind: 'daily', scheduledAt: '2026-10-13T00:00:00.000Z', title: spec.title, prompt: spec.prompt, time: spec.daily?.time ?? '08:00', timeZone: spec.daily?.time_zone ?? 'Asia/Shanghai' }; records.push({ ...record, sessionId, status: 'active' }); return structuredClone(record); },
    async update(input) { calls.push(input); const record = (await this.list(input)).find(task => task.id === input.id); if (!isDeepStrictEqual(record, input.expected)) return { id: input.id, updated: false, code: 'schedule_conflict' }; Object.assign(records.find(task => task.id === input.id), { title: input.title ?? record.title, prompt: input.prompt ?? record.prompt }); return { id: input.id, updated: true, record: (await this.list(input))[0] }; },
    async history(input) { calls.push(input); return { id: input.id, records: [{ messageId: 'message-1', deliveredAt: '2026-10-12T00:00:00Z' }], nextBefore: 'message-1', earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { days: 30, records: 100 } }; },
    async delete({ id, sessionId }) { calls.push('delete'); const index = records.findIndex(task => task.id === id && task.sessionId === sessionId); if (index >= 0) records.splice(index, 1); return { id, deleted: index >= 0 }; },
  };
  const dependencies = {
    schedule: () => schedule,
    projections: async id => ({ asOfSeq: 0, values: { whalewingAutomation: purposes.get(id) ?? null, whalewingWorkbench: id === 'legacy' } }),
    confirmClaim: async () => calls.push('flush'),
    prepareModel: async () => calls.push('model'),
  };
  const owner = new Automation(dependencies);
  const news = { initialize: async () => {}, withScheduleSpec: async () => { throw Object.assign(new Error('资讯未就绪'), { code: 'NEWS_UNAVAILABLE' }); } };
  const cards = Object.assign(Object.create(Cards.prototype), { resource: new LockedDomain({}), ctx: { get: () => dependencies.schedule(), whalewingAutomation: { automation: owner } }, newsOwner: async () => news });
  const create = (sessionId = 'auto', purpose = purposes.get(sessionId)) => purpose === 'news'
    ? cards.manageSchedules({ action: 'create', sessionId, purpose })
    : owner.manage({ action: 'create', sessionId, purpose, spec: { title: '任务', prompt: '员工指令', daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } } });
  return { owner, cards, news, dependencies, schedule, records, purposes, calls, create };
}

test('自动任务用途只接受成功人工回执，fork不继承父自动身份', () => {
  const run = { seq: 0, type: 'command/run', data: { commandId: 'claim', name: 'whalewing' } };
  const done = { seq: 1, type: 'command/done', data: { commandId: 'claim', kind: 'success', text: JSON.stringify({ action: 'automation_claim', purpose: 'knowledge' }) } };
  const fold = (events, inherited = 0) => events.reduce(automationProjection.apply, automationProjection.init({}, inherited));
  assert.equal(fold([run, done]).purpose, 'knowledge');
  for (const events of [[done], [{ ...run, data: { ...run.data, name: 'wrong' } }, done], [run, { ...done, data: { ...done.data, kind: 'error' } }]]) assert.equal(fold(events).purpose, null);
  assert.equal(fold([run, done], 2).purpose, null);
  assert.equal(fold([run, done, { ...done, seq: 3, data: { ...done.data, text: '{}' } }]).purpose, 'knowledge');
  // 每周思考是第四种用途，同样只从成功回执得到。
  const thinking = { ...done, data: { ...done.data, text: JSON.stringify({ action: 'automation_claim', purpose: 'thinking' }) } };
  assert.equal(fold([run, thinking]).purpose, 'thinking');
  assert.ok(automationProjection.wire.viewSchema.parse('thinking'));
});

test('关闭模板与缺Schedule只读零模型零写入，身份冷读失败可诊断', async () => {
  const h = fixture();
  assert.deepEqual(await h.owner.manage({ action: 'catalog' }), { available: true, controls: false, tasks: [], legacyTasks: [], issues: [] });
  assert.deepEqual(h.calls, ['catalog']);
  h.dependencies.schedule = () => undefined;
  assert.equal((await h.owner.manage({ action: 'catalog' })).available, false);
  await assert.rejects(h.create(), { code: 'SCHEDULE_DISABLED' });
  h.dependencies.schedule = () => h.schedule;
  h.records.push({ id: 'broken', sessionId: 'broken', prompt: '' });
  h.dependencies.projections = async () => { throw new Error('损坏日志'); };
  assert.match((await h.owner.catalog()).issues[0].message, /损坏日志/);
  await assert.rejects(h.create(), /损坏日志/);
});

test('创建回执恢复只用原会话身份；并发提交不生成第二条，claim持久化先于create', async () => {
  const h = fixture(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  h.dependencies.prepareModel = async () => { entered.resolve(); await release.promise; };
  const first = h.create();
  await entered.promise;
  await assert.rejects(h.create(), { code: 'BUSY' });
  release.resolve();
  assert.equal((await first).recovered, false);
  assert.equal((await h.create()).recovered, true);
  assert.equal(h.records.length, 1);
  assert.ok(h.calls.indexOf('flush') < h.calls.indexOf('create'));
  assert.equal(h.calls.filter(call => call === 'create').length, 1);
});

test('创建持久化已开始后取消仍等待原生回执，不自动补偿或释放写占位', async () => {
  const h = fixture(), entered = Promise.withResolvers(), release = Promise.withResolvers(), controller = new AbortController();
  const original = h.schedule.create.bind(h.schedule);
  h.schedule.create = async (...args) => { entered.resolve(); await release.promise; return original(...args); };
  const result = h.owner.manage({ action: 'create', sessionId: 'auto', purpose: 'custom', spec: { title: '任务', prompt: '指令', after_seconds: 60 } }, controller.signal);
  await entered.promise; controller.abort(new Error('用户取消等待'));
  assert.equal(h.owner.writing, true);
  await assert.rejects(h.create(), { code: 'BUSY' });
  release.resolve(); assert.equal((await result).recovered, false);
  assert.equal(h.records.length, 1); assert.equal(h.owner.writing, false);
});

test('跨会话与未认领管理被拒；冷投影缺失不猜为普通会话', async () => {
  const h = fixture(), { task } = await h.create();
  await assert.rejects(h.owner.manage({ action: 'delete', sessionId: 'knowledge', id: task.id }), { code: 'SCHEDULE_NOT_FOUND' });
  await assert.rejects(h.owner.manage({ action: 'history', sessionId: 'foreign', id: task.id, limit: 10 }), { code: 'AUTOMATION_IDENTITY' });
  h.dependencies.projections = async () => ({ asOfSeq: 0, values: {} });
  await assert.rejects(h.owner.identity('auto'), { code: 'AUTOMATION_IDENTITY' });
  assert.equal(h.records.length, 1);
});

test('无关损坏计划只阻断内置单例核验，不读取或阻断独立custom创建', async () => {
  const h = fixture(), original = h.dependencies.projections;
  h.records.push({ id: 'broken', sessionId: 'broken', prompt: '无关' });
  h.dependencies.projections = async id => { if (id === 'broken') throw new Error('无关损坏日志'); return original(id); };
  assert.equal((await h.create()).recovered, false);
  assert.equal((await h.owner.catalog()).issues.length, 1);
  await assert.rejects(h.create('knowledge'), { code: 'AUTOMATION_IDENTITY' });
});

test('编辑取得原生list完整expected，冲突原样返回；历史游标和删除真实回读', async () => {
  const h = fixture(), { task } = await h.create();
  const address = { sessionId: 'auto', id: task.id };
  const read = await h.owner.manage({ action: 'read', ...address });
  assert.equal(Object.hasOwn(read.task, 'sessionId'), false);
  const conflict = await h.owner.manage({ action: 'update', expectedStatus: 'active', ...address, expected: { ...read.task, prompt: 'stale' }, title: '修改' });
  assert.equal(conflict.code, 'schedule_conflict');
  const changed = await h.owner.manage({ action: 'update', expectedStatus: 'active', ...address, expected: read.task, title: '修改' });
  assert.equal(changed.record.title, '修改');
  const history = await h.owner.manage({ action: 'history', ...address, limit: 10, before: 'cursor' });
  assert.equal(history.nextBefore, 'message-1'); assert.equal(h.calls.at(-1).before, 'cursor');
  assert.equal((await h.owner.manage({ action: 'delete', ...address })).deleted, true);
  assert.equal(h.records.length, 0); assert.equal(await h.owner.identity('auto'), 'custom');
});

test('知识模板固定流程，单例与旧工作台计划明确迁移；不靠提示前缀认领', async () => {
  const h = fixture();
  h.records.push({ id: 'old', sessionId: 'legacy', prompt: legacySchedulePrefix, status: 'active' });
  assert.equal((await h.owner.catalog()).legacyTasks.length, 1);
  await assert.rejects(h.create('knowledge'), { code: 'LEGACY_SCHEDULE' });
  const legacy = await h.owner.manage({ action: 'read', sessionId: 'legacy', id: 'old' });
  assert.equal(legacy.legacy, true);
  await assert.rejects(h.owner.manage({ action: 'update', expectedStatus: 'active', sessionId: 'legacy', id: 'old', expected: legacy.task, title: '改写' }), { code: 'LEGACY_SCHEDULE' });
  assert.equal((await h.owner.manage({ action: 'delete', sessionId: 'legacy', id: 'old' })).deleted, true);
  const result = await h.create('knowledge');
  assert.ok(result.task.prompt.startsWith(knowledgeTaskPrompt));
  h.purposes.set('second', 'knowledge');
  await assert.rejects(h.create('second'), { code: 'SCHEDULE_EXISTS' });
  h.records.length = 0; h.records.push({ id: 'fake', sessionId: 'foreign', prompt: legacySchedulePrefix });
  const listing = await h.owner.catalog(); assert.equal(listing.legacyTasks.length, 0); assert.equal(listing.issues.length, 1);
});

// 2026-11-01 照第二大脑改版：每天整理会话的任务改名“每日记忆”，新增只读知识库的“每周思考”。
test('每日记忆和每周思考：名称和指令由插件给，每周思考不带处理范围，同类只能有一个', async () => {
  const h = fixture();
  h.dependencies.listWorkspaces = async () => [{ workspaceId: 'a', path: '/a', sessionIds: ['s-a'] }];
  const daily = await h.owner.manage({ action: 'create', sessionId: 'knowledge', purpose: 'knowledge', workspaceScope: { mode: 'all', excludedWorkspaceIds: [] }, spec: { daily: { time: '01:00:00', time_zone: 'Asia/Shanghai' } } });
  assert.equal(daily.task.title, '每日记忆');
  assert.ok(daily.task.prompt.startsWith(knowledgeTaskPrompt) && knowledgeTaskPrompt.startsWith('每日记忆\n'));
  await assert.rejects(h.owner.manage({ action: 'create', sessionId: 'thinking', purpose: 'thinking', workspaceScope: { mode: 'all', excludedWorkspaceIds: [] }, spec: { weekly: { time: '07:00:00', time_zone: 'Asia/Shanghai', weekdays: [1] } } }), { code: 'WORKSPACE_SCOPE' });
  const weekly = await h.owner.manage({ action: 'create', sessionId: 'thinking', purpose: 'thinking', spec: { title: '员工改的名', prompt: '员工的指令', weekly: { time: '07:00:00', time_zone: 'Asia/Shanghai', weekdays: [1] } } });
  assert.deepEqual({ title: weekly.task.title, prompt: weekly.task.prompt }, builtInTask('thinking'), '员工传来的名称和指令不算数');
  assert.ok(thinkingTaskPrompt.startsWith('每周思考\n'));
  for (const phrase of ['待你决定', '本周思考', '本周案例', '不跳到不相干的领域', '塞回旧篇', '重要决定', '又解释了一遍', 'AI 对我的观察', 'validate', '不读 DSH 会话']) assert.ok(thinkingTaskPrompt.includes(phrase), phrase);
  assert.equal(automationPresentation(weekly.task.prompt).workspaceScope, undefined, '每周思考没有处理范围');
  h.purposes.set('thinking-2', 'thinking');
  await assert.rejects(h.owner.manage({ action: 'create', sessionId: 'thinking-2', purpose: 'thinking', spec: { weekly: { time: '07:00:00', time_zone: 'Asia/Shanghai', weekdays: [1] } } }), { code: 'SCHEDULE_EXISTS' });
  const listing = await h.owner.catalog();
  assert.deepEqual(listing.tasks.map(task => [task.purpose, task.title, task.outdated]), [['knowledge', '每日记忆', undefined], ['thinking', '每周思考', undefined]], '当前版本不提示换新');
  const read = await h.owner.manage({ action: 'read', sessionId: 'thinking', id: weekly.task.id });
  await assert.rejects(h.owner.manage({ action: 'update', sessionId: 'thinking', id: weekly.task.id, expected: read.task, expectedStatus: 'active', prompt: '新指令' }), { code: 'AUTOMATION_PROMPT' });
  await assert.rejects(h.owner.manage({ action: 'update', sessionId: 'thinking', id: weekly.task.id, expected: read.task, expectedStatus: 'active', workspaceScope: { mode: 'all', excludedWorkspaceIds: [] } }), { code: 'WORKSPACE_SCOPE' });
});

test('升级前的“DSH 工作知识整理”：目录标出可换新版，保存一次换成每日记忆，处理范围和时间照旧；员工改过的名字不动', async () => {
  const h = fixture(), scope = { mode: 'all', excludedWorkspaceIds: ['b'] };
  h.dependencies.listWorkspaces = async () => [{ workspaceId: 'a', path: '/a', sessionIds: ['s-a'] }, { workspaceId: 'b', path: '/b', sessionIds: ['s-b'] }];
  const { task } = await h.owner.manage({ action: 'create', sessionId: 'knowledge', purpose: 'knowledge', workspaceScope: scope, spec: { daily: { time: '00:15:00', time_zone: 'Asia/Shanghai' } } });
  // 模拟升级前建的任务：旧名字、旧指令，范围后缀格式不变。
  const oldPrompt = 'DSH 工作知识整理\n加载 whalewing-knowledge。旧版的整理指令。\n当前整理时区：Asia/Shanghai。';
  Object.assign(h.records[0], { title: previousKnowledgeTitle, prompt: oldPrompt + task.prompt.slice(task.prompt.indexOf('\n\n工作区处理范围')) });
  const before = await h.owner.catalog();
  assert.equal(before.tasks[0].outdated, true);
  assert.deepEqual(before.tasks[0].workspaceScope, scope);
  const read = await h.owner.manage({ action: 'read', sessionId: 'knowledge', id: task.id });
  assert.equal(read.outdated, undefined, '读取结果不带页面提示，不进入 expected');
  const saved = await h.owner.manage({ action: 'update', sessionId: 'knowledge', id: task.id, expected: read.task, expectedStatus: 'active' });
  assert.equal(saved.updated, true);
  assert.equal(h.records[0].title, '每日记忆');
  assert.ok(h.records[0].prompt.startsWith(builtInTask('knowledge').prompt));
  assert.deepEqual(automationPresentation(h.records[0].prompt).workspaceScope, scope, '处理范围照旧');
  assert.equal(h.records[0].time, '00:15:00', '时间照旧');
  assert.equal((await h.owner.catalog()).tasks[0].outdated, undefined);
  // 员工给旧任务改过名字：换新版只换指令，名字留着。
  Object.assign(h.records[0], { title: '我的夜间整理', prompt: oldPrompt });
  const renamed = await h.owner.manage({ action: 'read', sessionId: 'knowledge', id: task.id });
  await h.owner.manage({ action: 'update', sessionId: 'knowledge', id: task.id, expected: renamed.task, expectedStatus: 'active' });
  assert.equal(h.records[0].title, '我的夜间整理');
  assert.ok(h.records[0].prompt.startsWith(knowledgeTaskPrompt));
});

// 2026-11-02 用户定：每日记忆和每周思考默认打开。
function builtInHarness({ claimFails = 0 } = {}) {
  const h = fixture(), values = new Map(), claims = [], specs = [];
  h.dependencies.listWorkspaces = async () => [{ workspaceId: 'a', path: '/a', sessionIds: ['s-a'] }];
  const create = h.schedule.create.bind(h.schedule);
  h.schedule.create = async (sessionId, spec, signal) => { specs.push(structuredClone(spec)); return create(sessionId, spec, signal); };
  const state = { get: key => values.get(key), put: async (key, value) => values.set(key, value) };
  let ready = true, serial = 0, failing = claimFails;
  const run = () => initializeBuiltIns({
    automation: h.owner, state, modelReady: () => ready, newSessionId: purpose => `default-${purpose}-${++serial}`,
    claimSession: async (sessionId, purpose, _signal, fresh) => {
      claims.push([sessionId, purpose, fresh]);
      if (failing > 0) { failing--; throw new Error('会话接受未知'); }
      h.purposes.set(sessionId, purpose);
    },
  });
  return { h, values, claims, specs, run, setReady: value => { ready = value; } };
}

test('每日记忆和每周思考默认打开：没配模型先不建；有模型时按建议时间建好并记下，员工删掉后不再建回来', async () => {
  const s = builtInHarness();
  s.setReady(false);
  assert.deepEqual(await s.run(), { waiting: 'model', created: [] });
  assert.deepEqual(s.claims, []); assert.equal(s.values.size, 0); assert.equal(s.h.records.length, 0); assert.equal(s.h.calls.includes('model'), false);
  s.setReady(true);
  assert.deepEqual(await s.run(), { created: ['knowledge', 'thinking'] });
  assert.deepEqual(s.h.records.map(task => task.title), ['每日记忆', '每周思考']);
  assert.deepEqual(s.specs.map(({ title: _t, prompt: _p, ...timing }) => timing), [builtInDefaults.knowledge.spec, builtInDefaults.thinking.spec]);
  assert.deepEqual(builtInDefaults.knowledge.spec, { daily: { time: '01:00:00', time_zone: 'Asia/Shanghai' } });
  assert.deepEqual(builtInDefaults.thinking.spec, { weekly: { time: '07:00:00', time_zone: 'Asia/Shanghai', weekdays: [1] } });
  assert.deepEqual(automationPresentation(s.h.records[0].prompt).workspaceScope, { mode: 'all', excludedWorkspaceIds: [] }, '每日记忆处理全部工作区');
  assert.equal(automationPresentation(s.h.records[1].prompt).workspaceScope, undefined, '每周思考没有处理范围');
  assert.deepEqual(s.claims.map(([, purpose, fresh]) => [purpose, fresh]), [['knowledge', true], ['thinking', true]]);
  assert.equal(s.h.calls.filter(call => call === 'model').length, 2, '两个任务都先准备模型');
  assert.deepEqual([s.values.get('default-knowledge'), s.values.get('default-thinking')], [{ accepted: true }, { accepted: true }]);
  s.h.records.length = 0;
  assert.deepEqual(await s.run(), { created: [] });
  assert.equal(s.h.records.length, 0, '删掉后不再建回来'); assert.equal(s.claims.length, 2);
});

test('默认打开时已有每日记忆（包括升级前的“DSH 工作知识整理”、已暂停的）只记下已建过；有旧版知识计划时先不建每日记忆', async () => {
  const s = builtInHarness();
  s.h.records.push({ id: 'old', sessionId: 'knowledge', status: 'paused', kind: 'daily', scheduledAt: '2026-10-13T00:00:00.000Z', title: previousKnowledgeTitle, prompt: 'DSH 工作知识整理\n旧版的整理指令。', time: '00:15:00', timeZone: 'Asia/Shanghai' });
  assert.deepEqual(await s.run(), { created: ['thinking'] });
  assert.deepEqual(s.h.records.map(task => task.title), [previousKnowledgeTitle, '每周思考']);
  assert.deepEqual(s.values.get('default-knowledge'), { accepted: true });
  const legacy = builtInHarness();
  legacy.h.records.push({ id: 'legacy-plan', sessionId: 'legacy', status: 'active', kind: 'daily', scheduledAt: '2026-10-13T00:00:00.000Z', title: '旧知识计划', prompt: `${legacySchedulePrefix}旧指令`, time: '00:15', timeZone: 'Asia/Shanghai' });
  assert.deepEqual(await legacy.run(), { created: ['thinking'] });
  assert.equal(legacy.values.has('default-knowledge'), false, '旧计划处理完以后还会再试');
  assert.equal(legacy.h.records.some(task => task.title === '每日记忆'), false);
});

test('默认打开结果不明时只用同一个会话重试，不另建；目录有没核实的任务或没有定时服务时什么都不建', async () => {
  const s = builtInHarness({ claimFails: 1 });
  await assert.rejects(s.run(), /会话接受未知/);
  const pending = s.values.get('default-knowledge');
  assert.deepEqual(Object.keys(pending), ['sessionId']);
  assert.deepEqual(await s.run(), { created: ['knowledge', 'thinking'] });
  assert.deepEqual(s.claims.slice(0, 2).map(([id, purpose, fresh]) => [id, purpose, fresh]), [[pending.sessionId, 'knowledge', true], [pending.sessionId, 'knowledge', false]]);
  assert.equal(s.h.records[0].sessionId, pending.sessionId);
  // 计划已建好但回执丢了：下次从目录认出来，不再建第二条。
  const lost = builtInHarness(), create = lost.h.schedule.create;
  let once = true;
  lost.h.schedule.create = async (...args) => { const task = await create(...args); if (once) { once = false; throw new Error('计划接受未知'); } return task; };
  await assert.rejects(lost.run(), /计划接受未知/);
  assert.deepEqual(await lost.run(), { created: ['thinking'] });
  assert.deepEqual(lost.h.records.map(task => task.title), ['每日记忆', '每周思考']);
  assert.deepEqual(lost.values.get('default-knowledge'), { accepted: true });
  const broken = builtInHarness();
  broken.h.records.push({ id: 'broken', sessionId: 'broken', status: 'active', kind: 'daily', title: '坏的', prompt: '坏的' });
  const projections = broken.h.dependencies.projections;
  broken.h.dependencies.projections = async (id, signal) => { if (id === 'broken') throw new Error('身份读不出'); return projections(id, signal); };
  await assert.rejects(broken.run(), { code: 'AUTOMATION_IDENTITY' });
  assert.equal(broken.h.records.length, 1); assert.deepEqual(broken.claims, []);
  const none = builtInHarness(); none.h.dependencies.schedule = () => undefined;
  assert.deepEqual(await none.run(), { available: false, created: [] }); assert.equal(none.values.size, 0);
});

test('启动时资讯默认任务和每日记忆、每周思考同时提交：排队一个个建，三个都建成；员工的提交遇到正在提交仍报 BUSY', async () => {
  const s = builtInHarness(), h = s.h, values = new Map();
  h.news.lifecycleTable = { get: key => values.get(key), put: async (key, value) => values.set(key, value) };
  h.cards.createNewsSession = async id => { h.purposes.set(id, 'news'); };
  h.news.withScheduleSpec = async (_, submit) => submit({ title: '每日资讯', prompt: '资讯指令', daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } });
  const create = h.schedule.create;
  let busy;
  h.schedule.create = async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 20));
    busy ??= h.owner.manage({ action: 'create', sessionId: 'auto', purpose: 'custom', spec: { title: '员工的任务', prompt: '员工指令', daily: { time: '09:00:00', time_zone: 'Asia/Shanghai' } } }).then(() => 'ok', error => error.code);
    return create(...args);
  };
  await Promise.all([s.run(), h.cards.initializeNews()]);
  assert.deepEqual(h.records.map(task => task.title).sort(), ['每周思考', '每日记忆', '每日资讯'].sort());
  assert.equal(await busy, 'BUSY', '页面上的提交不排队');
  assert.deepEqual(values.get('default-news'), { accepted: true });
});

test('资讯创建只消费资讯owner指令，客户端不修改内置指令', async () => {
  const h = fixture();
  await assert.rejects(h.create('news'), { code: 'NEWS_UNAVAILABLE' });
  h.news.withScheduleSpec = async (_id, submit) => submit({ title: '每日资讯', prompt: '可信资讯指令', daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } });
  const { task } = await h.create('news'); assert.equal(task.prompt, '可信资讯指令');
  await assert.rejects(h.owner.manage({ action: 'update', expectedStatus: 'active', sessionId: 'news', id: task.id, expected: task, prompt: '任意新指令' }), { code: 'AUTOMATION_PROMPT' });
});

test('资讯配置锁包住真实提交及回读；回读未知按原会话恢复不重复创建', async () => {
  const h = fixture(); let locked = false;
  const original = h.schedule.catalog.bind(h.schedule);
  h.news.withScheduleSpec = async (_id, submit) => {
    locked = true;
    try { return await submit({ title: '资讯', prompt: '规范资讯', daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } }); }
    finally { locked = false; }
  };
  h.schedule.catalog = async () => { if (h.records.length) { assert.equal(locked, true); throw new Error('已提交后的回读断开'); } return original(); };
  await assert.rejects(h.create('news'), { code: 'SCHEDULE_READBACK' });
  assert.equal(h.records.length, 1); assert.equal(locked, false); assert.equal(h.owner.writing, false);
  h.schedule.catalog = original;
  assert.equal((await h.create('news')).recovered, true);
  assert.equal(h.records.length, 1);
});

test('自动任务严格契约覆盖六选一规则，拒绝多规则与任意额外字段', () => {
  const contract = automationContract(z), base = { action: 'create', sessionId: 'auto', purpose: 'custom', spec: { title: '任务', prompt: '执行指令' } };
  for (const selector of [{ after_seconds: 60 }, { at: '2026-10-13T00:00:00Z' }, { every_seconds: 60 }, { daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } }, { weekly: { time: '08:00:00', time_zone: 'Asia/Shanghai', weekdays: [1] } }, { cron: { expression: '0 8 * * *', time_zone: 'Asia/Shanghai' } }]) assert.ok(contract.input.parse({ ...base, spec: { ...base.spec, ...selector } }));
  assert.throws(() => contract.input.parse({ ...base, spec: { ...base.spec, at: 'x', every_seconds: 60 } }), { name: 'ZodError' });
  assert.throws(() => contract.input.parse({ action: 'catalog', body: true }), { name: 'ZodError', message: /body|unrecognized/i });
  assert.throws(() => contract.input.parse({ ...base, purpose: 'other', spec: { ...base.spec, after_seconds: 60 } }), { name: 'ZodError', message: /purpose|invalid_value|invalid_union/i });
  assert.ok(contract.input.parse({ action: 'create', sessionId: 'knowledge', purpose: 'knowledge', spec: { daily: { time: '00:15:00', time_zone: 'Asia/Shanghai' } } }));
  const thinking = { action: 'create', sessionId: 'thinking', purpose: 'thinking', spec: { weekly: { time: '07:00:00', time_zone: 'Asia/Shanghai', weekdays: [1] } } };
  assert.ok(contract.input.parse(thinking));
  assert.throws(() => contract.input.parse({ ...thinking, workspaceScope: { mode: 'all', excludedWorkspaceIds: [] } }), { name: 'ZodError', message: /workspaceScope|unrecognized/i }, '每周思考不收处理范围');
  assert.throws(() => contract.input.parse({ ...thinking, spec: { ...thinking.spec, title: '改名', prompt: '指令' } }), { name: 'ZodError', message: /title|prompt|unrecognized/i }, '每周思考不收名称和指令');
  assert.ok(newsContract(z).scheduleInput.parse({ action: 'create', sessionId: 'news', purpose: 'news' }));
  assert.throws(() => contract.input.parse({ action: 'create', sessionId: 'news', purpose: 'news' }), { name: 'ZodError', message: /purpose|spec/i });
  assert.throws(() => contract.input.parse({ ...base, purpose: 'news' }), { name: 'ZodError', message: /purpose/i });
  assert.throws(() => contract.input.parse({ ...base, purpose: 'knowledge', spec: { ...base.spec, after_seconds: 60 } }), { name: 'ZodError', message: /daily|title|after_seconds|unrecognized/i });
});

test('目标版原生Schedule真实持久化、CAS、自然到期回执、取消与历史删除', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-native-schedule-'));
  const ctx = new Context(), messages = [];
  t.after(async () => { await ctx.fiber.dispose(); await fs.rm(directory, { recursive: true, force: true }); });
  new TypertRegistry(ctx);
  await ctx.plugin(Storage); await ctx.plugin(StorageJson, { root: directory }); await ctx.plugin(StorageDomain, { backend: 'json' });
  // 夹具没有已挂载 Agent；新版 Schedule 会查询 get 来排除子代理。
  ctx.provide('agents', { roots: () => [], get: () => undefined, withoutInitiator: fn => fn() });
  ctx.provide('sessions', { flush: async () => true });
  // DSH 0.2.2 起建任务前用 stat 核对投递会话存在、不是子代理；这里的会话都当作已保存的普通会话。
  ctx.provide('tools', {}); ctx.provide('sessionPersistence', { async stat() { return { header: {} }; } });
  // DSH 0.2.2 起投递到已有会话后要等它空闲才放开执行槽，假会话也要能回答 whenIdle。
  ctx.provide('sessionController', { resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => messages.push(message), whenIdle: async () => {} } }) });
  const native = new Schedule(ctx, {});
  const owner = new Automation({ schedule: () => sessionSchedule(native), projections: async () => ({ asOfSeq: 0, values: { whalewingAutomation: 'custom' } }), confirmClaim: async () => {}, prepareModel: async () => {} });
  const contract = automationContract(z);
  const call = async input => contract.result.parse(await owner.manage(contract.input.parse(input), AbortSignal.timeout(10000)));
  const { task } = await call({ action: 'create', purpose: 'custom', sessionId: 'native-auto', spec: { title: '真实原生计划', prompt: '隔离测试指令', daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } } });
  const binding = { sessionId: 'native-auto', id: task.id };
  const read = await call({ action: 'read', ...binding });
  const changed = await call({ action: 'update', expectedStatus: 'active', ...binding, expected: read.task, title: '已修改' });
  assert.equal(changed.record.title, '已修改');
  assert.equal((await call({ action: 'update', expectedStatus: 'active', ...binding, expected: read.task, title: '旧覆盖' })).code, 'schedule_conflict');
  // 自然计时只用于此原生到期集成，状态事件而不是睡眠决定验收完成。
  const delivered = Promise.withResolvers();
  const stop = ctx.on('schedule/changed', () => { void native.catalog().then(tasks => { if (tasks.some(row => row.id === task.id && row.lastDelivery)) delivered.resolve(); }, delivered.reject); });
  t.after(stop);
  await call({ action: 'update', expectedStatus: 'active', ...binding, expected: changed.record, change: { kind: 'at', at: new Date(Date.now() + 1500).toISOString() } });
  await delivered.promise;
  assert.equal(messages.length, 1); assert.equal(messages[0].source.kind, 'schedule');
  const history = await call({ action: 'history', ...binding, limit: 10 });
  assert.equal(history.records.length, 1); assert.equal(history.records[0].messageId, messages[0].id);
  assert.equal((await call({ action: 'catalog' })).tasks[0].status, 'inactive');
  assert.equal((await call({ action: 'delete', ...binding })).deleted, true);
  assert.equal((await call({ action: 'catalog' })).tasks.length, 0);
  assert.equal((await native.history({ ...binding, limit: 10 })).code, 'schedule_not_found');
});


test('默认资讯初始化只用原session恢复未知接纳，成功后删除也不复活', async () => {
  const h = fixture(), values = new Map(), sessions = [];
  const state = { get: key => values.get(key), put: async (key, value) => values.set(key, value) };
  h.news.lifecycleTable = state;
  let unknown = true;
  h.cards.createNewsSession = async id => { sessions.push(id); h.purposes.set(id, 'news'); if (unknown) { unknown = false; throw new Error('会话接受未知'); } };
  h.news.withScheduleSpec = async (_, submit) => submit({ title: '每日资讯', prompt: '资讯指令', daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } });
  await assert.rejects(h.cards.initializeNews(), /会话接受未知/);
  const pending = state.get('default-news'); assert.ok(pending.sessionId); assert.deepEqual(Object.keys(pending), ['sessionId']);
  const catalog = await h.cards.initializeNews(); assert.equal(catalog.tasks.length, 1); assert.equal(catalog.tasks[0].sessionId, pending.sessionId);
  assert.equal(new Set(sessions).size, 1); assert.equal(h.calls.includes('model'), false);
  assert.deepEqual(state.get('default-news'), { accepted: true });
  h.records.length = 0;
  await h.cards.initializeNews(); assert.equal(h.records.length, 0); assert.equal(sessions.length, 2);
});

test('初始化复用已暂停或已结束资讯计划，服务缺失不分配身份', async () => {
  for (const status of ['paused', 'inactive']) {
    const h = fixture(), values = new Map();
    h.news.lifecycleTable = { get: key => values.get(key), put: async (key, value) => values.set(key, value) };
    h.cards.createNewsSession = async () => assert.fail('不新建会话');
    h.records.push({ id: 'original', sessionId: 'news', status, prompt: '已有' });
    await h.cards.initializeNews(); assert.deepEqual(values.get('default-news'), { accepted: true }); assert.equal(h.records[0].status, status);
  }
  const h = fixture(); h.dependencies.schedule = () => undefined;
  h.cards.newsOwner = async () => assert.fail('服务缺失不打开持久域');
  assert.equal((await h.cards.initializeNews()).available, false);
});

test('宿主默认资讯恢复在工作区关联后、写入认领前复核最新目录，关联期间出现冲突或服务不可用均零认领零提交', async () => {
  const cases = [
    { name: 'issues', code: 'AUTOMATION_IDENTITY', mutate: h => { h.records.push({ id: 'broken', sessionId: 'broken-s', status: 'active', prompt: 'x' }); h.dependencies.projections = async id => id === 'broken-s' ? (() => { throw new Error('日志未核实'); })() : { asOfSeq: 0, values: { whalewingAutomation: null, whalewingWorkbench: false } }; } },
    { name: 'inactive', code: 'SCHEDULE_EXISTS', mutate: h => { h.purposes.set('other-news', 'news'); h.records.push({ id: 'old-n', sessionId: 'other-news', status: 'inactive', prompt: '已有' }); } },
    { name: 'active', code: 'SCHEDULE_EXISTS', mutate: h => { h.purposes.set('other-news', 'news'); h.records.push({ id: 'act-n', sessionId: 'other-news', status: 'active', prompt: '已有' }); } },
    { name: 'paused', code: 'SCHEDULE_EXISTS', mutate: h => { h.purposes.set('other-news', 'news'); h.records.push({ id: 'pau-n', sessionId: 'other-news', status: 'paused', prompt: '已有' }); } },
    { name: 'unavailable', code: 'SCHEDULE_DISABLED', mutate: h => { h.dependencies.schedule = () => undefined; } },
  ];
  for (const item of cases) {
    const h = fixture();
    const pendingId = 'whalewing-news-recover-1';
    const values = new Map([['default-news', { sessionId: pendingId }]]);
    h.news.lifecycleTable = { get: k => values.get(k), put: async (k, v) => values.set(k, v) };
    let specSubmitCalls = 0, manageCreateCalls = 0;
    h.news.withScheduleSpec = async (_, submit) => {
      specSubmitCalls += 1;
      return submit({ title: '每日资讯', prompt: '资讯', daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } });
    };
    const origManageSchedules = h.cards.manageSchedules.bind(h.cards);
    h.cards.manageSchedules = async (raw, sig, opts) => {
      if (raw?.action === 'create') manageCreateCalls += 1;
      return origManageSchedules(raw, sig, opts);
    };
    const attached = [];
    let claimCalls = 0;
    const workspace = {
      id: 'ws-tasks', defaultEnvironmentId: 'env-tasks', sessionIds: attached,
      async attachSession(id) {
        attached.push(id);
        // 在工作区关联完成后立即注入最新目录冲突/不可用。
        item.mutate(h);
      },
    };
    const fakeAgent = { session: { id: pendingId, header: { cwd: '/tasks' } } };
    const automationHost = Object.assign(Object.create(AutomationHost.prototype), {
      automation: h.owner,
      host: { automationClaim: async () => ({ purpose: null, owner: null }) },
      taskWorkspace: async () => workspace,
      taskDirectory: async () => '/tasks',
      ctx: {
        get: name => {
          if (name === 'sessionController') return {
            projections: async () => ({ asOfSeq: 0, values: { whalewingAutomation: null } }),
            resolveAgent: async () => ({ agent: fakeAgent }),
          };
          if (name === 'workspaceRegistry') return { archivedSessionIds: [], environments: { mainDirectory: id => id === 'env-tasks' ? '/tasks' : undefined } };
          if (name === 'agents') return new Map([[pendingId, fakeAgent]]);
          if (name === 'commands') return {
            execute: async () => { claimCalls += 1; return { result: { kind: 'success', text: JSON.stringify({ action: 'automation_claim', purpose: 'news' }) } }; },
          };
          return undefined;
        },
      },
    });
    h.cards.ctx = { get: name => name === 'schedule' ? h.dependencies.schedule() : undefined, whalewingAutomation: automationHost };
    await assert.rejects(h.cards.initializeNews(), { code: item.code }, `${item.name} 应在认领前按 ${item.code} 拦截`);
    assert.equal(claimCalls, 0, `${item.name} 绝不得发起用途认领`);
    assert.equal(manageCreateCalls, 0, `${item.name} 绝不得调用 manageSchedules(create)`);
    assert.equal(specSubmitCalls, 0, `${item.name} 绝不得进入 withScheduleSpec 准备创建提交`);
    assert.equal(h.calls.filter(c => c === 'create').length, 0, `${item.name} 绝不得触达原生 schedule.create`);
    assert.deepEqual(values.get('default-news'), { sessionId: pendingId }, `${item.name} 原待恢复记录保留`);
  }
});

test('暂停恢复消费原生CAS并保留同ID与历史，暂停任务可读可编辑', async () => {
  const h = fixture(), { task } = await h.create();
  const binding = { sessionId: 'auto', id: task.id };
  // 原生 DSH 没有暂停接口：明确报错，不假装暂停成功。
  await assert.rejects(h.owner.manage({ action: 'pause', ...binding, expected: task, expectedStatus: 'active' }), { code: 'SCHEDULE_CONTROL_UNAVAILABLE' });
  for (const action of ['pause', 'resume']) h.schedule[action] = async input => {
    const row = h.records[0];
    if (input.expectedStatus !== row.status) return { id: row.id, updated: false, code: 'schedule_conflict' };
    row.status = action === 'pause' ? 'paused' : 'active';
    return { id: row.id, updated: true, record: input.expected };
  };
  assert.equal((await h.owner.manage({ action: 'catalog' })).controls, true);
  assert.equal((await h.owner.manage({ action: 'pause', ...binding, expected: task, expectedStatus: 'active' })).updated, true);
  assert.deepEqual((await h.owner.manage({ action: 'read', ...binding })).task, task);
  assert.equal((await h.owner.manage({ action: 'read', ...binding })).status, 'paused');
  assert.equal((await h.owner.manage({ action: 'history', ...binding, limit: 10 })).records[0].messageId, 'message-1');
  assert.equal((await h.owner.manage({ action: 'resume', ...binding, expected: task, expectedStatus: 'active' })).code, 'schedule_conflict');
  assert.equal((await h.owner.manage({ action: 'resume', ...binding, expected: task, expectedStatus: 'paused' })).updated, true);
  assert.equal(h.records.length, 1); assert.equal(h.records[0].id, task.id);
});


test('计划接受未知先查原身份，标记失败和并发恢复都不重复create', async () => {
  const h = fixture(), values = new Map(), originalCreate = h.schedule.create.bind(h.schedule);
  let markFails = true;
  h.news.lifecycleTable = ({ get: key => values.get(key), put: async (key, value) => { if (value.accepted && markFails) { markFails = false; throw new Error('接纳标记失败'); } values.set(key, value); } });
  h.cards.createNewsSession = async id => { h.purposes.set(id, 'news'); };
  h.news.withScheduleSpec = async (_, submit) => submit({ title: '资讯', prompt: '资讯', daily: { time: '08:00:00', time_zone: 'Asia/Shanghai' } });
  h.schedule.create = async (...args) => { await originalCreate(...args); throw new Error('计划接受未知'); };
  await assert.rejects(h.cards.initializeNews(), /计划接受未知/);
  const id = values.get('default-news').sessionId;
  await assert.rejects(h.cards.initializeNews(), /接纳标记失败/);
  const replies = await Promise.all([h.cards.initializeNews(), h.cards.initializeNews()]);
  assert.equal(h.calls.filter(c => c === 'create').length, 1); assert.equal(h.records[0].sessionId, id);
  assert.equal(replies[0].tasks.length, 1); assert.deepEqual(values.get('default-news'), { accepted: true });
});


test('多工作区范围原生持久化、读回、CAS编辑与自定义固定集合', async () => {
  const h = fixture(), contract = automationContract(z);
  h.dependencies.listWorkspaces = async () => [{ workspaceId: 'a', path: '/a', sessionIds: ['s-a'] }, { workspaceId: 'b', path: '/b', sessionIds: ['s-b'] }];
  const scope = { mode: 'all', excludedWorkspaceIds: ['b'] };
  const { task } = await h.owner.manage({ action: 'create', sessionId: 'knowledge', purpose: 'knowledge', workspaceScope: scope, spec: { daily: { time: '00:15', time_zone: 'UTC' } } });
  assert.equal(task.timeZone, 'Asia/Shanghai');
  assert.deepEqual(automationPresentation(task.prompt).workspaceScope, scope);
  const catalog = contract.result.parse(await h.owner.catalog());
  assert.deepEqual(catalog.tasks[0].workspaceScope, scope);
  const read = contract.result.parse(await h.owner.manage({ action: 'read', sessionId: 'knowledge', id: task.id }));
  assert.equal(read.task.prompt, task.prompt); assert.ok(!read.displayPrompt.includes('<whalewing-workspaces>'));
  const request = { action: 'update', sessionId: 'knowledge', id: task.id, expected: read.task, expectedStatus: 'active', workspaceScope: { mode: 'selected', workspaceIds: ['b'] } };
  assert.equal((await h.owner.manage(request)).updated, true);
  assert.deepEqual(automationPresentation(h.records[0].prompt).workspaceScope, request.workspaceScope);
  assert.equal((await h.owner.manage(request)).code, 'schedule_conflict');
  const custom = await h.owner.manage({ action: 'create', sessionId: 'auto', purpose: 'custom', workspaceScope: { mode: 'all', excludedWorkspaceIds: [] }, spec: { title: '跨工作区检查', prompt: '逐工作区检查构建', daily: { time: '08:00', time_zone: 'UTC' } } });
  assert.deepEqual(automationPresentation(custom.task.prompt).workspaceScope, { mode: 'selected', workspaceIds: ['a', 'b'] });
  assert.ok(custom.task.prompt.includes('"path":"/a"')); assert.ok(custom.task.prompt.includes('"path":"/b"'));
});

test('空选、已移除工作区、损坏范围和重复身份拒收，旧记录保持', async () => {
  const h = fixture(), contract = automationContract(z);
  h.dependencies.listWorkspaces = async () => [{ workspaceId: 'a', path: '/a', sessionIds: [] }];
  const input = { action: 'create', sessionId: 'auto', purpose: 'custom', spec: { title: '任务', prompt: '员工指令', after_seconds: 60 } };
  assert.throws(() => contract.input.parse({ ...input, workspaceScope: { mode: 'selected', workspaceIds: [] } }), { name: 'ZodError', message: /workspaceIds|too_small/i });
  assert.throws(() => contract.input.parse({ ...input, workspaceScope: { mode: 'selected', workspaceIds: ['a', 'a'] } }), { name: 'ZodError', message: /workspaceIds|重复|custom/i });
  await assert.rejects(h.owner.manage({ ...input, workspaceScope: { mode: 'selected', workspaceIds: ['missing'] } }), { code: 'WORKSPACE_MISSING' });
  await assert.rejects(h.owner.manage({ ...input, workspaceScope: { mode: 'all', excludedWorkspaceIds: ['a'] } }), { code: 'WORKSPACE_SCOPE' });
  assert.equal(h.records.length, 0);
  const { task } = await h.owner.manage({ ...input, workspaceScope: { mode: 'selected', workspaceIds: ['a'] } });
  assert.throws(() => automationPresentation(task.prompt.slice(0, -1)), { code: 'WORKSPACE_SCOPE' });
  h.dependencies.listWorkspaces = async () => [];
  await assert.rejects(h.owner.manage({ action: 'update', sessionId: 'auto', id: task.id, expected: task, expectedStatus: 'active', prompt: '修改指令', workspaceScope: { mode: 'selected', workspaceIds: ['a'] } }), { code: 'WORKSPACE_MISSING' });
  assert.equal(h.records[0].prompt, task.prompt);
});

test('自建任务默认不带工作区：创建原样保存，旧任务改写指令后去掉清单，保留标记仍拒收', async () => {
  const h = fixture();
  h.dependencies.listWorkspaces = async () => assert.fail('自建任务不读取工作区');
  const { task } = await h.create();
  assert.equal(task.prompt, '员工指令');
  assert.deepEqual(automationPresentation(task.prompt), { displayPrompt: '员工指令' });
  h.purposes.set('other', 'custom'); h.purposes.set('old', 'custom');
  for (const prompt of ['带 <whalewing-workspaces> 的指令', '带 </whalewing-workspaces> 的指令']) {
    await assert.rejects(h.owner.manage({ action: 'create', sessionId: 'other', purpose: 'custom', spec: { title: '任务', prompt, after_seconds: 60 } }), { code: 'AUTOMATION_PROMPT' });
    await assert.rejects(h.owner.manage({ action: 'update', sessionId: 'auto', id: task.id, expected: task, expectedStatus: 'active', prompt }), { code: 'AUTOMATION_PROMPT' });
  }
  assert.equal(h.records.length, 1);
  // 0.1.0 自建任务默认全选，指令后面带着工作区清单；改写指令保存后只留员工写的内容。
  h.dependencies.listWorkspaces = async () => [{ workspaceId: 'a', path: '/a', sessionIds: [] }];
  const old = await h.owner.manage({ action: 'create', sessionId: 'old', purpose: 'custom', workspaceScope: { mode: 'all', excludedWorkspaceIds: [] }, spec: { title: '旧任务', prompt: '旧指令', after_seconds: 60 } });
  assert.ok(automationPresentation(old.task.prompt).workspaceScope);
  h.dependencies.listWorkspaces = async () => [];
  const read = await h.owner.manage({ action: 'read', sessionId: 'old', id: old.task.id });
  assert.equal(read.displayPrompt, '旧指令');
  const titleOnly = await h.owner.manage({ action: 'update', sessionId: 'old', id: old.task.id, expected: read.task, expectedStatus: 'active', title: '只改名称' });
  assert.equal(titleOnly.updated, true); assert.equal(h.records[1].prompt, old.task.prompt, '只改名称时指令原样保留');
  const current = await h.owner.manage({ action: 'read', sessionId: 'old', id: old.task.id });
  assert.equal((await h.owner.manage({ action: 'update', sessionId: 'old', id: old.task.id, expected: current.task, expectedStatus: 'active', prompt: '新指令' })).updated, true);
  assert.equal(h.records[1].prompt, '新指令');
});

test('知识整理范围格式不变：编辑沿用已存范围，旧版解析仍得到原范围而不是全部会话', async () => {
  const h = fixture(), scope = { mode: 'all', excludedWorkspaceIds: ['b'] };
  h.dependencies.listWorkspaces = async () => [{ workspaceId: 'a', path: '/a', sessionIds: ['s-a'] }, { workspaceId: 'b', path: '/b', sessionIds: ['s-b'] }];
  const { task } = await h.owner.manage({ action: 'create', sessionId: 'knowledge', purpose: 'knowledge', workspaceScope: scope, spec: { daily: { time: '00:15:00', time_zone: 'Asia/Shanghai' } } });
  // 0.1.0 的解析器：固定标记 + 结尾标签，标记前是知识整理指令。
  const marker = '\n\n工作区处理范围：仅处理以下已选工作区，逐一核对其结果；会话工作目录仅为执行锚点，不表示只有该目录。知识来源以 sources 工具实际返回为准。\n<whalewing-workspaces>\n';
  const legacyParse = prompt => JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length, -'\n</whalewing-workspaces>'.length)).scope;
  assert.ok(task.prompt.startsWith(knowledgeTaskPrompt)); assert.deepEqual(legacyParse(task.prompt), scope);
  const read = await h.owner.manage({ action: 'read', sessionId: 'knowledge', id: task.id });
  await h.owner.manage({ action: 'update', sessionId: 'knowledge', id: task.id, expected: read.task, expectedStatus: 'active', change: { kind: 'daily', daily: { time: '01:00:00', time_zone: 'Asia/Shanghai' } } });
  assert.deepEqual(legacyParse(h.records[0].prompt), scope, '只改时间也保留原范围');
});


test('原生Schedule磁盘冷恢复保留范围与CAS原件，无插件任务镜像', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-scope-restart-'));
  const contexts = [];
  t.after(async () => { for (const ctx of contexts) await ctx.fiber.dispose(); await fs.rm(directory, { recursive: true, force: true }); });
  async function open() {
    const ctx = new Context(); contexts.push(ctx); new TypertRegistry(ctx);
    await ctx.plugin(Storage); await ctx.plugin(StorageJson, { root: directory }); await ctx.plugin(StorageDomain, { backend: 'json' });
    ctx.provide('agents', { roots: () => [], get: () => undefined, withoutInitiator: fn => fn() }); ctx.provide('sessions', { flush: async () => true });
    ctx.provide('tools', {}); ctx.provide('sessionPersistence', { async stat() { return { header: {} }; } });
    const native = new Schedule(ctx, {});
    const owner = new Automation({ schedule: () => sessionSchedule(native), projections: async () => ({ asOfSeq: 0, values: { whalewingAutomation: 'knowledge' } }), confirmClaim: async () => {}, prepareModel: async () => {}, listWorkspaces: async () => [{ workspaceId: 'a', path: '/a', sessionIds: ['source-a'] }] });
    return { ctx, owner, native };
  }
  const first = await open();
  const scope = { mode: 'all', excludedWorkspaceIds: ['excluded'] };
  const created = await first.owner.manage({ action: 'create', purpose: 'knowledge', sessionId: 'scope-cold', workspaceScope: scope, spec: { at: '2090-01-01T00:00:00Z' } });
  await first.ctx.fiber.dispose(); contexts.splice(contexts.indexOf(first.ctx), 1);
  const restored = await open();
  const read = await restored.owner.manage({ action: 'read', sessionId: 'scope-cold', id: created.task.id });
  assert.deepEqual(read.task, created.task); assert.deepEqual(read.workspaceScope, scope);
  assert.deepEqual((await restored.native.catalog())[0].prompt, created.task.prompt);
  const result = await restored.owner.manage({ action: 'update', sessionId: 'scope-cold', id: created.task.id, expected: read.task, expectedStatus: 'active', workspaceScope: { mode: 'selected', workspaceIds: ['a'] } });
  assert.equal(result.updated, true);
  assert.deepEqual(automationPresentation(result.record.prompt).workspaceScope, { mode: 'selected', workspaceIds: ['a'] });
});


test('目录混有迁移中的旧候选时保留逐项诊断与正常任务', async () => {
  const h = fixture();
  h.records.push({ id: 'valid', sessionId: 'auto', prompt: '正常任务', status: 'active' }, { id: 'old', sessionId: 'legacy', prompt: legacySchedulePrefix, status: 'active' });
  let legacyReads = 0;
  h.dependencies.projections = async id => id === 'legacy' && ++legacyReads > 1
    ? { kind: 'migration-required', asOfSeq: 0, values: { whalewingWorkbench: true } }
    : { asOfSeq: 0, values: { whalewingAutomation: id === 'auto' ? 'custom' : null, whalewingWorkbench: true } };
  const listing = await h.owner.catalog();
  assert.equal(listing.tasks.length, 1); assert.equal(listing.tasks[0].id, 'valid');
  assert.equal(listing.legacyTasks.length, 0); assert.equal(listing.issues.length, 1);
  assert.equal(listing.issues[0].sessionId, 'legacy'); assert.match(listing.issues[0].message, /升级/);
});

test('自建任务挂到专家名下：先给任务会话选好专家再准备模型和提交计划；只有自建任务能挂', async () => {
  const h = fixture();
  h.dependencies.bindExpert = async (sessionId, expertId, title) => h.calls.push(['bind', sessionId, expertId, title]);
  const contract = automationContract(z);
  const input = contract.input.parse({ action: 'create', sessionId: 'auto', purpose: 'custom', expertId: 'custom-1', spec: { title: '每天看 DSH 新版本', prompt: '看官方发布页', daily: { time: '09:00:00', time_zone: 'Asia/Shanghai' } } });
  const { task } = await h.owner.manage(input);
  assert.equal(task.title, '每天看 DSH 新版本');
  assert.equal(task.prompt, '看官方发布页', '员工写的指令原样保存');
  const bind = h.calls.findIndex(call => Array.isArray(call) && call[0] === 'bind');
  assert.deepEqual(h.calls[bind], ['bind', 'auto', 'custom-1', '每天看 DSH 新版本']);
  assert.ok(bind < h.calls.indexOf('model') && h.calls.indexOf('model') < h.calls.indexOf('create'), h.calls.join(','));
  assert.throws(() => contract.input.parse({ action: 'create', sessionId: 'thinking', purpose: 'thinking', expertId: 'custom-1', spec: { weekly: { time: '07:00:00', time_zone: 'Asia/Shanghai', weekdays: [1] } } }), { name: 'ZodError', message: /expertId|unrecognized/i });
  // 没挂专家的照旧，不调用挂接。
  const plain = fixture();
  plain.dependencies.bindExpert = async () => { throw new Error('不该挂专家'); };
  await plain.create();
});

test('每日记忆工作区切换主目录：目录标出 outdatedReason=workspaces，保存刷新后恢复，伪造路径仍被拒收，已结束任务不标过期', async () => {
  const h = fixture();
  let workspaces = [{ workspaceId: 'a', path: '/dir-a', sessionIds: ['s-a'] }];
  h.dependencies.listWorkspaces = async () => workspaces;
  const scope = { mode: 'all', excludedWorkspaceIds: [] };
  const { task } = await h.owner.manage({ action: 'create', sessionId: 'knowledge', purpose: 'knowledge', workspaceScope: scope, spec: { daily: { time: '01:00:00', time_zone: 'Asia/Shanghai' } } });
  assert.equal((await h.owner.catalog()).tasks[0].outdated, undefined);

  // 工作区切换主目录后，catalog 标出工作区目录漂移且不产生诊断错误；read 不带附加字段。
  workspaces = [{ workspaceId: 'a', path: '/dir-b', sessionIds: ['s-a'] }];
  const drifted = await h.owner.catalog();
  assert.equal(drifted.issues.length, 0);
  assert.equal(drifted.tasks[0].outdated, true);
  assert.equal(drifted.tasks[0].outdatedReason, 'workspaces');
  const read = await h.owner.manage({ action: 'read', sessionId: 'knowledge', id: task.id });
  assert.equal(read.outdated, undefined);
  assert.equal(read.outdatedReason, undefined);

  // 点“刷新处理范围”走标准无 prompt/workspaceScope 的 update：按当前真实主目录重写范围载荷，清除过期标记。
  const refreshed = await h.owner.manage({ action: 'update', sessionId: 'knowledge', id: task.id, expected: read.task, expectedStatus: 'active' });
  assert.equal(refreshed.updated, true);
  assert.ok(h.records[0].prompt.includes('/dir-b'));
  assert.equal(h.records[0].prompt.includes('/dir-a'), false);
  assert.deepEqual(automationPresentation(h.records[0].prompt).workspaceScope, scope);
  const after = await h.owner.catalog();
  assert.equal(after.tasks[0].outdated, undefined);
  assert.equal(after.tasks[0].outdatedReason, undefined);

  // 伪造路径同样标出工作区不一致，且启动早期工作区未加载时不误报或污染诊断。
  h.records[0].prompt = h.records[0].prompt.replace('/dir-b', '/forged');
  assert.equal((await h.owner.catalog()).tasks[0].outdatedReason, 'workspaces');
  h.dependencies.listWorkspaces = async () => { throw Object.assign(new Error('尚未加载'), { code: 'WORKSPACE_UNAVAILABLE' }); };
  const boot = await h.owner.catalog();
  assert.equal(boot.issues.length, 0);
  assert.equal(boot.tasks[0].outdated, undefined);

  // 已结束任务（inactive）不标工作区过期。
  h.dependencies.listWorkspaces = async () => workspaces;
  h.records[0].status = 'inactive';
  assert.equal((await h.owner.catalog()).tasks[0].outdated, undefined);
});

test('每日记忆指定工作区被移除：目录标出 outdatedReason=workspaces-missing 引导重新选择，不自动扩大范围', async () => {
  const h = fixture();
  let workspaces = [
    { workspaceId: 'a', path: '/dir-a', sessionIds: ['s-a'] },
    { workspaceId: 'b', path: '/dir-b', sessionIds: ['s-b'] },
  ];
  h.dependencies.listWorkspaces = async () => workspaces;
  const { task } = await h.owner.manage({
    action: 'create', sessionId: 'knowledge', purpose: 'knowledge',
    workspaceScope: { mode: 'selected', workspaceIds: ['a', 'b'] },
    spec: { daily: { time: '01:00:00', time_zone: 'Asia/Shanghai' } },
  });
  assert.equal((await h.owner.catalog()).tasks[0].outdated, undefined);

  // 移除指定工作区 b：catalog 标出 workspaces-missing（而非可直接刷新的 workspaces），read 带宿主确认的 missingWorkspaceIds，直接不带范围 update 仍拒收 WORKSPACE_MISSING。
  workspaces = [{ workspaceId: 'a', path: '/dir-a', sessionIds: ['s-a'] }];
  const missing = await h.owner.catalog();
  assert.equal(missing.tasks[0].outdated, true);
  assert.equal(missing.tasks[0].outdatedReason, 'workspaces-missing');
  const read = await h.owner.manage({ action: 'read', sessionId: 'knowledge', id: task.id });
  assert.deepEqual(read.missingWorkspaceIds, ['b']);
  assert.equal(read.task.missingWorkspaceIds, undefined, 'missingWorkspaceIds 不进入 expected');
  await assert.rejects(
    h.owner.manage({ action: 'update', sessionId: 'knowledge', id: task.id, expected: read.task, expectedStatus: 'active' }),
    { code: 'WORKSPACE_MISSING' },
  );

  // 员工显式重新选择剩余工作区保存后清除过期标记，read 不再带 missingWorkspaceIds，且保持 selected 模式不扩大为 all。
  const saved = await h.owner.manage({
    action: 'update', sessionId: 'knowledge', id: task.id, expected: read.task, expectedStatus: 'active',
    workspaceScope: { mode: 'selected', workspaceIds: ['a'] },
  });
  assert.equal(saved.updated, true);
  assert.deepEqual(automationPresentation(h.records[0].prompt).workspaceScope, { mode: 'selected', workspaceIds: ['a'] });
  assert.equal((await h.owner.catalog()).tasks[0].outdated, undefined);
  assert.equal((await h.owner.catalog()).tasks[0].outdatedReason, undefined);
  assert.equal((await h.owner.manage({ action: 'read', sessionId: 'knowledge', id: task.id })).missingWorkspaceIds, undefined);
});
