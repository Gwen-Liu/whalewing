import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchProjection, dispatchRecord, foldDispatch, latestReply, DispatchBook, replyLimit } from '../features/assistant/dispatch.js';
import { registerHandoffView } from '../features/assistant/handoff-view.js';

const mark = (commandId = 'c1', title = '整理需求文档', from = 'assistant-1') => [
  { type: 'command/run', data: { name: 'whalewing-dispatch', commandId, args: JSON.stringify({ title, from }) } },
  { type: 'command/done', data: { commandId, kind: 'success', text: '{}' } },
];
const reply = text => ({ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } });
const end = kind => ({ type: 'turn/end', data: { reason: { kind } } });

test('派工进度从任务会话自己的记录算：开工、等审批、做完，留下最后一条回复的开头', () => {
  assert.equal(foldDispatch([{ type: 'turn/start' }, reply('普通会话'), end('completed')]), null, '没登记过的会话不算派工');
  const events = [...mark(), { type: 'turn/start' }];
  assert.deepEqual(foldDispatch(events), { title: '整理需求文档', from: 'assistant-1', status: 'running', reply: '', turns: 1 });
  events.push({ type: 'approval/asked' });
  assert.equal(foldDispatch(events).status, 'waiting');
  events.push({ type: 'approval/decided' }, reply('第一段'), reply('需求文档写好了，在 docs/需求.md'), end('completed'));
  assert.deepEqual(foldDispatch(events), { title: '整理需求文档', from: 'assistant-1', status: 'completed', reply: '需求文档写好了，在 docs/需求.md', turns: 1 });
  for (const [kind, status] of [['error', 'error'], ['aborted', 'interrupted'], ['interrupted', 'interrupted'], ['max-tokens', 'incomplete'], ['something-new', 'unknown']]) {
    assert.equal(foldDispatch([...mark(), { type: 'turn/start' }, end(kind)]).status, status, kind);
  }
  const long = '长'.repeat(replyLimit + 50);
  assert.equal([...foldDispatch([...mark(), { type: 'turn/start' }, reply(long)]).reply].length, replyLimit + 1);
  // 坏的登记、失败的登记不算；第二次登记不覆盖第一次。
  assert.equal(foldDispatch([{ type: 'command/run', data: { name: 'whalewing-dispatch', commandId: 'x', args: '{' } }, { type: 'command/done', data: { commandId: 'x', kind: 'success' } }]), null);
  assert.equal(foldDispatch([mark()[0], { type: 'command/done', data: { commandId: 'c1', kind: 'error' } }]), null);
  assert.equal(foldDispatch([...mark('a', '第一件'), ...mark('b', '第二件')]).title, '第一件');
  assert.equal(dispatchProjection.wire.view(dispatchProjection.init()), null);
});

test('派工记录与专家任务登记来源不一致时，不把回复交给任一方，也不确认上一轮的摘要', async () => {
  const item = { sessionId: 'task', expertId: 'development', expertName: '研发专家', title: '任务', from: 'a', createdAt: 1, reported: null };
  const rows = new Map([['task', item]]);
  let events = [...mark('c', '任务', 'a'), { type: 'turn/start' }, reply('甲的交付'), end('completed')];
  const book = new DispatchBook({ get: id => rows.get(id), keys: () => rows.keys(), put: async (id, row) => rows.set(id, row) }, async () => ({ events }), () => 2);
  const { receipt } = await book.digest('a');
  assert.equal(receipt.length, 1);
  events = [...mark('c', '任务', 'b'), { type: 'turn/start' }, reply('乙的交付'), end('completed')];
  await book.confirm(receipt, new AbortController().signal);
  assert.equal(rows.get('task').reported, null);
  for (const from of ['a', 'b']) {
    assert.equal(await book.result('task', from), null);
    assert.equal((await book.digest(from)).text, '');
  }
  events = [{ type: 'turn/start' }, reply('未登记任务的回复'), end('completed')];
  assert.equal(await book.result('task', 'a'), null);
});

