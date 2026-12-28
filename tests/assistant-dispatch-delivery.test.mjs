import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy';
import { managementHarness } from './assistant-management-fixture.mjs';
import { DispatchBook, dispatchDomain } from '../features/assistant/dispatch.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const injections = agent => agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'whalewing-dispatch');
const textOf = event => event.data.content.map(part => part.text ?? '').join('\n');

async function setup(t) {
  const h = await managementHarness(t);
  await h.ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' });
  await h.run({ expertId: 'manager' });
  // 派工记录本要等存储异步打开。等服务真的注册，而不是猜一次 setImmediate 后就准备好。
  const book = await new Promise(resolve => {
    h.ctx.inject(['whalewingDispatches'], scope => resolve(scope.whalewingDispatches.book));
  });
  const manager = async id => {
    const agent = await h.create(id);
    await h.run({ expertId: 'manager' }, agent);
    await tick();
    return agent;
  };
  const task = async (id, from = h.agent) => {
    const agent = await h.create(id);
    await h.run({ expertId: 'development' }, agent);
    await h.ctx.whalewingDispatches.start({ task: agent, sessionId: id, expert: { id: 'development', name: '研发专家' }, title: id, from: from.session.id, draft: '合成派工输入' });
    await agent.whenIdle();
    assert.equal(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end').data.reason.kind, 'completed');
    return agent;
  };
  const turn = async (agent = h.agent) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '合成询问' }] }));
    await agent.whenIdle();
    await tick();
    return agent.session.snapshotEvents().findLast(event => event.type === 'turn/end');
  };
  const reported = async id => {
    for (let wait = 0; wait < 300 && book.table.get(id).reported === null; wait++) await new Promise(resolve => setTimeout(resolve, 10));
    return book.table.get(id).reported;
  };
  return { ...h, book, manager, task, turn, reported };
}

test('rc.5 在派工上下文入日志之前失败：不确认结果，下个成功轮才确认且不重复', async t => {
  const h = await setup(t);
  await h.task('task-a');
  const stop = h.ctx.on('agent/request', async ({ agent }, next) => {
    if (agent === h.agent) throw new Error('synthetic prepare failure');
    return next();
  });
  assert.equal((await h.turn()).data.reason.kind, 'error');
  assert.equal(injections(h.agent).length, 0);
  assert.equal(h.book.table.get('task-a').reported, null, '未被宿主接纳的摘要仍待汇报');
  stop();
  assert.equal((await h.turn()).data.reason.kind, 'completed');
  assert.match(textOf(injections(h.agent)[0]), /task-a/);
  assert.equal(await h.reported('task-a'), 'completed');
  await h.turn();
  assert.equal(injections(h.agent).length, 1);
});

test('rc.5 摘要入日志且已有回复但整轮失败：不确认，下一轮再次带入', async t => {
  const h = await setup(t);
  await h.task('task-a');
  const stop = h.ctx.on('agent/turn-stopping', ({ agent }) => {
    if (agent === h.agent) throw new Error('synthetic stop failure');
  });
  assert.equal((await h.turn()).data.reason.kind, 'error');
  assert.equal(injections(h.agent).length, 1);
  assert.ok(h.agent.session.snapshotEvents().some(event => event.type === 'assistant/message'));
  assert.equal(h.book.table.get('task-a').reported, null);
  stop();
  await h.turn();
  assert.equal(injections(h.agent).length, 2);
  assert.equal(await h.reported('task-a'), 'completed');
});

test('两段小鲸会话各自汇报自己的派工，读结果工具也校验来源', async t => {
  const h = await setup(t);
  const other = await h.manager('manager-b');
  await h.task('task-a');
  await h.task('task-b', other);
  await h.turn(other);
  const shown = textOf(injections(other)[0]);
  assert.match(shown, /task-b/);
  assert.doesNotMatch(shown, /task-a/);
  const requested = h.adapter.requests.at(-1).messages.filter(message => message.source.kind === 'whalewing-dispatch');
  assert.equal(requested.length, 1);
  assert.equal(requested[0].content[0].text, shown, '核对真实适配器收到的模型输入，而不只看会话日志');
  assert.equal(h.book.table.get('task-a').reported, null);
  assert.equal(await h.reported('task-b'), 'completed');
  const tool = h.ctx.tools.get('whalewing_handoff_result', other);
  await assert.rejects(tool.execute({ sessionId: 'task-a' }, { agent: other, signal: new AbortController().signal }), { code: 'DISPATCH' });
  assert.match(await tool.execute({ sessionId: 'task-b' }, { agent: other, signal: new AbortController().signal }), /task-b/);
  await h.turn();
  assert.match(textOf(injections(h.agent)[0]), /task-a/);
  assert.doesNotMatch(textOf(injections(h.agent)[0]), /task-b/);
});

test('完成摘要查询中助手退出：迟到查询不确认派工结果', async t => {
  const h = await setup(t);
  await h.task('task-a');
  const readSession = h.book.readSession;
  let unblock;
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { unblock = resolve; });
  h.book.readSession = async id => { entered(); await pending; return readSession(id); };
  const turn = h.turn();
  await ready;
  await h.mounted.service.registry.bases.get('assistant').fiber.dispose();
  unblock();
  await turn;
  assert.equal(injections(h.agent).length, 0);
  const reopened = await h.ctx.storageDomain.open(dispatchDomain);
  assert.equal(reopened.table('dispatches').get('task-a').reported, null);
  await reopened.close();
});

