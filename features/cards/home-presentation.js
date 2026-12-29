/**
 * 每日阅读首页（2026-11-14 改版）、划线和阅读设置开关的词条与样式。
 * 首页占满一屏、不整页滚动：左边今日资讯，右边今日一招、接着读、回顾；放不下时两边各自逐级收紧（data-d 0 到 3），再窄换页签。
 * 词条并入本功能的词条表（client-presentation.js），重名由组合层拒收。
 */
export const zh = {
  "homeNews": "今日资讯",
  "homeTip": "今日一招",
  "homeBook": "接着读",
  "homeReview": "回顾",
  "homeSummary": "本期 {count} 条资讯 · 已读 {seen} 条 · 已剪藏 {saved} 条 · 划线 {marks} 条",
  "homeSummaryOld": "本期尚未生成，当前显示 {date} 期 · 已剪藏 {saved} 条 · 划线 {marks} 条",
  "homeSummaryPast": "{date} 期 · 共 {count} 条资讯",
  "homeSummaryNone": "本期尚未生成 · 已剪藏 {saved} 条 · 划线 {marks} 条",
  "homeSummaryEmpty": "本期无符合条件的条目 · 已剪藏 {saved} 条 · 划线 {marks} 条",
  "homePrev": "前一期",
  "homeNext": "后一期",
  "homeNoOlder": "没有更早的日报了",
  "homeTabNews": "今日资讯 {count}",
  "homeTabRead": "接着读和回顾",
  "homeTabs": "今天这一期",
  "homeFields": "看哪个领域",
  "homeCount": "{count} 条",
  "homeLead": "头条",
  "homeRelated": "和你有关",
  "homeRelation": "和你的关系",
  "homeSources": "{count} 个来源",
  "homeViewSource": "查看来源",
  "homeNewsMenu": "{name} · 运行详情和历史日报",
  "homeNewsNone": "今日日报尚未生成。每日资讯已启用，DSH 需要开着（资讯按北京时间 08:00 分期）。",
  "homeNewsScheduled": "今日日报尚未生成。当前按「{schedule}」自动整理，DSH 需要开着（资讯按北京时间 08:00 分期）。",
  "homeNewsPaused": "今日日报尚未生成。每日资讯已暂停，不会自动整理（资讯按北京时间 08:00 分期）。",
  "homeNewsInactive": "今日日报尚未生成。原每日资讯计划已结束，不会自动整理（资讯按北京时间 08:00 分期）。",
  "homeNewsIssues": "今日日报尚未生成。原每日资讯计划身份待核对，暂不自动重建（资讯按北京时间 08:00 分期）。",
  "homeNewsDisabled": "今日日报尚未生成。每日资讯计划尚未启用，不会自动整理（资讯按北京时间 08:00 分期）。",
  "homeNewsUnavailable": "今日日报尚未生成。DSH 定时服务尚未就绪（资讯按北京时间 08:00 分期）。",
  "homeNewsTaskError": "今日日报尚未生成。每日资讯计划状态没读出来：{reason}（资讯按北京时间 08:00 分期）。",
  "homeNewsLoading": "今日日报尚未生成，正在读取每日资讯计划状态（资讯按北京时间 08:00 分期）。",
  "homeNewsFailed": "本期日报未能生成：{reason}",
  "homeNewsFailedFix": "{fix}。也可以现在重新生成一期。",
  "homeNewsMissing": "今天 {time} 那次跑完了，但没有交出日报。可以打开原会话看看，或者现在重新生成一期。",
  "homeNewsWorking": "正在整理今天这一期，一般要几分钟，好了这里会显示。",
  "homeNewsEarlyDone": "今天 {time} 已执行，对应 {issue} 期（资讯按北京时间 08:00 分期，08:00 后才会切入今天这一期）。",
  "homeNewsEarlyScheduled": "今天 {time} 已执行，对应 {issue} 期（资讯按北京时间 08:00 分期；当前计划：{schedule}）。",
  "homeNewsEarlyPaused": "今天 {time} 已执行，对应 {issue} 期（资讯按北京时间 08:00 分期）。每日资讯当前已暂停，不会自动整理。",
  "homeNewsEarlyInactive": "今天 {time} 已执行，对应 {issue} 期（资讯按北京时间 08:00 分期）。原每日资讯计划已结束，不会自动整理。",
  "homeNewsEarlyWorking": "今天 {time} 那次正在整理 {issue} 期（资讯按北京时间 08:00 分期，08:00 后才会切入今天这一期）。",
  "homeNewsEarlyFailed": "今天 {time} 那次（对应 {issue} 期，08:00 前仍属上一期）没生成出来：{reason}",
  "newsIssueMeta": "对应期次：{issue} 期（截至 {cutoff} 北京时间）",
  "newsExecutedMeta": "实际生成时间：{time}（北京时间）",
  "newsRunIssueTag": "对应 {issue} 期",
  "newsRunScheduledAt": "原计划 {time}",
  "newsTaskEndedHelp": "原每日资讯计划已结束。请先在 DSH「自动化任务」中删除已结束的任务，再回到这里重新启用",
  "newsScheduleIssuesStatus": "待核对",
  "newsScheduleIssuesHelp": "部分原计划身份尚未核实，请先查看运行详情或在 DSH「自动化任务」核对原任务，暂不新建会话",
  "newsScheduleNote": "默认每天北京时间 08:00 整理已启用领域，分期按北京时间 08:00；改时间、暂停或删除在 DSH「自动化任务」。",
  "newsEnableSchedule": "启用每日资讯",
  "homeNewsGenerate": "现在生成一期",
  "homeNewsWhy": "打开原会话",
  "homeNewsGenerating": "已开始整理 {issue} 期，好了首页会显示；原定时计划照常运行",
  "homeNewsGeneratingPaused": "已开始整理 {issue} 期，好了首页会显示；每日资讯当前已暂停，不会自动整理",
  "homeNewsGeneratingGeneric": "已开始整理 {issue} 期，好了首页会显示",
  "homeNewsGeneratingEarly": "已开始整理 {issue} 期（资讯按北京时间 08:00 分期，08:00 后才会切入今天这一期），好了首页会显示；原定时计划照常运行",
  "homeNewsGeneratingEarlyPaused": "已开始整理 {issue} 期（资讯按北京时间 08:00 分期，08:00 后才会切入今天这一期），好了首页会显示；每日资讯当前已暂停，不会自动整理",
  "homeNewsGeneratingEarlyGeneric": "已开始整理 {issue} 期（资讯按北京时间 08:00 分期，08:00 后才会切入今天这一期），好了首页会显示",
  "homeNewsGeneratingUnknown": "已开始整理这一期，好了首页会显示；原定时计划照常运行",
  "homeNewsGeneratingUnknownPaused": "已开始整理这一期，好了首页会显示；每日资讯当前已暂停，不会自动整理",
  "homeNewsGeneratingUnknownGeneric": "已开始整理这一期，好了首页会显示",
  "homeNewsNoTask": "还没有每日资讯任务，先到阅读设置里打开一个资讯领域",
  "homeNewsRefresh": "刷新状态",
  "homeNewsEmpty": "这一期没有符合条件的条目。",
  "homeOfficial": "官方",
  "homeWeekToday": "这一期",
  "homeWeek": "上周回顾",
  "homeWeekMeta": "从上周几期里挑的 {count} 件",
  "homeWeekMine": "上周你剪藏了 {captures} 条，划线 {marks} 条。每周思考周一早上会整理收件箱，结果写在周记里。",
  "homeWeekNote": "去看周记",
  "homeMeOn": "个性化推荐已开启",
  "homeMeOff": "个性化推荐已关闭",
  "homeMeTitle": "个性化推荐设置",
  "homeMePersonal": "本期已按你的《关于我》进行筛选和排序：头条优先展示与你最相关的内容，相关快讯已标出「和你有关」。",
  "homeMePlain": "本期未使用《关于我》，展示通用精选结果。",
  "homeMeNext": "当前已开启个性化推荐，下一期生成时会将《关于我》发送给你在 DSH 中配置的对话模型用于筛选与排序。",
  "homeMeOffHelp": "当前已关闭个性化推荐。前往阅读设置开启后，每日资讯生成时会将《关于我》正文发送给你在 DSH 中配置的对话模型，用于排序头条和生成「和你的关系」（仅发送给该模型，不会外传）。",
  "homeTell": "补充下一期想多关注的方向",
  "homeTellPlaceholder": "例如：多关注排产、质检相关动态",
  "homeTellSend": "保存关注偏好",
  "homeTellDone": "已保存关注偏好，已追加到“{name}”的关注描述，下一期开始生效",
  "homeTellFull": "“{name}”的关注描述已达 2000 字上限，请到阅读设置整理后再添加",
  "homeTellLine": "另外想多看：{text}",
  "homeMoreLine": "多看「{category}」这类",
  "homeLessLine": "少看「{category}」这类",
  "homeLikeLabel": "「{category}」这类资讯",
  "homeMore": "多推荐此类",
  "homeLess": "少推荐此类",
  "homeToSettings": "前往阅读设置",
  "homeSave": "剪藏到收件箱",
  "homeSaved": "已剪藏",
  "homeSavedOpen": "已剪藏，点击查看保存位置",
  "homeSaveTitle": "剪藏到收件箱",
  "homeSaveWhy": "保存说明（选填）",
  "homeSaveWhyPlaceholder": "例如：下周核对交付表时参考",
  "homeSaveHelp": "按网页剪藏格式新建笔记，仅保存链接和上述说明，不复制全文。后续由每周思考协助整理。",
  "homeSaveConfirm": "剪藏到收件箱",
  "homeSaveDone": "已剪藏到知识积累收件箱：《{name}》",
  "homeSavedAt": "该条目已剪藏至收件箱：《{name}》",
  "homeToKnowledge": "打开知识积累",
  "homeTipAi": "AI 技巧",
  "homeTipUsage": "鲸翼的用法",
  "homeTipUsageNote": "内置使用技巧，无需调用模型",
  "homeTipUsageNew": "今日未读",
  "homeTipTry": "将提问填入{assistantShort}的输入框",
  "homeTipPast": "往期",
  "homeTipNone": "那天没有整理技巧。",
  "homeTipEmptyToday": "今天没有可照着做的技巧",
  "homeTipEmptyTodayText": "今天的来源里没挑出能照着做的做法，下次随每日资讯再整理。往期里有以前的。",
  "homeTipEmptyTodayScheduleText": "今天的来源里没挑出能照着做的做法，下次按「{schedule}」再整理。往期里有以前的。",
  "homeTipEmptyTodayPausedText": "今天的来源里没挑出能照着做的做法；每日资讯当前未在自动运行。往期里有以前的。",
  "homeTryPrompt": "我想照这个办法试一次：{title}。\n做法：{brief}\n先问我要处理什么事，再带我一步一步做。",
  "homeUsageNext": "换一条",
  "homeUsageGo": "打开{name}",
  "homeUsageLauncher": "打开全部功能",
  "homeUsageClosed": "「{name}」当前未启用。打开「全部功能」并进入「管理功能」即可开启",
  "homeBookLine": "读到 {percent}% · 划线 {marks} 条",
  "homeBookActions": "{title} · 更多操作",
  "homeReviewMeta": "历史划线 · 今日待回顾 {count} 条",
  "homeReviewIdle": "历史划线",
  "homeReviewMine": "我的批注：{note}",
  "homeReviewFrom": "《{title}》第 {index} 章 · {date}划线",
  "homeReviewLooked": "看过了",
  "homeReviewGo": "去原文",
  "homeReviewPrev": "上一条",
  "homeReviewNext": "下一条",
  "homeReviewDone": "今天的回顾看完了。",
  "homeReviewMore": "回顾更多划线",
  "homeReviewNoMore": "划过的线今天都看过了",
  "homeReviewEmpty": "暂无划线记录。阅读电子书时选中文本即可划线，后续将按间隔推送至此回顾。",
  "homeReviewWaiting": "今日暂无到期划线。划线后将在第 1、7、30 天依次推送回顾。",
  "homeReviewOff": "回顾已关闭。可在阅读设置中调整每日回顾条数。",
  "homeReadingFailed": "划线和阅读设置未能读取",
  "markAdd": "划线",
  "markAddNote": "划线并添加批注",
  "markDone": "已划线，保存在每日阅读中，后续会在回顾中出现",
  "markNotePlaceholder": "输入批注内容",
  "markNoteSave": "保存批注",
  "markNoteCancel": "取消",
  "markNoteWrite": "添加批注",
  "markNoteEdit": "编辑批注",
  "markRemove": "取消划线",
  "markRemoved": "已取消划线",
  "markTooLong": "一次最多划 {count} 个字，请少选一点",
  "markOverlap": "这句和已有的划线有重叠。点一下原来那条，可以先取消",
  "markNoted": "批注已保存，已写入知识积累的《{name}》",
  "markNotedNew": "批注已保存，已在知识积累新建《{name}》并写入「我的理解与批注」",
  "markPanel": "划线 {count} 条",
  "markPanelTitle": "本章划线",
  "markPanelEmpty": "这一章还没有划线。选中正文里的一句话试试。",
  "markPanelHelp": "划线原文保留在每日阅读中，不复制进知识库；批注内容会同步写入本书来源笔记。",
  "markPanelNote": "来源笔记",
  "markNotedSeparate": "批注已另存到《{name}》。同名旧笔记保留原样，请核对旧批注。",
  "markNotedLegacy": "这条批注已在旧笔记《{name}》中，未重复写入。",
  "markPanelNoteLegacy": "找到同名旧笔记《{name}》，请核对是否对应当前版本。",
  "markPanelNoteMissing": "尚未找到这本书的来源笔记。添加划线批注后会自动保存到知识积累。",
  "markPanelNoteWhere": "批注保存在知识积累的《{name}》中",
  "markMine": "我的批注：{note}",
  "markMenu": "这条划线",
  "markUnsupported": "当前浏览器不支持高亮底色显示，划线仍已保存，可在右上角「划线」面板查看",
  "readingSettings": "个性化与阅读偏好",
  "readingPersonal": "启用个性化推荐（使用《关于我》）",
  "readingPersonalHelp": "仅在生成新一期每日资讯时，将《关于我》正文发送给你在 DSH 中配置的对话模型，用于排序头条和生成「和你的关系」；不会发往其他位置。关闭后展示通用精选。",
  "readingDiary": "也带上最近 7 天的日记",
  "readingDiaryHelp": "让它知道你这几天在忙什么；上一项开着才能开",
  "readingUsage": "今日一招里放鲸翼的用法",
  "readingUsageHelp": "每天一条鲸翼自己的功能，随鲸翼带的，不用模型",
  "readingWeekly": "周一出上周回顾",
  "readingWeeklyHelp": "周一那一期多一页：上周最多五件大事，和你上周存了多少、划了多少",
  "readingReview": "每天回顾几条划线",
  "readingReviewHelp": "划线后第 1、7、30 天各回来一次",
  "readingReview_0": "不回顾",
  "readingReview_2": "2 条",
  "readingReview_3": "3 条",
  "readingSaved": "阅读设置已保存"
};

