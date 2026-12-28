import { z } from 'zod';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { Service } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { applyManagerTool } from './handoff.js';

/**
 * 小鲸派工后专家直接开工（2026-11-08 用户定，见 docs/专家团改版方案.md 第五节第 4 项）。
 * 派出去的任务会话上先执行一次 /whalewing-dispatch 记下“这是小鲸派的哪件事”，之后它的进度从这个会话自己的记录里算：
 * 开始一轮是“进行中”，等审批是“在等你审批”，一轮结束按结束原因记“做完了 / 出错了 / 被停下 / 没写完”，
 * 并留下专家最后一条回复的开头。小鲸对话里的卡片和小鲸每轮带的“派出去的事”都读这一份，不另存进度。
 */
export const dispatchCommand = 'whalewing-dispatch';
export const dispatchKey = 'whalewingDispatch';
export const dispatchStatuses = ['queued', 'running', 'waiting', 'completed', 'error', 'interrupted', 'incomplete', 'unknown'];
// 轮次结束原因来自 DSH 会话日志，和定时任务页同一套；没列出的新原因记“结果未知”。
const endings = { completed: 'completed', error: 'error', aborted: 'interrupted', interrupted: 'interrupted', 'max-tokens': 'incomplete', blocked: 'incomplete' };
export const replyLimit = 600;
const marker = z.strictObject({ title: z.string().trim().min(1).max(40), from: z.string().min(1).max(160) });
const view = z.strictObject({ title: z.string(), from: z.string(), status: z.enum(dispatchStatuses), reply: z.string(), turns: z.number().int().nonnegative() }).nullable();

export function parseDispatch(raw) {
  const value = JSON.parse(String(raw ?? '').trim());
  return marker.parse(value);
}

// 会话日志里助手消息的正文在 data.message 里（同每日记忆读会话的写法）。
const messageOf = event => event?.data?.message ?? event?.data;
const textOf = message => (Array.isArray(message?.content) ? message.content : []).filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').trim();
const clip = text => [...text].length > replyLimit ? `${[...text].slice(0, replyLimit).join('')}…` : text;

function step(state, event) {
  if (event?.type === 'command/run' && event.data?.name === dispatchCommand) {
    try { return { ...state, pending: { ...state.pending, [event.data.commandId]: parseDispatch(event.data.args) } }; }
    catch { return state; }
  }
  if (event?.type === 'command/done' && Object.hasOwn(state.pending, event.data?.commandId)) {
    const pending = { ...state.pending };
    const input = pending[event.data.commandId];
    delete pending[event.data.commandId];
    // 只认第一次成功的登记；同一个任务不会被派两次。
    if (event.data.kind !== 'success' || state.dispatch) return { ...state, pending };
    return { ...state, pending, dispatch: { ...input, status: 'queued', reply: '', turns: 0 } };
  }
  const current = state.dispatch;
  if (!current) return state;
  const next = patch => ({ ...state, dispatch: { ...current, ...patch } });
  switch (event?.type) {
    case 'turn/start': return next({ status: 'running', turns: current.turns + 1 });
    case 'approval/asked': return current.status === 'running' ? next({ status: 'waiting' }) : state;
    case 'approval/decided': return current.status === 'waiting' ? next({ status: 'running' }) : state;
    case 'assistant/message': {
      const text = textOf(messageOf(event));
      return text ? next({ reply: clip(text) }) : state;
    }
    case 'turn/end': return next({ status: endings[event.data?.reason?.kind] ?? 'unknown' });
    default: return state;
  }
}

/** 所有会话都会经过这里，只认登记过的派工任务；任何异常都保持原状态。 */
export const dispatchProjection = {
  key: dispatchKey, stateVersion: 1,
  stateSchema: z.object({ pending: z.record(z.string(), marker), dispatch: view }),
  init: () => ({ pending: {}, dispatch: null }),
  apply(state, event) {
    try { return step(state, event); }
    catch { return state; }
  },
  wire: { viewSchema: view, view: state => state.dispatch },
};