test('rc.5 已注入但流式回复被用户中断：未确认结果重开存储后仍会提醒', async t => {
  const h = await setup(t);
  await h.task('task-a');
  h.adapter.stream = async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: '尚未说完' };
    h.agent.cancel({ kind: 'user' });
    yield { type: 'finish', reason: { kind: 'stop' } };
  };
  assert.equal((await h.turn()).data.reason.kind, 'aborted');
  assert.equal(injections(h.agent).length, 1);
  assert.ok(h.agent.session.snapshotEvents().some(event => event.type === 'assistant/message' && event.data.interrupted));
  assert.equal(h.book.table.get('task-a').reported, null);
  await h.mounted.service.registry.bases.get('assistant').fiber.dispose();
  const domain = await h.ctx.storageDomain.open(dispatchDomain);
  try {
    const reopened = new DispatchBook(domain.table('dispatches'), id => h.ctx.sessionQuery.readSession(id));
    assert.match((await reopened.digest(h.agent.session.id)).text, /task-a/);
  } finally { await domain.close(); }
});

test('rc.5 completed 但没有可见回复：不确认；上下文被后续中间件撤掉也不确认', async t => {
  const h = await setup(t);
  await h.task('task-a');
  const stream = h.adapter.stream;
  h.adapter.stream = async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; };
  assert.equal((await h.turn()).data.reason.kind, 'completed');
  assert.equal(injections(h.agent).length, 1);
  assert.equal(h.book.table.get('task-a').reported, null);
  h.adapter.stream = stream;
  const stop = h.ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    return { ...decision, messages: decision.messages.filter(message => message.source.kind !== 'whalewing-dispatch') };
  }, { prepend: true });
  assert.equal((await h.turn()).data.reason.kind, 'completed');
  assert.equal(injections(h.agent).length, 1);
  assert.equal(h.book.table.get('task-a').reported, null);
  stop();
  await h.turn();
  assert.equal(await h.reported('task-a'), 'completed');
});

test('rc.5 注入后专家新一轮做完：本轮不确认新结果，下轮重新带入', async t => {
  const h = await setup(t);
  const task = await h.task('task-a');
  const stop = h.ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (agent !== h.agent) return;
    task.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '合成追加任务' }] }));
    await task.whenIdle();
  });
  await h.turn();
  stop();
  assert.equal(h.book.table.get('task-a').reported, null);
  await h.turn();
  assert.equal(injections(h.agent).length, 2);
  assert.equal(await h.reported('task-a'), 'completed');
});

test('读结果工具拒收别的会话和过期任务，不通过查询消耗待汇报结果', async t => {
  const h = await setup(t);
  const other = await h.manager('manager-b');
  await h.task('task-a');
  const exec = agent => ({ agent, signal: new AbortController().signal });
  const mine = h.ctx.tools.get('whalewing_handoff_result', h.agent);
  const theirs = h.ctx.tools.get('whalewing_handoff_result', other);
  await assert.rejects(theirs.execute({ sessionId: 'task-a' }, exec(other)), { code: 'DISPATCH' });
  assert.match(await mine.execute({ sessionId: 'task-a' }, exec(h.agent)), /done/);
  assert.equal(h.book.table.get('task-a').reported, null);
  const old = h.book.table.get('task-a');
  await h.book.table.put('task-a', { ...old, createdAt: Date.now() - 8 * 24 * 3600 * 1000 });
  await assert.rejects(mine.execute({ sessionId: 'task-a' }, exec(h.agent)), { code: 'DISPATCH' });
});

test('上下文被下游改写但保留消息标识：不确认未完整送入的任务清单', async t => {
  const h = await setup(t);
  await h.task('task-a');
  const stop = h.ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next();
    return { ...decision, messages: decision.messages.map(message => message.source.kind === 'whalewing-dispatch' ? { ...message, content: [{ type: 'text', text: '合成删减后的上下文' }] } : message) };
  }, { prepend: true });
  await h.turn();
  assert.equal(textOf(injections(h.agent)[0]), '合成删减后的上下文');
  assert.equal(h.book.table.get('task-a').reported, null);
  stop();
  await h.turn();
  assert.equal(await h.reported('task-a'), 'completed');
});

test('原生保存本轮回复失败或确认写入失败：保留待汇报并允许下一轮重试', async t => {
  const h = await setup(t);
  await h.task('task-a');
  const flush = h.ctx.sessions.flush;
  h.ctx.sessions.flush = async session => session === h.agent.session ? false : flush.call(h.ctx.sessions, session);
  await h.turn();
  assert.equal(h.book.table.get('task-a').reported, null);
  h.ctx.sessions.flush = flush;
  const put = h.book.table.put;
  let attempted;
  const failed = new Promise(resolve => { attempted = resolve; });
  h.book.table.put = async (_id, row) => {
    assert.equal(row.reported, 'completed');
    attempted();
    throw new Error('synthetic confirmation write failure');
  };
  await h.turn();
  await failed;
  assert.equal(h.book.table.get('task-a').reported, null);
  h.book.table.put = put;
  await h.turn();
  assert.equal(await h.reported('task-a'), 'completed');
  assert.equal(injections(h.agent).length, 3);
});
