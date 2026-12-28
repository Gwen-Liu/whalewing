import { newsContract } from './contract.js';
import { readableInput } from '../../src/error-guide.js';
/** 领域状态与读回只在本模块持有，宿主机制通过显式桥接消费。 */
export function createCardsClient(bridge, t, z, automation) {
    const { featureRemote, unwrap, failure } = bridge;
    const newsSchema = newsContract(z);
    const newsRequest = async (input, signal) => {
      const parsed = newsSchema.manage.parse(input);
      signal?.throwIfAborted();
      const result = newsSchema.result.safeParse(unwrap(await featureRemote('whalewingCards').manageNews(parsed, signal)));
      if (!result.success) throw failure(t('badReply'), 'bad_reply');
      const value = result.data;
      const expected = { home: 'learning', list: 'fields', save: 'field', remove: 'field', reports: 'reports', report: 'report', days: 'days' }[input.action];
      if (!Object.hasOwn(value, expected) || value.field && value.field.id !== input.id || value.report && (value.report.fieldId !== input.fieldId || value.report.cutoff !== input.cutoff) || input.action === 'reports' && value.reports?.some(report => report.fieldId !== input.fieldId) || input.action === 'days' && value.fieldId !== input.fieldId) throw failure(t('badReply'), 'bad_reply');
      return value;
    };
    // 书架：入参和返回都按契约校验；返回种类与 action 对不上时按坏回复处理。
    // 入参在本地就没过校验时不发请求；界面会拿原句拼“《文件名》+ 原因”，所以原句先换成写给人看的说明，不带校验程序的 JSON。
    const libraryRequest = async (input, signal) => {
      const checked = newsSchema.library.manage.safeParse(input);
      if (!checked.success) throw failure(readableInput(checked.error.message), 'input');
      const parsed = checked.data;
      signal?.throwIfAborted();
      const result = newsSchema.library.result.safeParse(unwrap(await featureRemote('whalewingCards').manageLibrary(parsed, signal)));
      if (!result.success) throw failure(t('badReply'), 'bad_reply');
      const expected = { list: 'library', uploadStart: 'upload', uploadChunk: 'upload', uploadFinish: 'book', uploadCancel: 'cancelled', update: 'book', pins: 'library', remove: 'removed', saveGroup: 'group', removeGroup: 'removed', open: 'reading', progress: 'book', image: 'image', catalog: 'catalog', download: 'book' }[input.action];
      if (!Object.hasOwn(result.data, expected)) throw failure(t('badReply'), 'bad_reply');
      return result.data;
    };
    // 阅读设置、划线、回顾和存一条：同样两头都按契约校验。
    const readingRequest = async (input, signal) => {
      const checked = newsSchema.reading.manage.safeParse(input);
      if (!checked.success) throw failure(readableInput(checked.error.message), 'input');
      signal?.throwIfAborted();
      const result = newsSchema.reading.result.safeParse(unwrap(await featureRemote('whalewingCards').manageReading(checked.data, signal)));
      if (!result.success) throw failure(t('badReply'), 'bad_reply');
      const expected = { home: 'home', settings: 'settings', highlights: 'highlights', source: 'source', highlight: 'highlight', note: 'highlight', unhighlight: 'removed', restore: 'highlight', looked: 'review', more: 'review', capture: 'capture' }[input.action];
      if (!Object.hasOwn(result.data, expected)) throw failure(t('badReply'), 'bad_reply');
      return result.data;
    };
    const newsScheduleRequest = async (input, signal) => newsSchema.scheduleResult.parse(unwrap(await featureRemote('whalewingCards').manageSchedules(newsSchema.scheduleInput.parse(input), signal)));

  return {
    newsRequest, newsScheduleRequest, libraryRequest, readingRequest, openAutomation: automation.openAutomation,
    showKnowledge: () => bridge.showWorkbench?.('knowledge'),
    /**
     * 资讯任务和它上次运行的结果（2026-11-18：当天那期失败时首页照实说，并能“现在生成一期”）。
     * 保留已结束（inactive）任务与身份未确认诊断 issues，以便阅读设置如实展示并阻止重复分配会话；优先返回非结束任务。
     */
    newsTask: async signal => {
      const catalog = await automation.automationCatalog(signal);
      const task = catalog.tasks.find(item => item.purpose === 'news' && item.status !== 'inactive')
        ?? catalog.tasks.find(item => item.purpose === 'news')
        ?? null;
      return { available: catalog.available, task, lastRun: task ? automation.lastRun(task) : null, issues: catalog.issues ?? [] };
    },
    runNewsNow: (task, signal) => automation.runAutomationNow(task, signal),
    newsRuns: (task, options, signal) => automation.automationRuns(task, options, signal),
    openNativeSchedules: task => automation.openNativeSchedules?.(task),
    initializeNews: signal => newsScheduleRequest({ action: 'initializeNews' }, signal),
    createNewsSchedule: (resume, signal) => automation.createAutomation({ purpose: 'news' }, resume, signal),
    recoverAutomation: signal => automation.recoverAutomation(signal),
    pendingAutomation: () => automation.pendingAutomation(),
    automationCacheIssue: () => automation.automationCacheIssue(),
    scheduleAdapter: Object.freeze({ validate: input => newsSchema.scheduleInput.parse(input), submit: newsScheduleRequest }),
  };
}