export const en = {
  "homeNews": "Today's news",
  "homeTip": "Tip of the day",
  "homeBook": "Keep reading",
  "homeReview": "Review",
  "homeSave": "Save",
  "homeSaved": "Saved",
  "homeNewsNone": "Today's issue has not been generated yet. Daily News is active and DSH needs to be running (issues roll over at 08:00 Beijing time).",
  "homeNewsScheduled": "Today's issue has not been generated yet. Scheduled to run \"{schedule}\" while DSH is running (issues roll over at 08:00 Beijing time).",
  "homeNewsPaused": "Today's issue has not been generated yet. Daily News is paused and will not run automatically (issues roll over at 08:00 Beijing time).",
  "homeNewsInactive": "Today's issue has not been generated yet. The previous Daily News schedule has ended and will not run automatically (issues roll over at 08:00 Beijing time).",
  "homeNewsIssues": "Today's issue has not been generated yet. Existing Daily News schedules need verification before creating a new one (issues roll over at 08:00 Beijing time).",
  "homeNewsDisabled": "Today's issue has not been generated yet. Daily News schedule is not enabled (issues roll over at 08:00 Beijing time).",
  "homeNewsUnavailable": "Today's issue has not been generated yet. DSH schedule service is not ready (issues roll over at 08:00 Beijing time).",
  "homeNewsTaskError": "Today's issue has not been generated yet. Could not read Daily News schedule status: {reason} (issues roll over at 08:00 Beijing time).",
  "homeNewsLoading": "Today's issue has not been generated yet. Reading Daily News schedule status (issues roll over at 08:00 Beijing time).",
  "homeNewsEarlyDone": "Ran at {time} for the {issue} issue (issues roll over at 08:00 Beijing time; today's issue begins after 08:00).",
  "homeNewsEarlyScheduled": "Ran at {time} for the {issue} issue (issues roll over at 08:00 Beijing time; current schedule: {schedule}).",
  "homeNewsEarlyPaused": "Ran at {time} for the {issue} issue (issues roll over at 08:00 Beijing time). Daily News is currently paused and will not run automatically.",
  "homeNewsEarlyInactive": "Ran at {time} for the {issue} issue (issues roll over at 08:00 Beijing time). The previous Daily News schedule has ended and will not run automatically.",
  "homeNewsEarlyWorking": "Running at {time} for the {issue} issue (issues roll over at 08:00 Beijing time; today's issue begins after 08:00).",
  "homeNewsEarlyFailed": "The {time} run (for the {issue} issue before 08:00) failed: {reason}",
  "homeNewsGenerating": "Started generating the {issue} issue; the existing schedule will continue running.",
  "homeNewsGeneratingPaused": "Started generating the {issue} issue; Daily News is currently paused and will not run automatically.",
  "homeNewsGeneratingGeneric": "Started generating the {issue} issue.",
  "homeNewsGeneratingEarly": "Started generating the {issue} issue (issues roll over at 08:00 Beijing time); the existing schedule will continue running.",
  "homeNewsGeneratingEarlyPaused": "Started generating the {issue} issue (issues roll over at 08:00 Beijing time); Daily News is currently paused and will not run automatically.",
  "homeNewsGeneratingEarlyGeneric": "Started generating the {issue} issue (issues roll over at 08:00 Beijing time).",
  "homeNewsGeneratingUnknown": "Started generating this issue; the existing schedule will continue running.",
  "homeNewsGeneratingUnknownPaused": "Started generating this issue; Daily News is currently paused and will not run automatically.",
  "homeNewsGeneratingUnknownGeneric": "Started generating this issue.",
  "homeTipEmptyTodayScheduleText": "No actionable tips from today's sources. Next scheduled run: {schedule}. Earlier issues are in History.",
  "homeTipEmptyTodayPausedText": "No actionable tips from today's sources. Daily News is not running automatically. Earlier issues are in History.",
  "newsIssueMeta": "Issue: {issue} (cutoff {cutoff} Beijing time)",
  "newsExecutedMeta": "Generated at: {time} (Beijing time)",
  "newsRunIssueTag": "{issue} issue",
  "newsRunScheduledAt": "scheduled {time}",
  "newsTaskEndedHelp": "The previous Daily News schedule has ended. Delete the ended task in DSH Schedules first before re-enabling it here",
  "newsScheduleIssuesStatus": "Needs check",
  "newsScheduleIssuesHelp": "Some existing schedules could not be verified. Check run details or DSH Schedules before creating a new session",
  "newsScheduleNote": "Runs daily at 08:00 Beijing time by default; issues roll over at 08:00 Beijing time. Change schedule, pause, or delete in DSH Schedules.",
  "newsEnableSchedule": "Enable daily news",
  "markAdd": "Highlight",
  "markAddNote": "Highlight and note",
  "markRemove": "Remove highlight",
  "markNotedSeparate": "Saved to a separate note, “{name}”. The older note was left unchanged. Check your earlier annotations there.",
  "markNotedLegacy": "This annotation is already in the older note “{name}”. It was not added again.",
  "markPanelNoteLegacy": "An older note named “{name}” exists. Check which edition it belongs to.",
  "markPanelNoteMissing": "No source note found for this book. Write a note on a highlight to save it to Knowledge."
};

