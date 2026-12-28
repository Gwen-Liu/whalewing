import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { mountFeatures } from './feature-fixture.mjs';
import { controllerFixture } from './session-controller-fixture.mjs';
import { sessionSchedule } from '../src/schedule-compat.js';
import { WhalewingCore } from '../src/service.js';
import { taskOwnerProjection } from '../src/identity.js';
import { beijingDate, dayStart, downgradeTaskRecord, legacyMaxExcludedEntries, legacyTaskRecord, matchNativeTask, mergeExcluded, pendingDays, readableWindows, recordKey, replyOf, sessionsNote, taskChanges, taskSpec } from '../features/automation/extension-tasks.js';
import { downgradeExtensionTasks, downgradeExtensionTasksFile, findExtensionTaskFiles, parseArgs } from '../features/automation/extension-tasks-downgrade.js';

const dayMs = 86_400_000, hour = 3_600_000;
const label = { zh: '团队', en: 'Team' };
const digest = { id: 'digest', title: '团队沉淀', daily: { time: '02:00' }, prompt: '把前一天和工作有关的内容整理好交给团队' };

/** 只装底座，宿主服务都是不落盘的替身；定时服务没有，扩展任务停在“等待”。 */
async function lightHarness(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-ext-tasks-'));
  const ctx = new Context();
  new TypertRegistry(ctx);
  ctx.provide('commands', { register() {} }); ctx.provide('sessionProjections', { register() {} });
  ctx.provide('sessions', { create() {}, flush() { return true; } });
  ctx.provide('sessionQuery', {});
  ctx.provide('skills', { async list() { return []; }, async get() {}, async snapshot() { return { skills: [] }; } });
  const mounted = await mountFeatures(ctx, directory, { vaultRoot: path.join(directory, 'vault') }, false);
  t.after(async () => {
    await ctx.fiber.dispose();
    assert.ok(path.basename(directory).startsWith('whalewing-ext-tasks-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { ctx, directory, ...mounted };
}

/** 测试扩展：登记功能后把作用域交出来，测试里直接用它调公开接口。 */
async function extension(ctx, { id = 'team', setup } = {}) {
  let scope;
  const fiber = await ctx.plugin({ inject: ['whalewing'], apply(current) {
    current.whalewing.features.register(current, { id, api: 1, package: `dsh-fixture-${id}` });
    scope = current;
    setup?.(current);
  } });
  return { scope, fiber };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function waitFor(predicate, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
// 模型只用内存替身，每次回一句固定的话；定时投递、任务会话和运行结果都用真实实现。
class Adapter extends LlmAdapter {
  requests = [];
  async resolveModel(provider, model) { return { provider, id: model, name: model }; }
  async *stream(options) {
    this.requests.push(options);
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: '昨天没有可沉淀的内容' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '昨天没有可沉淀的内容' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

test('时间和日子一律按北京时间：还没处理的日子到昨天为止，暂停过的时段不读，DSH 的时间写法对得上', () => {
  const now = Date.parse('2026-11-10T03:00:00Z'); // 北京时间 11-10 11:00
  assert.equal(beijingDate(now), '2026-11-10');
  assert.equal(beijingDate(Date.parse('2026-11-09T16:00:00Z')), '2026-11-10', 'UTC 16:00 已是北京第二天');
  assert.equal(dayStart('2026-11-10'), Date.parse('2026-11-09T16:00:00Z'));
  const since = Date.parse('2026-11-07T07:00:00Z'); // 北京时间 11-07 15:00 登记
  assert.deepEqual(pendingDays({ since }, now), ['2026-11-07', '2026-11-08', '2026-11-09']);
  assert.deepEqual(pendingDays({ since, doneThrough: '2026-11-08' }, now), ['2026-11-09']);
  assert.deepEqual(pendingDays({ since, doneThrough: '2026-11-09' }, now), [], '今天还没过完，不算');
  assert.deepEqual(readableWindows({ since }, '2026-11-07'), [[since, dayStart('2026-11-08')]], '登记那天从登记时刻起');
  const start = dayStart('2026-11-08');
  const record = { since, excluded: [{ from: start + 9 * hour, to: start + 10 * hour }], pausedAt: start + 20 * hour };
  assert.deepEqual(readableWindows(record, '2026-11-08'), [[start, start + 9 * hour], [start + 10 * hour, start + 20 * hour]]);
  assert.deepEqual(readableWindows(record, '2026-11-09'), [], '还在暂停：之后的都不读');
  // 交给 DSH 的规则带秒和北京时区；DSH 存下来是毫秒写法，比对时只看时分。
  const spec = taskSpec({ ...digest, readSessions: true });
  assert.deepEqual(spec, { title: '团队沉淀', prompt: digest.prompt + sessionsNote, daily: { time: '02:00:00', time_zone: 'Asia/Shanghai' } });
  const native = { kind: 'daily', title: '团队沉淀', prompt: spec.prompt, time: '02:00:00.000', timeZone: 'Asia/Shanghai' };
  assert.deepEqual(taskChanges(native, spec), {});
  assert.deepEqual(taskChanges(native, taskSpec({ ...digest, title: '团队每日沉淀', weekly: { time: '03:30', weekdays: [5, 1] }, daily: undefined })), {
    title: '团队每日沉淀', prompt: digest.prompt, change: { kind: 'weekly', weekly: { time: '03:30:00', time_zone: 'Asia/Shanghai', weekdays: [1, 5] } },
  });
  assert.equal(recordKey('team/digest'), 'team--digest');
  const events = [{ seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '第一次' }] } } }, { seq: 5, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '第二次最后一句' }] } } }];
  assert.equal(replyOf(events, 0, 3), '第一次'); assert.equal(replyOf(events, 3), '第二次最后一句');
});

test('任务归属只认第一次成功认领回执，其它用途没有归属', () => {
  const run = { seq: 0, type: 'command/run', data: { commandId: 'claim', name: 'whalewing' } };
  const done = owner => ({ seq: 1, type: 'command/done', data: { commandId: 'claim', kind: 'success', text: JSON.stringify({ action: 'automation_claim', purpose: owner ? 'extension' : 'custom', ...(owner ? { owner } : {}) }) } });
  const fold = (events, inherited = 0) => events.reduce(taskOwnerProjection.apply, taskOwnerProjection.init({}, inherited));
  assert.equal(fold([run, done('team/digest')]).owner, 'team/digest');
  assert.equal(fold([run, done()]).owner, null);
  assert.equal(fold([run, done('Team/Digest')]).owner, null, '归属格式不对不记');
  assert.equal(fold([run, done('team/digest')], 5).owner, null, 'fork 不继承父会话的归属');
  const second = { seq: 3, type: 'command/done', data: { commandId: 'again', kind: 'success', text: JSON.stringify({ action: 'automation_claim', purpose: 'extension', owner: 'other/task' }) } };
  assert.equal(fold([run, done('team/digest'), { ...run, seq: 2, data: { ...run.data, commandId: 'again' } }, second]).owner, 'team/digest');
});

test('扩展登记定时任务：先登记功能，字段严格校验，同一个任务只登记一次，撤销或关掉扩展后不再算数', async t => {
  const h = await lightHarness(t);
  let failure;
  await h.ctx.plugin({ inject: ['whalewing'], apply(scope) { try { scope.whalewing.schedule.registerTask(scope, digest); } catch (error) { failure = error; } } });
  assert.equal(failure?.code, 'FEATURE_CALLER');
  const { scope, fiber } = await extension(h.ctx);
  const register = value => scope.whalewing.schedule.registerTask(scope, value);
  for (const bad of [
    { ...digest, id: 'Digest' }, { ...digest, daily: { time: '2:00' } }, { ...digest, daily: { time: '24:00' } },
    { ...digest, weekly: { time: '02:00', weekdays: [1] } }, { id: 'digest', title: '团队沉淀', prompt: '说明' },
    { ...digest, daily: undefined, weekly: { time: '02:00', weekdays: [1, 1] } }, { ...digest, title: '一\n二' }, { ...digest, title: '长'.repeat(41) },
    { ...digest, prompt: ' ' }, { ...digest, extra: true }, { ...digest, onRun: 'later' }, { ...digest, readSessions: 'yes' },
  ]) assert.throws(() => register(bad), { code: 'EXTENSION_TASK_INPUT' }, JSON.stringify(bad));
  const statuses = [];
  const task = register({ ...digest, onStatus: status => statuses.push(status) });
  assert.deepEqual(task.status(), { state: 'waiting', reason: '鲸翼正在建这个任务' });
  assert.throws(() => register(digest), { code: 'EXTENSION_TASK_CONFLICT' });
  assert.throws(() => task.set(digest), { code: 'EXTENSION_TASK_INPUT' }, 'set 不改 id');
  task.set({ title: '团队沉淀', weekly: { time: '03:00', weekdays: [5, 1] }, prompt: '每周沉淀一次' });
  assert.deepEqual(h.service.tasks.live('team/digest').content.weekly, { time: '03:00', weekdays: [5, 1] });
  // 没有 DSH 定时服务：任务停在“等待”，原因告诉扩展。
  await h.automationHost.extensionTasks.sync();
  await tick();
  assert.equal(task.status().state, 'waiting');
  assert.match(task.status().reason, /定时服务/);
  assert.equal(statuses.at(-1).state, 'waiting');
  task.dispose();
  assert.equal(h.service.tasks.live('team/digest'), undefined);
  assert.throws(() => task.set(digest), { code: 'FEATURE_CLOSED' });
  // 到点时扩展还没登记：等它登记上；等不到就返回 false。
  const waiting = h.service.tasks.waitFor('team/digest', 5000);
  const again = register(digest);
  assert.equal(await waiting, true);
  assert.equal(await h.service.tasks.waitFor('team/none', 30), false);
  for (let i = 1; i < 10; i++) register({ ...digest, id: `task-${i}` });
  assert.throws(() => register({ ...digest, id: 'one-more' }), { code: 'EXTENSION_TASK_LIMIT' });
  await fiber.dispose();
  assert.equal(h.service.tasks.live('team/digest'), undefined, '扩展关掉后登记撤销');
  assert.throws(() => again.set(digest), { code: 'FEATURE_CLOSED' });
  await assert.rejects(again.remove(), { code: 'FEATURE_CLOSED' });
});

