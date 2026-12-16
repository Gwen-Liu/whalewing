/**
 * DSH 0.2.2 起，任务在别处被改动（比如员工在 DSH「自动化任务」里改了鲸翼的任务），DSH 会往相关会话插一条
 * 来源同样是 schedule 的“[SCHEDULE CHANGE]”通知。它只是告知，不是一次定时送达，不能记成运行，也不按资讯输入拦截。
 */
export const scheduleChangePrefix = '[SCHEDULE CHANGE]';

export function isScheduleChangeNotice(message) {
  if (message?.source?.kind !== 'schedule' || !Array.isArray(message.content)) return false;
  const first = message.content.find(part => part?.type === 'text');
  return typeof first?.text === 'string' && first.text.startsWith(scheduleChangePrefix);
}

/** 定时送达的消息：来源是 schedule、带消息身份，且不是改动通知。 */
export const isScheduledDelivery = message => message?.source?.kind === 'schedule' && typeof message.id === 'string' && !isScheduleChangeNotice(message);

/**
 * 一次定时送达里带的任务指令原文。DSH 把指令包成固定几行（dsh-schedule 的 renderReminderFraming 和
 * renderRecurringReminderBatchFraming）：单条的最后一行是 reminder_prompt_json，同一会话几个任务一起到点时是 reminders_json。
 * 认不出格式返回 null（当成不认识的指令处理，不猜）。
 */
export function deliveredPrompts(message) {
  if (!isScheduledDelivery(message) || !Array.isArray(message.content)) return null;
  const parts = message.content.filter(part => part?.type === 'text');
  if (parts.length !== 1 || typeof parts[0].text !== 'string') return null;
  const lines = parts[0].text.split('\n');
  const field = (line, name) => typeof line === 'string' && line.startsWith(`${name}: `) ? JSON.parse(line.slice(name.length + 2)) : undefined;
  try {
    if (lines[0] === '[SCHEDULE REMINDER]' && lines.length === 5) {
      const prompt = field(lines[4], 'reminder_prompt_json');
      return typeof prompt === 'string' ? [prompt] : null;
    }
    if (lines[0] === '[SCHEDULE REMINDER BATCH]' && lines.length === 3) {
      const rows = field(lines[2], 'reminders_json');
      return Array.isArray(rows) && rows.length && rows.every(row => typeof row?.reminder_prompt === 'string') ? rows.map(row => row.reminder_prompt) : null;
    }
  } catch { /* 不是 DSH 的固定格式 */ }
  return null;
}

/**
 * 这一轮是谁发起的：从会话日志往回找最近一条真正的输入——员工发的话（来源 user）或一次定时送达。
 * DSH 自己补进来的（运行上下文、时间、压缩摘要、各种提醒）和任务改动通知都不算输入，跳过。没有输入返回 null。
 */
export function latestInput(session) {
  const events = session?.snapshotEvents?.() ?? [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== 'user/message') continue;
    const message = event.data;
    if (isScheduledDelivery(message) || message?.source?.kind === 'user') return message;
  }
  return null;
}
