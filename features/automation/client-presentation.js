
/** 领域文案与样式；组合入口只保留原有级联位置。 */
export const zh = {
  "taskSaved": "定时任务已保存",
  "taskCancelled": "已取消这个定时任务",
  "schedule": "定时任务",
  "taskPaused": "已暂停",
  "legacyScheduleSettings": "旧版：打开插件设置",
  "taskUnavailableShort": "DSH 定时服务尚未就绪",
  "knowledgeTask": "每日记忆",
  "thinkingTask": "每周思考",
  "thinkingTaskHelp": "启用后每周读一遍上周的日记、任务记录和收件箱，写周记开头的“待你决定”和“本周思考”，把站得住的认识写进知识笔记；只读写知识库，不读 DSH 对话",
  "taskOutdatedKnowledge": "每日记忆的任务指令需要更新或恢复",
  "taskOutdated": "任务指令需要更新或恢复",
  "taskOutdatedHelp": "将按当前鲸翼内置指令更新任务内容；处理范围和时间规则保持不变，已有笔记与记录都会保留",
  "taskUpgradeKnowledge": "更新每日记忆指令",
  "taskUpgrade": "更新任务指令",
  "taskUpgraded": "任务指令已更新",
  "taskOutdatedWorkspaces": "工作区目录有变化，需要刷新处理范围",
  "taskOutdatedWorkspacesHelp": "有工作区切换了主目录或增删，每日记忆已先暂停读会话，避免按旧目录处理。点一下按当前工作区目录刷新，时间和选中的处理范围照旧",
  "taskRefreshScope": "刷新处理范围",
  "taskScopeRefreshed": "已按当前工作区目录刷新处理范围",
  "taskOutdatedWorkspacesMissing": "已选中的工作区已被移除，需要重新选择处理范围",
  "taskOutdatedWorkspacesMissingHelp": "你指定的部分工作区已不在 DSH 里，每日记忆已先暂停读会话，不会自动扩大到全部工作区。请点“修改处理范围”重新勾选并保存",
  "taskDisabled": "未启用",
  "enableTask": "设置并启用",
  "newTask": "新增定时任务",
  "taskScopeHelp": "启用后每天整理你在 DSH 里的普通对话（不含子任务和自动任务），写成日记、任务记录和项目进展，存进知识库，不会扫描电脑上的其他文件",
  "taskModelHelp": "任务第一次运行用 DSH 的默认模型，之后一直沿用任务会话里的模型，不跟着默认模型变；要换模型，打开原会话在 DSH 里切换。运行可能产生模型费用",
  "scheduleUnavailable": "新版请检查 DSH 启动日志并重启；旧版请确认官方定时任务插件已启用，然后刷新；草稿会保留",
  "taskTitle": "任务名称",
  "taskPrompt": "工作指令",
  "taskExpertHelp": "选了专家，每次运行都带上这位专家的岗位说明、技能、记忆和模型，跑完它会把进度记进自己的记忆，下次接着往下做",
  "taskExtensionOf": "「{name}」登记的任务",
  "taskExtensionClosed": "所属扩展已关闭",
  "taskExtensionHelp": "名字、时间和说明由「{name}」维护，你可以暂停和恢复；暂停后到点不运行",
  "taskExtensionClosedHelp": "「{name}」现在没有打开，到点会跳过；重新打开后照常运行。不再需要的话可以取消这个任务",
  "taskExtensionSessions": "这个任务会读你 {since} 以后的对话，用来完成上面的事；暂停期间的对话不读",
  "taskDraftKept": "还有一个没保存的定时任务草稿，先处理完它再加新的",
  "taskRule": "时间规则",
  "taskSeconds": "秒数",
  "taskAt": "时间（含时区的 ISO 日期）",
  "taskExpression": "Cron 表达式",
  "taskWeekdays": "星期（1 周一至 7 周日）",
  "submitTask": "确认创建计划",
  "cancelPlan": "取消计划",
  "cancelPlanHelp": "取消后将停止定时执行，并删除该计划的执行记录；已生成的会话和知识库笔记会保留",
  "openTaskSession": "打开原会话",
  "taskRunNow": "立即执行",
  "taskRunSent": "执行请求已提交给任务会话，运行完成后将在此显示结果（不代表已运行成功）；下次定时执行时间不变",
  "taskActive": "已启用",
  "taskInactive": "计划已结束",
  "taskHistory": "执行记录",
  "historyHelp": "结果取自任务会话里那一次的结束情况；查不到时显示“结果未知”，不代表成功或失败",
  "noHistory": "暂无执行记录",
  "historyEarlier": "更早的记录已被清理",
  "historyMore": "加载更早记录",
  "taskLegacy": "旧知识计划",
  "taskLegacyHelp": "这些是旧版工作台创建的计划。请先取消旧计划，再启用每日记忆，避免重复执行",
  "taskPending": "上次创建结果尚未确认",
  "taskPendingHelp": "上次创建可能已经成功。请先查看原会话确认，避免重复创建",
  "taskRecover": "查看原会话和计划",
  "taskContinue": "继续原会话创建",
  "taskPendingMissing": "未找到已创建的计划；确认原会话后可继续创建",
  "taskPendingConflict": "上次创建尚未确认，请先查看原会话",
  "taskPendingOtherExpert": "上次未确认的定时任务属于「{name}」，请回到「{name}」的详情里查看或继续创建",
  "taskCacheError": "创建恢复记录尚未可靠保存，请检查浏览器存储后重试；尚未发起新建",
  "taskReadback": "没能确认计划是否保存成功，草稿还在；请刷新查看",
  "taskReload": "读取最新版本（保留草稿）",
  "taskAlreadyExists": "已经有一个同类的定时任务，请在列表里查看或管理原任务",
  "taskScopeOrphaned": "正在编辑处理范围的原「每日记忆」任务已被删除或替换，未提交的范围草稿仍保留在此",
  "taskCreateOrphaned": "已存在新的「{title}」任务，当前未提交的新建草稿仍保留在此",
  "taskScopeApplyReplacement": "应用到新任务（保留草稿）",
  "taskScopeReenable": "用此范围重新启用",
  "taskScopeDiscardDraft": "放弃旧草稿",
  "taskDiscard": "放弃任务草稿",
  "taskDiscardConfirm": "放弃未提交的修改？",
  "time": "每日时间",
  "timeZone": "时区",
  "taskTime": "下次时间",
  "legacyTimeZone": "原任务时区：{zone}",
  "convertBeijingTime": "改为北京时间",
  "beijingTime": "北京时间",
  "workspaceAll": "全部工作区",
  "workspaceSelected": "已选 {count} 个工作区",
  "workspaceScope": "处理范围",
  "workspaceScopeHelp": "全选后可取消个别工作区；每日记忆只读取纳入范围的会话",
  "taskLastRun": "上次运行",
  "taskNeverRun": "尚未运行",
  "taskSessionEmpty": "「{title}」尚未运行，任务会话中暂无内容；{next}执行一次后再打开，即可查看过程与结果",
  "taskSessionEmptyNext": "下一次是 {time}，",
  "runLate": "{time} 补上",
  "runStatus_waiting": "排队中",
  "runStatus_running": "进行中",
  "runStatus_completed": "已完成",
  "runStatus_error": "执行失败",
  "runStatus_interrupted": "已中断",
  "runStatus_incomplete": "未完成",
  "runStatus_skipped": "未执行",
  "openNativeSchedule": "在 DSH 管理",
  "openNativeSchedulesAll": "打开 DSH 自动化任务",
  "nativeScheduleOpened": "已打开 DSH「自动化任务」，请在列表里找「{title}」",
  "nativeScheduleManualNamed": "请在 DSH 左侧栏打开「自动化任务」，找到「{title}」",
  "nativeScheduleManual": "请在 DSH 左侧栏打开「自动化任务」",
  "taskEditScope": "修改处理范围",
  "taskScopeSaved": "处理范围已保存",
  "workspaceExcluded": "全部工作区（已排除 {count} 个）",
  "taskLegacyBlock": "请先取消旧知识计划，再启用每日记忆",
  "runStatus_unknown": "结果未知"
};
export const en = {
  "legacyTimeZone": "Existing time zone: {zone}",
  "convertBeijingTime": "Use Beijing time",
  "beijingTime": "Beijing time",
  "workspaceAll": "All workspaces",
  "workspaceSelected": "{count} workspaces selected",
  "workspaceScope": "Workspaces",
  "workspaceScopeHelp": "Exclude individual workspaces from Daily memory",
  "taskLastRun": "Last run",
  "taskNeverRun": "Not run yet",
  "taskSessionEmpty": "“{title}” has not run yet, so its task session is still empty. {next}Open it after the first run to see the work and the result",
  "taskSessionEmptyNext": "The next run is at {time}. ",
  "runLate": "caught up at {time}",
  "runStatus_waiting": "Queued",
  "runStatus_running": "Running",
  "runStatus_completed": "Done",
  "runStatus_error": "Failed",
  "runStatus_interrupted": "Interrupted",
  "runStatus_incomplete": "Cut off",
  "runStatus_skipped": "Not run",
  "runStatus_unknown": "Result unknown",
  "taskExpertHelp": "With an expert, every run brings that expert's role guide, skills, memory and model, and it records its progress in its memory",
  "taskExtensionOf": "Registered by {name}",
  "taskExtensionClosed": "Extension is off",
  "taskExtensionHelp": "{name} maintains the name, time and instructions. You can pause and resume it; a paused task does not run",
  "taskExtensionClosedHelp": "{name} is not turned on, so runs are skipped. They continue once it is back on. Cancel the task if you no longer need it",
  "taskExtensionSessions": "This task reads your conversations from {since} on to do the work above; conversations while it is paused are not read",
  "openNativeSchedule": "Manage in DSH",
  "openNativeSchedulesAll": "Open DSH Schedules",
  "nativeScheduleOpened": "Opened DSH Schedules. Look for “{title}” in the list",
  "nativeScheduleManualNamed": "Open Schedules from the DSH sidebar and find “{title}”",
  "nativeScheduleManual": "Open Schedules from the DSH sidebar",
  "taskEditScope": "Edit scope",
  "taskScopeSaved": "Workspace scope saved",
  "taskOutdatedWorkspaces": "Workspace folders changed — refresh scope",
  "taskOutdatedWorkspacesHelp": "A workspace changed its main folder or list, so Daily memory paused reading sessions. Refresh to update with the current workspace folders; your schedule and selected workspaces stay the same",
  "taskRefreshScope": "Refresh scope",
  "taskScopeRefreshed": "Workspace scope refreshed",
  "taskOutdatedWorkspacesMissing": "Selected workspace removed — choose scope again",
  "taskOutdatedWorkspacesMissingHelp": "Some workspaces you selected are no longer in DSH, so Daily memory paused reading sessions instead of expanding to all workspaces. Click Edit scope to choose again and save",
  "workspaceExcluded": "All workspaces ({count} excluded)",
  "taskLegacyBlock": "Cancel the legacy plan first before enabling Daily memory",
  "taskPendingOtherExpert": "The unconfirmed task belongs to “{name}”. Return to “{name}” to check or continue it",
  "taskAlreadyExists": "A scheduled task of this type already exists. Check or manage it in the list",
  "taskScopeOrphaned": "The Daily memory task being edited was deleted or replaced; your scope draft is kept here",
  "taskCreateOrphaned": "A new “{title}” task already exists; your unsubmitted draft is kept here",
  "taskScopeApplyReplacement": "Apply to new task (keep draft)",
  "taskScopeReenable": "Re-enable with this scope",
  "taskScopeDiscardDraft": "Discard old draft",
  "taskDraftKept": "There is an unsaved task draft. Finish it before adding a new one"
};
export const styles = [
`
.ww-page .ww-task-time{display:flex;flex-wrap:wrap;align-items:end;gap:16px;margin-block:16px}.ww-page .ww-task-time .ww-field{flex:0 1 12em;min-width:9em}.ww-page .ww-task-time>span{padding-bottom:10px}.ww-page .ww-workspace-options{max-height:min(17.5rem,50dvh);overflow:auto}.ww-page .ww-workspace-options .ww-choice{display:flex;gap:8px;align-items:start;padding:8px}.ww-page .ww-workspace-options small{display:block;overflow-wrap:anywhere}`,
`
.ww-task-empty{min-height:100%;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:16px;color:var(--dsw-alias-label-secondary)}.ww-task-empty h2{font-size:16px}`,
`.ww-workspace-options{min-width:min(15.625rem,calc(100vw - 48px));max-width:min(30rem,calc(100vw - 48px))}`,
`
    .ww-schedule-off{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:12px 16px;margin:0 0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}.ww-schedule-off p{margin:2px 0 0}.ww-page .ww-schedule-off .ww-primary{margin:0}`,
// 2026-10-25 随皮点缀（保留仍在用的概况事实卡、规则预览、执行记录弹窗样式；2026-12-27 已移除独立定时任务页分栏与 .ww-task-fact-err 死样式）。
`.ww-task-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12.5rem),1fr));gap:12px;margin:4px 0 16px}.ww-task-fact{display:flex;flex-direction:column;gap:4px;padding:14px 16px;border-radius:12px;background:var(--ww-surface-2)}.ww-task-fact small{font-size:12px;letter-spacing:.06em;color:var(--ww-ink-3)}.ww-task-fact strong{display:inline-flex;align-items:center;gap:8px;font-size:17px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--ww-ink)}.ww-task-fact span{font-size:12.5px;color:var(--ww-ink-2)}
.ww-task-preview{margin:4px 0 8px;padding:10px 12px;border-radius:10px;background:var(--ww-tint);font-size:13.5px;color:var(--ww-ink);font-variant-numeric:tabular-nums}
.ww-task-runs{display:flex;flex-direction:column;gap:2px;margin:12px 0 0;padding:0;list-style:none}.ww-task-runs li{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--ww-line)}.ww-task-runs li:first-child{border-top:0}.ww-task-runs .ww-task-run{margin:0;font-variant-numeric:tabular-nums}`,
// 2026-12-27 定时任务下沉到知识积累抽屉、每日阅读设置与专家详情：卡片、头部对齐、状态行、表单与列表。
`.ww-kn-task-card{display:flex;flex-direction:column;gap:10px;margin:12px 0}.ww-kn-task-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:nowrap}.ww-kn-task-head>div:first-child{min-width:0;flex:1 1 auto;display:flex;flex-direction:column;gap:2px}.ww-kn-task-head>button,.ww-kn-task-head>.ww-row{flex-shrink:0}.ww-kn-task-head>button{white-space:nowrap}.ww-kn-task-head h3{margin:0;font-size:15px;font-weight:600}.ww-kn-task-run{margin:0;display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--ww-ink-2);font-variant-numeric:tabular-nums}.ww-kn-task-scope{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 10px;border-radius:10px;background:var(--ww-surface-2);font-size:12.5px}.ww-kn-task-form{display:flex;flex-direction:column;gap:10px}.ww-kn-legacy-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:8px;border-top:1px solid var(--ww-line)}.ww-kn-legacy-row>div:first-child{display:flex;flex-direction:column;gap:2px;min-width:0}.ww-expert-schedules{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}.ww-page .ww-expert-schedule-title{border:0;background:transparent;padding:0;min-height:0;color:var(--ww-ink);font:600 14.5px/1.4 var(--ww-serif);text-align:left;cursor:pointer;overflow-wrap:anywhere}.ww-page .ww-expert-schedule-title:hover:not(:disabled){background:transparent;color:var(--ww-brand)}.ww-news-schedule{margin-bottom:14px}`
];