test('完整回复只取最近一轮；记录本每轮列还在做的，做完的只列一次，七天前的不列', async () => {
  const events = [...mark(), { type: 'turn/start' }, reply('旧的一轮'), end('completed'), { type: 'turn/start' }, reply('新的一轮'), reply('补充'), end('completed')];
  assert.equal(latestReply(events), '新的一轮\n\n补充');
  const rows = new Map();
  const table = { get: id => rows.get(id), keys: () => rows.keys(), put: async (id, value) => { rows.set(id, value); } };
  const logs = { a: [...mark('1', '甲', 'x'), { type: 'turn/start' }], b: [...mark('2', '乙', 'x'), { type: 'turn/start' }, reply('乙做完了'), end('completed')], old: [...mark('3', '丙', 'x'), { type: 'turn/start' }] };
  let now = 1_000_000_000_000;
  const book = new DispatchBook(table, async id => ({ events: logs[id] }), () => now);
  await book.record({ sessionId: 'old', expertId: 'data', expertName: '数据专家', title: '丙', from: 'x' });
  now += 8 * 24 * 3600 * 1000;
  await book.record({ sessionId: 'a', expertId: 'development', expertName: '研发专家', title: '甲', from: 'x' });
  await book.record({ sessionId: 'b', expertId: 'writing', expertName: '写作专家', title: '乙', from: 'x' });
  const first = await book.digest('x');
  assert.match(first.text, /- 研发专家 · 甲（标识 a）：正在做。/);
  assert.match(first.text, /- 写作专家 · 乙（标识 b）：做完了。交付开头：乙做完了/);
  assert.doesNotMatch(first.text, /丙/);
  assert.equal(rows.get('b').reported, null);
  assert.match((await book.digest('x')).text, /写作专家/, '未确认前仍会列出');
  await book.confirm(first.receipt, new AbortController().signal);
  const second = await book.digest('x');
  assert.match(second.text, /研发专家 · 甲/);
  assert.doesNotMatch(second.text, /写作专家/);
  logs.a.push({ type: 'approval/asked' });
  assert.match((await book.digest('x')).text, /甲（标识 a）：在等员工审批/);
  assert.deepEqual((await book.result('b', 'x')).reply, '乙做完了');
  assert.equal(await book.result('不存在', 'x'), null);
  assert.equal(await book.result('b', 'other'), null);
  assert.equal(await book.result('old', 'x'), null);
});

test('派出去的卡片只占一行，按任务的实时进度显示，按钮到专家团队页中间那栏打开任务', () => {
  const registered = [];
  const react = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), useSyncExternalStore: (_subscribe, read) => read() };
  const ctx = { locale: { resolveText: value => value.zh }, slots: { inject: (_name, fn) => fn(), register: (options, Component) => { registered.push({ options, Component }); return () => {}; } }, get: () => undefined };
  let live = null;
  const calls = [];
  const api = { checkSession: id => calls.push(['check', id]), open: id => calls.push(['open', id]), showTask: id => calls.push(['showTask', id]), notify: text => calls.push(['notify', text]), subscribeSessions: () => () => {}, dispatchStatus: () => live, showExperts() {}, experts: () => ({ experts: [{ id: 'requirements', name: '产品专家' }] }) };
  registerHandoffView(ctx, { React: react, Avatar: 'Avatar' }, api);
  const Row = registered[0].Component;
  assert.deepEqual(registered.map(item => item.options.key), ['whalewing_handoff', 'whalewing_expert_edit', 'whalewing_expert_schedule']);
  const meta = { sessionId: 'task-1', expertId: 'requirements', expertName: '产品专家', title: '整理需求文档', draft: '【小鲸交接】整理需求文档', started: true };
  const render = () => {
    const outer = Row({ phase: 'result', block: { kind: 'result', call: { argsRaw: '{}' }, isError: false, content: [], meta } });
    return outer.type({ ...outer.props });
  };
  const nodes = tree => !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)];
  const textOf = tree => nodes(tree).flatMap(node => (node.props.children ?? []).filter(child => typeof child === 'string')).join('');
  assert.match(textOf(render()), /已委派给产品专家（结果未知）：整理需求文档/);
  live = { title: '整理需求文档', from: 'a', status: 'running', reply: '', turns: 1 };
  assert.match(textOf(render()), /产品专家进行中：整理需求文档/);
  live = { ...live, status: 'waiting' };
  const waiting = render();
  assert.match(textOf(waiting), /产品专家待审批/);
  const approve = nodes(waiting).find(node => node.type === 'button');
  assert.equal(approve.props.children[0], '去审批');
  approve.props.onClick();
  assert.deepEqual(calls, [['check', 'task-1'], ['showTask', 'task-1']]);
  assert.ok(nodes(waiting).some(node => node.type === 'Avatar' && node.props.expert.id === 'requirements'), '带专家头像');
  live = { ...live, status: 'completed', reply: '需求文档写好了\n在 docs/需求.md' };
  const done = render();
  assert.match(textOf(done), /产品专家已完成：整理需求文档/);
  assert.equal(nodes(done).some(node => node.type === 'details'), false, '交付和交接说明不在小鲸对话里展开，到专家团队页中间那栏看');
  // 专家改名后仍按不变的 expertId 匹配头像，不丢失。
  api.experts = () => ({ experts: [{ id: 'requirements', name: '产品负责人（改名）' }] });
  assert.ok(nodes(render()).some(node => node.type === 'Avatar' && node.props.expert.id === 'requirements'), '改名后仍按 expertId 找到头像');
});

