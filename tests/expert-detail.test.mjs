import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryLines, memoryText, expertSessions } from '../features/experts/detail.js';

test('记忆文本框一行一条：去掉空行和行首的“- ”，日期留着', () => {
  assert.deepEqual(memoryLines('- 2026-11-08 用 pnpm\n\n  不加署名  \n-  先说结论'), ['2026-11-08 用 pnpm', '不加署名', '先说结论']);
  assert.equal(memoryText(['2026-11-08 用 pnpm', '- 不加署名']), '2026-11-08 用 pnpm\n不加署名');
});

test('最近的任务只列这位专家的普通任务，不含定时任务和子代理，新的在前', () => {
  const byId = {
    a: { sessionId: 'a', updatedAt: 1, projectionValues: { whalewingExpert: { expertId: 'research' } } },
    b: { sessionId: 'b', updatedAt: 3, projectionValues: { whalewingExpert: { expertId: 'research' } } },
    c: { sessionId: 'c', updatedAt: 5, projectionValues: { whalewingExpert: { expertId: 'research' }, whalewingAutomation: 'custom' } },
    d: { sessionId: 'd', updatedAt: 6, parentSessionId: 'b', projectionValues: { whalewingExpert: { expertId: 'research' } } },
    e: { sessionId: 'e', updatedAt: 7, projectionValues: { whalewingExpert: { expertId: 'writing' } } },
  };
  assert.deepEqual(expertSessions({ byId }, 'research').map(item => item.sessionId), ['b', 'a']);
  assert.deepEqual(expertSessions({ byId }, 'research', 1).map(item => item.sessionId), ['b']);
  assert.deepEqual(expertSessions(undefined, 'research'), []);
});