// 专属错误只解释本领域；输入原文与公共运输错误由共用呈现机制处理。
export const errors = {
  "SCHEDULE_DISABLED": [
    "DSH 定时服务尚未就绪",
    "新版请检查 DSH 启动日志并重启；旧版请确认官方定时任务插件已启用，然后刷新"
  ],
  "AUTOMATION_UNAVAILABLE": [
    "DSH 定时服务尚未就绪",
    "新版请检查 DSH 启动日志并重启；旧版请确认官方定时任务插件已启用，然后刷新"
  ],
  "LEGACY_SCHEDULE": [
    "这是旧版工作台留下的知识整理计划，不能修改，也不能和每日记忆同时启用",
    "请先在列表里取消旧计划，再启用每日记忆；已整理进知识库的内容会保留"
  ],
  "SCHEDULE_EXISTS": [
    "已经有一个同类的定时任务",
    "请在列表里找到原任务查看或编辑，不用重复创建"
  ],
  "SCHEDULE_CONTROL_UNAVAILABLE": [
    "当前 DSH 版本不支持暂停和恢复定时任务",
    "不需要时可以取消这个任务，之后再重新创建"
  ],
  "AUTOMATION_IDENTITY": [
    "没能确认这个定时任务对应的会话（插件问题）",
    "请刷新后重试；仍不行请重启 DSH"
  ],
  "SCHEDULE_ENDED": [
    "要操作的内容已经不存在（数据已变化）",
    "请刷新列表后重试"
  ],
  "SCHEDULE_RETIRED": [
    "要操作的内容已经不存在（数据已变化）",
    "请刷新列表后重试"
  ],
  "AUTOMATION_SESSION": [
    "要操作的内容已经不存在（数据已变化）",
    "请刷新列表后重试"
  ],
  "TASK_STATUS_UNKNOWN": [
    "暂时无法确认这个扩展任务在 DSH 里的启停状态（服务暂不可用）",
    "为避免读取暂停期间的对话，本次先不读会话；请检查 DSH 定时服务后重试"
  ]
};
export const inputCodes = [
  "AUTOMATION_PROMPT"
];
