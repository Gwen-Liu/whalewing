import { describeSchedule, nextRuns } from './schedule-rule.js';
import { runErrorText } from './run-error.js';

/** 格式化为北京时间 YYYY/MM/DD HH:mm:ss。 */
export const formatBeijing = (value, fallback = '') => value
  ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value))
  : fallback;

/** 格式化为北京时间短时间（如 12/27 08:00）。 */
export const formatShortBeijing = value => value
  ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
  : '';

/** 根据运行状态决定状态点色调。 */
export const dotKind = run => !run ? 'idle' : run.status === 'completed' ? 'ok' : ['error', 'interrupted', 'incomplete'].includes(run.status) ? 'err' : ['waiting', 'running', 'skipped'].includes(run.status) ? 'warn' : 'idle';

/** 草稿的时间规则转为后端契约接受的 timing 对象（一律北京时间）。 */
export function buildTaskTiming(draft) {
  const time = /^\d{2}:\d{2}$/.test(draft.time) ? `${draft.time}:00` : draft.time;
  if (draft.rule === 'daily') return { daily: { time, time_zone: 'Asia/Shanghai' } };
  if (draft.rule === 'weekly') return { weekly: { time, time_zone: 'Asia/Shanghai', weekdays: draft.weekdays.split(',').map(value => Number(value.trim())) } };
  if (draft.rule === 'cron') return { cron: { expression: draft.expression, time_zone: 'Asia/Shanghai' } };
  return { [draft.rule]: draft.rule === 'at' ? draft.at.trim() : Number(draft.seconds) };
}

/** 预览草稿规则的中文说明与之后三次触发时间；输入未填完整时返回空串。 */
export function previewSchedule(draft) {
  try {
    const rule = buildTaskTiming(draft), next = nextRuns(rule, Date.now(), 3);
    return [describeSchedule(rule), next.length > 0 && `之后三次：${next.map(formatShortBeijing).join('、')}`].filter(Boolean).join(' · ');
  } catch {
    /* 草稿时间输入尚未填完整时不展示预览 */
    return '';
  }
}

/** 打开任务会话；空白会话（从未运行过）不打开，改为提示下一次运行时间。 */
export async function openTaskSession(api, task, t, notify) {
  if (await api.openAutomation(task.sessionId, task) !== 'empty') return;
  const next = task.status === 'active' && task.scheduledAt ? t('taskSessionEmptyNext', { time: formatShortBeijing(task.scheduledAt) }) : '';
  notify(t('taskSessionEmpty', { title: task.title || t('schedule'), next }), { kind: 'info' });
}