test('回归 X4/R3/F2：专家详情使用真实 useDiscard（取消保稿、延迟刷新期间锁定输入框）且保存失败改稿后点旧重试提交最新稿', async () => {
  const { createExpertDetail } = await import('../features/experts/detail.js');
  const { createSharedUi } = await import('../src/shell/ui.js');
  const scopes = new Map();
  let curScope = null;
  const effects = [];
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: init => {
      const i = curScope.sIdx++;
      if (!(i in curScope.states)) curScope.states[i] = typeof init === 'function' ? init() : init;
      const box = curScope.states;
      return [box[i], v => { box[i] = typeof v === 'function' ? v(box[i]) : v; }];
    },
    useRef: init => {
      const i = curScope.rIdx++;
      if (!(i in curScope.refs)) curScope.refs[i] = { current: init };
      return curScope.refs[i];
    },
    useEffect: (fn, deps) => {
      const i = curScope.eIdx++;
      const prev = curScope.effects[i];
      if (!prev || !deps || deps.some((d, idx) => d !== prev.deps[idx])) {
        prev?.cleanup?.();
        curScope.effects[i] = { fn, deps, pending: true };
        effects.push(curScope.effects[i]);
      }
    },
    useSyncExternalStore: (_sub, snap) => snap(),
  };
  const ui = createSharedUi(React, {});
  const notices = [];
  const kit = { React, Avatar: 'Avatar', useDiscard: ui.useDiscard };
  const ExpertDetail = createExpertDetail(kit);
  const called = [], submitted = [], createdSchedules = [];
  let loadCount = 0, delayedLoad = null, failNextLoad = false, saveMode = 'conflict';
  const automation = {
    pendingAutomation: () => null,
    automationCacheIssue: () => '',
    lastRun: () => null,
    experts: () => ({ experts: [{ id: 'development', name: '研发专家' }], deleted: [] }),
    createAutomation: async (payload, resume, signal) => { createdSchedules.push({ payload, resume, aborted: Boolean(signal?.aborted) }); },
    recoverAutomation: async () => ({ catalog: { available: true, tasks: [], legacyTasks: [], issues: [] }, pending: null }),
    runAutomationNow: async () => ({ ran: true }),
    automationRuns: async () => ({ runs: [] }),
    openAutomation: async () => 'opened',
    openNativeSchedules: () => {},
  };
  const api = {
    subscribeSessions: () => () => {},
    sessionsSnapshot: () => ({ byId: {} }),
    expertMemory: async () => {
      loadCount += 1;
      if (loadCount === 1) return { path: '00-系统/专家记忆/研发专家.md', empty: false, rules: ['2026-11-08 规矩一'], progress: [], over: false, hash: 'h1', rulesHash: 'rh1', progressHash: 'ph1' };
      if (failNextLoad) { failNextLoad = false; throw new Error('读取临时失败'); }
      if (delayedLoad) await delayedLoad.promise;
      return { path: '00-系统/专家记忆/研发专家.md', empty: false, rules: ['2026-11-08 规矩一', '2026-11-09 盘上最新'], progress: [], over: false, hash: 'h2', rulesHash: 'rh2', progressHash: 'ph1' };
    },
    saveExpertMemory: async (_id, payload) => {
      submitted.push(payload);
      if (saveMode === 'conflict') throw Object.assign(new Error('记忆已被修改'), { code: 'CONFLICT' });
      if (saveMode === 'io-once') { saveMode = 'ok'; throw Object.assign(new Error('临时写入中断'), { code: 'IO' }); }
      return {
        path: '00-系统/专家记忆/研发专家.md', empty: false,
        rules: payload.rules ?? ['2026-11-08 规矩一', '2026-11-09 盘上最新'],
        progress: payload.progress ?? [],
        over: false, hash: 'h3', rulesHash: 'rh3', progressHash: 'ph1',
      };
    },
  };
  const expand = (node, key = 'root', seen = new Set()) => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((child, idx) => expand(child, `${key}/${idx}`, seen));
    if (typeof node.type === 'function') {
      const id = `${key}/${node.type.name || 'fn'}`;
      seen.add(id);
      const local = scopes.get(id) ?? { states: [], refs: [], effects: [] };
      scopes.set(id, local);
      const prev = curScope;
      curScope = { ...local, sIdx: 0, rIdx: 0, eIdx: 0 };
      const out = node.type(node.props);
      curScope = prev;
      return expand(out, id, seen);
    }
    return { ...node, props: { ...node.props, children: expand(node.props?.children, `${key}/c`, seen) } };
  };
  const render = () => {
    const seen = new Set();
    const tree = expand({
      type: ExpertDetail,
      props: {
        api, automation, expert: { id: 'development', name: '研发专家', description: '开发', skills: [] },
        t: k => k, notify: (message, options) => notices.push({ message, options }),
        onClose: () => called.push('close'),
        onEdit: () => called.push('edit'),
        onStart: () => called.push('start'),
        schedules: [],
        openSession: () => {},
        describeSchedule: () => '',
        initialTab: 'memory',
      },
    }, 'root', seen);
    for (const [id, local] of scopes) if (!seen.has(id)) { local.effects.forEach(e => e.cleanup?.()); scopes.delete(id); }
    return tree;
  };
  const flush = () => { while (effects.length) { const eff = effects.shift(); if (eff.pending) { eff.pending = false; eff.cleanup = eff.fn(); } } };
  const flat = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(flat) : [node, ...flat(node.props?.children)];
  const textOf = node => typeof node === 'string' ? node : !node || typeof node !== 'object' ? '' : Array.isArray(node) ? node.map(textOf).join('') : textOf(node.props?.children);
  const btn = (tree, label) => flat(tree).find(n => n.type === 'button' && textOf(n) === label);
  render();
  flush();
  await new Promise(setImmediate);

  // 修改记忆文本框让 dirty = true
  flat(render()).find(n => n.type === 'textarea').props.onChange({ target: { value: '2026-11-08 规矩一\n未保存的草稿' } });
  // 1) 点编辑专家：弹出真实放弃确认，点继续编辑保留草稿、不调用 onEdit
  btn(render(), 'editExpert').props.onClick();
  assert.deepEqual(called, []);
  btn(render(), '取消').props.onClick();
  assert.deepEqual(called, []);

  // 2) R3 & F2(1) & G3：保存遇 CONFLICT → 刷新失败后解锁文本框；用户再改进度后点旧失败提示的“重试”，必须先弹放弃确认（取消保稿不发读取，确认后再锁定读取）。
  await btn(render(), 'expertSaveChanges').props.onClick();
  const conflictNotice = notices.at(-1);
  assert.equal(conflictNotice?.options?.action?.label, 'refresh');
  conflictNotice.options.action.run();
  btn(render(), '取消').props.onClick();
  assert.equal(loadCount, 1, '取消刷新确认时不得发起读取请求');
  assert.equal(flat(render()).find(n => n.type === 'textarea').props.value, '2026-11-08 规矩一\n未保存的草稿');
  failNextLoad = true;
  conflictNotice.options.action.run();
  btn(render(), '放弃修改').props.onClick();
  await new Promise(setImmediate);
  assert.equal(loadCount, 2, '确认刷新后发起第 2 次读取并失败');
  const failedRefreshNotice = notices.at(-1);
  assert.equal(failedRefreshNotice?.options?.action?.label, 'retry');
  const boxesAfterFail = flat(render()).filter(n => n.type === 'textarea');
  assert.equal(boxesAfterFail[0].props.disabled, false, '刷新失败后文本框应恢复可写');
  assert.equal(boxesAfterFail[1].props.disabled, false, '刷新失败后进度框应恢复可写');
  boxesAfterFail[1].props.onChange({ target: { value: '2026-12-25 新写的进度' } });
  render();
  failedRefreshNotice.options.action.run();
  assert.equal(loadCount, 2, '刷新失败后再改草稿，点旧“重试”不得绕过放弃确认直接发请求');
  btn(render(), '取消').props.onClick();
  assert.equal(loadCount, 2, '取消重试刷新后保持不读取');
  assert.equal(flat(render()).filter(n => n.type === 'textarea')[1].props.value, '2026-12-25 新写的进度');
  delayedLoad = Promise.withResolvers();
  failedRefreshNotice.options.action.run();
  btn(render(), '放弃修改').props.onClick();
  const duringRefresh = render();
  assert.equal(flat(duringRefresh).find(n => n.type === 'textarea').props.disabled, true, '确认刷新等待加载期间必须锁定输入框');
  assert.equal(btn(duringRefresh, 'loading').props.disabled, true, '刷新加载期间保存按钮进入忙碌禁用态');
  delayedLoad.resolve();
  delayedLoad = null;
  await new Promise(setImmediate);
  assert.equal(loadCount, 3);
  assert.equal(flat(render()).find(n => n.type === 'textarea').props.value, '2026-11-08 规矩一\n2026-11-09 盘上最新');

  // 3) F2(2) & S2：保存遇临时 IO 失败（草稿 A），用户改为草稿 B 后点旧通知的“重试”，提交最新草稿 B；且保存直接采用返回值，不再多发一次易失败的独立读取。
  saveMode = 'io-once';
  submitted.length = 0;
  failNextLoad = true;
  const loadsBeforeSave = loadCount;
  flat(render()).find(n => n.type === 'textarea').props.onChange({ target: { value: '2026-11-08 规矩一\n2026-11-09 盘上最新\n草稿A' } });
  await btn(render(), 'expertSaveChanges').props.onClick();
  const ioNotice = notices.at(-1);
  assert.equal(ioNotice?.options?.action?.label, 'retry');
  assert.deepEqual(submitted[0].rules, ['2026-11-08 规矩一', '2026-11-09 盘上最新', '草稿A']);
  flat(render()).find(n => n.type === 'textarea').props.onChange({ target: { value: '2026-11-08 规矩一\n2026-11-09 盘上最新\n草稿B' } });
  render();
  await ioNotice.options.action.run();
  await new Promise(setImmediate);
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[1].rules, ['2026-11-08 规矩一', '2026-11-09 盘上最新', '草稿B'], '旧提示里的重试按钮必须提交当前最新草稿 B');
  assert.equal(loadCount, loadsBeforeSave, 'saveExpertMemory 已返回最新记忆时不再发多余的 expertMemory 读取');
  failNextLoad = false;
  assert.equal(flat(render()).find(n => n.type === 'textarea').props.value, '2026-11-08 规矩一\n2026-11-09 盘上最新\n草稿B');

  // 4) B13：在记忆有未保存草稿时切到定时任务页使用真实内嵌表单，记忆与定时任务两个草稿互不丢失；放弃内嵌表单只清定时任务草稿、不丢记忆草稿；离开详情时弹真实放弃确认。
  flat(render()).find(n => n.type === 'textarea').props.onChange({ target: { value: '2026-11-08 规矩一\n再改一条草稿' } });
  btn(render(), 'expertDetailTab_overview').props.onClick();
  btn(render(), 'start').props.onClick();
  assert.deepEqual(called, []);
  btn(render(), '取消').props.onClick();

  btn(render(), 'expertDetailTab_schedule').props.onClick();
  flat(render()).find(n => n.type === 'button' && n.props.className?.includes('ww-add-inline')).props.onClick();
  const form = () => flat(render()).find(n => n.type === 'section' && n.props.className?.includes('ww-kn-task-form'));
  assert.ok(form(), '点击加定时任务直接在详情内展开生产内嵌表单');
  flat(form()).find(n => n.type === 'input').props.onChange({ target: { value: '研发定时巡检' } });
  flat(form()).find(n => n.type === 'textarea').props.onChange({ target: { value: '巡检待处理事项' } });

  // 切回记忆页，记忆草稿仍在；再切回定时任务页，定时任务草稿也在。
  btn(render(), 'expertDetailTab_memory').props.onClick();
  assert.equal(flat(render()).find(n => n.type === 'textarea').props.value, '2026-11-08 规矩一\n再改一条草稿', '展开并填写定时任务草稿后不丢记忆草稿');
  btn(render(), 'expertDetailTab_schedule').props.onClick();
  assert.equal(flat(form()).find(n => n.type === 'input').props.value, '研发定时巡检', '切页回来看定时任务名称草稿仍在');
  assert.equal(flat(form()).find(n => n.type === 'textarea').props.value, '巡检待处理事项', '切页回来看定时任务指令草稿仍在');

  // 点内嵌表单「取消」→ 弹放弃确认，点取消保稿，点放弃修改只关闭定时任务表单，记忆草稿完好保留。
  btn(form(), 'cancel').props.onClick();
  btn(render(), '取消').props.onClick();
  assert.equal(flat(form()).find(n => n.type === 'input').props.value, '研发定时巡检', '取消放弃后保留定时任务草稿');
  btn(form(), 'cancel').props.onClick();
  btn(render(), '放弃修改').props.onClick();
  assert.equal(form(), undefined, '确认放弃后收起定时任务内嵌表单');
  btn(render(), 'expertDetailTab_memory').props.onClick();
  assert.equal(flat(render()).find(n => n.type === 'textarea').props.value, '2026-11-08 规矩一\n再改一条草稿', '放弃定时任务表单绝不丢失记忆草稿');
  // 关闭详情仍受记忆草稿保护。
  btn(render(), 'cancelEdit').props.onClick();
  assert.deepEqual(called, []);
  btn(render(), '放弃修改').props.onClick();
  assert.deepEqual(called, ['close']);
  assert.equal(createdSchedules.length, 0);
});