const mark = 'light-dark(#f4c43066,#f4c43047)', markLine = 'light-dark(#ce980acc,#f4c430bf)', soft = 'var(--ww-orn-2)', softLine = 'var(--ww-orn)';

export const styles = `
.ww-cards:has(>.ww-read){display:flex;flex-direction:column;height:100%;min-height:0}
.ww-cards:has(>.ww-read)>.ww-news-header{flex:none;margin-bottom:12px}
.ww-read{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;padding-bottom:2px}
.ww-read-stepper{display:inline-flex;align-items:center;gap:2px}
.ww-read-stepper b{font:600 14.5px var(--ww-serif);padding:0 4px;white-space:nowrap}
.ww-read .ww-read-nav,.ww-read-stepper .ww-read-nav{width:28px;height:28px;min-height:28px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--ww-ink-2);font-size:16px;line-height:1}
.ww-read-nav:hover:not(:disabled){background:var(--ww-hover);color:var(--ww-ink)}
.ww-read-nav:disabled{opacity:.3}
.ww-read-tabs{flex:none;display:flex;gap:6px;flex-wrap:wrap}
.ww-read-board{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);grid-template-rows:minmax(0,1fr);gap:16px}
.ww-read[data-form=tabs] .ww-read-board{grid-template-columns:minmax(0,1fr)}
.ww-read[data-form=tabs][data-tab=news] .ww-read-side,.ww-read[data-form=tabs]:not([data-tab=news]) .ww-read-news,
.ww-read[data-form=tabs][data-tab=tip] :is(.ww-read-book,.ww-read-rv),.ww-read[data-form=tabs][data-tab=read] .ww-read-tip{display:none}
.ww-read-pane{min-width:0;min-height:0;display:flex;flex-direction:column;gap:8px}
.ww-read-head{flex:none;display:flex;align-items:center;gap:4px 10px;flex-wrap:wrap;min-height:30px}
.ww-read-head h3{margin:0;font:600 16px/1.4 var(--ww-serif);color:var(--ww-ink);white-space:nowrap}
.ww-read-head small{font-size:12.5px;color:var(--ww-ink-3);white-space:nowrap}
.ww-read-grow{flex:1}
.ww-read-headend{flex:none;margin-left:auto;display:inline-flex;align-items:center;gap:6px}
.ww-read-chips{display:inline-flex;gap:4px;flex-wrap:wrap}
.ww-read .ww-chip{position:relative;min-height:26px;height:26px;padding:0 10px;font-size:12.5px}
.ww-read .ww-chip[data-on=true]{background:${soft};border-color:${softLine};color:var(--ww-ink)}
.ww-read-dot{position:absolute;top:2px;right:3px;width:6px;height:6px;border-radius:50%;background:var(--ww-ribbon)}
.ww-read-fit{flex:1;min-height:0;overflow:hidden}
.ww-read-newsbody{display:flex;flex-direction:column;gap:10px}
.ww-read-side{min-width:0;min-height:0;overflow:hidden;display:grid;grid-auto-rows:auto;align-content:stretch;gap:14px}
.ww-read-side>.ww-read-pane{min-height:auto}
.ww-read-cards{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px}
.ww-read-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.ww-read-foot{margin-top:auto;padding-top:2px}
.ww-read .ww-read-btn,.ww-read a.ww-read-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:26px;height:26px;padding:0 10px;border:1px solid var(--ww-line-2);border-radius:8px;background:var(--ww-surface);color:var(--ww-ink);font-size:12.5px;font-weight:400;text-decoration:none;white-space:nowrap}
.ww-read .ww-read-btn:hover:not(:disabled){background:var(--ww-hover)}
.ww-read .ww-read-btn[aria-pressed=true]{background:${soft};border-color:${softLine};color:var(--ww-ink)}
.ww-read .ww-read-btn.ww-primary{background:var(--ww-fill);border-color:var(--ww-fill);color:var(--ww-on-fill)}
.ww-read .ww-read-btn.ww-ghost{border-color:transparent;background:transparent;color:var(--ww-ink-2)}
.ww-read .ww-read-link{min-height:0;padding:0;border:0;background:transparent;color:var(--ww-brand);font-size:12.5px;font-weight:400;white-space:nowrap}
.ww-read .ww-read-link:hover:not(:disabled){background:transparent;text-decoration:underline}
.ww-read .ww-read-mark{flex:none;width:26px;height:26px;min-height:26px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--ww-ink-3);display:inline-grid;place-items:center}
.ww-read .ww-read-mark:hover:not(:disabled){background:var(--ww-hover);color:var(--ww-ink)}
.ww-read-mark svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linejoin:round}
.ww-read .ww-read-mark[aria-pressed=true]{color:var(--ww-brand)}
.ww-read-mark[aria-pressed=true] svg{fill:currentColor}
.ww-read .ww-tag{flex:none}
.ww-read-tag-me{background:${soft};color:var(--ww-ink)}
.ww-read-tag-leak{background:color-mix(in srgb,var(--ww-warn) 14%,transparent);color:var(--ww-warn)}
.ww-read-hint{font-size:12.5px;color:var(--ww-ink-3)}
.ww-read-lead{flex:none;position:relative;overflow:hidden;border:1px solid var(--ww-line-2);border-radius:16px;background:var(--ww-surface-2);padding:14px 16px 20px;display:flex;flex-direction:column;gap:7px}
.ww-read .ww-read-t{min-height:0;padding:0;border:0;border-radius:4px;background:transparent;color:var(--ww-ink);text-align:left;font-weight:400}
.ww-read .ww-read-t:hover:not(:disabled){background:transparent;color:var(--ww-brand)}
.ww-read-t span{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.ww-read .ww-read-lead-t{font:600 clamp(18px,2.2cqw,22px)/1.42 var(--ww-serif)}
.ww-read-lead-d{margin:0;color:var(--ww-ink-2);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.ww-read-rel{margin:0;padding:6px 10px;border-radius:8px;background:${soft};font-size:13px;color:var(--ww-ink)}
.ww-read-rel b{font-weight:600;color:var(--ww-ink);margin-right:8px;white-space:nowrap}
.ww-read-quick{flex:1 0 auto;max-height:calc(var(--n)*62px);list-style:none;margin:0;padding:0;border:1px solid var(--ww-line);border-radius:14px;background:var(--ww-surface-2);overflow:hidden;display:flex;flex-direction:column}
.ww-read-q{flex:1 0 auto;min-height:34px;display:flex;align-items:center;gap:8px;padding:3px 8px 3px 12px;border-top:1px solid var(--ww-line)}
.ww-read-q:first-child{border-top:0}
.ww-read-q-n{flex:none;width:18px;font:600 13px var(--ww-serif);color:var(--ww-ink-3);font-variant-numeric:tabular-nums;text-align:center}
.ww-read-q-m{flex:1;min-width:0;display:flex;flex-direction:column}
.ww-read .ww-read-q-t{font-size:14px;line-height:1.5}
.ww-read-q-d{display:none;font-size:12.5px;line-height:1.45;color:var(--ww-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ww-read-q-s{flex:none;font-size:12px;color:var(--ww-ink-3);white-space:nowrap}
.ww-read-seen .ww-read-t{color:var(--ww-ink-3)}
.ww-read-blank{flex:1 0 auto;margin:0;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 14px;border:1px dashed var(--ww-line-2);border-radius:14px;font-size:13px;color:var(--ww-ink-3)}
.ww-read-today{display:flex;flex-direction:column;gap:10px;margin-bottom:10px}.ww-read-today .ww-read-blank{flex:0 0 auto;display:block;line-height:1.7}.ww-read-today .ww-read-blank strong{display:block;color:var(--ww-ink-2);font-weight:600}
.ww-read-wkme{flex:none;margin:0;padding:10px 12px;border:1px solid var(--ww-orn);border-radius:12px;background:linear-gradient(120deg,var(--ww-orn-2),transparent 60%),var(--ww-surface-2);font-size:13px;color:var(--ww-ink-2)}
.ww-read-newsbody[data-d="0"] .ww-read-q-d{display:block}
.ww-read-newsbody:not([data-d="0"]) .ww-read-q-s{display:none}
.ww-read-newsbody:not([data-d="0"]) .ww-read-lead-d{-webkit-line-clamp:2}
.ww-read-newsbody:is([data-d="2"],[data-d="3"],[data-d="4"]) .ww-read-q .ww-read-tag-plain{display:none}
.ww-read-newsbody:is([data-d="3"],[data-d="4"]) .ww-read-lead-d{display:none}
.ww-read-newsbody:is([data-d="3"],[data-d="4"]) .ww-read-q-t span{-webkit-line-clamp:1}
.ww-read-newsbody:is([data-d="3"],[data-d="4"]) .ww-read-q{min-height:30px;padding-block:1px}
.ww-read-newsbody:is([data-d="3"],[data-d="4"]) .ww-read-lead{padding:10px 14px 14px;gap:5px}
.ww-read-newsbody:is([data-d="3"],[data-d="4"]){gap:8px}
.ww-read-newsbody[data-d="4"] .ww-read-quick{flex:1 1 0;min-height:0;max-height:none;overflow:auto;scrollbar-width:thin}
.ww-read-newsbody[data-d="4"] .ww-read-q{flex:none}
.ww-read-tipcard{flex:1 0 auto;position:relative;border:1px solid var(--ww-line);border-radius:14px;background:var(--ww-surface-2);padding:12px 14px;display:flex;flex-direction:column;gap:7px;min-width:0}
.ww-read-kind{font-size:12px;font-weight:600;color:var(--ww-tip);background:var(--ww-tip-tint);border-radius:5px;padding:0 7px;white-space:nowrap}
.ww-read-kind-usage{color:var(--ww-ink);background:${soft}}
.ww-read-tipcard h4{margin:0;font:600 15.5px/1.45 var(--ww-serif);color:var(--ww-ink);text-wrap:balance}
.ww-read-tipcard p{margin:0;font-size:13px;color:var(--ww-ink-2);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.ww-read-ticks{display:flex;gap:3px;align-items:center}
.ww-read-ticks i{width:10px;height:6px;border-radius:2px;background:transparent;box-shadow:inset 0 0 0 1px var(--ww-line-2)}
.ww-read-ticks i[data-day=issued]{background:var(--ww-tip-tint);box-shadow:none}
.ww-read-ticks i[data-day=partial]{background:color-mix(in srgb,var(--ww-warn-dot) 40%,transparent);box-shadow:none}
.ww-read-ticks i[data-today]{outline:1.5px solid var(--ww-tip);outline-offset:1px}
.ww-read-books{display:flex;flex-direction:column;gap:8px}
.ww-read[data-form=tabs] .ww-read-books{flex-direction:row;flex-wrap:wrap}
.ww-read[data-form=tabs] .ww-read-bookrow{flex:1 1 220px}
.ww-read-bookrow{flex:none;position:relative;overflow:hidden;display:flex;align-items:center;border:1px solid var(--ww-line);border-radius:14px;background:var(--ww-surface-2);min-width:0}
.ww-read-bookrow[data-missing]{filter:saturate(.3)}
.ww-read .ww-read-bookopen{flex:1;min-width:0;display:flex;gap:12px;align-items:center;min-height:0;border:0;border-radius:0;background:transparent;padding:9px 4px 9px 14px;text-align:left;color:inherit;font-weight:400}
.ww-read .ww-read-bookopen:hover:not(:disabled){background:var(--ww-tint)}
.ww-read-bookrow .ww-cover{flex:none;width:var(--ww-read-cover,58px);height:auto;aspect-ratio:3/4}
.ww-read-booktxt{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;justify-content:center}
.ww-read-booktxt small{font-size:12px;color:var(--ww-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ww-read-booktxt strong{font:600 15px/1.4 var(--ww-serif);color:var(--ww-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ww-read-bar{height:4px;border-radius:2px;background:var(--ww-tint);overflow:hidden}
.ww-read-bar i{display:block;height:100%;background:var(--ww-brand);border-radius:2px}
.ww-read-bookrow .ww-book-menu{flex:none;align-self:flex-start;margin:6px 6px 0 0}
.ww-read-next{display:flex;flex-direction:column;gap:2px}
.ww-read .ww-read-nextrow{display:flex;align-items:baseline;gap:10px;min-height:28px;padding:2px 10px;border:0;border-radius:8px;background:transparent;text-align:left;font-weight:400;color:var(--ww-ink)}
.ww-read .ww-read-nextrow:hover:not(:disabled){background:var(--ww-hover)}
.ww-read-nextrow small{flex:none;font-size:12px;color:var(--ww-ink-3)}
.ww-read-nextrow strong{flex:1;min-width:0;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ww-read .ww-read-add{flex:1 0 auto;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;min-height:72px;padding:12px 16px;border:1.5px dashed var(--ww-line-3);border-radius:14px;background:transparent;text-align:left;font-weight:400;color:var(--ww-ink)}
.ww-read-add small{font-size:12.5px;color:var(--ww-ink-3)}
.ww-read-quote{flex:1 0 auto;border:1px solid var(--ww-line);border-radius:14px;background:var(--ww-surface-2);padding:11px 14px;display:flex;flex-direction:column;gap:6px;min-width:0}
.ww-read-quote blockquote{margin:0;font:500 15px/1.65 var(--ww-serif);color:var(--ww-ink);border-left:3px solid ${markLine};padding-left:10px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.ww-read-mine{margin:0;font-size:13px;color:var(--ww-ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ww-read-from{margin:0;font-size:12px;color:var(--ww-ink-3)}
.ww-read[data-form=board] .ww-read-rv .ww-read-foot{padding-inline-end:var(--ww-fab-safe,150px)}
.ww-read-side:not([data-d="0"]) .ww-read-ticksrow{display:none}
.ww-read-side:not([data-d="0"]) .ww-read-bookrow{--ww-read-cover:44px}
.ww-read-side[data-d="1"] .ww-read-tipcard p{-webkit-line-clamp:3}
.ww-read-side:is([data-d="2"],[data-d="3"],[data-d="4"]) .ww-read-tipcard p{-webkit-line-clamp:2}
.ww-read-side[data-d="2"] .ww-read-quote blockquote{-webkit-line-clamp:3}
.ww-read-side:is([data-d="3"],[data-d="4"]) .ww-read-quote blockquote{-webkit-line-clamp:2}
.ww-read-side[data-d="4"]{overflow:auto;scrollbar-width:thin}
.ww-read-side:is([data-d="2"],[data-d="3"],[data-d="4"]) .ww-read-mine,.ww-read-side:is([data-d="3"],[data-d="4"]) :is(.ww-read-from,.ww-read-bar,.ww-read-next){display:none}
.ww-read-form{display:flex;flex-direction:column;gap:8px}
.ww-read-form input{width:100%}
.ww-read-formrow{display:flex;gap:8px;align-items:center}
.ww-read-formrow input{flex:1;width:auto;min-width:0}
.ww-read-like{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px}
.ww-reading-set{display:flex;flex-direction:column;gap:2px;padding:14px 16px;border:1px solid var(--ww-line);border-radius:14px;background:var(--ww-surface-2)}
.ww-reading-set h3{margin:0 0 6px;font:600 15px var(--ww-serif)}
.ww-reading-set .ww-choice{align-items:flex-start;padding:6px 0}
.ww-reading-set .ww-choice span{display:flex;flex-direction:column}
.ww-reading-set .ww-choice small{font-size:12.5px;color:var(--ww-ink-3)}
.ww-reading-sub{padding-left:26px}
.ww-reading-review{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 0}
.ww-reading-review>span{display:flex;flex-direction:column}
.ww-reading-review small{font-size:12.5px;color:var(--ww-ink-3)}
::highlight(ww-book-mark){background-color:${mark}}
::highlight(ww-book-mark-noted){background-color:${mark};text-decoration:underline;text-decoration-color:${markLine};text-decoration-thickness:2px;text-underline-offset:3px}
.ww-book-marks{display:flex;flex-direction:column;gap:10px;min-width:0;padding:16px 14px;border-left:1px solid var(--ww-rule);overflow:auto;background:var(--ww-paper)}
.ww-book-marks h3{margin:0;font:600 14px var(--ww-serif)}
.ww-book-marks .ww-read-quote{flex:none;background:var(--ww-sheet)}
.ww-book-marks .ww-read-quote blockquote{font-size:14px;display:block}
.ww-book-marks .ww-read-mine{white-space:normal}
.ww-book-marks-help{margin:0;font-size:12.5px;color:var(--ww-ink-2)}
.ww-book-body[data-marks=open]{grid-template-columns:clamp(12.5rem,22%,20rem) minmax(0,1fr) clamp(13.5rem,24%,19rem)}
.ww-book-body[data-marks=open][data-toc=closed]{grid-template-columns:minmax(0,1fr) clamp(13.5rem,24%,19rem)}
@container ww-book (max-width:52rem){.ww-book-marks{position:absolute;inset:0 0 0 auto;z-index:3;width:min(18.75rem,85%);box-shadow:-12px 0 30px -18px #0006}}
.ww-book-selbar{position:fixed;z-index:6;transform:translateX(-50%);display:flex;align-items:center;gap:2px;padding:4px;border-radius:10px;background:var(--ww-fill,var(--dsw-alias-label-primary));color:var(--ww-on-fill,var(--dsw-alias-bg-layer-1));box-shadow:0 12px 30px -12px #0008;white-space:nowrap}
.ww-book .ww-book-selbar button{min-height:0;height:28px;padding:0 10px;border:0;border-radius:7px;background:transparent;color:inherit;font-size:13px;font-weight:400}
.ww-book .ww-book-selbar button:hover:not(:disabled){background:color-mix(in srgb,currentColor 18%,transparent)}
.ww-book .ww-book-selbar input{width:min(260px,46vw);height:28px;min-height:0;border:0;border-radius:7px;padding:0 8px;font-size:13px;background:color-mix(in srgb,currentColor 14%,transparent);color:inherit;outline:none}
.ww-book-selbar input::placeholder{color:color-mix(in srgb,currentColor 55%,transparent)}
.ww-book .ww-book-markbtn{min-height:0;height:28px;padding:0 10px;border:1px solid var(--ww-rule);border-radius:8px;background:transparent;color:var(--ww-ink-2);font-size:12.5px;font-weight:400;white-space:nowrap}
.ww-book .ww-book-markbtn[aria-expanded=true]{background:var(--ww-sheet);color:var(--ww-ink)}
`;