test('完整 DSH 里按扩展登记建任务：默认打开、标来源；员工只能暂停恢复；扩展改内容跟着改；关掉保留，重新打开不另建，remove 才删', async t => {
  const h = await controllerFixture(t);
  const profile = path.join(h.root, 'profile'); await fs.mkdir(profile, { recursive: true });
  h.ctx.provide('profileContext', { dir: profile });
  await h.automationHost.openBuiltIns(h.signal());
  const statuses = [], runs = [];
  const open = () => extension(h.ctx, { setup: current => {
    current.whalewing.experts.registerSource(current, { label }).set([]);
  } });
  let { scope, fiber } = await open();
  let task = scope.whalewing.schedule.registerTask(scope, { ...digest, description: '每天把前一天的工作沉淀进团队知识', readSessions: true, onStatus: status => statuses.push(status.state), onRun: run => runs.push(run) });
  await h.automationHost.extensionTasks.sync(h.signal());
  await tick();
  const schedule = sessionSchedule(h.ctx.schedule);
  const mine = async () => (await schedule.catalog()).filter(row => row.title.startsWith('团队'));
  let [native] = await mine();
  assert.equal((await mine()).length, 1);
  assert.deepEqual([native.kind, native.time, native.timeZone, native.status], ['daily', '02:00:00.000', 'Asia/Shanghai', 'active']);
  assert.equal(native.prompt, digest.prompt + sessionsNote, '读会话的任务接上鲸翼维护的读法说明');
  const projection = await h.projection(native.sessionId);
  assert.equal(projection.values.whalewingAutomation, 'extension');
  assert.equal(projection.values.whalewingTaskOwner, 'team/digest');
  assert.ok((await h.automationHost.taskWorkspace(h.signal())).sessionIds.includes(native.sessionId), '任务会话在“鲸翼定时任务”工作区');
  assert.deepEqual(task.status(), { state: 'active' }); assert.equal(statuses.at(-1), 'active');
  const catalog = async () => (await h.automationHost.manageAutomation({ action: 'catalog' })).tasks.find(row => row.purpose === 'extension');
  const listed = await catalog();
  assert.deepEqual({ ...listed.extension, since: typeof listed.extension.since }, { feature: 'team', task: 'digest', registered: true, package: 'dsh-fixture-team', readSessions: true, description: '每天把前一天的工作沉淀进团队知识', label, since: 'number' });

  // 员工不能改名字、时间和说明，扩展开着时不能取消；能暂停和恢复，扩展都知道。
  const read = async () => h.automationHost.manageAutomation({ action: 'read', sessionId: native.sessionId, id: native.id });
  let current = await read();
  await assert.rejects(h.automationHost.manageAutomation({ action: 'update', sessionId: native.sessionId, id: native.id, expected: current.task, expectedStatus: 'active', title: '我改的名字' }), { code: 'EXTENSION_TASK_OWNED' });
  await assert.rejects(h.automationHost.manageAutomation({ action: 'delete', sessionId: native.sessionId, id: native.id }), { code: 'EXTENSION_TASK_OWNED' });
  await h.automationHost.manageAutomation({ action: 'pause', sessionId: native.sessionId, id: native.id, expected: current.task, expectedStatus: 'active' });
  await tick();
  assert.deepEqual(task.status(), { state: 'paused' }); assert.equal(statuses.at(-1), 'paused');
  const { tasks } = await h.automationHost.extensionTasks.domain.get(h.signal());
  assert.equal(typeof tasks.get('team--digest').pausedAt, 'number');
  current = await read();
  await h.automationHost.manageAutomation({ action: 'resume', sessionId: native.sessionId, id: native.id, expected: current.task, expectedStatus: 'paused' });
  await tick();
  assert.equal(statuses.at(-1), 'active');
  assert.equal(tasks.get('team--digest').pausedAt, undefined);
  assert.equal(tasks.get('team--digest').excluded.length, 1, '暂停的时段记下来，读会话时扣掉');

  // 跑一轮（DSH 的“立即执行”）：一轮结束后把结果和模型最后说的话告诉扩展，只报一次。
  const adapter = new Adapter();
  h.ctx.llm.registerAdapter(['fixture'], adapter);
  const started = await h.ctx.schedule.run({ id: native.id });
  assert.equal(started.code, undefined);
  await waitFor(() => runs.length === 1, '扩展收到运行结果');
  assert.equal(adapter.requests.length, 1);
  assert.equal(runs[0].status, 'completed');
  assert.equal(runs[0].reply, '昨天没有可沉淀的内容');
  assert.ok(Date.parse(runs[0].deliveredAt) > 0);
  await h.automationHost.extensionTasks.reportRuns('team/digest');
  assert.equal(runs.length, 1, '报过的不再报');
  assert.ok(tasks.get('team--digest').reportedSeq >= 0);

  // 扩展改了时间和名字：照着改，还是同一个会话、同一个任务。
  task.set({ title: '团队每日沉淀', daily: { time: '03:30' }, prompt: digest.prompt, readSessions: true });
  await h.automationHost.extensionTasks.sync(h.signal());
  [native] = await mine();
  assert.equal((await mine()).length, 1);
  assert.deepEqual([native.title, native.time, native.status], ['团队每日沉淀', '03:30:00.000', 'active']);
  const sessionId = native.sessionId;

  // 按天标记：登记当天还没过完，没有能标的；把登记时间往前挪两天再试，只能按顺序标。
  await assert.rejects(h.automationHost.markTaskDay('team/digest', beijingDate(Date.now()), h.signal()), { code: 'TASK_DAY_ORDER' });
  await tasks.update('team--digest', record => ({ ...record, since: Date.now() - 2 * dayMs }));
  const [first, second] = pendingDays(tasks.get('team--digest'));
  await assert.rejects(h.automationHost.markTaskDay('team/digest', second, h.signal()), { code: 'TASK_DAY_ORDER' });
  assert.deepEqual(await h.automationHost.markTaskDay('team/digest', first, h.signal()), { done: first, pending: [second] });

  // 扩展关掉：任务保留，页面上写着没开；这时员工可以取消，但先不取消，重新打开后不另建。
  await fiber.dispose();
  assert.equal((await catalog()).extension.registered, false);
  assert.equal((await mine()).length, 1);
  ({ scope, fiber } = await open());
  task = scope.whalewing.schedule.registerTask(scope, { ...digest, title: '团队每日沉淀', daily: { time: '03:30' }, readSessions: true });
  await h.automationHost.extensionTasks.sync(h.signal());
  assert.deepEqual((await mine()).map(row => row.sessionId), [sessionId], '重新打开用原来的会话和任务');
  assert.equal((await catalog()).extension.registered, true);

  // 退出团队之类：扩展调 remove，DSH 里的任务和记录删掉，会话保留。
  await task.remove();
  assert.deepEqual(await mine(), []);
  assert.equal(tasks.get('team--digest'), undefined);
  assert.equal(h.service.tasks.live('team/digest'), undefined);
  assert.equal((await h.projection(sessionId)).values.whalewingTaskOwner, 'team/digest', '会话和里面的记录保留');
  assert.equal(runs.length, 1);
});