/** 派工记录：派给谁、什么事、从哪段小鲸对话派的。只记身份，进度从任务会话的投影读。 */
export const dispatchRecord = z.strictObject({ sessionId: z.string(), expertId: z.string(), expertName: z.string(), title: z.string(), from: z.string(), createdAt: z.number(), reported: z.enum(dispatchStatuses).nullable() });
export const dispatchDomain = defineDomain({ name: 'whalewing_dispatches', version: 1, tables: { dispatches: domainTable(dispatchRecord) } });

/** 从一份完整的会话记录重算派工进度（会话没加载时也能读）。 */
export function foldDispatch(events) {
  let state = dispatchProjection.init();
  for (const event of events ?? []) state = dispatchProjection.apply(state, event);
  return state.dispatch;
}

/** 专家最近一轮的完整回复（给小鲸读完整交付用），超长截断。 */
export function latestReply(events, limit = 8000) {
  let since = -1;
  const list = events ?? [];
  list.forEach((event, index) => { if (event?.type === 'turn/start') since = index; });
  const text = list.slice(Math.max(0, since)).filter(event => event?.type === 'assistant/message').map(event => textOf(messageOf(event))).filter(Boolean).join('\n\n');
  return [...text].length > limit ? `${[...text].slice(0, limit).join('')}…（后面还有，员工可以打开任务看全文）` : text;
}

const finished = new Set(['completed', 'error', 'interrupted', 'incomplete', 'unknown']);
const statusText = { queued: '已派出，还没开始', running: '正在做', waiting: '在等员工审批', completed: '做完了', error: '出错了', interrupted: '被停下了', incomplete: '没写完（输出写满）', unknown: '结果未知' };
export const dispatchStatusText = statusText;
const recentMs = 7 * 24 * 3600 * 1000;

/**
 * 派工记录本：派出去时记一笔；小鲸每一轮开头带一份很短的“派出去的事”。
 * 还在做的、等审批的每轮都列；做完的等小鲸成功回复后再确认，失败或中断时下轮仍列。七天前派的不再列。
 */
export class DispatchBook {
  constructor(table, readSession, now = () => Date.now()) {
    this.table = table;
    this.readSession = readSession;
    this.now = now;
  }
  async record(entry) {
    await this.table.put(entry.sessionId, dispatchRecord.parse({ ...entry, createdAt: this.now(), reported: null }));
  }
  async status(sessionId) {
    try { return { ok: true, value: foldDispatch((await this.readSession(sessionId))?.events) }; }
    catch { return { ok: false, value: null }; }
  }
  async result(sessionId, from) {
    const item = this.table.get(sessionId);
    if (!from || !item || item.from !== from || this.now() - item.createdAt >= recentMs) return null;
    const snapshot = await this.readSession(sessionId);
    const dispatch = foldDispatch(snapshot?.events);
    if (dispatch?.from !== from) return null;
    return { dispatch, reply: latestReply(snapshot.events) };
  }
  /** 只准备本会话这一轮要带的内容；记录本不把“准备注入”当成“成功回复”。 */
  async digest(from) {
    if (!from) throw new Error('派工摘要需要来源会话');
    const entries = [], expired = [];
    const now = this.now();
    for (const id of [...this.table.keys()]) {
      const item = this.table.get(id);
      if (!item) continue;
      if (now - item.createdAt >= recentMs) { expired.push(id); continue; }
      if (item.from === from) entries.push(item);
    }
    for (const id of expired) await this.table.delete?.(id);
    entries.sort((a, b) => a.createdAt - b.createdAt);
    const items = [];
    for (const item of entries) {
      const read = await this.status(item.sessionId);
      // 任务会话与记录本分开保存。恢复过其中一份时，不把来源不一致的任务送进模型。
      if (read.value && read.value.from !== from) continue;
      // 临时读会话失败不把状态永久标成 reported: 'unknown'，下次仍可重读真实进度。
      const status = read.ok ? (read.value?.status ?? 'unknown') : 'unknown';
      if (read.ok && finished.has(status) && item.reported === status) continue;
      const head = `- ${item.expertName} · ${item.title}（标识 ${item.sessionId}）：${statusText[status]}`;
      const line = status === 'completed' && read.value?.reply ? `${head}。交付开头：${read.value.reply.replace(/\s+/g, ' ')}` : `${head}。`;
      const terminal = read.ok && read.value && finished.has(status);
      items.push({ line, priority: terminal ? 0 : read.value ? 1 : 2, receipt: terminal ? { sessionId: item.sessionId, from, createdAt: item.createdAt, status, turns: read.value.turns } : null });
    }
    // 先给尚未确认的结束结果机会，再列进行中的；读不到的旧任务不能长期挤掉新交付。
    items.sort((a, b) => a.priority - b.priority);
    const shown = items.slice(0, 12);
    if (!shown.length) return { text: '', receipt: [] };
    const text = ['【派出去的事 · 非用户原话】下面是你交给专家的任务现在的情况，由鲸翼按那些任务的记录整理：', ...shown.map(entry => entry.line),
      ...(items.length > shown.length ? [`另有 ${items.length - shown.length} 件未列出，后续优先带入尚未汇报的结果。`] : []),
      '做完的向员工汇报，要完整交付用 whalewing_handoff_result 读；在等审批的提醒员工去那个任务里批；出错、被停下的说明情况，问员工要不要重新派。不要为同一件事再派一次。',
      '标识只用来调用 whalewing_handoff_result；跟员工说的时候用专家和任务名（员工点小鲸对话里的派工卡片就能打开任务），不要把标识写出来。'].join('\n');
    return { text, receipt: shown.flatMap(entry => entry.receipt ? [entry.receipt] : []) };
  }
  /** 只确认这轮实际带入的结果；专家期间开始新一轮或记录被替换时，保留下一轮提醒。 */
  async confirm(receipt, signal) {
    for (const entry of receipt) {
      signal.throwIfAborted();
      const read = await this.status(entry.sessionId);
      signal.throwIfAborted();
      const item = this.table.get(entry.sessionId);
      if (!item || item.from !== entry.from || item.createdAt !== entry.createdAt || this.now() - item.createdAt >= recentMs) continue;
      if (!read.ok || read.value?.from !== entry.from || read.value.status !== entry.status || read.value.turns !== entry.turns) continue;
      await this.table.put(entry.sessionId, { ...item, reported: entry.status });
    }
  }
}