test('员工在审批里点了拒绝：三张卡片都说“你没有批准”，不把给模型看的英文原话给员工', () => {
  const registered = [];
  const react = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), useSyncExternalStore: (_subscribe, read) => read() };
  const ctx = { locale: { resolveText: value => value.zh }, slots: { inject: (_name, fn) => fn(), register: (options, Component) => { registered.push({ options, Component }); return () => {}; } }, get: () => undefined };
  registerHandoffView(ctx, { React: react, Avatar: 'Avatar' }, { subscribeSessions: () => () => {}, dispatchStatus: () => null, experts: () => ({ experts: [] }) });
  const nodes = tree => !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)];
  const textOf = tree => nodes(tree).flatMap(node => (node.props.children ?? []).filter(child => typeof child === 'string')).join('');
  // DSH 沙箱被拒时抛的原话（2026-11-14 真模型手测时的工具结果）。
  const rejected = subject => ({ kind: 'result', call: { argsRaw: JSON.stringify({ title: '修复导出乱码', name: '周报整理员' }) }, isError: true, content: [{ type: 'text', text: `Error: the user rejected escalating this ${subject} to "danger-full-access"; it stays denied, so stop and explain instead of working around it` }] });
  const [handoff, edit, schedule] = registered.map(item => item.Component);
  const cases = [[handoff, '鲸翼派工', '你没有批准，没有交给专家'], [edit, '鲸翼专家', '你没有批准，专家没有保存'], [schedule, '鲸翼定时任务', '你没有批准，定时任务未创建']];
  for (const [Row, subject, expected] of cases) {
    const shown = Row({ phase: 'result', block: rejected(subject) });
    assert.equal(textOf(shown), expected);
    assert.equal(shown.props['data-state'], 'declined');
  }
  // 别的失败照旧写原因。
  const other = edit({ phase: 'result', block: { kind: 'result', call: { argsRaw: '{}' }, isError: true, content: [{ type: 'text', text: 'Error: 名字和已有专家重复' }] } });
  assert.equal(textOf(other), '专家没有保存：名字和已有专家重复');
});