test('扩展任务按天读会话：只读登记以后、没暂停时的普通会话对话；只能按顺序标完一天；不碰每日记忆的进度', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-ext-days-'));
  const now = Date.now(), d1 = beijingDate(now - 2 * dayMs), d2 = beijingDate(now - dayMs), today = beijingDate(now);
  const record = { sessionId: 'task', package: 'dsh-fixture-team', since: dayStart(d1) + 10 * hour, accepted: true, excluded: [{ from: dayStart(d2) + 9 * hour, to: dayStart(d2) + 10 * hour }] };
  const purposes = new Map([['task', 'extension'], ['auto', 'custom']]);
  const headers = [
    { id: 'work', cwd: root, createdAt: dayStart(d1) - dayMs },
    { id: 'auto', cwd: root, createdAt: dayStart(d1) },
    { id: 'sub', cwd: root, createdAt: dayStart(d1), origin: 'subagent' },
    { id: 'task', cwd: root, createdAt: dayStart(d1) },
    { id: 'old', cwd: root, createdAt: dayStart(d1) - 30 * dayMs },
    { id: 'later', cwd: root, createdAt: now },
  ];
  const text = (seq, time, type, value) => ({ seq, time, type, data: type === 'user/message' ? { source: { kind: 'user' }, content: [{ type: 'text', text: value }] } : { message: { content: [{ type: 'text', text: value }] } } });
  const events = [
    text(0, dayStart(d1) + 8 * hour, 'user/message', '登记之前说的'),
    text(1, dayStart(d1) + 11 * hour, 'assistant/message', '登记以后那天的回复'),
    text(2, dayStart(d2) + 9.5 * hour, 'user/message', '暂停时说的'),
    text(3, dayStart(d2) + 12 * hour, 'user/message', '昨天的问题'),
    { seq: 4, time: dayStart(d2) + 12 * hour + 1, type: 'tool/result', data: {} },
    text(5, dayStart(d2) + 12 * hour + 2, 'assistant/message', '昨天的回复'),
    text(6, now, 'user/message', '今天说的'),
  ];
  let progress = { registered: true, readSessions: true, record };
  const dependencies = {
    skillsRoot: path.join(root, 'skills'),
    listSessions: async () => headers.map(header => ({ header })),
    readSession: async id => ({ session: headers.find(header => header.id === id), inheritedEventCount: 0, events: id === 'work' ? structuredClone(events) : [] }),
    automationIdentity: async id => purposes.get(id) ?? null,
    automationClaim: async id => ({ purpose: purposes.get(id) ?? null, owner: id === 'task' ? 'team/digest' : null }),
    readProjection: async id => ({ asOfSeq: 0, values: { whalewingAutomation: purposes.get(id) ?? null, sessionListMetadata: { blank: false, lastPromptAt: id === 'old' ? dayStart(d1) - 30 * dayMs : now } } }),
    extensionTask: async () => structuredClone(progress),
    extensionTaskDone: async (owner, date) => {
      assert.equal(owner, 'team/digest');
      const pending = pendingDays(progress.record);
      if (pending[0] !== date) throw Object.assign(new Error(`要按顺序标：${pending[0]}`), { code: 'TASK_DAY_ORDER' });
      progress = { ...progress, record: { ...progress.record, doneThrough: date } };
      return { done: date, pending: pendingDays(progress.record) };
    },
  };
  const core = new WhalewingCore(path.join(root, 'vault'), dependencies, { maxEvents: 1 });
  t.after(async () => { await core.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  const actor = { kind: 'model', agent: { session: { id: 'task' } } };
  const run = input => core.execute(input, actor);

  await assert.rejects(core.execute({ action: 'day_sources' }, { kind: 'model', agent: { session: { id: 'auto' } } }), { code: 'TASK_SESSIONS' }, '别的定时任务不能用');
  const listing = await run({ action: 'day_sources' });
  assert.deepEqual(listing.pending, [d1, d2]); assert.equal(listing.date, d1);
  assert.deepEqual(listing.sessions.map(row => row.sessionId), ['work'], '子代理、定时任务自己的、那天以后才建的、很久没提问的都不列');
  assert.equal(listing.excluded, 1);
  assert.deepEqual(listing.readable, [{ from: new Date(record.since).toISOString(), to: new Date(dayStart(d2)).toISOString() }]);

  const first = await run({ action: 'day_read', sessionId: 'work', date: d1 });
  assert.deepEqual(first.events.map(event => event.text), ['登记以后那天的回复']); assert.equal(first.hasMore, false);
  const page = await run({ action: 'day_read', sessionId: 'work', date: d2 });
  assert.deepEqual(page.events.map(event => event.text), ['昨天的问题'], '暂停时说的不读；一页一条');
  assert.equal(page.hasMore, true);
  const next = await run({ action: 'day_read', sessionId: 'work', date: d2, afterSeq: page.throughSeq });
  assert.deepEqual(next.events.map(event => event.text), ['昨天的回复']); assert.equal(next.hasMore, false);
  await assert.rejects(run({ action: 'day_read', sessionId: 'work', date: today }), { code: 'TASK_DAY' }, '今天还没过完');
  await assert.rejects(run({ action: 'day_read', sessionId: 'work', date: beijingDate(now - 3 * dayMs) }), { code: 'TASK_DAY' }, '登记以前的不读');
  await assert.rejects(run({ action: 'day_read', sessionId: 'work', date: '2026-02-30' }), { code: 'TASK_DAY' });
  for (const id of ['auto', 'task', 'sub']) await assert.rejects(run({ action: 'day_read', sessionId: id, date: d1 }), { code: 'SOURCE_SCOPE' }, id);

  await assert.rejects(run({ action: 'day_done', date: d2 }), { code: 'TASK_DAY_ORDER' });
  assert.deepEqual(await run({ action: 'day_done', date: d1 }), { done: d1, pending: [d2] });
  assert.equal((await run({ action: 'day_sources' })).date, d2);
  assert.equal((await core.vault.settings()).profileCoverage, undefined, '每日记忆的整理进度没动');

  progress = { ...progress, readSessions: false };
  await assert.rejects(run({ action: 'day_sources' }), { code: 'TASK_SESSIONS' });
  progress = { ...progress, readSessions: true, registered: false };
  await assert.rejects(run({ action: 'day_read', sessionId: 'work', date: d2 }), { code: 'EXTENSION_TASK_CLOSED' });
  // 会话身份绑定与定时指令核验：记录里的 sessionId 与调用会话不符、或最近定时送达指令与扩展登记不符均拒收。
  progress = { registered: true, readSessions: true, record: { ...record, sessionId: 'other-task' }, expectedPrompt: '原始指令' };
  await assert.rejects(run({ action: 'day_sources' }), { code: 'TASK_SESSIONS' });
  progress = { registered: true, readSessions: true, record, expectedPrompt: '原始指令' };
  const tamperedSession = { id: 'task', snapshotEvents: () => [{ seq: 0, type: 'user/message', data: { id: 'm1', role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE REMINDER]\nreminder_id: t1\nscheduled_at: 2026-12-24T00:00:00Z\nreminder_prompt_json: "篡改后的指令"' }] } }] };
  await assert.rejects(core.execute({ action: 'day_sources' }, { kind: 'model', agent: { session: tamperedSession } }), { code: 'ROUTINE_PROMPT' });
});

test('DSH 原生暂停与恢复扩展任务：自动记录暂停区间并通知扩展，支持快速连点、重启保留、原生改删不触发 syncAll、状态不明拒收读取', async t => {
  const h = await controllerFixture(t);
  const profile = path.join(h.root, 'profile'); await fs.mkdir(profile, { recursive: true });
  h.ctx.provide('profileContext', { dir: profile });
  await h.automationHost.openBuiltIns(h.signal());
  const statuses = [];
  const { scope } = await extension(h.ctx);
  const task = scope.whalewing.schedule.registerTask(scope, { ...digest, readSessions: true, onStatus: status => statuses.push(status) });
  await h.automationHost.extensionTasks.sync(h.signal());
  await tick();
  const findNative = async ctx => (await ctx.schedule.catalog()).find(row => row.title === '团队沉淀');
  let native = await findNative(h.ctx);
  assert.equal(native?.status, 'active');
  assert.equal(task.status().state, 'active');

  // 1. 直接走 DSH 原生 edit 暂停和恢复（模拟 DSH「自动化任务」页面点击，不经鲸翼管理入口）。
  let syncCalls = 0;
  const origSyncAll = h.automationHost.extensionTasks.syncAll.bind(h.automationHost.extensionTasks);
  h.automationHost.extensionTasks.syncAll = (...args) => { syncCalls++; return origSyncAll(...args); };

  await h.ctx.schedule.edit({ id: native.id, action: 'update', patch: { active: false } });
  const { tasks } = await h.automationHost.extensionTasks.domain.get(h.signal());
  await waitFor(() => tasks.get('team--digest')?.pausedAt !== undefined, '原生暂停写下 pausedAt');
  await waitFor(() => statuses.at(-1)?.state === 'paused', '原生暂停通知扩展');
  assert.equal(syncCalls, 0, 'schedule/changed 不得触发 syncAll');
  const pauseMid = Date.now();
  await new Promise(resolve => setTimeout(resolve, 25));
  await h.ctx.schedule.edit({ id: native.id, action: 'update', patch: { active: true } });
  await waitFor(() => tasks.get('team--digest')?.pausedAt === undefined && tasks.get('team--digest')?.excluded?.length === 1, '原生恢复记录 excluded');
  await waitFor(() => statuses.at(-1)?.state === 'active', '原生恢复通知扩展');
  assert.equal(syncCalls, 0, '原生恢复不得触发 syncAll');
  const afterResume = tasks.get('team--digest');
  assert.equal(readableWindows(afterResume, beijingDate(pauseMid)).some(([a, b]) => a <= pauseMid && pauseMid < b), false, '暂停期间时间点排除在可读范围之外');

  // 2. 快速连续切换（立即连发 pause → resume）：状态队列按捕获快照顺序消费，追加第二段 excluded。
  await Promise.all([
    h.ctx.schedule.edit({ id: native.id, action: 'update', patch: { active: false } }),
    h.ctx.schedule.edit({ id: native.id, action: 'update', patch: { active: true } }),
  ]);
  await waitFor(() => tasks.get('team--digest')?.pausedAt === undefined && tasks.get('team--digest')?.excluded?.length === 2, '快速连点仍记下第二段暂停区间');
  assert.equal(syncCalls, 0);

  // 3. 在原生页修改任务名称：schedule/changed 不得自动改回或重写任务。
  await h.ctx.schedule.edit({ id: native.id, action: 'update', patch: { title: '员工临时改名' } });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(syncCalls, 0);
  assert.equal((await h.ctx.schedule.view({ id: native.id })).title, '员工临时改名', '原生改名后不会立刻被 syncAll 覆盖');

  // 4. 状态不明时 progress() 拒绝读会话（绝不扩大可读范围）。
  const origSchedule = h.automationHost.automation.dependencies.schedule;
  h.automationHost.automation.dependencies.schedule = () => ({ catalog: async () => { throw new Error('存储损坏'); } });
  await assert.rejects(h.automationHost.taskProgress('team/digest', h.signal()), { code: 'TASK_STATUS_UNKNOWN' });
  h.automationHost.automation.dependencies.schedule = origSchedule;

  // 5. 暂停后重启：原 pausedAt 保留且重启后恢复会覆盖跨重启的整个暂停时段。
  await h.ctx.schedule.edit({ id: native.id, action: 'update', patch: { active: false } });
  await waitFor(() => tasks.get('team--digest')?.pausedAt !== undefined && statuses.at(-1)?.state === 'paused', '重启前暂停已落盘并同步状态');
  const savedPausedAt = tasks.get('team--digest').pausedAt;
  const sessionId = native.target.sessionId;
  const taskId = native.id;
  await h.dispose();

  const h2 = await controllerFixture(t, { root: h.root });
  h2.ctx.provide('profileContext', { dir: profile });
  await h2.automationHost.openBuiltIns(h2.signal());
  const statuses2 = [];
  const ext2 = await extension(h2.ctx);
  ext2.scope.whalewing.schedule.registerTask(ext2.scope, { ...digest, readSessions: true, onStatus: status => statuses2.push(status) });
  await h2.automationHost.extensionTasks.sync(h2.signal());
  await tick();
  const { tasks: tasks2 } = await h2.automationHost.extensionTasks.domain.get(h2.signal());
  assert.equal(tasks2.get('team--digest').pausedAt, savedPausedAt, '重启后原 pausedAt 保持不变');
  assert.equal(statuses2.at(-1)?.state, 'paused', '重启后仍通知扩展处于 paused');
  const duringRestart = Date.now();
  await new Promise(resolve => setTimeout(resolve, 20));
  await h2.ctx.schedule.edit({ id: taskId, action: 'update', patch: { active: true } });
  await waitFor(() => tasks2.get('team--digest')?.pausedAt === undefined && tasks2.get('team--digest')?.excluded?.length === 3, '重启后原生恢复闭合跨重启暂停区间');
  assert.equal(readableWindows(tasks2.get('team--digest'), beijingDate(duringRestart)).some(([a, b]) => a <= duringRestart && duringRestart < b), false, '跨重启暂停期间不可读');

  // 6. 原生删除扩展任务：schedule/changed 不立刻重建，记下 pausedAt 并告知 waiting；扩展重新登记触发 sync 时按原 sessionId 重建并排除缺失期间。
  let syncCalls2 = 0;
  const origSyncAll2 = h2.automationHost.extensionTasks.syncAll.bind(h2.automationHost.extensionTasks);
  h2.automationHost.extensionTasks.syncAll = (...args) => { syncCalls2++; return origSyncAll2(...args); };
  await h2.ctx.schedule.edit({ id: taskId, action: 'delete' });
  await waitFor(() => tasks2.get('team--digest')?.pausedAt !== undefined, '原生删除后立即立起 pausedAt 保护读取范围');
  await waitFor(() => statuses2.at(-1)?.state === 'waiting', '原生删除后通知扩展 waiting');
  assert.equal(syncCalls2, 0, '原生删除不得因 schedule/changed 自动重建');
  assert.equal((await h2.ctx.schedule.catalog()).some(row => row.target?.sessionId === sessionId), false);
  const deletedPoint = Date.now();
  await new Promise(resolve => setTimeout(resolve, 20));
  // 扩展重新登记（sync）按原会话重建，并闭合被删期间为 excluded。
  h2.automationHost.extensionTasks.syncAll = origSyncAll2;
  await h2.automationHost.extensionTasks.sync(h2.signal());
  const rebuilt = (await h2.ctx.schedule.catalog()).find(row => row.target?.sessionId === sessionId);
  assert.ok(rebuilt, '重新同步按原会话重建');
  assert.equal(tasks2.get('team--digest').pausedAt, undefined);
  assert.equal(readableWindows(tasks2.get('team--digest'), beijingDate(deletedPoint)).some(([a, b]) => a <= deletedPoint && deletedPoint < b), false, '被删期间不扩大读取范围');
});

test('回归 B1/B2/B3/B4：真实 ExtensionTaskOwner + WhalewingCore.dayRead 在目录失败、写盘失败、并发、多任务、超200段与标记完成后均绝不放行暂停期对话', async t => {
  const { ExtensionTaskOwner } = await import('../features/automation/extension-tasks.js');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-b1-b4-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  t.after(() => { Date.now = realNow; });

  const todayMs = realNow();
  const d1 = beijingDate(todayMs - 2 * dayMs);
  const d2 = beijingDate(todayMs - dayMs);
  const base = dayStart(d1) + 10_000;
  const msg = (seq, time, text) => ({ seq, time, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } });
  const workEvents = [
    msg(0, base + 50, 'm50'),
    msg(1, base + 150, 'm150'),
    msg(2, base + 350, 'm350'),
  ];
  const createStore = initial => {
    const map = new Map(Object.entries(initial));
    let failWrite = false;
    return {
      map,
      setFailWrite(v) { failWrite = v; },
      table: {
        get: k => map.get(k),
        entries: () => map.entries(),
        keys: () => map.keys(),
        async put(k, v) { if (failWrite) throw new Error('磁盘只读'); map.set(k, structuredClone(v)); },
        async update(k, fn) { if (failWrite) throw new Error('磁盘只读'); const next = fn(structuredClone(map.get(k))); map.set(k, structuredClone(next)); return next; },
        async delete(k) { if (failWrite) throw new Error('磁盘只读'); map.delete(k); },
      },
    };
  };
  const makeEnv = ({ record, catalogFn, storeOverride }) => {
    const store = storeOverride ?? createStore({ 'team--digest': record });
    const entry = { owner: 'team/digest', id: 'digest', feature: { id: 'team', package: 'dsh-fixture-team' }, content: { ...digest, readSessions: true } };
    const closing = new AbortController();
    const ctx = { get: name => name === 'storageDomain' || name === 'profileContext' ? {} : undefined };
    const host = {
      ctx, closing,
      host: { tasks: { list: () => [entry], live: o => o === 'team/digest' ? entry : undefined, report() {}, reportRun: () => true }, profileDirectory: async () => root },
      automation: { dependencies: { schedule: () => ({ catalog: catalogFn }) } },
      modelReady: () => true,
    };
    const owner = new ExtensionTaskOwner(host);
    owner.domain = { signal: closing.signal, get: async () => ({ tasks: store.table }), close: async () => {} };
    const taskSessionId = () => store.map.get('team--digest')?.sessionId ?? 'task-sess';
    const core = new WhalewingCore(path.join(root, `vault-${Math.random().toString(36).slice(2)}`), {
      skillsRoot: path.join(root, 'skills'),
      listSessions: async () => [{ header: { id: 'work', cwd: root, createdAt: base - 1000 } }],
      readSession: async () => ({ session: { id: 'work', cwd: root, createdAt: base - 1000 }, inheritedEventCount: 0, events: structuredClone(workEvents) }),
      automationIdentity: async id => id === taskSessionId() ? 'extension' : null,
      automationClaim: async id => ({ purpose: id === taskSessionId() ? 'extension' : null, owner: id === taskSessionId() ? 'team/digest' : null }),
      readProjection: async id => ({ asOfSeq: 0, values: { whalewingAutomation: id === taskSessionId() ? 'extension' : null, sessionListMetadata: { blank: false, lastPromptAt: base + 400 } } }),
      extensionTask: (o, sig) => owner.progress(o, sig),
      extensionTaskDone: (o, date, sig) => owner.markDay(o, date, sig),
    });
    const actor = { kind: 'model', agent: { session: { id: 'task-sess' } } };
    const readTexts = async (date = d1) => (await core.execute({ action: 'day_read', sessionId: 'work', date }, { kind: 'model', agent: { session: { id: taskSessionId() } } })).events.map(e => e.text);
    return { owner, core, store, actor, readTexts };
  };
  const baseRec = (extra = {}) => ({ sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team', since: base, accepted: true, ...extra });

  // 1) B1-a：暂停事件查询目录失败 → 落盘保守 pausedAt → 重启后恢复为 active → dayRead 绝不返回 m150
  {
    let mode = 'fail';
    const store = createStore({ 'team--digest': baseRec() });
    const env1 = makeEnv({ storeOverride: store, catalogFn: async () => { if (mode === 'fail') throw new Error('目录暂不可读'); return [{ id: 'tid-1', sessionId: 'task-sess', status: 'active' }]; } });
    fakeNow = base + 100;
    await env1.owner.observeNative();
    assert.equal(store.map.get('team--digest').pausedAt, base + 100, '目录查询失败必须立刻落盘保守暂停起点');
    // 模拟重启：全新 ExtensionTaskOwner 读取同一持久化存储，收到恢复 active 事件。
    mode = 'active';
    const env2 = makeEnv({ storeOverride: store, catalogFn: async () => [{ id: 'tid-1', sessionId: 'task-sess', status: 'active' }] });
    fakeNow = base + 300;
    await env2.owner.observeNative();
    fakeNow = todayMs;
    assert.deepEqual(await env2.readTexts(), ['m50', 'm350'], '目录失败后重启再恢复绝不得放出暂停期 m150');
    await env1.core.dispose(); await env2.core.dispose();
  }

  // 2) B1-b：暂停事件写盘失败 → 故障期 progress 拒读 TASK_STATUS_UNKNOWN → 磁盘恢复后先补写再闭合，m150 不可读
  {
    let status = 'paused';
    const store = createStore({ 'team--digest': baseRec() });
    const env = makeEnv({ storeOverride: store, catalogFn: async () => [{ id: 'tid-1', sessionId: 'task-sess', status }] });
    store.setFailWrite(true);
    fakeNow = base + 100;
    await env.owner.observeNative();
    fakeNow = todayMs;
    await assert.rejects(env.readTexts(), { code: 'TASK_STATUS_UNKNOWN' }, '写盘未恢复时必须拒读');
    store.setFailWrite(false);
    status = 'active';
    fakeNow = base + 300;
    await env.owner.observeNative();
    fakeNow = todayMs;
    assert.deepEqual(await env.readTexts(), ['m50', 'm350'], '磁盘恢复后补写并闭合区间，m150 仍不可读');
    await env.core.dispose();
  }

  // 3) B1-c：目录正常返回但找不到目标任务或状态为 inactive/异常 → progress 明确以 TASK_STATUS_UNKNOWN 拒读
  for (const catalog of [[], [{ id: 'tid-1', sessionId: 'task-sess', status: 'inactive' }], [{ id: 'tid-1', sessionId: 'task-sess', status: 'corrupted' }]]) {
    const env = makeEnv({ record: baseRec(), catalogFn: async () => catalog });
    fakeNow = todayMs;
    await assert.rejects(env.readTexts(), { code: 'TASK_STATUS_UNKNOWN' }, `异常目录 ${JSON.stringify(catalog)} 必须拒读`);
    await env.core.dispose();
  }

  // 4) B2：progress() 先入队与原生暂停并发，暂停起点不得被推迟；且早于 pausedAt 的旧 active 快照不得闭合暂停
  {
    const gate = Promise.withResolvers();
    let catalogCalls = 0, status = 'paused';
    const env = makeEnv({
      record: baseRec(),
      catalogFn: async () => {
        catalogCalls += 1;
        if (catalogCalls === 1) await gate.promise;
        return [{ id: 'tid-1', sessionId: 'task-sess', status }];
      },
    });
    // 模拟 progress 在 base+180 先入队且拿到较晚时间，但原生暂停事件在 base+100 已发生。
    fakeNow = base + 180;
    const prog = env.owner.progress('team/digest');
    fakeNow = base + 100;
    const obs = env.owner.observeNative();
    fakeNow = base + 200;
    gate.resolve();
    await Promise.all([prog, obs]);
    assert.equal(env.store.map.get('team--digest').pausedAt, base + 100, '更早暂停事件必须把较晚写入的 pausedAt 往前拉回 100');
    // 旧时间戳的 active 快照不得闭合较新的 pausedAt。
    await env.owner.applyNativeState(env.store.table, 'team--digest', 'team/digest', { status: 'active' }, base + 90);
    assert.equal(env.store.map.get('team--digest').pausedAt, base + 100, '早于 pausedAt 的旧 active 快照不得闭合暂停');
    status = 'active';
    fakeNow = base + 300;
    await env.owner.observeNative();
    fakeNow = todayMs;
    assert.deepEqual(await env.readTexts(), ['m50', 'm350'], '并发暂停后恢复绝不得放出 m150');
    await env.core.dispose();
  }

  // 5) B3：累计 201 段暂停、上限溢出推进 excludedFloor、以及 day_done 标完后再暂停恢复显式读旧日期均绝不暴露 m150
  {
    const env = makeEnv({ record: baseRec(), catalogFn: async () => [{ id: 'tid-1', sessionId: 'task-sess', status: 'active' }] });
    // 第 1 段 [base+100, base+300)，再追加 200 段（共 201 段）。
    await env.owner.applyNativeState(env.store.table, 'team--digest', 'team/digest', { status: 'paused' }, base + 100);
    await env.owner.applyNativeState(env.store.table, 'team--digest', 'team/digest', { status: 'active' }, base + 300);
    for (let i = 0; i < 200; i++) {
      const from = base + 1000 + i * 10;
      await env.owner.applyNativeState(env.store.table, 'team--digest', 'team/digest', { status: 'paused' }, from);
      await env.owner.applyNativeState(env.store.table, 'team--digest', 'team/digest', { status: 'active' }, from + 5);
    }
    assert.equal(env.store.map.get('team--digest').excluded.length, 201, '201 段暂停全部保留不截断第一段');
    fakeNow = todayMs;
    assert.deepEqual(await env.readTexts(), ['m50', 'm350'], '201 段暂停后 m150 仍不可读');
    // 超上限截断测试：溢出时推进 excludedFloor，覆盖被裁掉区间的终点。
    const overflowed = mergeExcluded([{ from: base + 100, to: base + 300 }, { from: base + 500, to: base + 600 }], { from: base + 700, to: base + 800 }, undefined, 0, 2);
    assert.equal(overflowed.excluded.length, 2);
    assert.equal(overflowed.excludedFloor, base + 300, '溢出裁剪必须推进 excludedFloor 至被裁区间终点');
    assert.equal(readableWindows({ since: base, ...overflowed }, d1).some(([a, b]) => a <= base + 150 && base + 150 < b), false, '溢出后被裁区间内的 m150 绝不重新可读');
    // 标记 d1 完成，再暂停恢复一次，再显式 day_read(d1) 必须以 TASK_DAY 拒读。
    await env.core.execute({ action: 'day_done', date: d1 }, env.actor);
    await env.owner.applyNativeState(env.store.table, 'team--digest', 'team/digest', { status: 'paused' }, dayStart(d2) + 100);
    await env.owner.applyNativeState(env.store.table, 'team--digest', 'team/digest', { status: 'active' }, dayStart(d2) + 200);
    assert.deepEqual(readableWindows(env.store.map.get('team--digest'), d1), [], '已标完日期的 readableWindows 必须为空');
    await assert.rejects(env.readTexts(d1), { code: 'TASK_DAY' }, '已标完的旧日期显式 day_read 必须拒读');
    await env.core.dispose();
  }

  // 6) B4：同会话多任务时，绑定 taskId 精确匹配目标任务不受另一条 active 干扰；无 taskId 历史记录遇多任务判歧义拒读
  for (const order of [
    [{ id: 'tid-1', sessionId: 'task-sess', status: 'paused' }, { id: 'tid-other', sessionId: 'task-sess', status: 'active' }],
    [{ id: 'tid-other', sessionId: 'task-sess', status: 'active' }, { id: 'tid-1', sessionId: 'task-sess', status: 'paused' }],
  ]) {
    let rows = order;
    const envBound = makeEnv({ record: baseRec({ taskId: 'tid-1' }), catalogFn: async () => rows });
    fakeNow = base + 100;
    await envBound.owner.observeNative();
    assert.equal(envBound.store.map.get('team--digest').pausedAt, base + 100, '绑定 taskId 无论目录顺序如何都精准命中暂停态');
    rows = order.map(row => row.id === 'tid-1' ? { ...row, status: 'active' } : row);
    fakeNow = base + 300;
    await envBound.owner.observeNative();
    fakeNow = todayMs;
    assert.deepEqual(await envBound.readTexts(), ['m50', 'm350'], '同会话另一条 active 任务绝不得抵消原任务暂停区间');
    await envBound.core.dispose();

    const envLegacy = makeEnv({ record: baseRec({ taskId: undefined }), catalogFn: async () => order });
    assert.equal(matchNativeTask(order, envLegacy.store.map.get('team--digest')).ambiguous, true);
    fakeNow = base + 100;
    await envLegacy.owner.observeNative();
    assert.equal(envLegacy.store.map.get('team--digest').pausedAt, base + 100, '缺少 taskId 且同会话多任务必须保守暂停');
    fakeNow = todayMs;
    await assert.rejects(envLegacy.readTexts(), { code: 'TASK_STATUS_UNKNOWN' }, '缺少 taskId 且同会话多任务必须拒读');
    await envLegacy.core.dispose();
  }
});

test('回归 B5：两个扩展中一个持续等待或已结束，读取目录、普通会话空闲或前者改内容均不得覆盖或重建后者在 DSH 原生改删的任务', async t => {
  const h = await controllerFixture(t);
  const profile = path.join(h.root, 'profile'); await fs.mkdir(profile, { recursive: true });
  h.ctx.provide('profileContext', { dir: profile });
  await h.automationHost.openBuiltIns(h.signal());

  const extA = await extension(h.ctx, { id: 'alpha' });
  const extB = await extension(h.ctx, { id: 'beta' });
  const taskA = extA.scope.whalewing.schedule.registerTask(extA.scope, { id: 'job-a', title: '扩展任务甲', daily: { time: '02:10' }, prompt: '甲任务说明' });
  extB.scope.whalewing.schedule.registerTask(extB.scope, { id: 'job-b', title: '扩展任务乙', daily: { time: '02:20' }, prompt: '乙任务说明' });
  await h.automationHost.extensionTasks.sync(h.signal());
  await tick();

  const findByTitle = async title => (await h.ctx.schedule.catalog()).find(row => row.title === title);
  const nativeA = await findByTitle('扩展任务甲');
  const nativeB = await findByTitle('扩展任务乙');
  assert.ok(nativeA && nativeB);

  // 创建真实普通会话，用于触发真实 agent/status idle 事件。
  const ordinary = await h.ctx.sessionController.create({ cwd: h.root, agentPreset: 'standard' });
  const ordinaryAgent = (await h.ctx.sessionController.resolveAgent(ordinary.sessionId)).agent;
  assert.ok(ordinaryAgent);

  // 场景 1：把任务甲标成等待重试（模拟可恢复等待），同时在 DSH 原生把任务乙改名。
  h.automationHost.extensionTasks.retryOwners.add('alpha/job-a');
  await h.ctx.schedule.edit({ id: nativeB.id, action: 'update', patch: { title: '用户原生改名乙' } });
  // 触发 catalog 与普通会话空闲事件、以及扩展甲自己调用 set()：均不得覆盖任务乙的原生命名。
  await h.automationHost.manageAutomation({ action: 'catalog' });
  h.ctx.emit('agent/status', { status: 'idle', agent: ordinaryAgent });
  await new Promise(resolve => setTimeout(resolve, 60));
  taskA.set({ title: '扩展任务甲新版', daily: { time: '02:15' }, prompt: '甲新版说明' });
  await waitFor(async () => (await h.ctx.schedule.view({ id: nativeA.id }))?.title === '扩展任务甲新版', '甲自身更新完成');
  assert.equal((await h.ctx.schedule.view({ id: nativeB.id }))?.title, '用户原生改名乙', '读取目录、普通会话空闲与甲改内容均不得覆盖乙的原生改名');

  // 场景 2：在 DSH 原生删除任务乙，同时再次令甲处于等待重试状态，调用 catalog 和普通会话空闲均不得重建乙。
  await h.ctx.schedule.edit({ id: nativeB.id, action: 'delete' });
  await waitFor(async () => !(await h.ctx.schedule.catalog()).some(row => row.id === nativeB.id), '乙已在原生删除');
  h.automationHost.extensionTasks.retryOwners.add('alpha/job-a');
  await h.automationHost.manageAutomation({ action: 'catalog' });
  h.ctx.emit('agent/status', { status: 'idle', agent: ordinaryAgent });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal((await h.ctx.schedule.catalog()).some(row => row.target?.sessionId === nativeB.target.sessionId), false, '甲等待重试绝不得在 catalog 或普通会话空闲时重建已删除的乙');
});

test('回归 B1/B4 深化：写盘失败后补写前重启（仍暂停/已恢复/首次接纳写盘失败）绝不放出暂停期消息；原任务删后同会话陌生任务绝不被接管覆写，onRun 不串回复', async t => {
  const { ExtensionTaskOwner } = await import('../features/automation/extension-tasks.js');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-b1b4-deep-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  t.after(() => { Date.now = realNow; });

  const todayMs = realNow();
  const d1 = beijingDate(todayMs - 2 * dayMs);
  const base = dayStart(d1) + 10_000;
  const msg = (seq, time, text) => ({ seq, time, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } });
  const workEvents = [msg(0, base + 50, 'm50'), msg(1, base + 150, 'm150'), msg(2, base + 350, 'm350')];

  const createStore = initial => {
    const map = new Map(Object.entries(initial));
    let failWrite = false;
    return {
      map,
      setFailWrite(v) { failWrite = v; },
      table: {
        get: k => map.get(k),
        entries: () => map.entries(),
        keys: () => map.keys(),
        async put(k, v) { if (failWrite) throw new Error('磁盘只读'); map.set(k, structuredClone(v)); },
        async update(k, fn) { if (failWrite) throw new Error('磁盘只读'); const next = fn(structuredClone(map.get(k))); map.set(k, structuredClone(next)); return next; },
        async delete(k) { if (failWrite) throw new Error('磁盘只读'); map.delete(k); },
      },
    };
  };

  const makeEnv = ({ store, catalogFn, historyFn, projectionRuns = [], sessionEvents = [], onRun }) => {
    const reportedRuns = [];
    const entry = { owner: 'team/digest', id: 'digest', feature: { id: 'team', package: 'dsh-fixture-team' }, content: { ...digest, readSessions: true } };
    const closing = new AbortController();
    const ctx = {
      get: name => {
        if (name === 'storageDomain' || name === 'profileContext') return {};
        if (name === 'sessionController') return { projections: async () => ({ asOfSeq: 100, values: { whalewingRuns: projectionRuns } }) };
        if (name === 'sessionQuery') return { readSession: async () => ({ events: sessionEvents }) };
        return undefined;
      },
    };
    const host = {
      ctx, closing,
      host: {
        tasks: {
          list: () => [entry],
          live: o => o === 'team/digest' ? entry : undefined,
          report() {},
          reportRun: (_owner, payload) => { reportedRuns.push(payload); onRun?.(payload); return true; },
        },
        profileDirectory: async () => root,
      },
      automation: { dependencies: { schedule: () => ({ catalog: catalogFn, history: historyFn ?? (async () => ({ records: [] })) }) } },
      modelReady: () => true,
    };
    const owner = new ExtensionTaskOwner(host);
    owner.domain = { signal: closing.signal, get: async () => ({ tasks: store.table }), close: async () => {} };
    const taskSessionId = () => store.map.get('team--digest')?.sessionId ?? 'task-sess';
    const core = new WhalewingCore(path.join(root, `vault-${Math.random().toString(36).slice(2)}`), {
      skillsRoot: path.join(root, 'skills'),
      listSessions: async () => [{ header: { id: 'work', cwd: root, createdAt: base - 1000 } }],
      readSession: async () => ({ session: { id: 'work', cwd: root, createdAt: base - 1000 }, inheritedEventCount: 0, events: structuredClone(workEvents) }),
      automationIdentity: async id => id === taskSessionId() ? 'extension' : null,
      automationClaim: async id => ({ purpose: id === taskSessionId() ? 'extension' : null, owner: id === taskSessionId() ? 'team/digest' : null }),
      readProjection: async id => ({ asOfSeq: 0, values: { whalewingAutomation: id === taskSessionId() ? 'extension' : null, sessionListMetadata: { blank: false, lastPromptAt: base + 400 } } }),
      extensionTask: (o, sig) => owner.progress(o, sig),
      extensionTaskDone: (o, date, sig) => owner.markDay(o, date, sig),
    });
    const readTexts = async (date = d1) => (await core.execute({ action: 'day_read', sessionId: 'work', date }, { kind: 'model', agent: { session: { id: taskSessionId() } } })).events.map(e => e.text);
    return { owner, core, reportedRuns, readTexts };
  };

  // 1) B1 组合 A：t=10 正常记录 active → t=100 暂停写盘失败 → 补写前重启（重启时仍 paused，t=220 启动检查）→ t=300 恢复 → 绝不放出 m150
  {
    const store = createStore({ 'team--digest': { sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team', since: base, accepted: true } });
    let status = 'active';
    const env1 = makeEnv({ store, catalogFn: async () => [{ id: 'tid-1', sessionId: 'task-sess', status }] });
    fakeNow = base + 10;
    await env1.owner.observeNative();
    store.setFailWrite(true);
    status = 'paused';
    fakeNow = base + 100;
    await env1.owner.observeNative();
    // 即使在退出前调用 close()，因为 unknownSince !== null 也绝不能标干净关闭。
    await env1.owner.close();
    await env1.core.dispose();

    store.setFailWrite(false);
    const env2 = makeEnv({ store, catalogFn: async () => [{ id: 'tid-1', sessionId: 'task-sess', status }] });
    fakeNow = base + 220;
    await env2.owner.observeNative();
    status = 'active';
    fakeNow = base + 300;
    await env2.owner.observeNative();
    fakeNow = todayMs;
    const texts = await env2.readTexts();
    assert.equal(texts.includes('m150'), false, `写盘失败后重启再恢复绝不得放出暂停期 m150：${texts}`);
    assert.equal(texts.includes('m350'), true);
    await env2.core.dispose();
  }

  // 2) B1 组合 B：t=10 正常记录 active → t=100 暂停写盘失败 → 补写前重启且重启前已恢复 active（t=300 启动检查）→ 绝不放出 m150
  {
    const store = createStore({ 'team--digest': { sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team', since: base, accepted: true } });
    let status = 'active';
    const env1 = makeEnv({ store, catalogFn: async () => [{ id: 'tid-1', sessionId: 'task-sess', status }] });
    fakeNow = base + 10;
    await env1.owner.observeNative();
    store.setFailWrite(true);
    status = 'paused';
    fakeNow = base + 100;
    await env1.owner.observeNative();
    await env1.core.dispose();

    store.setFailWrite(false);
    status = 'active';
    const env2 = makeEnv({ store, catalogFn: async () => [{ id: 'tid-1', sessionId: 'task-sess', status }] });
    fakeNow = base + 300;
    await env2.owner.observeNative();
    fakeNow = todayMs;
    const texts = await env2.readTexts();
    assert.equal(texts.includes('m150'), false, `写盘失败后重启前已恢复绝不得放出 m150：${texts}`);
    assert.equal(texts.includes('m350'), true);
    await env2.core.dispose();
  }

  // 3) B1 组合 C：真实 syncOne 首次建出原生任务但状态写盘失败（显式放行假设存在的单独 accepted 写盘以防回退为拆写）→ 重启后无论仍暂停/已恢复、无论原生任务是否被删后重建、无论先 sync 还是先 observeNative，绝不放出 m150
  for (const scenario of [
    { name: '连续状态写盘失败（仍暂停）', restartActive: false, deleteBeforeRebuild: false, observeFirst: false },
    { name: '连续状态写盘失败（已恢复）', restartActive: true, deleteBeforeRebuild: false, observeFirst: false },
    { name: '故障后原生被删重建（sync优先）', restartActive: false, deleteBeforeRebuild: true, observeFirst: false },
    { name: '故障后原生被删重建（observeNative优先）', restartActive: false, deleteBeforeRebuild: true, observeFirst: true },
  ]) {
    const store = createStore({});
    const nativeTasks = [];
    let taskSeq = 0;
    const makeSyncEnv = () => {
      const env = makeEnv({
        store,
        catalogFn: async () => nativeTasks.map(row => ({ ...row })),
      });
      env.owner.host.claimTaskSession = async () => {};
      env.owner.host.automation.manageWhenIdle = async input => {
        if (input.action === 'create') {
          taskSeq += 1;
          const created = {
            id: `tid-gen-${taskSeq}`,
            sessionId: input.sessionId,
            status: 'active',
            title: input.spec.title,
            prompt: input.spec.prompt,
            kind: 'daily',
            time: '02:00:00.000',
            timeZone: 'Asia/Shanghai',
            scheduledAt: '2026-10-13T18:00:00.000Z',
          };
          nativeTasks.push(created);
          return { task: created };
        }
        return { updated: true };
      };
      return env;
    };
    const origUpdate = store.table.update.bind(store.table);
    let failStateWrites = 2;
    // 精确拒绝携带可靠状态/暂停保护的写入；若退回为“先单独写 accepted 再写状态”的旧实现，第一步 accepted 会被放行、第二步状态写失败，从而必现泄露被此测试抓出。
    store.table.update = async (k, fn) => {
      const preview = fn(structuredClone(store.map.get(k)));
      const isStateWrite = preview.lastStateAt !== undefined || preview.pausedAt !== undefined || (preview.excluded?.length ?? 0) > 0;
      if (isStateWrite && failStateWrites > 0) {
        failStateWrites -= 1;
        throw new Error('状态与暂停保护写盘失败');
      }
      const saved = await origUpdate(k, fn);
      assert.equal(saved.accepted === true && saved.lastStateAt === undefined, false, `${scenario.name}：绝不得持久化“已接纳但无可靠状态”的半截记录`);
      return saved;
    };
    const env1 = makeSyncEnv();
    fakeNow = base;
    await env1.owner.sync();
    assert.equal(nativeTasks.length, 1, '原生任务已经建出');
    assert.equal(store.map.get('team--digest')?.accepted, undefined, `${scenario.name}：首次写盘失败后 accepted 不得单独落盘`);
    nativeTasks[0].status = scenario.restartActive ? 'active' : 'paused';
    await env1.owner.close();
    await env1.core.dispose();

    // 第二次重启：再次遇到状态写盘失败。
    const env2 = makeSyncEnv();
    fakeNow = base + 180;
    await env2.owner.sync();
    assert.equal(store.map.get('team--digest')?.accepted, undefined, `${scenario.name}：第二次写盘失败后 accepted 仍不得单独落盘`);
    await env2.owner.close();
    await env2.core.dispose();

    // 若该场景模拟退出期间原生任务被删除：清空原生列表，重启后按原会话重建新任务。
    if (scenario.deleteBeforeRebuild) nativeTasks.length = 0;

    store.table.update = origUpdate;
    const env3 = makeSyncEnv();
    fakeNow = base + 240;
    if (scenario.observeFirst) await env3.owner.observeNative();
    await env3.owner.sync();
    if (!scenario.restartActive && !scenario.deleteBeforeRebuild) {
      nativeTasks[0].status = 'active';
      fakeNow = base + 300;
      await env3.owner.observeNative();
    }
    fakeNow = todayMs;
    const texts = await env3.readTexts();
    assert.equal(texts.includes('m150'), false, `${scenario.name} 绝不得放出暂停期 m150：${texts}`);
    assert.equal(texts.includes('m350'), true);
    await env3.core.dispose();
  }

  // 3b) B1 组合 C2：未接纳旧记录在原生删除通知 + close()、重启目录故障后 observeNative、或重建前 progress() 拒读三种路径下，重建后仍绝不放出暂停期 m150
  for (const mode of ['deleteNoticeBeforeClose', 'catalogFailThenObserve', 'progressRejectBeforeRebuild']) {
    for (const observeFirst of [false, true]) {
      const store = createStore({});
      const nativeTasks = [];
      let taskSeq = 0, failCatalog = false;
      const makeSyncEnv = () => {
        const env = makeEnv({
          store,
          catalogFn: async () => {
            if (failCatalog) throw new Error('目录暂不可读');
            return nativeTasks.map(row => ({ ...row }));
          },
        });
        env.owner.host.claimTaskSession = async () => {};
        env.owner.host.automation.manageWhenIdle = async input => {
          if (input.action === 'create') {
            taskSeq += 1;
            const created = {
              id: `tid-c2-${taskSeq}`,
              sessionId: input.sessionId,
              status: 'active',
              title: input.spec.title,
              prompt: input.spec.prompt,
              kind: 'daily',
              time: '02:00:00.000',
              timeZone: 'Asia/Shanghai',
              scheduledAt: '2026-10-13T18:00:00.000Z',
            };
            nativeTasks.push(created);
            return { task: created };
          }
          return { updated: true };
        };
        return env;
      };
      // t=10 建出原生任务，写盘失败；t=100 暂停仍写盘失败。
      const env1 = makeSyncEnv();
      store.setFailWrite(true);
      const origPut = store.table.put.bind(store.table);
      store.table.put = async (k, v) => { store.setFailWrite(false); try { return await origPut(k, v); } finally { store.setFailWrite(true); } };
      fakeNow = base;
      await env1.owner.sync();
      store.table.put = origPut;
      nativeTasks[0].status = 'paused';
      fakeNow = base + 100;
      await env1.owner.observeNative();
      await env1.owner.close();
      await env1.core.dispose();

      // t=220 重启，第二次同步写盘失败（env2 内存记下 unknownSince=220）。
      const env2 = makeSyncEnv();
      fakeNow = base + 220;
      await env2.owner.sync();
      if (mode === 'deleteNoticeBeforeClose') {
        // 存储恢复但插件未退，t=230 收到原生删除通知并落盘，t=235 正常 close()。
        store.setFailWrite(false);
        nativeTasks.length = 0;
        fakeNow = base + 230;
        await env2.owner.observeNative();
        fakeNow = base + 235;
        await env2.owner.close();
        await env2.core.dispose();
      } else {
        await env2.owner.close();
        await env2.core.dispose();
        store.setFailWrite(false);
        nativeTasks.length = 0;
      }

      const env3 = makeSyncEnv();
      if (mode === 'catalogFailThenObserve') {
        failCatalog = true;
        fakeNow = base + 235;
        await env3.owner.observeNative();
        failCatalog = false;
      } else if (mode === 'progressRejectBeforeRebuild') {
        fakeNow = base + 236;
        await assert.rejects(env3.owner.progress('team/digest'), { code: 'TASK_STATUS_UNKNOWN' });
      }
      fakeNow = base + 240;
      if (observeFirst) await env3.owner.observeNative();
      await env3.owner.sync();
      fakeNow = todayMs;
      const texts = await env3.readTexts();
      assert.equal(texts.includes('m150'), false, `${mode}(observeFirst=${observeFirst}) 绝不得放出暂停期 m150：${texts}`);
      assert.equal(texts.includes('m350'), true);
      await env3.core.dispose();
    }
  }

  // 4) B1 组合 D：暂停写盘失败 → 重启后首次查目录又失败（写入较晚 pausedAt=220）→ 随后恢复 active（300）→ 仍合并更早可靠起点 10，绝不放出 m150
  {
    const store = createStore({ 'team--digest': { sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team', since: base, accepted: true } });
    let status = 'active', failCatalog = false;
    const catalogFn = async () => {
      if (failCatalog) throw new Error('重启后目录暂不可用');
      return [{ id: 'tid-1', sessionId: 'task-sess', status }];
    };
    const env1 = makeEnv({ store, catalogFn });
    fakeNow = base + 10;
    await env1.owner.observeNative();
    store.setFailWrite(true);
    status = 'paused';
    fakeNow = base + 100;
    await env1.owner.observeNative();
    await env1.owner.close();
    await env1.core.dispose();

    store.setFailWrite(false);
    failCatalog = true;
    const env2 = makeEnv({ store, catalogFn });
    fakeNow = base + 220;
    await env2.owner.observeNative();
    assert.equal(store.map.get('team--digest').pausedAt, base + 220, '重启后首次查目录失败记下较晚 pausedAt');
    failCatalog = false;
    status = 'active';
    fakeNow = base + 300;
    await env2.owner.observeNative();
    fakeNow = todayMs;
    const texts = await env2.readTexts();
    assert.equal(texts.includes('m150'), false, `重启叠加目录故障后恢复仍须合并更早可靠起点，绝不得放出 m150：${texts}`);
    assert.equal(texts.includes('m350'), true);
    await env2.core.dispose();
  }

  // 5) B4 组合 A：同会话两条任务交错执行（他任务先跑出回复，本任务排队后才跑且无回复出错）+ 历史裁剪后删除他任务 → 绝不串回复、不错推 reportedSeq
  {
    const { runsProjection } = await import('../features/automation/runs.js');
    const scheduled = id => ({ id, role: 'user', content: [{ type: 'text', text: id }], source: { kind: 'schedule' } });
    // 真实折叠交错执行日志：other 入队(1)领取(2) → mine 入队(3) → other 回复(4)结束(5) → mine 领取(6)无回复出错(7) → other 再次运行(8..11)
    const rawEvents = [
      { seq: 1, time: base + 10, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [scheduled('msg-other-1')] } },
      { seq: 2, time: base + 11, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { seq: 3, time: base + 12, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [scheduled('msg-mine')] } },
      { seq: 4, time: base + 13, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'OTHER REPLY' }] } } },
      { seq: 5, time: base + 14, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      { seq: 6, time: base + 15, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { seq: 7, time: base + 16, type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'E', message: 'boom' } } } },
      { seq: 8, time: base + 20, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [scheduled('msg-other-2')] } },
      { seq: 9, time: base + 21, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { seq: 10, time: base + 22, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'OTHER SECOND REPLY' }] } } },
      { seq: 11, time: base + 23, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
    ];
    const folded = rawEvents.reduce((state, event) => runsProjection.apply(state, event), runsProjection.init());
    const store = createStore({ 'team--digest': { sessionId: 'task-sess', taskId: 'tid-mine', package: 'dsh-fixture-team', since: base, accepted: true, reportedSeq: -1 } });
    // 模拟历史已自然裁剪（earlierRecordsPruned: true）且同会话的另一个任务已被删除（目录里只剩 tid-mine）。
    const env = makeEnv({
      store,
      catalogFn: async () => [{ id: 'tid-mine', sessionId: 'task-sess', status: 'active' }],
      historyFn: async () => ({
        records: [{ messageId: 'msg-mine', scheduledAt: '2026-10-12T00:00:00Z', deliveredAt: '2026-10-12T00:00:01Z' }],
        earlierRecordsUnavailable: true,
        earlierRecordsPruned: true,
      }),
      projectionRuns: folded.runs,
      sessionEvents: rawEvents,
    });
    await env.owner.reportOnce('team/digest');
    assert.equal(env.reportedRuns.length, 1, '历史裁剪且他任务被删后仍绝不得串报其他任务的运行');
    assert.equal(env.reportedRuns[0].status, 'error');
    assert.equal(env.reportedRuns[0].reply, '', '交错执行下本任务无回复出错必须返回空串，绝不得串发 OTHER REPLY');
    assert.equal(env.reportedRuns[0].scheduledAt, '2026-10-12T00:00:00Z');
    assert.equal(store.map.get('team--digest').reportedSeq, 3, '绝不得因 msg-other-2 而错推 reportedSeq');
    await env.core.dispose();
  }

  // 5) B4 组合 B：真实 controllerFixture 下，原绑定任务删除后同会话只剩另一条无关任务，扩展调用 set() 重同步绝不接管或覆盖那条无关任务
  {
    Date.now = realNow;
    const h = await controllerFixture(t);
    const profile = path.join(h.root, 'profile-b4'); await fs.mkdir(profile, { recursive: true });
    h.ctx.provide('profileContext', { dir: profile });
    await h.automationHost.openBuiltIns(h.signal());
    const ext = await extension(h.ctx, { id: 'gamma' });
    const reg = ext.scope.whalewing.schedule.registerTask(ext.scope, { id: 'job-g', title: '扩展原任务', daily: { time: '02:00' }, prompt: '原始指令', readSessions: true });
    await h.automationHost.extensionTasks.sync(h.signal());
    await tick();
    const { tasks } = await h.automationHost.extensionTasks.domain.get(h.signal());
    const rec = tasks.get('gamma--job-g');
    assert.ok(rec?.taskId);
    const origTaskId = rec.taskId;
    // 在同一会话上创建另一条无关原生任务，再删掉原扩展任务。
    const unrelated = await h.ctx.schedule.create({
      title: '用户自建无关任务',
      prompt: '不要动我的指令',
      timing: { kind: 'daily', daily: { time: '09:00:00', time_zone: 'Asia/Shanghai' } },
      target: { kind: 'session', sessionId: rec.sessionId },
    });
    await h.ctx.schedule.edit({ id: origTaskId, action: 'delete' });
    await waitFor(async () => !(await h.ctx.schedule.catalog()).some(row => row.id === origTaskId), '原任务已删');
    // 扩展改内容触发同步：绝不得接管 unrelated、绝不得覆盖其标题或指令、且 progress 必须继续拒读。
    reg.set({ title: '扩展改名后', daily: { time: '03:00' }, prompt: '新指令', readSessions: true });
    await h.automationHost.extensionTasks.sync(h.signal());
    const unrelatedAfter = await h.ctx.schedule.view({ id: unrelated.id });
    assert.equal(unrelatedAfter.title, '用户自建无关任务', '绝不得覆盖同会话无关任务的名称');
    assert.equal(unrelatedAfter.prompt, '不要动我的指令', '绝不得覆盖同会话无关任务的指令');
    assert.equal(tasks.get('gamma--job-g').taskId, origTaskId, '记录中的 taskId 绝不得被偷偷改成无关任务 ID');
    await assert.rejects(h.automationHost.taskProgress('gamma/job-g', h.signal()), { code: 'TASK_STATUS_UNKNOWN' }, '原任务缺失且同会话存在陌生任务时必须拒读');
  }
});

test('扩展任务升级备份与降级恢复：真实新版落盘文件被 0.3.0-rc.5.1 严格校验拒绝，经降级工具备份转换后通过 0.3.0-rc.5.1 严格校验且绝不放宽暂停期间读取保护', async t => {
  /** 与真实 v0.3.0-rc.5.1 标签逐行一致的旧版读取与恢复语义（不查 doneThrough、恢复时 .slice(-200)）。 */
  const legacyTaskDayInRange = (record, date, nowMs) => {
    if (date < beijingDate(record.since)) return false;
    if (date >= beijingDate(nowMs)) return false;
    return true;
  };
  const legacyReadableWindows = (record, date) => {
    let windows = [[Math.max(dayStart(date), record.since), dayStart(date) + dayMs]];
    const cuts = [...(record.excluded ?? []), ...(record.pausedAt !== undefined ? [{ from: record.pausedAt, to: Number.MAX_SAFE_INTEGER }] : [])];
    for (const { from, to } of cuts) {
      windows = windows.flatMap(([a, b]) => to <= a || from >= b ? [[a, b]] : [...(from > a ? [[a, from]] : []), ...(to < b ? [[to, b]] : [])]);
    }
    return windows.filter(([a, b]) => b > a);
  };
  const legacyToggle = (record, state, at) => {
    if (state === 'paused') return record.pausedAt === undefined ? { ...record, pausedAt: at } : record;
    if (record.pausedAt === undefined) return record;
    const { pausedAt, ...rest } = record;
    const floor = record.doneThrough ? dayStart(record.doneThrough) : 0;
    const excluded = [...(record.excluded ?? []).filter(item => item.to > floor), { from: pausedAt, to: at }].slice(-200);
    return { ...rest, excluded };
  };
  const legacyCanRead = (record, ts, nowMs) => {
    const date = beijingDate(ts);
    if (!legacyTaskDayInRange(record, date, nowMs)) return false;
    return legacyReadableWindows(record, date).some(([a, b]) => a <= ts && ts < b);
  };

  // 1) 真实落盘闭环：在 controllerFixture 下用真实 dsh-storage-json 生成新版扩展任务记录、暂停并恢复、正常关闭。
  const h = await controllerFixture(t);
  const profile = path.join(h.root, 'profile-downgrade');
  await fs.mkdir(profile, { recursive: true });
  h.ctx.provide('profileContext', { dir: profile });
  await h.automationHost.openBuiltIns(h.signal());
  const ext = await extension(h.ctx, { id: 'team' });
  ext.scope.whalewing.schedule.registerTask(ext.scope, { ...digest, readSessions: true });
  await h.automationHost.extensionTasks.sync(h.signal());
  await tick();

  const native = (await h.ctx.schedule.catalog()).find(row => row.title === '团队沉淀');
  assert.ok(native);
  await h.ctx.schedule.edit({ id: native.id, action: 'update', patch: { active: false } });
  await h.automationHost.extensionTasks.observeNative(h.signal());
  await new Promise(resolve => setTimeout(resolve, 40));
  const pausedMoment = Date.now();
  await new Promise(resolve => setTimeout(resolve, 40));
  await h.ctx.schedule.edit({ id: native.id, action: 'update', patch: { active: true } });
  await h.automationHost.extensionTasks.observeNative(h.signal());
  await h.automationHost.extensionTasks.close();

  const storagesDir = path.join(h.root, 'storage');
  const discovered = await findExtensionTaskFiles(storagesDir);
  assert.equal(discovered.length, 1, '真实落盘后在 storage 目录生成唯一扩展任务文件');
  const storeFile = discovered[0];
  const domainName = path.basename(storeFile, '.json');
  const expectedRealProfile = await fs.realpath(profile);
  assert.equal(domainName, `whalewing_extension_tasks_${createHash('sha256').update(expectedRealProfile).digest('hex')}`);
  const originalRaw = await fs.readFile(storeFile, 'utf8');
  const originalDoc = JSON.parse(originalRaw);
  const liveRecord = originalDoc.tables.tasks['team--digest'];
  assert.ok(liveRecord?.taskId && liveRecord?.lastStateAt && liveRecord?.closedAt, '真实落盘记录包含新版保护字段');
  assert.equal(legacyTaskRecord.safeParse(liveRecord).success, false, '未转换的新版真实记录必然无法通过 0.3.0-rc.5.1 严格校验');

  // 回归 B5：拒绝非扩展任务文件、非 64 位短名文件、以及合法 64 位文件名但 unit.name 指向其他域的文件，且不得产生备份或改写。
  await assert.rejects(
    downgradeExtensionTasksFile(path.join(storagesDir, 'schedule.json')),
    /拒绝修改非扩展任务存储文件/,
  );
  const shortHexFile = path.join(storagesDir, 'whalewing_extension_tasks_feed.json');
  await fs.writeFile(shortHexFile, originalRaw, 'utf8');
  assert.deepEqual(await findExtensionTaskFiles(storagesDir), [storeFile], '短名伪装文件绝不被扫描选中');
  await assert.rejects(findExtensionTaskFiles(shortHexFile), /64位hex/);
  await assert.rejects(downgradeExtensionTasksFile(shortHexFile), /拒绝修改非扩展任务存储文件/);
  assert.equal(await fs.readFile(shortHexFile, 'utf8'), originalRaw);
  await fs.rm(shortHexFile);

  const foreignFile = path.join(storagesDir, `whalewing_extension_tasks_${'f'.repeat(64)}.json`);
  await fs.writeFile(foreignFile, originalRaw, 'utf8');
  await assert.rejects(downgradeExtensionTasksFile(foreignFile), /存储头身份不匹配/);
  assert.equal(await fs.readFile(foreignFile, 'utf8'), originalRaw, 'unit.name 不匹配时不得改写原文件');
  assert.equal((await fs.readdir(storagesDir)).some(name => name.includes('f'.repeat(64)) && name.includes('.bak-')), false, 'unit.name 不匹配时不得创建备份');
  // 批量目录转换在正式写盘前先统一预检全部文件：遇到任一坏头文件时，合法前序文件也必须保持原样且不创建备份。
  await assert.rejects(downgradeExtensionTasks(storagesDir), /存储头身份不匹配/);
  assert.equal(await fs.readFile(storeFile, 'utf8'), originalRaw, '批量预检失败时合法前序文件不得被部分改写');
  assert.equal((await fs.readdir(storagesDir)).some(name => name.includes('.bak-')), false, '批量预检失败时不得创建任何备份');
  await fs.rm(foreignFile);

  // 回归 B6：--backup-dir 后缺少目录或紧跟 --dry-run 时直接报错，绝不误执行正式转换或创建 --dry-run 目录。
  assert.throws(() => parseArgs([storagesDir, '--backup-dir', '--dry-run']), /--backup-dir 缺少有效的目录参数/);
  assert.throws(() => parseArgs([storagesDir, '--backup-dir=--dry-run']), /--backup-dir 缺少有效的目录参数/);
  const scriptPath = fileURLToPath(new URL('../features/automation/extension-tasks-downgrade.js', import.meta.url));
  const badCli = spawnSync(process.execPath, [scriptPath, storagesDir, '--backup-dir', '--dry-run'], { cwd: h.root, encoding: 'utf8' });
  assert.notEqual(badCli.status, 0, '参数遗漏必须以非零状态退出');
  assert.match(badCli.stderr, /--backup-dir 缺少有效的目录参数/);
  assert.equal(await fs.readFile(storeFile, 'utf8'), originalRaw, '参数错误绝不得修改正式存储文件');
  assert.equal((await fs.readdir(storagesDir)).some(name => name.includes('.bak-')), false, '参数错误绝不得创建备份');
  await assert.rejects(fs.stat(path.join(h.root, '--dry-run')), { code: 'ENOENT' });

  // dry-run 只预检不改盘、不产生备份；同时验证传入 DSH_HOME 根目录能自动定位其 storages 子目录。
  const fakeDshHome = path.join(h.root, 'dsh-home');
  await fs.mkdir(path.join(fakeDshHome, 'storages'), { recursive: true });
  const homeStoreFile = path.join(fakeDshHome, 'storages', `${domainName}.json`);
  await fs.writeFile(homeStoreFile, originalRaw, 'utf8');
  assert.deepEqual(await findExtensionTaskFiles(fakeDshHome), [homeStoreFile], '传入 DSH_HOME 自动定位 storages 子目录');

  const dryResults = await downgradeExtensionTasks(storagesDir, { dryRun: true });
  assert.equal(dryResults.length, 1);
  assert.equal(dryResults[0].converted, 1);
  assert.equal(dryResults[0].backupPath, null);
  assert.equal(await fs.readFile(storeFile, 'utf8'), originalRaw, 'dry-run 不得修改原文件');

  // 执行真实 CLI 降级（含自动备份 + 原子写盘）。
  const cliOut = execFileSync(process.execPath, [scriptPath, storagesDir], { encoding: 'utf8' });
  assert.match(cliOut, /\[完成\].*已降级 1 条.*原件已备份至/);

  const backupFiles = (await fs.readdir(storagesDir)).filter(name => name.startsWith(`${domainName}.bak-rc52-`) && name.endsWith('.json'));
  assert.equal(backupFiles.length, 1, '原件自动留存独立备份文件');
  assert.equal(await fs.readFile(path.join(storagesDir, backupFiles[0]), 'utf8'), originalRaw, '备份内容与降级前原件逐字节一致');
  assert.deepEqual(await findExtensionTaskFiles(storagesDir), [storeFile], '后续扫描自动忽略备份文件');

  // 用真实 @deepseek-ai/dsh-storage-domain + 0.3.0-rc.5.1 严格 legacyTaskRecord 直接打开转换后的磁盘文件！
  const legacyDomainDef = defineDomain({ name: domainName, version: 1, tables: { tasks: domainTable(legacyTaskRecord) } });
  const reopened = await h.ctx.get('storageDomain').open(legacyDomainDef);
  try {
    const restored = reopened.table('tasks').get('team--digest');
    assert.ok(restored, '转换后的真实磁盘文件能被 0.3.0-rc.5.1 严格域直接打开读取');
    assert.equal(legacyCanRead(restored, pausedMoment, Date.now() + 2 * dayMs), false, '降级后在真实 0.3.0-rc.5.1 下暂停时刻仍不可读');
  } finally {
    await reopened.close();
  }

  // 2) 针对真实 v0.3.0-rc.5.1 行为的 B1 / B2 / B3 零泄露回归验证：
  const d1 = '2026-10-10', base = dayStart(d1) + 10_000, laterToday = dayStart('2026-10-14') + 10_000;

  // 2a) 回归 B1：d1 曾有暂停 [base+100, base+300) 且已标完 doneThrough = d1；降级后在真实旧版显式请求 day_read(d1) 绝不得放出 m150。
  const recDone = {
    sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team',
    since: base, accepted: true, doneThrough: d1,
    lastStateAt: base + 500, closedAt: base + 500,
    excluded: [{ from: base + 100, to: base + 300 }],
  };
  const downDone = downgradeTaskRecord(recDone, { now: base + 600 });
  assert.ok(legacyTaskRecord.parse(downDone));
  assert.equal(legacyTaskDayInRange(downDone, d1, laterToday), false, 'B1：doneThrough 日期推进至 since 下界，旧版 taskDayInRange 必须拒读');
  assert.equal(legacyCanRead(downDone, base + 150, laterToday), false, 'B1：已标完日期中的暂停消息 m150 绝不重新可读');

  // 2b) 回归 B2：250 段暂停 + 当前仍暂停 pausedAt；降级后在真实旧版连续恢复并再次暂停恢复 210 次（触发旧版 .slice(-200)），全部 250 段暂停消息永不泄露！
  const manyExcluded = Array.from({ length: 250 }, (_, i) => ({ from: base + 1000 + i * 20, to: base + 1010 + i * 20 }));
  const recMany = {
    sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team',
    since: base, excludedFloor: base + 500, accepted: true,
    pausedAt: base + 7000, lastStateAt: base + 7000, closedAt: base + 7000, nativeUpdatedAt: '2026-10-10T01:00:00.000Z',
    excluded: manyExcluded, reportedSeq: 12,
  };
  assert.equal(legacyTaskRecord.safeParse(recMany).success, false);
  let downMany = downgradeTaskRecord(recMany, { now: base + 8000 });
  assert.ok(legacyTaskRecord.parse(downMany));
  assert.equal(downMany.excluded, undefined, 'B2：历史暂停区间全部永久折算进 since，不留给旧版 .slice(-200) 挤掉');
  assert.equal(downMany.pausedAt, downMany.since, '原处于暂停态降级后仍保持暂停态');
  assert.equal(downMany.reportedSeq, 12);
  // 在真实旧版执行第 1 次恢复，再连续模拟 210 次旧版暂停/恢复，确认旧版 .slice(-200) 绝不放开任何一段原暂停消息！
  downMany = legacyToggle(downMany, 'active', base + 9000);
  for (let i = 0; i < 210; i += 1) {
    const pAt = base + 10_000 + i * 20;
    downMany = legacyToggle(downMany, 'paused', pAt);
    downMany = legacyToggle(downMany, 'active', pAt + 10);
  }
  assert.ok(legacyTaskRecord.parse(downMany));
  assert.equal(legacyCanRead(downMany, base + 200, laterToday), false, '原 excludedFloor 之前绝不重新可读');
  for (const seg of manyExcluded) {
    assert.equal(legacyCanRead(downMany, seg.from + 5, laterToday), false, `B2：旧版多次恢复后第 ${seg.from} 段暂停仍不可读`);
  }
  assert.equal(legacyCanRead(downMany, base + 7500, laterToday), false, '原暂停态期间消息在旧版恢复后仍不可读');
  assert.equal(legacyCanRead(downMany, base + 20_000, laterToday), true, '旧版最后一次恢复之后的新对话正常可读');

  // 2c) 回归 B3：正常关闭（closedAt = base + 100）后发生离线暂停与恢复，t = base + 300 直接降级 → 离线窗口内 m150 不可读，降级后 m350 可读。
  const recOffline = {
    sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team',
    since: base, accepted: true, lastStateAt: base + 100, closedAt: base + 100, nativeUpdatedAt: '2026-10-10T00:00:00.000Z',
  };
  const downOffline = downgradeTaskRecord(recOffline, { now: base + 300 });
  assert.equal(legacyCanRead(downOffline, base + 150, laterToday), false, 'B3：正常关闭后离线暂停恢复窗口内的 m150 绝不泄露');
  assert.equal(legacyCanRead(downOffline, base + 350, laterToday), true, 'B3：降级时刻之后的新对话 m350 正常可读');

  // 2d) 未干净关闭（缺少 closedAt，无论是否有较晚 pausedAt）：降级时刻之前全部保守封住，绝不泄露 m150。
  const recUnclean = {
    sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team',
    since: base, accepted: true, lastStateAt: base + 100,
  };
  const downUnclean = downgradeTaskRecord(recUnclean, { now: base + 300 });
  assert.equal(legacyCanRead(downUnclean, base + 150, laterToday), false, '未干净关闭窗口内可能处于暂停的对话绝不泄露');
  assert.equal(legacyCanRead(downUnclean, base + 350, laterToday), true, '降级时刻之后的新对话正常可读');

  const recUncleanPaused = {
    sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team',
    since: base, accepted: true, lastStateAt: base + 100, pausedAt: base + 220,
    excluded: [{ from: base + 20, to: base + 40 }, { from: base + 250, to: base + 280 }],
  };
  const downUncleanPaused = downgradeTaskRecord(recUncleanPaused, { now: base + 300 });
  assert.equal(downUncleanPaused.pausedAt, base + 300);
  assert.equal(legacyCanRead(downUncleanPaused, base + 30, laterToday), false);
  assert.equal(legacyCanRead(downUncleanPaused, base + 150, laterToday), false);
  assert.equal(legacyCanRead(downUncleanPaused, base + 260, laterToday), false);
  assert.equal(legacyCanRead(downUncleanPaused, base + 350, laterToday), false, '原暂停态未恢复前仍不可读');

  // 2e) 回归 R9-1：已接纳旧版记录在新版首次接管目录失败时仅写入 pausedAt（无 lastStateAt/closedAt），尚未接管即关闭并降级；
  //     降级不得误判为已兼容原样返回，必须将 since 推进到降级时刻，确保旧版恢复后再经 200 次暂停恢复也绝不泄露 m150/m250！
  {
    const { ExtensionTaskOwner } = await import('../features/automation/extension-tasks.js');
    const realNow = Date.now;
    let fakeNow = base;
    Date.now = () => fakeNow;
    try {
      const mem = new Map([['team--digest', { sessionId: 'task-sess', package: 'dsh-fixture-team', since: base, accepted: true }]]);
      const memTable = {
        get: k => mem.get(k),
        entries: () => mem.entries(),
        keys: () => mem.keys(),
        async put(k, v) { mem.set(k, structuredClone(v)); },
        async update(k, fn) { const next = fn(structuredClone(mem.get(k))); mem.set(k, structuredClone(next)); return next; },
        async delete(k) { mem.delete(k); },
      };
      const entry = { owner: 'team/digest', id: 'digest', feature: { id: 'team', package: 'dsh-fixture-team' }, content: { ...digest, readSessions: true } };
      const closing = new AbortController();
      const owner = new ExtensionTaskOwner({
        ctx: { get: name => (name === 'storageDomain' || name === 'profileContext') ? {} : undefined },
        closing,
        host: { tasks: { list: () => [entry], live: o => o === 'team/digest' ? entry : undefined, report() {}, reportRun: () => true }, profileDirectory: async () => h.root },
        automation: { dependencies: { schedule: () => ({ catalog: async () => { throw new Error('首次读目录失败'); } }) } },
        modelReady: () => true,
      });
      owner.domain = { signal: closing.signal, get: async () => ({ tasks: memTable }), close: async () => {} };
      fakeNow = base + 100;
      await owner.observeNative();
      fakeNow = base + 200;
      await owner.close();
      const afterFail = mem.get('team--digest');
      // 确认为真实 R9-1 形态：仅有旧版字段（accepted + pausedAt），无 lastStateAt/closedAt。
      assert.equal(afterFail.pausedAt, base + 100);
      assert.equal(afterFail.lastStateAt, undefined);
      assert.equal(afterFail.closedAt, undefined);
      assert.equal(legacyTaskRecord.safeParse(afterFail).success, true);

      let down = downgradeTaskRecord(afterFail, { now: base + 300 });
      assert.equal(down.since, base + 300, 'R9-1：必须将 since 保守推进至降级时刻，绝不原样跳过');
      assert.equal(down.pausedAt, base + 300);
      // 同一时刻重复降级保持幂等。
      assert.deepEqual(downgradeTaskRecord(down, { now: base + 300 }), down, '已完成保守降级的记录在同一时刻幂等');
      // 旧版首次恢复后继续暂停/恢复 205 次（挤掉 [300, 400)），新版期间的 m150/m250 仍永不可读！
      down = legacyToggle(down, 'active', base + 400);
      for (let i = 0; i < 205; i += 1) {
        const pAt = base + 1000 + i * 20;
        down = legacyToggle(down, 'paused', pAt);
        down = legacyToggle(down, 'active', pAt + 10);
      }
      assert.equal(legacyCanRead(down, base + 150, laterToday), false, 'R9-1：m150 经旧版 205 次恢复后仍不可读');
      assert.equal(legacyCanRead(down, base + 250, laterToday), false, 'R9-1：m250 经旧版 205 次恢复后仍不可读');
      assert.equal(legacyCanRead(down, base + 20_000, laterToday), true, '恢复后新对话仍可读');
    } finally {
      Date.now = realNow;
    }
  }
});

test('精简写盘：无关原生任务变更触发 schedule/changed 不再重写活动扩展任务的 lastStateAt；本任务变更与异常重启暂停保护完全保留', async t => {
  const { ExtensionTaskOwner } = await import('../features/automation/extension-tasks.js');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-ext-writes-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  t.after(() => { Date.now = realNow; });

  const todayMs = realNow();
  const d1 = beijingDate(todayMs - 2 * dayMs);
  const base = dayStart(d1) + 10_000;
  const msg = (seq, time, text) => ({ seq, time, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } });
  const workEvents = [msg(0, base + 50, 'm50'), msg(1, base + 150, 'm150'), msg(2, base + 350, 'm350')];

  const map = new Map([['team--digest', { sessionId: 'task-sess', taskId: 'tid-1', package: 'dsh-fixture-team', since: base, accepted: true }]]);
  let updates = 0, failWrite = false;
  const table = {
    get: k => map.get(k),
    entries: () => map.entries(),
    keys: () => map.keys(),
    async put(k, v) { if (failWrite) throw new Error('磁盘只读'); map.set(k, structuredClone(v)); },
    async update(k, fn) {
      if (failWrite) throw new Error('磁盘只读');
      updates += 1;
      const next = fn(structuredClone(map.get(k)));
      map.set(k, structuredClone(next));
      return next;
    },
    async delete(k) { if (failWrite) throw new Error('磁盘只读'); map.delete(k); },
  };

  let extTask = { id: 'tid-1', sessionId: 'task-sess', status: 'active', updatedAt: '2026-10-10T00:00:00.000Z' };
  let unrelatedTask = { id: 'tid-other', sessionId: 'other-sess', status: 'active', updatedAt: '2026-10-10T00:00:00.000Z' };
  const makeOwnerEnv = () => {
    const entry = { owner: 'team/digest', id: 'digest', feature: { id: 'team', package: 'dsh-fixture-team' }, content: { ...digest, readSessions: true } };
    const closing = new AbortController();
    const ctx = { get: name => (name === 'storageDomain' || name === 'profileContext') ? {} : undefined };
    const host = {
      ctx, closing,
      host: {
        tasks: { list: () => [entry], live: o => o === 'team/digest' ? entry : undefined, report() {}, reportRun: () => true },
        profileDirectory: async () => root,
      },
      automation: { dependencies: { schedule: () => ({ catalog: async () => [{ ...extTask }, { ...unrelatedTask }] }) } },
      modelReady: () => true,
    };
    const owner = new ExtensionTaskOwner(host);
    owner.domain = { signal: closing.signal, get: async () => ({ tasks: table }), close: async () => {} };
    const core = new WhalewingCore(path.join(root, `vault-${Math.random().toString(36).slice(2)}`), {
      skillsRoot: path.join(root, 'skills'),
      listSessions: async () => [{ header: { id: 'work', cwd: root, createdAt: base - 1000 } }],
      readSession: async () => ({ session: { id: 'work', cwd: root, createdAt: base - 1000 }, inheritedEventCount: 0, events: structuredClone(workEvents) }),
      automationIdentity: async id => id === 'task-sess' ? 'extension' : null,
      automationClaim: async id => ({ purpose: id === 'task-sess' ? 'extension' : null, owner: id === 'task-sess' ? 'team/digest' : null }),
      readProjection: async id => ({ asOfSeq: 0, values: { whalewingAutomation: id === 'task-sess' ? 'extension' : null, sessionListMetadata: { blank: false, lastPromptAt: base + 400 } } }),
      extensionTask: (o, sig) => owner.progress(o, sig),
      extensionTaskDone: (o, date, sig) => owner.markDay(o, date, sig),
    });
    const readTexts = async () => (await core.execute({ action: 'day_read', sessionId: 'work', date: d1 }, { kind: 'model', agent: { session: { id: 'task-sess' } } })).events.map(e => e.text);
    return { owner, core, readTexts };
  };

  // 1) 首次观测（历史记录缺 lastStateAt）：写入 1 次初始化 lastStateAt 与 nativeUpdatedAt。
  const env1 = makeOwnerEnv();
  fakeNow = base + 10;
  await env1.owner.observeNative();
  assert.equal(updates, 1);
  assert.equal(map.get('team--digest').lastStateAt, base + 10);

  // 2) 无关原生任务连续变更 5 次并触发 schedule/changed（时钟不断推进）：活动扩展任务写盘次数严格为 0！
  for (let i = 1; i <= 5; i += 1) {
    unrelatedTask = { ...unrelatedTask, status: i % 2 ? 'paused' : 'active', updatedAt: `2026-10-10T00:0${i}:00.000Z` };
    fakeNow = base + 10 + i * 10;
    await env1.owner.observeNative();
  }
  assert.equal(updates, 1, '无关原生任务多次触发 schedule/changed 不得重写活动扩展任务记录');
  assert.equal(map.get('team--digest').lastStateAt, base + 10, '无关变化不无谓推进 lastStateAt');

  // 3) 本扩展任务自身发生送达/编辑（nativeUpdatedAt 改变）：立即写盘 1 次推进 lastStateAt。
  extTask = { ...extTask, updatedAt: '2026-10-10T01:00:00.000Z' };
  fakeNow = base + 80;
  await env1.owner.observeNative();
  assert.equal(updates, 2, '本任务自身 updatedAt 变化立即写盘更新');
  assert.equal(map.get('team--digest').lastStateAt, base + 80);

  // 4) 紧接着暂停并模拟写盘失败，随后进程异常重启再恢复：由于保留了保守的 lastStateAt=80，暂停期间的 m150 仍绝不放出！
  failWrite = true;
  extTask = { ...extTask, status: 'paused', updatedAt: '2026-10-10T01:05:00.000Z' };
  fakeNow = base + 100;
  await env1.owner.observeNative();
  await env1.owner.close();
  await env1.core.dispose();

  failWrite = false;
  extTask = { ...extTask, status: 'active', updatedAt: '2026-10-10T01:10:00.000Z' };
  const env2 = makeOwnerEnv();
  fakeNow = base + 300;
  await env2.owner.observeNative();
  fakeNow = todayMs;
  const texts = await env2.readTexts();
  assert.equal(texts.includes('m150'), false, `精简写盘后异常重启仍须保护暂停期 m150：${texts}`);
  assert.equal(texts.includes('m350'), true);
  // 正常关闭仍推进 closedAt；第二次冷启动清除 closedAt 并写入新的 lastStateAt，之后无关原生任务变化写盘次数仍为 0。
  fakeNow = base + 400;
  await env2.owner.close();
  assert.equal(map.get('team--digest').closedAt, base + 400);
  await env2.core.dispose();

  const updatesBeforeCold = updates;
  const env3 = makeOwnerEnv();
  fakeNow = base + 500;
  await env3.owner.observeNative();
  assert.equal(updates, updatesBeforeCold + 1, '正常关闭后的下一次冷启动必须落盘清除 closedAt');
  assert.equal(map.get('team--digest').closedAt, undefined, '冷启动后必须清除 closedAt');
  assert.equal(map.get('team--digest').lastStateAt, base + 500);
  unrelatedTask = { ...unrelatedTask, status: 'paused', updatedAt: '2026-10-10T02:00:00.000Z' };
  fakeNow = base + 550;
  await env3.owner.observeNative();
  assert.equal(updates, updatesBeforeCold + 1, '第二次冷启动后无关原生任务变更仍不得重写活动扩展任务');
  await env3.core.dispose();
});