const fail = message => { throw Object.assign(new Error(message), { code: 'DISPATCH' }); };

/** 派工服务：交接工具用它让专家开工，小鲸每轮用它知道派出去的事怎么样了。 */
export class Dispatches extends Service {
  constructor(ctx, book) {
    super(ctx, 'whalewingDispatches');
    this.book = book;
  }
  /** 任务已建好、选好专家后：登记“这是小鲸派的”，记一笔，再把交接说明作为第一条消息发进去。 */
  async start({ task, sessionId, expert, title, from, draft }) {
    const commands = this.ctx.get('commands'), sessions = this.ctx.get('sessions');
    const done = await commands.execute(task, `/${dispatchCommand} ${JSON.stringify({ title, from })}`, [], new AbortController().signal);
    if (done?.result.kind !== 'success') fail(done?.result.text || '派工登记没有完成');
    if (!(await sessions.flush(task.session))) fail('派工登记还没确认保存');
    await this.book.record({ sessionId, expertId: expert.id, expertName: expert.name, title, from });
    // 员工批准派工就是确认发出这条交接说明；它是员工交给专家的活，按员工的消息记。
    task.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: draft }] }));
  }
}

function resultTool(scope) {
  return defineTool({
    name: 'whalewing_handoff_result',
    description: '读一件派出去的任务现在的情况和专家最近一轮的完整回复。任务标识在【派出去的事】或交接记录里，只给这个工具用，不要写给员工看。只读，不打扰专家。',
    parameters: { sessionId: { type: 'string', required: true, description: '派出去的任务标识。' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      exec.signal.throwIfAborted();
      if (!exec.agent || scope.whalewingExperts.selectedFor(exec.agent) !== 'manager') fail('只有小鲸的主会话能读派出去的任务');
      const id = typeof args.sessionId === 'string' ? args.sessionId.trim() : '';
      const service = scope.get('whalewingDispatches');
      const result = id && service ? await service.book.result(id, exec.agent.session.id) : null;
      exec.signal.throwIfAborted();
      if (!result) fail('没有这件派出去的任务；任务标识见【派出去的事】或交接记录');
      const status = result.dispatch?.status ?? 'unknown';
      return [`「${result.dispatch?.title ?? '这件任务'}」：${statusText[status]}。`, result.reply ? `专家最近一轮的回复：\n${result.reply}` : '专家还没有回复。'].join('\n');
    },
    presentCall: args => ({ card: 'generic', title: '看派出去的任务', kind: 'read', rawInput: args }),
  });
}

/** 派工的会话投影、登记命令、记录本、每轮“派出去的事”和读结果的工具，随小鲸功能装卸。 */
export function applyDispatch(ctx) {
  ctx.inject(['sessionProjections', 'commands', 'sessions', 'storageDomain', 'sessionQuery', 'whalewingExperts'], async scope => {
    scope.sessionProjections.register(dispatchProjection);
    scope.commands.register({
      name: dispatchCommand,
      description: '鲸翼内部用：记下这个任务是小鲸派的哪件事，用来显示进度。',
      input: { hint: '{"title":"任务名","from":"小鲸会话标识"}' },
      handler: async ({ rawInput }) => {
        try { return { kind: 'success', text: JSON.stringify(parseDispatch(rawInput)) }; }
        catch { return { kind: 'error', text: '派工登记需要 title（一行，最多 40 字）和 from' }; }
      },
    });
    const domain = await scope.storageDomain.open(dispatchDomain);
    const lifetime = new AbortController();
    scope.effect(() => () => { lifetime.abort(); return domain.close(); }, 'whalewing dispatch storage');
    const book = new DispatchBook(domain.table('dispatches'), id => scope.sessionQuery.readSession(id));
    new Dispatches(scope, book);
    const lastTurn = new WeakMap();
    const pending = new WeakMap();
    const confirming = new WeakMap();
    scope.on('session/event', (session, event) => {
      const delivery = pending.get(session);
      if (!delivery) return;
      if (event.type === 'user/message' && event.data.id === delivery.messageId && event.data.source.kind === 'whalewing-dispatch' && textOf(event.data) === delivery.text) delivery.admitted = true;
      if (event.type === 'assistant/message' && event.data.turn === delivery.turn && delivery.admitted && !event.data.interrupted && textOf(event.data.message)) delivery.replied = true;
      if (event.type !== 'turn/end' || event.data.turn !== delivery.turn) return;
      pending.delete(session);
      if (!delivery.admitted || !delivery.replied || event.data.reason.kind !== 'completed' || lifetime.signal.aborted) return;
      // 原生完成事件不等待异步监听。下一轮先等本会话这次确认，不另起任务或后台模型轮。
      const confirmation = (async () => {
        if (!(await scope.sessions.flush(session))) throw new Error('小鲸本轮回复尚未确认保存，派工结果下轮重报');
        if (lifetime.signal.aborted || scope.whalewingExperts.selectedFor(delivery.agent) !== 'manager') return;
        await book.confirm(delivery.receipt, lifetime.signal);
      })().catch(error => {
        if (!lifetime.signal.aborted) scope.logger.warn('派工结果确认失败，下轮重报：%s', error.message);
      });
      confirming.set(session, confirmation);
    });
    scope.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
      const decision = await next();
      if (decision.kind === 'reject' || signal.aborted || decision.messages.length === 0) return decision;
      if (lastTurn.get(agent) === turn || scope.whalewingExperts.selectedFor(agent) !== 'manager') return decision;
      lastTurn.set(agent, turn);
      await confirming.get(agent.session);
      let digest;
      try { digest = await book.digest(agent.session.id); }
      catch (error) {
        if (!lifetime.signal.aborted) scope.logger.warn('派工摘要读取失败，下轮重试：%s', error.message);
        return decision;
      }
      if (!digest.text || signal.aborted || lifetime.signal.aborted || scope.whalewingExperts.selectedFor(agent) !== 'manager') return decision;
      const message = createUserMessage({ source: { kind: 'whalewing-dispatch' }, content: [{ type: 'text', text: digest.text }] });
      if (digest.receipt.length) pending.set(agent.session, { agent, turn, messageId: message.id, text: digest.text, receipt: digest.receipt, admitted: false, replied: false });
      return { ...decision, messages: [...decision.messages, message] };
    });
  });
  applyManagerTool(ctx, resultTool, 'whalewing handoff result');
}
