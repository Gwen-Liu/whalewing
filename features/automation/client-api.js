import { automationContract, automationPurposes, runStatuses } from './contract.js';
import { requireExactProjection, assertCreatedSession } from '../../src/session-projection.js';

// 送达比计划时间晚这么多，多半是 DSH 当时没开、开机后补上的那一次。
const lateMs = 5 * 60 * 1000;
/**
 * 一次运行给界面的样子：计划时间、实际送达时间、结果和可以打开的会话。每次运行都在任务自己的会话里，
 * 所以 sessionId 就是任务会话；id 只作列表键，不显示。结果取值见 contract.js 的 runStatuses。
 */
export function taskRun(task, record) {
  if (!record) return null;
  const scheduled = Date.parse(record.scheduledAt), delivered = Date.parse(record.deliveredAt);
  return { id: record.messageId, scheduledAt: record.scheduledAt, deliveredAt: record.deliveredAt, status: runStatuses.includes(record.status) ? record.status : 'unknown', sessionId: task.sessionId, late: delivered - scheduled > lateMs, ...(record.status === 'error' && record.error ? { error: record.error } : {}) };
}
/** 领域状态与读回只在本模块持有，宿主机制通过显式桥接消费。 */
export function createAutomationClient(bridge, t, z, directory) {
    const { featureRemote, unwrap, failure } = bridge;
    const { hostFailure, request, attachExistingSession, readProjection, assertActiveSession } = bridge;
    const NS = 'whalewing', automationSchema = automationContract(z);
    let newsAdapter;
    const requireNewsAdapter = () => { if (!newsAdapter) throw failure('每日阅读功能已关闭，请启用后继续原任务', 'FEATURE_DISABLED'); return newsAdapter; };
    const automationRequest = async (input, signal) => {
      const parsed = automationSchema.input.parse(input);
      signal?.throwIfAborted();
      const result = automationSchema.result.safeParse(unwrap(await featureRemote('whalewingAutomation').manageAutomation(parsed, signal)));
      if (!result.success) throw failure(t('badReply'), 'bad_reply');
      const value = result.data;
      if (value.code) throw hostFailure(value.message || value.code, value.code);
      return value;
    };
    const automationCatalog = async signal => {
      const value = await automationRequest({ action: 'catalog' }, signal);
      if (typeof value.available !== 'boolean' || !['tasks', 'legacyTasks', 'issues'].every(key => Array.isArray(value[key]))) throw failure(t('badReply'), 'bad_reply');
      return value;
    };
    // 只缓存未核实创建的身份，不保存员工指令、目录或原生计划镜像。
    const automationKey = `${NS}:automation-pending:${typeof window === 'undefined' ? '' : window.location.origin}`;
    const pendingSchema = z.strictObject({
      sessionId: z.string().regex(/^[\w-]{1,100}$/),
      purpose: z.enum(automationPurposes),
      expertId: z.string().regex(/^[\w-]{1,100}$/).optional(),
    });
    let pendingAutomation = null, automationCacheIssue = '', automationWriting = false;
    try {
      const saved = window.localStorage.getItem(automationKey);
      if (saved) pendingAutomation = pendingSchema.parse(JSON.parse(saved));
    } catch { automationCacheIssue = t('taskCacheError'); }
    const cacheAutomation = value => {
      try {
        if (value) window.localStorage.setItem(automationKey, JSON.stringify(value));
        else window.localStorage.removeItem(automationKey);
      } catch { throw failure(t('taskCacheError'), 'automation_cache'); }
      pendingAutomation = value;
    };
    const expertNameOf = id => directory?.experts?.().experts?.find(item => item.id === id)?.name || id;
    async function recoverAutomation(signal) {
      if (automationCacheIssue) throw failure(automationCacheIssue, 'automation_cache');
      const catalog = await automationCatalog(signal);
      if (!pendingAutomation) return { catalog, pending: null };
      const pending = pendingAutomation;
      const own = catalog.tasks.filter(task => task.sessionId === pending.sessionId);
      if (own.length > 1 || own.some(task => task.purpose !== pending.purpose)) throw failure(t('taskPendingConflict'), 'automation_identity');
      if (own.length === 1) { cacheAutomation(null); return { catalog, pending: null, recovered: own[0] }; }
      const projection = unwrap(await bridge.session.projections({ sessionId: pending.sessionId }, signal), pending.sessionId);
      signal?.throwIfAborted();
      requireExactProjection(projection, pending.sessionId, ['whalewingAutomation']);
      assertActiveSession(pending.sessionId);
      if (projection.values.whalewingAutomation !== null && projection.values.whalewingAutomation !== pending.purpose) throw failure(t('taskPendingConflict'), 'automation_identity');
      const boundExpertId = projection.values.whalewingExpert?.expertId ?? null;
      return { catalog, pending, exists: projection !== null, boundExpertId, expertId: boundExpertId ?? pending.expertId ?? null };
    }
    async function createAutomation({ purpose, spec, workspaceScope, expertId }, resume, signal) {
      if (automationWriting) throw failure(t('taskPendingConflict'), 'automation_busy');
      if (automationCacheIssue) throw failure(automationCacheIssue, 'automation_cache');
      // 执行目录由插件统一持有，所有定时任务在同一处运行，员工不选择、不填写。
      const { directory } = await automationRequest({ action: 'directory' }, signal);
      if (typeof directory !== 'string' || !/^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/)/.test(directory)) throw failure(t('badReply'), 'bad_reply');
      // 自建任务可以挂到某位专家名下：Host 在提交计划前给任务会话选好这位专家。
      const specification = purpose === 'news' ? {} : { spec, ...(workspaceScope ? { workspaceScope } : {}), ...(purpose === 'custom' && expertId ? { expertId } : {}) };
      const adapter = purpose === 'news' ? requireNewsAdapter() : null;
      (adapter ? adapter.validate : input => automationSchema.input.parse(input))({ action: 'create', sessionId: 'validation', purpose, ...specification });
      automationWriting = true;
      try {
        if (pendingAutomation && !resume) throw failure(t('taskPendingConflict'), 'automation_pending');
        if (resume && (!pendingAutomation || pendingAutomation.purpose !== purpose)) throw failure(t('taskPendingConflict'), 'automation_pending');
        const recovered = await recoverAutomation(signal);
        if (recovered.recovered) return recovered.catalog;
        if (resume && purpose === 'custom') {
          const ownerExpert = recovered.boundExpertId ?? pendingAutomation?.expertId ?? null;
          if (ownerExpert && ownerExpert !== expertId) {
            throw failure(t('taskPendingOtherExpert', { name: expertNameOf(ownerExpert) }), 'automation_identity');
          }
        }
        if (!recovered.catalog.available) throw failure(t('scheduleUnavailable'), 'SCHEDULE_DISABLED');
        signal?.throwIfAborted();
        const fresh = !pendingAutomation;
        const assertCanCreate = catalog => {
          if (purpose === 'custom') return;
          if (catalog.issues.length > 0) throw failure(t('newsScheduleIssuesHelp'), 'AUTOMATION_IDENTITY');
          if (purpose === 'knowledge' && catalog.legacyTasks.length > 0) throw failure(t('taskLegacyBlock'), 'LEGACY_SCHEDULE');
          const existing = catalog.tasks.find(task =>
            task.purpose === purpose
            && (!pendingAutomation || task.sessionId !== pendingAutomation.sessionId)
            && (purpose === 'news' || task.status === 'active' || task.status === 'paused'),
          );
          if (existing) {
            throw failure(purpose === 'news' && existing.status === 'inactive' ? t('newsTaskEndedHelp') : t('taskAlreadyExists'), 'SCHEDULE_EXISTS');
          }
        };
        // 分配或认领会话前（含恢复未完成创建时），均用最新目录拦截原计划身份异常或已有同类内置任务（含已结束资讯任务），避免产生多余孤儿会话或错误认领。
        assertCanCreate(recovered.catalog);
        if (fresh) cacheAutomation({ sessionId: `whalewing-auto-${globalThis.crypto.randomUUID()}`, purpose, ...(purpose === 'custom' && expertId ? { expertId } : {}) });
        const { sessionId } = pendingAutomation;
        if (fresh) {
          const created = unwrap(await bridge.session.create({ sessionId, cwd: directory, agentPreset: 'standard' }), sessionId);
          assertCreatedSession(created, sessionId);
          if (created.agentPreset && created.agentPreset !== 'standard') throw failure(t('badReply'), 'bad_reply');
        }
        signal?.throwIfAborted();
        await attachExistingSession(sessionId, directory, signal);
        signal?.throwIfAborted();
        // 工作区关联完成后、真正写入会话认领前再核对一次最新目录：所有用途（含专家自建 custom）遇到服务不可用均停止认领与提交；内置用途同时拦截身份异常与同类任务。
        const latest = await automationCatalog(signal);
        signal?.throwIfAborted();
        if (!latest.available) throw failure(t('scheduleUnavailable'), 'SCHEDULE_DISABLED');
        const ownNow = latest.tasks.filter(task => task.sessionId === sessionId);
        if (ownNow.length > 1 || ownNow.some(task => task.purpose !== purpose)) throw failure(t('taskPendingConflict'), 'automation_identity');
        if (ownNow.length === 1) { cacheAutomation(null); return latest; }
        if (purpose !== 'custom') assertCanCreate(latest);
        // Cards退出后保留已分配身份，停止尚未提交的领域动作。
        if (adapter && adapter !== requireNewsAdapter()) throw failure('每日阅读连接已更换，请检查原任务后重试', 'FEATURE_DISABLED');
        const claim = await request(sessionId, { action: 'automation_claim', purpose });
        if (claim?.action !== 'automation_claim' || claim.purpose !== purpose) throw failure(t('taskPendingConflict'), 'automation_identity');
        const projection = await readProjection(sessionId, ['whalewingAutomation'], signal);
        if (projection.values.whalewingAutomation !== purpose) throw failure(t('taskPendingConflict'), 'automation_identity');
        signal?.throwIfAborted();
        if (adapter && adapter !== requireNewsAdapter()) throw failure('每日阅读连接已更换，请检查原任务后重试', 'FEATURE_DISABLED');
        const receipt = await (adapter ? adapter.submit : automationRequest)({ action: 'create', sessionId, purpose, ...specification }, signal);
        const catalog = await automationCatalog(signal);
        if (!receipt.task?.id || !catalog.tasks.some(task => task.sessionId === sessionId && task.id === receipt.task.id && task.purpose === purpose)) throw failure(t('taskReadback'), 'automation_readback');
        cacheAutomation(null);
        return catalog;
      } finally { automationWriting = false; }
    }

    /** 最近几次运行，新的在前；nextBefore 用来加载更早的，earlierRemoved 表示更早的记录已被 DSH 清理。 */
    async function automationRuns(task, { before, limit = 20 } = {}, signal) {
      const value = await automationRequest({ action: 'history', sessionId: task.sessionId, id: task.id, limit, ...(before ? { before } : {}) }, signal);
      if (value.id !== task.id || !Array.isArray(value.records)) throw failure(t('badReply'), 'bad_reply');
      return { runs: value.records.map(record => taskRun(task, record)), nextBefore: value.nextBefore, earlierRemoved: Boolean(value.earlierRecordsUnavailable || value.earlierRecordsPruned) };
    }

    /** 现在跑一次：不挪动下一次到点；跑完的结果照常记在运行记录里。 */
    async function runAutomationNow(task, signal) {
      const value = await automationRequest({ action: 'run', sessionId: task.sessionId, id: task.id }, signal);
      if (value.id !== task.id || value.ran !== true) throw failure(t('badReply'), 'bad_reply');
      return value;
    }

  return {
    automationRequest, automationCatalog, createAutomation, recoverAutomation, automationRuns, runAutomationNow,
    // 目录已附带上次运行的结果；只有送达回执、没有结果时按未知给出。
    lastRun: task => taskRun(task, task.lastRun ?? (task.lastDelivery && { ...task.lastDelivery, status: 'unknown' })),
    pendingAutomation: () => pendingAutomation && { ...pendingAutomation }, automationCacheIssue: () => automationCacheIssue,
    bindNewsAdapter(adapter) { newsAdapter = adapter; return () => { if (newsAdapter === adapter) newsAdapter = undefined; }; },
    /**
     * 打开任务会话。给了任务时先看会话里有没有内容：从没跑过、也没人在里面说过话的会话，DSH 会当成一段全新的对话打开
     * （标题“新会话”、空白首页），员工以为点错了，顺手打字还会发进这个任务的会话（2026-11-14 手测时看到）。
     * 这种情况不打开，返回 'empty' 由页面提示“还没运行过”；会话列表里查不到时按有没有送达过判断。
     */
    openAutomation: async (id, task) => {
      if (task) {
        const summary = bridge.sessionSnapshot?.().byId?.[id];
        if (summary ? summary.blank === true : !task.lastDelivery && !task.lastRun) return 'empty';
      }
      await attachExistingSession(id); bridge.open(id);
      return 'opened';
    },
    // 去 DSH 原生「自动化任务」管理某条任务或列表。
    openNativeSchedules: task => bridge.openSchedules?.(task),
    // 专家的定时任务：任务属于哪位专家看任务会话上的专家选择（会话列表里的投影值）。
    experts: () => directory?.experts() ?? { experts: [], deleted: [] }, subscribeExperts: listener => directory?.subscribeExperts(listener) ?? (() => {}), loadExperts: signal => directory?.loadExperts(signal),
    // 内置定时任务按自己的说明跑，以前选上过专家也不算（同专家功能宿主侧的 expertState）；优先用服务端权威投影的 expertId，回退会话列表投影。
    taskExpertId: (task, snapshot = bridge.sessionSnapshot()) => task.purpose && task.purpose !== 'custom' ? null : task.expertId ?? snapshot?.byId?.[task.sessionId]?.projectionValues?.whalewingExpert?.expertId ?? null,
    subscribeSessions: listener => bridge.subscribeSessions(listener), sessionsSnapshot: () => bridge.sessionSnapshot(),
    openPlugins: bridge.openPlugins, workspaces: bridge.workspaces, subscribeWorkspaces: bridge.subscribeWorkspaces,
  };
}
