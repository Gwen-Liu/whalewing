
/** 领域文案与样式；组合入口只保留原有级联位置。 */
export const zh = {
  "assistantPreviewMissing": "当前 DSH 版本不支持资料预览，会话和草稿都还在",
  "assistantPreviewRetry": "重试资料预览",
  "assistantMove": "移动{assistant}",
  "assistantDrag": "点击打开，按住可拖动到其他位置",
  "assistantResize": "调整助手大小",
  "draftPrepared": "讨论提议已放入输入框，可编辑后发送",
  "draftUnavailable": "输入框尚未就绪或正在提交，提议未写入；请稍后重试",
  "questionHelp": "和{assistantShort}一起处理工作、查阅知识；只提问不会自动修改笔记",
  "askCurrent": "选用当前笔记",
  "clearSelection": "清空所选",
  "assistantDock": "停靠",
  "assistantFloat": "悬浮",
  "assistantMinimize": "收起助手",
  "assistantOpen": "打开{assistant}",
  "assistantStart": "开始与{assistantShort}协作",
  "assistantMissing": "{assistant}已删除，请在专家管理中恢复",
  "generalScope": "未选笔记 · {assistantShort}会按需查找知识",
  "noteScope": "当前资料",
  "assistantHistory": "在主会话打开",
  "assistantNew": "新对话",
  "assistantMenu": "{assistant}的更多操作",
  "assistantDetail": "详情、技能和记忆",
  "assistantEdit": "改名字、头像和说明",
  "assistantReset": "恢复原版",
  "assistantNewDone": "已开始一段新对话，原来那段还在 DSH 侧栏里",
  "citeNotes": "引用所选笔记",
  "citeLabel": "{count} 篇笔记",
  "citeHelp": "点击输入框旁的引用按钮，将这些笔记加入当前问题。实际发送范围以输入框中的资料标签为准",
  "citeQuestion": "请结合所附资料回答本条消息中的用户问题",
  "citeFailed": "资料未加入输入框，请保持原问题后重试",
  "assistantTagline": "让知识成为你的工作伙伴",
  "citePathUnsupported": "这篇笔记的路径无法作为附件引用，请修改文件名后重试；你的问题还在",
  "dispatchStrip": "已委派任务",
  "dispatchStripHelp": "{assistantShort}最近 7 天委派给专家的任务：进行中与待审批的全部显示，已结束的保留最近 3 项",
  "dispatchWaitingCount": "{count} 项待审批",
  "dispatchActiveCount": "{count} 项进行中",
  "dispatchDoneCount": "最近已完成 {count} 项",
  "dispatchState_queued": "已派出",
  "dispatchState_running": "进行中",
  "dispatchState_waiting": "待审批",
  "dispatchState_completed": "已完成",
  "dispatchState_error": "执行失败",
  "dispatchState_interrupted": "已中断",
  "dispatchState_incomplete": "未完成",
  "dispatchState_unknown": "结果未知",
  "dispatchOpen": "打开",
  "dispatchApprove": "去审批"
};
export const en = {
  "draftPrepared": "The discussion proposal is in your draft. Edit it before sending",
  "draftUnavailable": "The input is not ready or is submitting. Nothing was inserted; try again shortly"
};
/** 交接卡片的文案单独成组，按当前语言取用；不并入工作台词条快照，审查词条时再决定是否合并。 */
export const handoffText = {
  preparing: { zh: '正在整理交接说明…', en: 'Preparing the handoff note…' },
  running: { zh: '正在为专家新建任务：{title}', en: 'Creating the expert task: {title}' },
  stopped: { zh: '交接已停止，没有确认新任务', en: 'Handoff stopped. No task was confirmed' },
  error: { zh: '没有交给专家：{message}', en: 'Not handed off: {message}' },
  declined: { zh: '你没有批准，没有交给专家', en: 'You declined, so nothing was handed off' },
  errorUnknown: { zh: '原因见助手的回复', en: 'see the assistant reply for the reason' },
  done: { zh: '已交给{expert}：{title}', en: 'Handed off to {expert}: {title}' },
  open: { zh: '打开任务', en: 'Open task' },
  copy: { zh: '复制交接说明', en: 'Copy handoff note' },
  draft: { zh: '交接说明', en: 'Handoff note' },
  draftReady: { zh: '交接说明已放进输入框，看过再发送', en: 'The handoff note is in the input. Review it before sending' },
  draftKept: { zh: '输入框里已有内容，交接说明没有覆盖；需要时复制后粘贴', en: 'The input already has text, so the handoff note was not added. Copy and paste it if needed' },
  started: { zh: '这个任务已经开始过，交接说明没有再放进输入框', en: 'This task has already started, so the handoff note was not added again' },
  unsupported: { zh: '当前 DSH 版本不能预先填写输入框；任务已打开，请复制交接说明后粘贴发送', en: 'This DSH version cannot prefill the input. The task is open; copy the handoff note and paste it' },
  draftFailed: { zh: '交接说明没能放进输入框；任务已打开，请复制后粘贴发送', en: 'The handoff note could not be added. The task is open; copy and paste the note' },
  blocked: { zh: '输入框正在提交，交接说明没有放入；请稍后重试', en: 'The input is submitting, so the handoff note was not added. Try again shortly' },
  retry: { zh: '重试', en: 'Retry' },
  copied: { zh: '交接说明已复制', en: 'Handoff note copied' },
  copyFailed: { zh: '没能复制，请展开「交接说明」手动复制', en: 'Could not copy. Expand the handoff note and copy it manually' },
  // 派出去直接开工后的进度（取自那个任务的记录）。
  dispatch_queued: { zh: '已派出给{expert}：{title}', en: 'Sent to {expert}: {title}' },
  dispatch_running: { zh: '{expert}进行中：{title}', en: '{expert} is working on: {title}' },
  dispatch_waiting: { zh: '{expert}待审批：{title}', en: '{expert} is waiting for your approval: {title}' },
  dispatch_completed: { zh: '{expert}已完成：{title}', en: '{expert} finished: {title}' },
  dispatch_error: { zh: '{expert}执行失败：{title}', en: '{expert} hit an error: {title}' },
  dispatch_interrupted: { zh: '{expert}已中断：{title}', en: '{expert} was stopped: {title}' },
  dispatch_incomplete: { zh: '{expert}未完成（输出已达上限）：{title}', en: '{expert} ran out of output: {title}' },
  dispatch_unknown: { zh: '已委派给{expert}（结果未知）：{title}', en: 'Sent to {expert} (result unknown): {title}' },
  approve: { zh: '去审批', en: 'Review approval' },
  reply: { zh: '交付开头', en: 'Start of the delivery' },
};
/** 小鲸建专家、改专家的卡片。 */
export const expertEditText = {
  saving: { zh: '正在保存专家…', en: 'Saving the expert…' },
  running: { zh: '正在保存专家「{name}」…', en: 'Saving the expert “{name}”…' },
  stopped: { zh: '已停止，专家没有保存', en: 'Stopped. The expert was not saved' },
  error: { zh: '专家没有保存：{message}', en: 'Expert not saved: {message}' },
  declined: { zh: '你没有批准，专家没有保存', en: 'You declined, so the expert was not saved' },
  created: { zh: '已建好专家「{name}」', en: 'Created the expert “{name}”' },
  updated: { zh: '已修改「{name}」：{fields}', en: 'Updated “{name}”: {fields}' },
  view: { zh: '查看专家团队', en: 'View in Experts' },
  scheduleRunning: { zh: '正在创建定时任务…', en: 'Creating the scheduled task…' },
  scheduleError: { zh: '定时任务未创建：{message}', en: 'Scheduled task not created: {message}' },
  scheduleDeclined: { zh: '你没有批准，定时任务未创建', en: 'You declined, so the scheduled task was not created' },
  scheduleDone: { zh: '已为「{name}」创建定时任务「{title}」', en: 'Created the scheduled task “{title}” for “{name}”' },
  scheduleView: { zh: '打开 DSH 自动化任务', en: 'Open DSH Schedules' },
  name: { zh: '名字', en: 'name' }, description: { zh: '介绍', en: 'description' }, prompt: { zh: '岗位说明', en: 'role guide' }, skills: { zh: '技能', en: 'skills' }, avatar: { zh: '头像', en: 'avatar' },
  separator: { zh: '、', en: ', ' },
};
export const styles = [
`.ww-page h1:where(:not(.ww-assistant-conversation *)),.ww-page h2:where(:not(.ww-assistant-conversation *)),.ww-page h3:where(:not(.ww-assistant-conversation *)){font-weight:500;margin:0}.ww-page h1:where(:not(.ww-assistant-conversation *)){font-size:22px}.ww-page h2:where(:not(.ww-assistant-conversation *)){font-size:16px}.ww-page h3:where(:not(.ww-assistant-conversation *)){font-size:14px}`,
`
    .ww-page button:where(:not(.ww-assistant-conversation *))[aria-selected=true],.ww-page .ww-selected{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}`,
`.ww-page label:where(:not(.ww-assistant-conversation *)){display:flex;gap:6px;flex-direction:column;min-width:0}
    .ww-page input:where(:not(.ww-assistant-conversation *))[type=checkbox]{width:16px;height:16px}.ww-page input:where(:not(.ww-assistant-conversation *)):not([type=checkbox]),.ww-page select:where(:not(.ww-assistant-conversation *)){width:100%}`,
`.ww-page textarea:where(:not(.ww-assistant-conversation *)){width:100%;min-height:clamp(8rem,30dvh,20rem);resize:vertical;font-family:ui-monospace,monospace;margin:8px 0;white-space:pre-wrap}.ww-page pre:where(:not(.ww-assistant-conversation *)){white-space:pre-wrap;overflow-wrap:anywhere}`,
`
    .ww-assistant{border:1px solid var(--dsw-alias-border-l1);border-radius:20px;overflow:hidden;display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--dsw-alias-bg-layer-2);box-shadow:0 4px 18px var(--dsw-alias-border-l1);transition:box-shadow .18s ease}.ww-assistant[hidden]{display:none}.ww-assistant-header{display:flex;align-items:center;gap:10px;padding:18px 16px 10px}.ww-assistant-header h2{font-size:15px}.ww-assistant-header small{display:block;font-size:11px;color:var(--dsw-alias-label-secondary)}.ww-assistant-tools{padding:0 12px 10px;gap:4px}.ww-page .ww-assistant-tools button{border:0;background:transparent;font-size:11px;padding:3px 6px}.ww-assistant-context{padding:8px 14px;border-top:1px solid var(--dsw-alias-border-l1);border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px;flex:none;max-height:40%;overflow:auto}.ww-assistant-context ul{margin:8px 0;padding-left:16px}.ww-assistant-context li{overflow-wrap:anywhere}.ww-assistant-context textarea{min-height:64px;height:72px;margin:6px 0;font-family:inherit}.ww-assistant-context button{font-size:11px;padding:4px 7px}.ww-assistant-welcome{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:28px;flex:1;text-align:center}.ww-assistant-welcome p{font-size:12px}`,
`.ww-assistant-conversation{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;position:relative}.ww-assistant-float{position:fixed;bottom:24px;right:24px;width:min(calc(100vw - 32px),clamp(22.5rem,30vw,35rem));height:min(calc(100dvh - 80px),clamp(26rem,80dvh,56rem));z-index:100;resize:both;max-width:calc(100vw - 32px);max-height:calc(100dvh - 80px)}.ww-page .ww-assistant-bubble{position:absolute;right:12px;bottom:12px;z-index:90;touch-action:none;user-select:none;cursor:grab;border-radius:24px;padding:12px 18px;box-shadow:0 6px 20px var(--dsw-alias-border-l3);background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-1)}`,
`
    .ww-page button:where(:not(.ww-assistant-conversation *)){transition:background .12s ease,transform .12s ease}.ww-page button:where(:not(.ww-assistant-conversation *)):active:not(:disabled){transform:scale(.98)}`,
`.ww-page pre:where(:not(.ww-assistant-conversation *)){font-size:12px}`,
`
    .ww-assistant{border-radius:16px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 3px 16px var(--dsw-alias-border-l1)}.ww-assistant-header{padding:14px 14px 8px}.ww-assistant-header small{line-height:18px}.ww-assistant-tools{padding:0 10px 8px}.ww-assistant-context{padding:8px 12px;font-size:11px}.ww-assistant-context .ww-row{gap:3px}.ww-assistant-context button{border:0;background:var(--dsw-alias-interactive-bg-hover);padding:4px 6px}.ww-assistant-context .ww-muted{font-size:11px;line-height:18px;margin:8px 0 0}.ww-assistant-welcome{justify-content:flex-start;padding:min(4rem,8dvh) 1.75rem 1.5rem;gap:12px}.ww-assistant-welcome h3{font-size:17px}.ww-assistant-welcome p{max-width:32ch;line-height:22px;margin:0}.ww-assistant-welcome .ww-primary{margin-top:12px;border-radius:9px;padding:8px 16px;font-size:12px}.ww-assistant-welcome .ww-avatar{width:60px;height:60px}`,
`
    .ww-assistant-chat{display:flex;flex-direction:column;flex:1 0 auto;min-height:0}.ww-assistant-float{resize:none}.ww-assistant-float .ww-assistant-header{cursor:move;touch-action:none;user-select:none}.ww-page .ww-assistant-minimize{margin-left:auto;flex:none;width:30px;height:30px;padding:0;border:0;background:transparent;font-size:0;border-radius:8px}.ww-assistant-minimize::before{content:'−';font-size:20px;line-height:1}.ww-resize{position:absolute;z-index:110;touch-action:none}.ww-resize-n,.ww-resize-s{height:8px;left:10px;right:10px;cursor:ns-resize}.ww-resize-n{top:0}.ww-resize-s{bottom:0}.ww-resize-e,.ww-resize-w{width:8px;top:10px;bottom:10px;cursor:ew-resize}.ww-resize-e{right:0}.ww-resize-w{left:0}.ww-resize-ne,.ww-resize-se,.ww-resize-sw,.ww-resize-nw{width:14px;height:14px}.ww-resize-ne{top:0;right:0;cursor:nesw-resize}.ww-resize-se{bottom:0;right:0;cursor:nwse-resize}.ww-resize-sw{bottom:0;left:0;cursor:nesw-resize}.ww-resize-nw{top:0;left:0;cursor:nwse-resize}
    .ww-assistant-float{max-width:none;max-height:none}.ww-resize:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}`,
`@media(max-width:850px){.ww-workspace-dock{grid-template-columns:minmax(0,1fr)}.ww-assistant-dock{left:auto;right:16px;width:min(480px,calc(100% - 32px))}}@media(max-width:520px){.ww-assistant-dock{left:12px;right:12px;width:auto}}`,
`
    .ww-page button:where(:not(.ww-assistant-conversation *)):disabled{transition:opacity .15s ease .5s}.ww-assistant-bubble:active{cursor:grabbing}`,
`
    .ww-page .ww-assistant-bubble{position:fixed}`,
// 2026-11-08 小鲸面板上的“派出去的事”。
`.ww-dispatch-strip{flex:none;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11px;max-height:32%;overflow:auto}.ww-dispatch-strip summary{cursor:pointer;color:var(--dsw-alias-label-primary)}.ww-dispatch-strip summary small{margin-left:6px;font-size:11px;color:var(--dsw-alias-label-secondary)}.ww-dispatch-strip ul{list-style:none;margin:6px 0 2px;padding:0;display:flex;flex-direction:column;gap:4px}.ww-dispatch-strip li{display:flex;align-items:center;gap:8px;min-width:0}.ww-dispatch-state{--ww-tone:var(--dsw-alias-label-secondary);flex:none;padding:0 7px;border-radius:999px;font-size:11px;line-height:18px;color:var(--ww-tone);background:color-mix(in srgb,var(--ww-tone) 12%,transparent)}.ww-dispatch-strip li[data-status=waiting] .ww-dispatch-state{--ww-tone:var(--ww-warn,#d97706)}.ww-dispatch-strip li:is([data-status=running],[data-status=queued]) .ww-dispatch-state{--ww-tone:var(--dsw-alias-state-business-primary,#2563eb)}.ww-dispatch-strip li[data-status=completed] .ww-dispatch-state{--ww-tone:var(--ww-ok,#16a34a)}.ww-dispatch-strip li:is([data-status=error],[data-status=incomplete]) .ww-dispatch-state{--ww-tone:var(--ww-err,#dc2626)}.ww-dispatch-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}.ww-page .ww-dispatch-strip button{flex:none;border:0;border-radius:7px;padding:2px 8px;font-size:11px;background:var(--dsw-alias-interactive-bg-hover)}`
];

// 专属错误只解释本领域；输入原文与公共运输错误由共用呈现机制处理。
