import { defineTool } from '@deepseek-ai/dsh-tools';
import { approveEscalation } from '@deepseek-ai/dsh-sandbox';
import { deliveredPrompts, isScheduledDelivery, latestInput } from '../../src/schedule-notice.js';
import { verifyBuiltInPrompt, hasMissingSelectedWorkspace } from '../automation/automation.js';
/**
 * 只读的动作不审批（2026-11-08 用户定）：真模型验证时一次问答要连批三四次读、搜，DSH 自己的文件沙箱也只管写、不管读。
 * 写入、删除、恢复、提交覆盖照样每次经原生审批，走唯一知识算法，不取得额外文件权限。
 */
export const knowledgeReadOnly = new Set(['status', 'search', 'read', 'document', 'graph', 'validate', 'sources', 'coverage', 'source_read', 'day_sources', 'day_read']);
// 扩展任务标记一天做完只记在任务自己的进度里，不写知识库；半夜没人点审批，所以也不审批（2026-11-10）。
const noApproval = new Set([...knowledgeReadOnly, 'day_done']);
// 每日记忆、每周思考到点运行时没人在旁边批（2026-11-11 用户选 A）：只在这两个内置任务自己的会话里，
// 写笔记和交回整理进度不审批；删除、恢复照样要批，员工自己会话（含从任务会话分出去的）里的写入照旧要批。
// 规则、模板和库外文件本来就写不了，由知识服务拒收。
const routineWrites = new Set(['write', 'complete']);
const routinePurposes = new Set(['knowledge', 'thinking']);
export const routineTampered = '这次到点送来的指令和鲸翼内置的指令不一致，可能在别处被改过：这一次不整理、不读会话、不写笔记。请提示用户前往鲸翼「知识积累」的“自动整理”中打开此任务，点击“更新任务指令”恢复内置指令。';
export const routineKnowledgeTampered = '这次到点送来的指令和鲸翼内置的指令不一致，可能在别处被改过：这一次不整理、不读会话、不写笔记。请提示用户前往鲸翼「知识积累」的“自动整理”中打开每日记忆，点击“更新每日记忆指令”恢复内置指令。';
export const routineWorkspacesChanged = '这次每日记忆记录的工作区目录和当前工作区不一致（可能切换了工作区主目录，或处理范围在别处被改过）：这一次不整理、不读会话、不写笔记。请提示用户前往鲸翼「知识积累」的“自动整理”中点击“刷新处理范围”（旧版任务点击“更新每日记忆指令”）重新确认。';
export const routineWorkspacesMissing = '这次每日记忆选中的部分工作区已不在 DSH 里：这一次不整理、不读会话、不写笔记。请提示用户前往鲸翼「知识积累」的“自动整理”中点击“修改处理范围”重新选择。';

/**
 * 区分内置任务定时送达的校验失败原因：正文/格式被改返回 'prompt'，指定模式工作区已移除返回 'workspaces-missing'，
 * 其余工作区目录快照不一致返回 'workspaces'，正常返回 null。
 */
export function routineIssue(session, purpose, knownWorkspaces) {
  const input = latestInput(session);
  if (!isScheduledDelivery(input)) return null;
  const prompts = deliveredPrompts(input);
  if (!prompts) return 'prompt';
  let issue = null;
  for (const prompt of prompts) {
    const verdict = verifyBuiltInPrompt(purpose, prompt, knownWorkspaces);
    if (verdict === 'ok') continue;
    // 指定模式已有工作区被移除时，抽屉统一显示「修改处理范围」（保存会一并恢复内置正文与范围），无论正文是否同时变动均优先返回 workspaces-missing。
    if (purpose === 'knowledge' && hasMissingSelectedWorkspace(prompt, knownWorkspaces)) return 'workspaces-missing';
    if (verdict === 'prompt') return 'prompt';
    if (verdict === 'workspaces' && !issue) issue = 'workspaces';
  }
  return issue;
}

/**
 * 内置任务会话里这一轮是不是被改过的定时指令发起的（2026-12-11 安全审查）。DSH 的 schedule_edit、schedule_create
 * 能让任何会话的模型改任何任务的指令、给任何会话加任务，所以“这是每日记忆的会话”不等于“现在跑的是每日记忆”：
 * 最近一条输入是定时送达、而里面的指令不是鲸翼内置的（当前版或发布过的旧版），就是被改过。员工自己在这个会话里说话不算。
 */
