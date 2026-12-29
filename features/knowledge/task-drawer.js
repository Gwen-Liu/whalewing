import { createWorkspacePicker } from '../automation/workspace-picker.js';
import { describeSchedule } from '../automation/schedule-rule.js';
import { buildTaskTiming, createTaskWidgets, formatBeijing, formatShortBeijing, openTaskSession } from '../automation/task-widgets.js';

const builtInPurposes = ['knowledge', 'thinking'];
const builtInTitle = { knowledge: 'knowledgeTask', thinking: 'thinkingTask' };
const defaultTiming = purpose => purpose === 'thinking'
  ? { rule: 'weekly', time: '07:00:00', timeZone: 'Asia/Shanghai', weekdays: '1', seconds: '3600', at: '', expression: '0 7 * * 1' }
  : { rule: 'daily', time: '01:00:00', timeZone: 'Asia/Shanghai', weekdays: '1,2,3,4,5', seconds: '3600', at: '', expression: '0 1 * * *' };

/** 知识积累页的“每日记忆与每周思考”抽屉：处理范围、换新版、重试、旧计划取消、历史记录和跳转 DSH 管理。 */
export function createKnowledgeTaskDrawer(kit) {
  const { React, ActionMenu, Drawer, ConfirmDialog, Modal } = kit;
  const { createElement: h, useState, useEffect, useRef, useSyncExternalStore } = React;
  const WorkspacePicker = createWorkspacePicker(React, ActionMenu);
  const { statusDot, runLine, TaskFailureNotice, TaskHistoryModal, TaskPendingNotice, TaskTimingFields } = createTaskWidgets({ React, Modal });

  return function KnowledgeTaskDrawer({ workbench, t, notify, onClose }) {
    const core = workbench.internal;
    const api = core.clients.automation;
    const problem = core.featureProblem('automation');
    const workspaces = useSyncExternalStore(api.subscribeWorkspaces, api.workspaces, api.workspaces);
    const [catalog, setCatalog] = useState({ available: null, tasks: [], legacyTasks: [], issues: [] });
    const [busy, setBusy] = useState(false);
    const [history, setHistory] = useState(null);
    const [recovery, setRecovery] = useState(null);
    const [confirm, setConfirm] = useState(null);
    // 抽屉内单次只编辑一项：要么改每日记忆的处理范围，要么设置并启用一个未启用的内置任务。
    const [scopeDraft, setScopeDraft] = useState(null);
    const [createDraft, setCreateDraft] = useState(null);
    const alive = useRef(true);
    const controller = useRef(null);
    const reloadScopeRef = useRef(null);

    const exec = async (fn, successKey, onError) => {
      if (busy) return;
      const current = new AbortController();
      controller.current = current;
      setBusy(true);
      try {
        const apply = await fn(current.signal);
        if (!alive.current || current.signal.aborted) return;
        if (typeof apply === 'function') apply();
        if (successKey) notify(t(successKey));
      } catch (reason) {
        if (!alive.current || current.signal.aborted) return;
        const extra = onError?.(reason);
        if (extra) {
          notify(reason?.message || t('requestFailed'), { kind: 'error', action: extra });
        } else if (reason?.recovery) {
          notify(reason.message, { kind: 'error', action: reason.recovery === 'open' ? { label: reason.code === 'SESSION_CREATED_DIFFERENT' ? '打开额外会话' : '打开原会话', run: () => core.bridge.open(reason.sessionId) } : { label: '重新检查', run: () => exec(fn, successKey, onError) } });
        } else {
          notify(reason?.message || t('requestFailed'), { kind: 'error' });
        }
      } finally {
        if (controller.current === current) controller.current = null;
        if (alive.current) setBusy(false);
      }
    };

    const refresh = () => exec(async signal => {
      const value = await api.automationCatalog(signal);
      return () => {
        setCatalog(value);
        // 编辑范围期间刷新发现原任务已变化时，提示加载最新基线并保留草稿。
        setScopeDraft(draft => {
          if (!draft) return draft;
          const latest = value.tasks.find(item => item.sessionId === draft.sessionId && item.id === draft.id);
          if (!latest) return { ...draft, conflict: true };
          const changed = latest.status !== draft.expectedStatus || Object.keys(draft.expected).some(key => JSON.stringify(latest[key]) !== JSON.stringify(draft.expected[key]));
          return changed ? { ...draft, conflict: true } : draft;
        });
      };
    });

    useEffect(() => {
      alive.current = true;
      if (!problem) void refresh();
      return () => { alive.current = false; controller.current?.abort(); };
    }, [Boolean(problem)]);

    const dirty = Boolean(scopeDraft || createDraft);
    const requestClose = () => {
      if (busy) return;
      if (dirty) { setConfirm({ kind: 'discard' }); return; }
      onClose();
    };

    const startScopeEdit = task => {
      if (createDraft || scopeDraft) return;
      return exec(async signal => {
        const value = await api.automationRequest({ action: 'read', sessionId: task.sessionId, id: task.id }, signal);
        if (!value.task || value.task.id !== task.id || value.legacy || value.purpose !== 'knowledge') throw new Error(t('taskReadback'));
        const rawScope = value.workspaceScope || { mode: 'all', excludedWorkspaceIds: [] };
        // 仅剔除宿主在本次 read 里明确确认已删除的指定工作区 ID；客户端工作区快照只用于展示，绝不据此删减用户原选择。
        const missing = Array.isArray(value.missingWorkspaceIds) && value.missingWorkspaceIds.length ? new Set(value.missingWorkspaceIds) : null;
        const workspaceScope = rawScope.mode === 'selected' && missing
          ? { mode: 'selected', workspaceIds: rawScope.workspaceIds.filter(id => !missing.has(id)) }
          : rawScope;
        return () => {
          setScopeDraft({ sessionId: task.sessionId, id: task.id, expected: value.task, expectedStatus: value.status, workspaceScope, conflict: false });
        };
      });
    };

    const reloadScopeBase = (target = scopeDraft) => exec(async signal => {
      const draft = scopeDraft;
      if (!draft || !target) return;
      const value = await api.automationRequest({ action: 'read', sessionId: target.sessionId, id: target.id }, signal);
      if (!value.task || value.task.id !== target.id || value.legacy || value.purpose !== 'knowledge') throw new Error(t('taskReadback'));
      const next = await api.automationCatalog(signal);
      return () => {
        setCatalog(next);
        setScopeDraft(current => current && current.id === draft.id ? { sessionId: target.sessionId, id: target.id, expected: value.task, expectedStatus: value.status, workspaceScope: current.workspaceScope, conflict: false } : current);
      };
    });
    reloadScopeRef.current = () => reloadScopeBase(scopeDraft);

    const saveScope = () => exec(async signal => {
      const draft = scopeDraft;
      const receipt = await api.automationRequest({ action: 'update', sessionId: draft.sessionId, id: draft.id, expected: draft.expected, expectedStatus: draft.expectedStatus, workspaceScope: draft.workspaceScope }, signal);
      const current = await api.automationRequest({ action: 'read', sessionId: draft.sessionId, id: draft.id }, signal);
      if (!receipt.record || !current.task || current.status !== draft.expectedStatus || Object.keys(current.task).length !== Object.keys(receipt.record).length || Object.keys(receipt.record).some(key => JSON.stringify(current.task[key]) !== JSON.stringify(receipt.record[key]))) throw new Error(t('taskReadback'));
      const next = await api.automationCatalog(signal);
      return () => { setCatalog(next); setScopeDraft(null); };
    }, 'taskScopeSaved', reason => {
      if (reason?.code === 'schedule_conflict') {
        setScopeDraft(draft => draft && ({ ...draft, conflict: true }));
        return { label: t('taskReload'), run: () => reloadScopeRef.current?.() };
      }
      return null;
    });

    const startCreate = purpose => {
      if (createDraft || scopeDraft) return;
      setCreateDraft({ purpose, ...defaultTiming(purpose), ...(purpose === 'knowledge' ? { workspaceScope: { mode: 'all', excludedWorkspaceIds: [] } } : {}) });
    };

    const submitCreate = resume => exec(async signal => {
      const draft = createDraft;
      if (catalog.available !== true) throw new Error(t('taskUnavailableShort'));
      const next = await api.createAutomation({ purpose: draft.purpose, spec: buildTaskTiming(draft), ...(draft.workspaceScope ? { workspaceScope: draft.workspaceScope } : {}) }, resume, signal);
      return () => { setCatalog(next); setCreateDraft(null); setRecovery(null); };
    }, 'taskSaved');

    const upgradeTask = task => exec(async signal => {
      const current = await api.automationRequest({ action: 'read', sessionId: task.sessionId, id: task.id }, signal);
      if (!current.task || current.legacy || !builtInTitle[current.purpose] || !['active', 'paused'].includes(current.status)) throw new Error(t('taskReadback'));
      const receipt = await api.automationRequest({ action: 'update', sessionId: task.sessionId, id: task.id, expected: current.task, expectedStatus: current.status }, signal);
      const next = await api.automationCatalog(signal);
      const saved = next.tasks.find(item => item.id === task.id && item.sessionId === task.sessionId);
      if (receipt.updated !== true || !saved || saved.outdated) throw new Error(t('taskReadback'));
      return () => setCatalog(next);
    }, task.outdatedReason === 'workspaces' ? 'taskScopeRefreshed' : 'taskUpgraded');

    const runNow = task => exec(async signal => {
      await api.runAutomationNow(task, signal);
      const next = await api.automationCatalog(signal);
      return () => setCatalog(next);
    }, 'taskRunSent');

    const showHistory = (task, before) => exec(async signal => {
      const value = await api.automationRuns(task, { before }, signal);
      return () => setHistory(prev => ({ task, ...value, runs: before && prev ? [...prev.runs, ...value.runs] : value.runs }));
    });

    const cancelLegacy = task => exec(async signal => {
      const receipt = await api.automationRequest({ action: 'delete', sessionId: task.sessionId, id: task.id }, signal);
      const next = await api.automationCatalog(signal);
      if (receipt.deleted !== true || next.legacyTasks.some(item => item.id === task.id && item.sessionId === task.sessionId)) throw new Error(t('taskReadback'));
      return () => { setCatalog(next); setConfirm(null); };
    }, 'taskCancelled');

    const recoverPending = () => exec(async signal => {
      const result = await api.recoverAutomation(signal);
      return () => {
        setCatalog(result.catalog);
        setRecovery(result);
        if (result.recovered) setCreateDraft(null);
      };
    });

    const pending = api.pendingAutomation();
    const ownPending = pending && builtInPurposes.includes(pending.purpose) ? pending : null;
    const locked = Boolean(api.automationCacheIssue());
    const statusLabel = task => t(task.status === 'active' ? 'taskActive' : task.status === 'paused' ? 'taskPaused' : 'taskInactive');
    const extensionTasks = catalog.tasks.filter(item => item.purpose === 'extension');
    const liveTaskOf = purpose => catalog.tasks.find(item => item.purpose === purpose && item.status !== 'inactive') ?? null;
    const scopeTask = scopeDraft ? catalog.tasks.find(item => item.purpose === 'knowledge' && item.status !== 'inactive' && item.sessionId === scopeDraft.sessionId && item.id === scopeDraft.id) : null;
    const replacementKnowledgeTask = scopeDraft && !scopeTask ? liveTaskOf('knowledge') : null;
    const orphanedScopeDraft = Boolean(scopeDraft && !scopeTask && catalog.available === true);
    const conflictingCreateTask = createDraft ? liveTaskOf(createDraft.purpose) : null;
    const orphanedCreateDraft = Boolean(createDraft && conflictingCreateTask && catalog.available === true);
    const moveScopeToCreate = () => {
      const scope = scopeDraft?.workspaceScope || { mode: 'all', excludedWorkspaceIds: [] };
      setScopeDraft(null);
      setCreateDraft({ purpose: 'knowledge', ...defaultTiming('knowledge'), workspaceScope: scope });
    };
    const applyCreateScopeToTask = target => exec(async signal => {
      const draft = createDraft;
      if (!draft || draft.purpose !== 'knowledge' || !target) return;
      const value = await api.automationRequest({ action: 'read', sessionId: target.sessionId, id: target.id }, signal);
      if (!value.task || value.task.id !== target.id || value.legacy || value.purpose !== 'knowledge') throw new Error(t('taskReadback'));
      const next = await api.automationCatalog(signal);
      return () => {
        setCatalog(next);
        setCreateDraft(null);
        setScopeDraft({ sessionId: target.sessionId, id: target.id, expected: value.task, expectedStatus: value.status, workspaceScope: draft.workspaceScope || { mode: 'all', excludedWorkspaceIds: [] }, conflict: false });
      };
    });
    const extensionName = task => {
      const label = task.extension?.label;
      const fallback = task.extension?.package || task.extension?.feature || t('schedule');
      if (!label) return fallback;
      return typeof label === 'string' ? label : label.zh || label.en || fallback;
    };
    const scopeSummary = scope => {
      const items = workspaces.items || [];
      if (!scope || scope.mode === 'all') {
        const excluded = (scope?.excludedWorkspaceIds || []).length;
        return excluded ? t('workspaceExcluded', { count: excluded }) : t('workspaceAll');
      }
      return t('workspaceSelected', { count: scope.workspaceIds.filter(id => items.some(item => item.workspaceId === id)).length || scope.workspaceIds.length });
    };
    const patchCreate = (key, value) => setCreateDraft(draft => draft && ({ ...draft, [key]: value, timeZone: 'Asia/Shanghai' }));

    const taskCard = purpose => {
      // 多条有效每日记忆任务并存且排序变动时，优先锁定草稿已绑定的有效任务，确保编辑表单与保存/取消按钮不会因首项变化而隐藏。
      const liveTask = (purpose === 'knowledge' && scopeTask) ? scopeTask : liveTaskOf(purpose);
      const task = liveTask ?? catalog.tasks.find(item => item.purpose === purpose) ?? null;
      const lastRun = task && api.lastRun(task);
      const editingScope = Boolean(purpose === 'knowledge' && scopeDraft && liveTask && scopeDraft.id === liveTask.id && scopeDraft.sessionId === liveTask.sessionId);
      const creating = createDraft?.purpose === purpose;
      const blockedByLegacy = purpose === 'knowledge' && catalog.legacyTasks.length > 0;
      const helpKey = purpose === 'knowledge' ? 'taskScopeHelp' : 'thinkingTaskHelp';

      return h('section', { key: purpose, className: 'ww-section ww-kn-task-card' },
        h('div', { className: 'ww-kn-task-head' },
          h('div', null,
            h('h3', null, task?.title || t(builtInTitle[purpose])),
            h('small', { className: 'ww-muted' }, task ? [statusLabel(task), describeSchedule(task), task.status === 'active' && task.scheduledAt ? `${t('taskTime')} ${formatShortBeijing(task.scheduledAt)}` : ''].filter(Boolean).join(' · ') : t('taskDisabled'))),
          task && h('button', { type: 'button', disabled: busy, onClick: () => api.openNativeSchedules(task) }, t('openNativeSchedule'))),
        h('p', { className: 'ww-muted' }, t(helpKey)),
        task && h(React.Fragment, null,
          h('p', { className: 'ww-kn-task-run' }, statusDot(lastRun), h('span', null, `${t('taskLastRun')}：`, lastRun ? runLine(t, lastRun) : t('taskNeverRun'))),
          h(TaskFailureNotice, { lastRun, t, busy, onRunNow: task.status !== 'inactive' ? () => runNow(task) : null, onOpenSession: () => exec(() => openTaskSession(api, task, t, notify)) }),
          task.outdated && task.status !== 'inactive' && (() => {
            const missingWorkspaces = task.outdatedReason === 'workspaces-missing';
            const driftedWorkspaces = task.outdatedReason === 'workspaces';
            return h('div', { className: 'ww-schedule-off', role: 'status' },
              h('div', null,
                h('strong', null, t(missingWorkspaces ? 'taskOutdatedWorkspacesMissing' : driftedWorkspaces ? 'taskOutdatedWorkspaces' : purpose === 'knowledge' ? 'taskOutdatedKnowledge' : 'taskOutdated')),
                h('p', { className: 'ww-muted' }, t(missingWorkspaces ? 'taskOutdatedWorkspacesMissingHelp' : driftedWorkspaces ? 'taskOutdatedWorkspacesHelp' : 'taskOutdatedHelp'))),
              missingWorkspaces
                ? h('button', { type: 'button', className: 'ww-primary', disabled: busy || Boolean(createDraft || scopeDraft), onClick: () => startScopeEdit(task) }, t('taskEditScope'))
                : h('button', { type: 'button', className: 'ww-primary', disabled: busy || locked, onClick: () => upgradeTask(task) }, t(driftedWorkspaces ? 'taskRefreshScope' : purpose === 'knowledge' ? 'taskUpgradeKnowledge' : 'taskUpgrade')));
          })(),
          purpose === 'knowledge' && !editingScope && h('div', { className: 'ww-kn-task-scope' },
            h('span', null, `${t('workspaceScope')}：${scopeSummary(task.workspaceScope)}`),
            task.status !== 'inactive' && h('button', { type: 'button', disabled: busy || Boolean(createDraft || scopeDraft), onClick: () => startScopeEdit(task) }, t('taskEditScope'))),
          editingScope && h('div', { className: 'ww-kn-task-form' },
            h(WorkspacePicker, { items: workspaces.items || [], scope: scopeDraft.workspaceScope, disabled: busy, t, onChange: value => setScopeDraft(draft => draft && ({ ...draft, workspaceScope: value })) }),
            h('p', { className: 'ww-muted' }, t('workspaceScopeHelp')),
            h('div', { className: 'ww-row' },
              h('button', { type: 'button', className: 'ww-primary', disabled: busy, onClick: saveScope }, t('save')),
              scopeDraft.conflict && h('button', { type: 'button', disabled: busy, onClick: () => reloadScopeBase() }, t('taskReload')),
              h('button', { type: 'button', disabled: busy, onClick: () => setScopeDraft(null) }, t('cancel')))),
          h('div', { className: 'ww-row' },
            task.status !== 'inactive' && h('button', { type: 'button', disabled: busy, onClick: () => runNow(task) }, t('taskRunNow')),
            h('button', { type: 'button', disabled: busy, onClick: () => showHistory(task) }, t('taskHistory')),
            h('button', { type: 'button', disabled: busy, onClick: () => exec(() => openTaskSession(api, task, t, notify)) }, t('openTaskSession')))),
        !liveTask && !creating && h('div', { className: 'ww-row' },
          h('button', { type: 'button', className: 'ww-primary', disabled: busy || locked || Boolean(pending) || blockedByLegacy || Boolean(scopeDraft || createDraft), onClick: () => startCreate(purpose) }, t('enableTask')),
          blockedByLegacy && h('small', { className: 'ww-muted' }, t('taskLegacyBlock')),
          !blockedByLegacy && Boolean(scopeDraft || createDraft) && h('small', { className: 'ww-muted' }, t('taskDraftKept'))),
        !liveTask && creating && h('div', { className: 'ww-kn-task-form' },
          h('p', { className: 'ww-muted' }, t('taskModelHelp')),
          purpose === 'knowledge' && h(React.Fragment, null,
            h(WorkspacePicker, { items: workspaces.items || [], scope: createDraft.workspaceScope, disabled: busy, t, onChange: value => setCreateDraft(draft => draft && ({ ...draft, workspaceScope: value })) }),
            h('p', { className: 'ww-muted' }, t('workspaceScopeHelp'))),
          h(TaskTimingFields, { draft: createDraft, onPatch: patchCreate, t, busy, rules: ['daily', 'weekly', 'cron'] }),
          h('div', { className: 'ww-row' },
            h('button', { type: 'button', className: 'ww-primary', disabled: busy || Boolean(pending && recovery?.pending?.sessionId !== pending.sessionId), onClick: () => submitCreate(Boolean(pending)) }, t(pending ? 'taskContinue' : 'submitTask')),
            h('button', { type: 'button', disabled: busy, onClick: () => setCreateDraft(null) }, t('cancel')))));
    };

    const footer = [
      h('button', { type: 'button', key: 'refresh', disabled: busy || Boolean(problem), onClick: refresh }, t('refresh')),
      h('button', { type: 'button', key: 'dsh', disabled: busy, onClick: () => api.openNativeSchedules() }, t('openNativeSchedulesAll')),
      h('button', { type: 'button', key: 'close', className: 'ww-primary', disabled: busy, onClick: requestClose }, t('closePanel')),
    ];

    return h(React.Fragment, null,
      h(Drawer, { title: t('knowledgeTasksTitle'), busy, onClose: requestClose, footer },
        h('p', { className: 'ww-muted' }, t('knowledgeTasksHelp')),
        problem && h('div', { className: 'ww-schedule-off', role: 'alert' },
          h('div', null, h('strong', null, problem.error || t('loading'))),
          problem.error && h('button', { type: 'button', disabled: problem.retrying, onClick: () => core.retryFeature('automation') }, t('retry'))),
        !problem && catalog.available === false && h('div', { className: 'ww-schedule-off', role: 'status' },
          h('div', null, h('strong', null, t('taskUnavailableShort')), h('p', { className: 'ww-muted' }, t('scheduleUnavailable'))),
          h('div', { className: 'ww-row' },
            h('button', { type: 'button', className: 'ww-primary', disabled: busy, onClick: refresh }, t('retry')),
            h('button', { type: 'button', disabled: busy, onClick: () => api.openPlugins() }, t('legacyScheduleSettings')))),
        api.automationCacheIssue() && h('p', { className: 'ww-notice ww-error', role: 'alert' }, api.automationCacheIssue()),
        h(TaskPendingNotice, {
          pending: ownPending, recovery, t, busy, locked,
          onRecover: recoverPending,
          onOpenSession: () => exec(async () => { await api.openAutomation(ownPending.sessionId); }),
          onResume: !createDraft && !scopeDraft ? () => startCreate(ownPending.purpose) : null,
        }),
        orphanedScopeDraft && h('section', { className: 'ww-notice', role: 'status' },
          h('p', null, t('taskScopeOrphaned')),
          h('p', { className: 'ww-muted' }, `${t('workspaceScope')}：${scopeSummary(scopeDraft.workspaceScope)}`),
          h('div', { className: 'ww-row' },
            replacementKnowledgeTask && h('button', { type: 'button', className: 'ww-primary', disabled: busy, onClick: () => reloadScopeBase(replacementKnowledgeTask) }, t('taskScopeApplyReplacement')),
            !replacementKnowledgeTask && !catalog.legacyTasks.length && !pending && !locked && h('button', { type: 'button', className: 'ww-primary', disabled: busy, onClick: moveScopeToCreate }, t('taskScopeReenable')),
            h('button', { type: 'button', disabled: busy, onClick: () => setScopeDraft(null) }, t('taskScopeDiscardDraft')))),
        orphanedCreateDraft && h('section', { className: 'ww-notice', role: 'status' },
          h('p', null, t('taskCreateOrphaned', { title: t(builtInTitle[createDraft.purpose]) })),
          createDraft.purpose === 'knowledge' && h('p', { className: 'ww-muted' }, `${t('workspaceScope')}：${scopeSummary(createDraft.workspaceScope)}`),
          h('div', { className: 'ww-row' },
            createDraft.purpose === 'knowledge' && h('button', { type: 'button', className: 'ww-primary', disabled: busy, onClick: () => applyCreateScopeToTask(conflictingCreateTask) }, t('taskScopeApplyReplacement')),
            h('button', { type: 'button', disabled: busy, onClick: () => setCreateDraft(null) }, t('taskScopeDiscardDraft')))),
        catalog.issues.length > 0 && h('details', { className: 'ww-notice' },
          h('summary', null, t('newsDiagnostics')),
          ...catalog.issues.map((issue, i) => h('p', { key: i, className: 'ww-error' }, issue.message))),
        catalog.legacyTasks.length > 0 && h('section', { className: 'ww-section ww-kn-task-card' },
          h('h3', null, t('taskLegacy')),
          h('p', { className: 'ww-muted' }, t('taskLegacyHelp')),
          ...catalog.legacyTasks.map(task => h('div', { key: `${task.sessionId}:${task.id}`, className: 'ww-kn-legacy-row' },
            h('div', null, h('strong', null, task.title || t('taskLegacy')), h('small', { className: 'ww-muted' }, `${statusLabel(task)} · ${formatBeijing(task.scheduledAt, t('newsUnverified'))}`)),
            h('div', { className: 'ww-row' },
              h('button', { type: 'button', disabled: busy, onClick: () => showHistory(task) }, t('taskHistory')),
              h('button', { type: 'button', disabled: busy, onClick: () => exec(() => openTaskSession(api, task, t, notify)) }, t('openTaskSession')),
              h('button', { type: 'button', disabled: busy, onClick: () => setConfirm({ kind: 'legacy', task }) }, t('cancelPlan')))))),
        !problem && catalog.available === null && h('p', { className: 'ww-muted', role: 'status' }, t('loading')),
        !problem && catalog.available === true && builtInPurposes.map(taskCard),
        !problem && catalog.available === true && extensionTasks.map(task => {
          const name = extensionName(task);
          const lastRun = api.lastRun(task);
          return h('section', { key: `${task.sessionId}:${task.id}`, className: 'ww-section ww-kn-task-card' },
            h('div', { className: 'ww-kn-task-head' },
              h('div', null,
                h('h3', null, task.title || t('schedule')),
                h('small', { className: 'ww-muted' }, [t('taskExtensionOf', { name }), !task.extension?.registered && t('taskExtensionClosed'), statusLabel(task), describeSchedule(task), task.status === 'active' && task.scheduledAt ? `${t('taskTime')} ${formatShortBeijing(task.scheduledAt)}` : ''].filter(Boolean).join(' · '))),
              h('button', { type: 'button', disabled: busy, onClick: () => api.openNativeSchedules(task) }, t('openNativeSchedule'))),
            task.extension?.description && h('p', null, task.extension.description),
            h('p', { className: 'ww-muted' }, t(task.extension?.registered ? 'taskExtensionHelp' : 'taskExtensionClosedHelp', { name })),
            task.extension?.readSessions && task.extension.since && h('p', { className: 'ww-muted' }, t('taskExtensionSessions', { since: formatBeijing(task.extension.since).slice(0, 16) })),
            h('p', { className: 'ww-kn-task-run' }, statusDot(lastRun), h('span', null, `${t('taskLastRun')}：`, lastRun ? runLine(t, lastRun) : t('taskNeverRun'))),
            h(TaskFailureNotice, { lastRun, t, busy, onOpenSession: () => exec(() => openTaskSession(api, task, t, notify)) }),
            h('div', { className: 'ww-row' },
              h('button', { type: 'button', disabled: busy, onClick: () => showHistory(task) }, t('taskHistory')),
              h('button', { type: 'button', disabled: busy, onClick: () => exec(() => openTaskSession(api, task, t, notify)) }, t('openTaskSession'))));
        })),
      h(TaskHistoryModal, { history, t, busy, onMore: showHistory, onClose: () => setHistory(null) }),
      confirm?.kind === 'legacy' && h(ConfirmDialog, { title: t('cancelPlan'), message: t('cancelPlanHelp'), confirmLabel: t('cancelPlan'), cancelLabel: t('cancel'), danger: true, busy, onCancel: () => setConfirm(null), onConfirm: () => cancelLegacy(confirm.task) }),
      confirm?.kind === 'discard' && h(ConfirmDialog, { title: t('taskDiscard'), message: t('taskDiscardConfirm'), confirmLabel: t('taskDiscard'), cancelLabel: t('cancel'), danger: true, busy, onCancel: () => setConfirm(null), onConfirm: () => { setScopeDraft(null); setCreateDraft(null); setConfirm(null); onClose(); } }));
  };
}