test('digest 优先带未确认的结束结果：最多 12 条、保留遗漏数量，临时读取失败不锁死 unknown，过期记录会被清理', async () => {
  const rows = new Map();
  const table = {
    get: id => rows.get(id),
    keys: () => [...rows.keys()],
    put: async (id, value) => { rows.set(id, value); },
    delete: async id => { rows.delete(id); },
  };
  let now = 1_700_000_000_000;
  let failTransient = true;
  const logs = {};
  const book = new DispatchBook(table, async id => {
    if (id === 'transient' && failTransient) throw new Error('disk busy');
    return { events: logs[id] };
  }, () => now);
  // 过期条目
  await book.record({ sessionId: 'expired', expertId: 'writing', expertName: '写作专家', title: '过期任务', from: 'x' });
  logs.expired = [...mark('e', '过期任务', 'x'), { type: 'turn/start' }, end('completed')];
  now += 8 * 24 * 3600 * 1000;
  // 临时读取失败条目
  await book.record({ sessionId: 'transient', expertId: 'research', expertName: '研究专家', title: '临时抖动', from: 'x' });
  logs.transient = [...mark('t', '临时抖动', 'x'), { type: 'turn/start' }, reply('恢复后可读'), end('completed')];
  // 超过 12 条已完成任务（共 14 条）
  for (let i = 1; i <= 14; i++) {
    now += 1000;
    const id = `done-${i}`;
    await book.record({ sessionId: id, expertId: 'development', expertName: '研发专家', title: `任务${i}`, from: 'x' });
    logs[id] = [...mark(`c-${i}`, `任务${i}`, 'x'), { type: 'turn/start' }, reply(`交付${i}`), end('completed')];
  }
  const first = await book.digest('x');
  assert.equal(rows.has('expired'), false, '超过 7 天的过期记录应自动清理');
  assert.equal(rows.get('transient').reported, null, '临时读取失败不能永久标成 unknown');
  assert.equal(rows.get('done-1').reported, null, '只准备摘要不确认');
  assert.equal(rows.get('done-14').reported, null, '未展示的条目不提前确认');
  assert.match(first.text, /任务1（/);
  assert.doesNotMatch(first.text, /任务14/);
  assert.match(first.text, /另有 3 件未列出/);
  await book.confirm(first.receipt, new AbortController().signal);
  assert.equal(rows.get('done-1').reported, 'completed');
  assert.equal(rows.get('done-14').reported, null);
  // 下一次补上未展示的结果及恢复可读的记录。
  failTransient = false;
  const second = await book.digest('x');
  assert.match(second.text, /临时抖动.*恢复后可读/);
  assert.match(second.text, /任务13（/);
  assert.match(second.text, /任务14（/);
});

test('旧 reported 记录保持原格式和状态，别的来源与过期结果不会被读取', async () => {
  const legacy = { sessionId: 'legacy', expertId: 'development', expertName: '研发专家', title: '已汇报', from: 'a', createdAt: 10, reported: 'completed' };
  assert.deepEqual(dispatchRecord.parse(legacy), legacy);
  const rows = new Map([['legacy', legacy], ['other', { ...legacy, sessionId: 'other', from: 'b', reported: null }], ['expired', { ...legacy, sessionId: 'expired', createdAt: -8 * 24 * 3600 * 1000 }]]);
  const read = [];
  const book = new DispatchBook({ get: id => rows.get(id), keys: () => rows.keys(), put: async (id, row) => rows.set(id, row), delete: async id => rows.delete(id) }, async id => {
    read.push(id);
    return { events: [...mark('c', '已汇报', 'a'), { type: 'turn/start' }, reply('已完成'), end('completed')] };
  }, () => 10);
  assert.equal(await book.result('other', 'a'), null);
  assert.equal(await book.result('expired', 'a'), null);
  assert.deepEqual(read, []);
  assert.equal((await book.digest('a')).text, '');
  assert.deepEqual(read, ['legacy']);
  assert.deepEqual(rows.get('legacy'), legacy);
  await assert.rejects(book.digest(), /派工摘要需要来源会话/);
});

test('摘要准备后才完成的任务下轮带入，多个未知记录不挤掉结束结果', async () => {
  const rows = new Map(), logs = {};
  const book = new DispatchBook({ get: id => rows.get(id), keys: () => rows.keys(), put: async (id, row) => rows.set(id, row) }, async id => ({ events: logs[id] }), () => 1);
  for (let i = 0; i < 15; i++) await book.record({ sessionId: `unknown-${i}`, expertId: 'development', expertName: '研发专家', title: `未知${i}`, from: 'a' });
  await book.record({ sessionId: 'late', expertId: 'development', expertName: '研发专家', title: '稍后完成', from: 'a' });
  logs.late = [...mark('c', '稍后完成', 'a'), { type: 'turn/start' }];
  const first = await book.digest('a');
  assert.match(first.text, /稍后完成.*正在做/);
  assert.equal(first.receipt.length, 0, '进行中和未读到的都不进入完成确认');
  logs.late.push(reply('迟到交付'), end('completed'));
  await book.confirm(first.receipt, new AbortController().signal);
  const second = await book.digest('a');
  assert.match(second.text, /稍后完成.*迟到交付/);
  assert.match(second.text, /另有 4 件未列出/);
  assert.equal(second.receipt.length, 1);
  await book.confirm(second.receipt, new AbortController().signal);
  assert.equal(rows.get('late').reported, 'completed');
  assert.ok([...rows.values()].filter(item => item.sessionId !== 'late').every(item => item.reported === null));
});