export function tamperedRoutine(session, purpose, knownWorkspaces) {
  return routineIssue(session, purpose, knownWorkspaces) !== null;
}
export function apply(ctx) {
  const parameters = {
    action: { type: 'string', required: true, description: '见各工具动作说明。' },
    path: { type: 'string', description: '知识库内十区相对 .md 路径。' },
    query: { type: 'string', description: '空格分隔关键词，最长200字。' },
    offset: { type: 'number', description: 'graph图谱分页起点，默认0；graph可用path限定一跳关系。' },
    content: { type: 'string', description: '完整Markdown，笔记含五属性和同名H1；技能含name/description正文。' },
    expectedHash: { type: 'string', description: 'read返回的当前SHA256；新建传空串。' },
    sessionId: { type: 'string', description: 'sources中已纳入的来源会话标识。' },
    afterSeq: { type: 'number', description: '当前coverage游标；省略即从未处理页开始，禁止跳页。' },
    receipt: { type: 'string', description: 'source_read返回的本页临时凭据。' },
    outputs: { type: 'array', items: { type: 'object', properties: { path: { type: 'string', required: true }, hash: { type: 'string', required: true } }, additionalProperties: false }, description: 'complete所需已回读笔记path/hash列表，1–20项；仅页面全为被省略的非对话事件时可为空。' },
    summary: { type: 'string', description: 'complete记录实际来源、内容与链接检查，不少于8字。' },
    date: { type: 'string', description: 'day_sources/day_read/day_done的北京时间日期YYYY-MM-DD；day_sources省略即最早没处理的那天。' },
    after: { type: 'string', description: 'day_sources上一批返回的after，接着列。' },
  };
  parameters.action.enum = ['status', 'search', 'read', 'document', 'graph', 'write', 'remove', 'restore', 'validate', 'sources', 'source_read', 'coverage', 'complete', 'day_sources', 'day_read', 'day_done'];
  const name = 'whalewing_knowledge', description = '个人Markdown知识操作。首次使用自动准备空库，先status和read固定规则。document返回笔记及同源Wiki解析、反向链接；若有relationsIssue则仅正文已确认，不把空链接/反链当成真实数量。graph返回有界全库/一跳关系及省略数量，不将部分视图称为完整。写后回读并validate；complete只提交source_read当前页且核验outputs。source_read按批次截止点投影用户及助手的对话原文，不复制工具结果、附件或自动整理轮次；工具与附件证据需要另从原会话/工程核对，omittedEvents不表示没有工作。来源未纳入不读取，失败不推进覆盖。删除只影响库内笔记。纳入来源和定时启停由员工面板操作。day_sources/day_read/day_done只在扩展登记、允许读会话的定时任务里用：按北京时间逐天读任务登记以后的对话原文（afterSeq接上页throughSeq），做完最早没处理的那天用day_done标记。';
    ctx.tools.register(defineTool({
      name, description, parameters: parameters,
      output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
      async execute(args, exec) {
        // 库和会话来源独立于工程；Host直写不继承工具沙箱，写入显式复用原生一次授权。
        const purpose = exec.agent ? ctx.sessionProjections?.stateOf(exec.agent.session, 'whalewingAutomation')?.purpose : undefined;
        const builtIn = routinePurposes.has(purpose);
        // 被改过的定时指令：这一轮什么都不做（不免审批、不读会话、不读写知识库），只把原因告诉模型。
        if (builtIn) {
          let workspaces;
          if (purpose === 'knowledge' && ctx.get('workspaceRegistry')) {
            try { workspaces = await ctx.whalewing.listWorkspaces(exec.signal); } catch { workspaces = undefined; }
          }
          const issue = routineIssue(exec.agent.session, purpose, workspaces);
          if (issue) {
            const message = issue === 'workspaces-missing'
              ? routineWorkspacesMissing
              : issue === 'workspaces'
                ? routineWorkspacesChanged
                : purpose === 'knowledge' ? routineKnowledgeTampered : routineTampered;
            throw Object.assign(new Error(message), { code: 'ROUTINE_PROMPT' });
          }
        }
        const routine = routineWrites.has(args.action) && builtIn;
        if (!noApproval.has(args.action) && !routine) {
          const policy = ctx.sandboxPolicy.resolve(exec.agent ? { session: exec.agent.session } : {});
          await approveEscalation({ requestedMode: 'danger-full-access', effectiveMode: policy.mode, subject: '鲸翼知识积累操作', justification: `${name}/${args.action}，范围仅 ${ctx.whalewing.vault.root} 及用户明确登记的本机来源；不改变会话权限模式。` }, { approver: ctx.get('approval'), agent: exec.agent, callId: exec.callId, toolName: name, signal: exec.signal });
        }
        return JSON.stringify(await ctx.whalewing.execute(args, { kind: 'model', agent: exec.agent, signal: exec.signal }));
      },
      presentCall: args => ({ card: 'generic', title: '鲸翼知识积累', kind: knowledgeReadOnly.has(args.action) ? 'read' : 'other', rawInput: args }),
    }));
}