/** 供知识积累、每日阅读、专家详情共用的定时任务小组件（状态点、出错建议、执行记录弹窗、时间规则输入、未确认创建恢复）。 */
export function createTaskWidgets({ React, Modal }) {
  const h = React.createElement;

  const statusDot = run => {
    const kind = dotKind(run);
    return h('span', { className: `ww-dot ww-dot-${kind}`, 'aria-hidden': true }, kind === 'ok' ? '✓' : kind === 'err' ? '×' : kind === 'warn' ? '!' : '');
  };

  const runLine = (t, item) => [
    formatShortBeijing(item.scheduledAt),
    t('runStatus_' + item.status),
    item.late && t('runLate', { time: formatShortBeijing(item.deliveredAt) }),
  ].filter(Boolean).join(' · ');

  function TaskFailureNotice({ lastRun, t, busy, onRunNow, onOpenSession }) {
    if (lastRun?.status !== 'error') return null;
    const { reason, fix, detail } = runErrorText(lastRun.error);
    return h('div', { className: 'ww-schedule-off ww-task-failure', role: 'status' },
      h('div', null, h('strong', null, reason), h('p', null, fix), detail && h('small', { className: 'ww-muted' }, detail)),
      h('div', { className: 'ww-row' },
        onRunNow && h('button', { type: 'button', className: 'ww-primary', disabled: busy, onClick: onRunNow }, t('taskRunNow')),
        onOpenSession && h('button', { type: 'button', disabled: busy, onClick: onOpenSession }, t('openTaskSession'))));
  }

  function TaskHistoryModal({ history, t, busy, onMore, onClose, formatRun = runLine }) {
    if (!history) return null;
    return h(Modal, { title: `${t('taskHistory')} · ${history.task.title || t('schedule')}`, busy, onClose, className: 'ww-confirm ww-task-history' },
      h('section', { className: 'ww-confirm-body', 'aria-label': t('taskHistory') },
        h('p', { className: 'ww-muted' }, t('historyHelp')),
        history.runs.length
          ? h('ol', { className: 'ww-task-runs' }, history.runs.map(item => h('li', { key: item.id },
            statusDot(item),
            h('p', { className: 'ww-task-run' }, formatRun(t, item), item.status === 'error' ? h('small', { className: 'ww-muted' }, ` · ${runErrorText(item.error).reason}`) : null))))
          : h('p', { className: 'ww-muted' }, t('noHistory')),
        history.earlierRemoved && h('p', { className: 'ww-muted' }, t('historyEarlier'))),
      h('footer', { className: 'ww-dialog-actions' },
        history.nextBefore && h('button', { type: 'button', disabled: busy, onClick: () => onMore(history.task, history.nextBefore) }, t('historyMore')),
        h('button', { type: 'button', className: 'ww-primary', disabled: busy, onClick: onClose }, t('closePanel'))));
  }

  function TaskPendingNotice({ pending, recovery, t, busy, locked, onRecover, onOpenSession, onResume }) {
    if (!pending) return null;
    return h('section', { className: 'ww-notice', role: 'status' },
      h('h3', null, t('taskPending')),
      h('p', { className: 'ww-muted' }, t('taskPendingHelp')),
      h('div', { className: 'ww-row' },
        h('button', { type: 'button', disabled: busy, onClick: onRecover }, t('taskRecover')),
        h('button', { type: 'button', disabled: busy, onClick: onOpenSession }, t('openTaskSession'))),
      recovery?.pending?.sessionId === pending.sessionId && h(React.Fragment, null,
        h('p', { className: 'ww-muted' }, t('taskPendingMissing')),
        onResume && h('button', { type: 'button', disabled: busy || locked, onClick: onResume }, t('taskContinue'))));
  }

  function TaskTimingFields({ draft, onPatch, t, busy, rules = ['after_seconds', 'at', 'every_seconds', 'daily', 'weekly', 'cron'] }) {
    const preview = previewSchedule(draft);
    return h(React.Fragment, null,
      rules.length > 1 && h('label', { className: 'ww-field' }, t('taskRule'),
        h('select', { value: draft.rule, disabled: busy, onChange: event => onPatch('rule', event.target.value, true) },
          ...rules.map(rule => h('option', { key: rule, value: rule }, t('rule_' + rule))))),
      ['after_seconds', 'every_seconds'].includes(draft.rule) && h('label', { className: 'ww-field' }, t('taskSeconds'),
        h('input', { type: 'number', value: draft.seconds, disabled: busy, onChange: event => onPatch('seconds', event.target.value, true) })),
      draft.rule === 'at' && h('label', { className: 'ww-field' }, t('taskAt'),
        h('input', { value: draft.at, disabled: busy, onChange: event => onPatch('at', event.target.value, true) })),
      ['daily', 'weekly'].includes(draft.rule) && h('div', { className: 'ww-task-time' },
        h('label', { className: 'ww-field' }, t('time'),
          h('input', { type: 'time', step: '60', value: draft.time, disabled: busy, onChange: event => onPatch('time', event.target.value, true) })),
        h('span', { className: 'ww-muted' }, draft.timeZone === 'Asia/Shanghai' ? t('beijingTime') : t('legacyTimeZone', { zone: draft.timeZone })),
        draft.timeZone !== 'Asia/Shanghai' && h('button', { type: 'button', disabled: busy, onClick: () => onPatch('timeZone', 'Asia/Shanghai', true) }, t('convertBeijingTime'))),
      draft.rule === 'weekly' && h('label', { className: 'ww-field' }, t('taskWeekdays'),
        h('input', { value: draft.weekdays, disabled: busy, onChange: event => onPatch('weekdays', event.target.value, true) })),
      draft.rule === 'cron' && h('div', { className: 'ww-task-time' },
        h('label', { className: 'ww-field' }, t('taskExpression'),
          h('input', { value: draft.expression, disabled: busy, onChange: event => onPatch('expression', event.target.value, true) })),
        h('span', { className: 'ww-muted' }, draft.timeZone === 'Asia/Shanghai' ? t('beijingTime') : t('legacyTimeZone', { zone: draft.timeZone })),
        draft.timeZone !== 'Asia/Shanghai' && h('button', { type: 'button', disabled: busy, onClick: () => onPatch('timeZone', 'Asia/Shanghai', true) }, t('convertBeijingTime'))),
      preview && h('p', { className: 'ww-task-preview', role: 'status' }, preview));
  }

  return { statusDot, runLine, TaskFailureNotice, TaskHistoryModal, TaskPendingNotice, TaskTimingFields };
}
