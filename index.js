import path from 'node:path';
import { readFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { z as schema } from 'zod';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { bindTypertRemote, RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { WhalewingCore } from './src/service.js';
import { abort, defaultLimits, digest, fail, frontmatter } from './src/vault.js';
import { vaultLocation } from './src/vault-location.js';
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem';
import { automationProjection, taskOwnerProjection, claimCommands, automationIdentity, automationClaim, automationPurposes, taskOwnerPattern } from './src/identity.js';
import { FeatureRegistry } from './src/features.js';
import { ExtensionSources } from './src/extension-sources.js';
import { ExtensionTasks } from './src/extension-tasks.js';
import { assistantNames } from './src/assistant-name.js';
import { installNewsGate } from './src/news-gate.js';
import { workbenchContract } from './src/workbench-contract.js';
import { checkUpdate } from './src/update-check.js';
import { sessionSchedule } from './src/schedule-compat.js';
import { evaluatePluginCompatibility, getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot';
import { apply as installSkills } from './src/skill-provider.js';
import { isInside, localSkillContext, safeSkillDiscoveryFs } from './src/skill-roots.js';
import { listScopedSkills, readScopedSkill } from './src/skill-scopes.js';
import { parts } from './features/index.js';
import * as Experts from './features/experts/host.js';
import * as Assistant from './features/assistant/host.js';
import * as Knowledge from './features/knowledge/host.js';
import * as Skills from './features/skills/host.js';
import * as Automation from './features/automation/host.js';

const packageRoot = fileURLToPath(new URL('.', import.meta.url));
const pluginVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
/** DSH 0.4.0 起 Workspace 移除 path，工作区主目录改从默认环境读取。 */
const workspaceDirectory = (registry, workspace) => registry.environments.mainDirectory(workspace.defaultEnvironmentId);
export const baseHosts = { experts: Experts, assistant: Assistant, knowledge: Knowledge.default, skills: Skills.default, automation: Automation.default };
// 工作台身份只由本命令的成功回执重建；标题、浏览器缓存和其他命令都不是身份依据。
export const workbenchProjection = {
  key: 'whalewingWorkbench', stateVersion: 1,
  stateSchema: schema.object({ claimed: schema.boolean(), inherited: schema.number(), pending: schema.array(schema.string()) }),
  init: (_header, inheritedEventCount) => ({ claimed: false, inherited: inheritedEventCount, pending: [] }),
  apply(state, event) {
    if (state.claimed || event.seq < state.inherited) return state;
    if (event.type === 'command/run' && claimCommands.has(event.data.name)) return { ...state, pending: [...state.pending, event.data.commandId] };
    if (event.type !== 'command/done' || !state.pending.includes(event.data.commandId)) return state;
    let claimed = false;
    if (event.data.kind === 'success') {
      try {
        const result = JSON.parse(event.data.text);
        claimed = result.action === 'workbench_claim' && result.claimed === true;
      } catch { /* 普通知识结果或损坏回执不授予工作台身份。 */ }
    }
    return { ...state, claimed, pending: state.pending.filter(id => id !== event.data.commandId) };
  },
  wire: { viewSchema: schema.boolean(), view: state => state.claimed },
};

/** 加载仅注册服务；第一次使用知识入口时自动准备员工空库，不改动原工作会话。 */
export default class Whalewing extends Service {
  static inject = ['commands', 'sessionQuery', 'sessionProjections', 'sessions', 'skills', 'typert'];
  static Config = z.object({
    experts: Experts.Config.default({}),
    vaultRoot: z.string().description('独立 Markdown 知识库绝对路径；Windows 桌面默认安装目录同级/whalewing-vault，已有库保持原路径并提示迁移'),
    maxNoteBytes: z.number().step(1).min(4096).max(1048576).default(defaultLimits.maxNoteBytes),
    maxFiles: z.number().step(1).min(10).max(50000).default(defaultLimits.maxFiles),
    maxResults: z.number().step(1).min(1).max(500).default(defaultLimits.maxResults),
    maxSources: z.number().step(1).min(1).max(100).default(defaultLimits.maxSources),
    maxEvents: z.number().step(1).min(1).max(500).default(defaultLimits.maxEvents),
    maxSourceEvents: z.number().step(1).min(100).max(100000).default(defaultLimits.maxSourceEvents),
    maxSourceBytes: z.number().step(1).min(65536).max(67108864).default(defaultLimits.maxSourceBytes),
    maxIndexBytes: z.number().step(1).min(262144).max(134217728).default(defaultLimits.maxIndexBytes),
    maxLinks: z.number().step(1).min(100).max(200000).default(defaultLimits.maxLinks),
    maxGraphNodes: z.number().step(1).min(10).max(1000).default(defaultLimits.maxGraphNodes),
    operationMs: z.number().step(1).min(1000).max(120000).default(defaultLimits.operationMs),
  });

  constructor(ctx, config = {}) {
    super(ctx, 'whalewing');
    this.dshHome = resolveDshHome();
    this.location = vaultLocation(config.vaultRoot, this.dshHome);
    const { root } = this.location;
    const relative = path.relative(packageRoot, path.resolve(root));
    if (!relative || (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) fail('ROOT', '个人知识库须独立于插件安装目录');
    this.core = new WhalewingCore(root, {
      skillsRoot: path.join(this.dshHome, 'skills'),
      snapshot: signal => ctx.skills.snapshot({ signal }),
      projectSkills: (signal, options) => this.projectSkills(signal, options),
      readSession: id => ctx.sessionQuery.readSession(id),
      listSessions: signal => ctx.sessionQuery.listSessions(signal),
      listWorkspaces: signal => this.listWorkspaces(signal),
      readSourceScope: (accept, signal) => this.readSourceScope(accept, signal),
      automationIdentity: (id, signal) => this.automationIdentity(id, signal),
      automationClaim: (id, signal) => this.automationClaim(id, signal),
      readProjection: (id, signal) => this.projectionReader()(id, signal),
      // 扩展任务读会话：登记、读取进度都由定时任务功能持有；功能没加载时按没开处理。
      extensionTask: (owner, signal) => {
        const host = ctx.get('whalewingAutomation');
        if (!host) fail('SCHEDULE_DISABLED', '鲸翼的定时任务功能还没加载，请稍后重试');
        return host.taskProgress(owner, signal);
      },
      extensionTaskDone: (owner, date, signal) => {
        const host = ctx.get('whalewingAutomation');
        if (!host) fail('SCHEDULE_DISABLED', '鲸翼的定时任务功能还没加载，请稍后重试');
        return host.markTaskDay(owner, date, signal);
      },
      schedule: () => sessionSchedule(ctx.get('schedule')),
      sources: () => this.sources,
      changed: () => ctx.emit('whalewing/changed'),
      discover: async (record, caller, signal) => {
        ctx.emit('whalewing/changed');
        const expectedPath = await realpath(path.join(this.core.skills.activeDir, record.name, 'SKILL.md'));
        // 宿主 watcher 有稳定等待窗口；限次读取实际注册表，不靠目录存在判定成功。
        for (let attempt = 0; attempt < 6; attempt++) {
          abort(signal);
          const skill = await ctx.skills.get(record.name, { ...(caller.agent ? { cwd: caller.agent.session.header.cwd, scope: caller.agent } : {}), signal });
          if (skill) {
            if (path.resolve(skill.path || '') !== path.resolve(expectedPath)) fail('SKILL_SHADOWED', '同名技能命中了其它来源，本次发布撤回');
            if (skill.content.trim() === frontmatter(record.content).body.trim()) return;
          }
          if (attempt < 5) await delay(150, undefined, { signal });
        }
        fail('SKILL_DISCOVERY', 'DSH 尚未发现并加载本次技能正文，本次发布撤回');
      },
    }, config);
    this.vault = this.core.vault;
    this.skills = this.core.skills;
    this.apiVersion = 1;
    this.registry = new FeatureRegistry(ctx, parts);
    // 扩展提供的专家、知识和助手名称只在内存里，随各自登记撤销；总开关关闭时一起清掉。
    // 助手名称变了：专家列表里小鲸的名字跟着变，功能快照把新名字带给界面。
    this.sources = new ExtensionSources(this.registry, { changed: kind => {
      if (kind === 'experts' || kind === 'assistant') ctx.emit('whalewing-experts/changed');
      if (kind === 'assistant') this.registry.changed();
      // 技能来源换了能改的项：功能快照带上新的次数，技能页据此重读团队技能。
      if (kind === 'skills') { this.skillSourceRevision = (this.skillSourceRevision ?? 0) + 1; this.registry.changed(); }
      // 知识来源登记、撤销或扩展说目录变了：知识积累页据此重读知识空间。
      if (kind === 'knowledge') { this.knowledgeSourceRevision = (this.knowledgeSourceRevision ?? 0) + 1; this.registry.changed(); }
    }, maxNoteBytes: this.vault.limits.maxNoteBytes, maxResults: this.vault.limits.maxResults });
    this.registry.extras = () => { const assistant = this.sources.assistantName(); return { ...(assistant ? { assistant } : {}), ...(this.skillSourceRevision ? { skillSources: this.skillSourceRevision } : {}), ...(this.knowledgeSourceRevision ? { knowledgeSources: this.knowledgeSourceRevision } : {}) }; };
    ctx.effect(() => () => this.sources.dispose(), '鲸翼扩展来源');
    // 扩展登记的定时任务：登记只在内存里，DSH 里的任务由定时任务功能建、改、删。
    this.tasks = new ExtensionTasks(this.registry);
    ctx.effect(() => () => this.tasks.dispose(), '鲸翼扩展定时任务');
    this.attachSkillSource();
    this.features = Object.assign(() => this.registry.snapshot(), { register: (scope, manifest) => this.registry.register(scope, manifest) });
    const handlers = this.commandHandlers = new Map();
    this.typertRemote = bindTypertRemote(this, 'whalewing', { namespace: 'whalewingWorkbench' });
    ctx.typert.register(workbenchContract(schema).host);
    ctx.sessionProjections.register(workbenchProjection);
    ctx.sessionProjections.register(automationProjection);
    ctx.sessionProjections.register(taskOwnerProjection);
    ctx.commands.register({
      name: 'whalewing', description: '鲸翼：专家知识、技能与定时整理', input: { hint: '<JSON>' }, recordInput: false,
      handler: async ({ agent, rawInput, signal }) => {
        try {
          if (Buffer.byteLength(rawInput) > this.vault.limits.maxNoteBytes * 2) fail('SIZE', '命令内容超出限制');
          abort(signal);
          const input = JSON.parse(rawInput);
          if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.action !== 'string' || !input.action) fail('INPUT', '命令内容须为包含 action 的 JSON 对象');
          if (input.action === 'automation_skip') return this.newsGate.notice(input, agent, signal);
          if (input?.action === 'automation_claim') {
            // 扩展登记的任务另带归属（功能id/任务id），其它用途只接受用途。
            const extension = input.purpose === 'extension';
            if (Object.keys(input).length !== (extension ? 3 : 2) || !automationPurposes.includes(input.purpose) || extension && (typeof input.owner !== 'string' || !taskOwnerPattern.test(input.owner))) fail('INPUT', '自动任务认领只接受用途（扩展任务另带归属）');
            if (agent.status !== 'idle' || agent.session.header?.origin === 'subagent' || agent.session.header?.agentPreset !== 'standard') fail('AUTOMATION_SESSION', '自动任务只认领空闲的 standard 普通会话');
            const previous = ctx.sessionProjections.stateOf(agent.session, 'whalewingAutomation')?.purpose;
            if (previous && previous !== input.purpose) fail('AUTOMATION_IDENTITY', '此会话已属于其它自动任务用途');
            if (previous && extension && ctx.sessionProjections.stateOf(agent.session, 'whalewingTaskOwner')?.owner !== input.owner) fail('AUTOMATION_IDENTITY', '此会话已属于另一个扩展任务');
            if (!previous && agent.session.snapshotEvents().slice(agent.session.inheritedEventCount ?? 0).some(event => ['user/message', 'assistant/message'].includes(event.type))) fail('AUTOMATION_SESSION', '已有对话正文的会话不改为自动任务，请使用本次创建的独立会话');
            // 若会话已归属某个工作区，认领前在宿主侧核对该工作区当前主目录与会话目录一致，防止工作区切换主目录后凭客户端旧快照误认领。
            const registry = ctx.get('workspaceRegistry');
            const owner = typeof registry?.resolveBySession === 'function' ? registry.resolveBySession(agent.session.id) : undefined;
            if (owner && typeof registry.environments?.mainDirectory === 'function' && owner.defaultEnvironmentId) {
              const cwd = agent.session.header?.cwd;
              let canonicalCwd = cwd;
              if (typeof cwd === 'string' && cwd.trim()) {
                try { canonicalCwd = await realpath(cwd); } catch { /* 目录不可解析时按原值比较，防止放行失效目录 */ }
              }
              if (workspaceDirectory(registry, owner) !== canonicalCwd) fail('session/conflict', '原会话所属工作区的主目录与会话目录不同，请打开原会话核对');
            }
            return { kind: 'success', text: JSON.stringify({ action: 'automation_claim', purpose: input.purpose, ...(extension ? { owner: input.owner } : {}) }) };
          }
          if (input?.action === 'workspace_attach') {
            if (Object.keys(input).length !== 1) fail('INPUT', '工作区关联只接受当前会话，不接受额外参数');
            if (agent.status !== 'idle') fail('BUSY', '请等待会话空闲后关联工作区');
            const registry = ctx.get('workspaceRegistry');
            if (!registry) fail('WORKSPACE_UNAVAILABLE', '宿主尚未提供工作区服务，请检查插件加载状态');
            const cwd = agent.session.header?.cwd;
            if (typeof cwd !== 'string' || !cwd.trim()) fail('WORKSPACE_CWD', '当前会话没有有效的工程目录，请保留任务并检查会话信息');
            if (!await ctx.sessions.flush(agent.session)) fail('PERSISTENCE', '会话尚未确认保存，未修改工作区关联；请重试');
            abort(signal);
            // 已有归属的会话直接沿用原工作区，避免同目录存在多个工作区时误调另一个工作区的 attachSession 触发 WORKSPACE_SESSION_OWNED；
            // 同时向客户端回传宿主确认的真实主目录，避免自动任务恢复依赖尚未同步的本地工作区快照。
            const existing = typeof registry.resolveBySession === 'function' ? registry.resolveBySession(agent.session.id) : undefined;
            const workspace = existing ?? await registry.create(cwd);
            try {
              abort(signal);
              await workspace.attachSession(agent.session.id);
              if (!workspace.sessionIds.includes(agent.session.id)) fail('WORKSPACE_READBACK', '宿主尚未确认该会话属于此工作区');
            } catch (error) {
              fail('WORKSPACE_ATTACH', `工作区已登记，但会话关联尚未确认；保留当前任务并重试：${error.message}`);
            }
            const ownerPath = typeof registry.environments?.mainDirectory === 'function' && workspace.defaultEnvironmentId
              ? workspaceDirectory(registry, workspace)
              : undefined;
            return { kind: 'success', text: JSON.stringify({ action: 'workspace_attach', sessionId: agent.session.id, workspaceId: workspace.id, ...(ownerPath !== undefined ? { path: ownerPath } : {}) }) };
          }
          if (input?.action === 'workbench_confirm') {
            schema.strictObject({ action: schema.literal('workbench_confirm') }).parse(input);
            abort(signal);
            if (!await ctx.sessions.flush(agent.session)) fail('PERSISTENCE', '工作台身份尚未确认持久化，请保留原会话并回读');
            abort(signal);
            return { kind: 'success', text: JSON.stringify({ action: 'workbench_confirm', persisted: true }) };
          }
          if (input?.action === 'workbench_claim') {
            if (agent.status !== 'idle') fail('BUSY', '请等待会话空闲后准备知识工作台');
            return { kind: 'success', text: JSON.stringify({ action: 'workbench_claim', claimed: true }) };
          }
          if (input?.action === 'status' && !await ctx.sessions.flush(agent.session)) fail('PERSISTENCE', '工作台状态尚未确认保存；请保留当前页面并重试');
          const handler = handlers.get(input.domain ?? input.action);
          if (!handler && input.action !== 'status' && !input.action?.startsWith('schedule_')) fail('ACTION', '功能尚未加载，请稍后重试');
          return { kind: 'success', text: JSON.stringify(await (handler ? handler(input, { kind: 'human', agent, signal }) : this.execute(input, { kind: 'human', agent, signal }))) };
        } catch (error) { return { kind: 'error', text: JSON.stringify({ code: error.code || error.name || 'ERROR', message: error.message }) }; }
      },
    });
    this.newsGate = installNewsGate(ctx, this.registry, this.tasks);
    ctx.effect(() => () => this.core.dispose(), '鲸翼知识底座');
    ctx.inject(['skills', 'whalewing'], scope => installSkills(scope));
    // 监督使用Cordis自身fiber；单个失败不从父启动函数继续抛出。
    for (const part of parts.filter(part => part.kind === 'base')) this.registry.loadBase(part, () => ctx.plugin(baseHosts[part.id], config[part.id]));
  }

  get commands() {
    const scope = this.ctx, handlers = this.commandHandlers;
    return { handle(action, handler) {
      if (typeof action !== 'string' || !action || typeof handler !== 'function') fail('INPUT', '命令登记需要动作与处理函数');
      if (handlers.has(action)) fail('ACTION_CONFLICT', '命令动作已登记');
      handlers.set(action, handler);
      // Cordis跟踪调用上下文，动作随登记插件退出，不由核心永久持有。
      return scope.effect(() => () => { if (handlers.get(action) === handler) handlers.delete(action); });
    } };
  }

  get knowledge() {
    const caller = this.ctx;
    const read = (input, signal) => {
      const feature = this.registry.caller(caller);
      return this.execute(input, { kind: 'plugin', package: feature.package, feature: feature.id, signal });
    };
    return {
      search: (query, options = {}) => read({ action: 'search', query: schema.string().max(200).parse(query), ...schema.strictObject({}).parse(Object.fromEntries(Object.entries(options).filter(([key]) => key !== 'signal'))) }, options.signal),
      read: path => read(schema.strictObject({ action: schema.literal('read'), path: schema.string() }).parse({ action: 'read', path })),
      registerSource: (scope, options) => this.sources.registerKnowledge(scope, options),
    };
  }

  get experts() {
    return { registerSource: (scope, options) => this.sources.registerExperts(scope, options) };
  }

  /** 技能库（内部用）上挂对外的 registerSource：扩展登记技能来源，名字和专家来源、知识来源一致。 */
  attachSkillSource() {
    Object.defineProperty(this.skills, 'registerSource', { value: (scope, options) => this.sources.registerSkills(scope, options), configurable: true });
  }

  get assistant() {
    return { registerName: (scope, name) => this.sources.registerAssistantName(scope, name) };
  }

  /** 扩展登记定时任务（2026-11-10）：名字和 DSH 定时服务（schedule）一致。 */
  get schedule() {
    return { registerTask: (scope, options) => this.tasks.register(scope, options) };
  }

  /** 小鲸现在叫什么：扩展起了名就用扩展的（没有简称），否则是“小鲸助手”“小鲸”。 */
  assistantName() { return assistantNames(this.sources?.assistantName()?.name); }

  /** 技能库“扩展”一组：只列 DSH 实际从扩展技能目录发现的技能；没有带技能目录的扩展时不读注册表。 */
  extensionRoots() {
    return [...this.registry.entries.values()].filter(entry => entry.kind === 'extension' && entry.skills.length && entry.fiber.state === 2);
  }

  /** 共用目录（~/.agents/skills）和各工作区项目里的技能，DSH 会用、鲸翼只读；见 src/skill-scopes.js。 */
  async scopedSkills(signal) {
    const registry = this.ctx.get('workspaceRegistry');
    const workspaces = registry ? (await registry.list()).map(workspace => ({ id: workspace.id, title: workspace.title, path: workspaceDirectory(registry, workspace) })) : [];
    const { scopes, allowed } = await listScopedSkills(this.ctx, { dshHome: this.dshHome, workspaces, signal });
    this.scopeAllowed = allowed;
    return { scopes };
  }

  async scopedSkill(file, signal) {
    if (!this.scopeAllowed?.has(path.resolve(file))) await this.scopedSkills(signal);
    return { scoped: { path: path.resolve(file), content: await readScopedSkill(file, this.scopeAllowed, signal) } };
  }

  async extensionSkills(signal) {
    const entries = this.extensionRoots();
    if (!entries.length) return { extensions: [] };
    const listed = await this.ctx.skills.list({ signal });
    abort(signal);
    // DSH 注册表报的是真实路径，扩展登记的目录可能是短文件名或联接，按真实路径比较。
    return { extensions: entries.map(entry => ({
      id: entry.id, package: entry.package, ...(this.sources.labelOf(entry.id) ? { label: this.sources.labelOf(entry.id) } : {}),
      skills: listed.filter(skill => typeof skill.path === 'string' && entry.skills.some(directory => isInside(directory, skill.path))).map(({ name, description }) => ({ name, description: description ?? '', ...this.sources.skillInfo(entry.id, name) })).sort((a, b) => a.name.localeCompare(b.name)),
    })) };
  }

  async extensionSkill(feature, name, signal) {
    const entry = this.extensionRoots().find(item => item.id === feature);
    if (!entry) fail('SKILL_SOURCE_CLOSED', '提供这项技能的扩展已关闭或卸载，请刷新技能库');
    const skill = await this.ctx.skills.get(name, { signal });
    abort(signal);
    const location = typeof skill?.path === 'string' ? skill.path : '';
    if (!skill || !entry.skills.some(directory => isInside(directory, location))) fail('SKILL_MISSING', '这项技能已不在扩展里，或被同名的其它技能顶替了，请刷新技能库');
    const content = skill.content ?? '';
    return { extension: { id: entry.id, package: entry.package, ...(this.sources.labelOf(entry.id) ? { label: this.sources.labelOf(entry.id) } : {}), name: skill.name, description: skill.description ?? '', content, hash: digest(content), ...this.sources.skillInfo(entry.id, skill.name) } };
  }

  /** 维护人改团队技能：核对改之前看到的正文没变，交给扩展保存；DSH 发现新文件要一会儿，先把保存的正文交回界面。 */
  async saveExtensionSkill(feature, name, content, expectedHash, signal) {
    const current = (await this.extensionSkill(feature, name, signal)).extension;
    if (current.hash !== expectedHash) fail('CONFLICT', '这项技能刚在别处改过，请保留你的修改，刷新后再核对');
    await this.sources.saveSkill(feature, name, { content, expectedHash }, signal);
    return { extension: { ...current, content, hash: digest(content) } };
  }

  watchFeatures(signal) { return this.registry.watch(signal); }
  async retryBase(id) { await this.registry.retry(id); return this.registry.snapshot(); }
  /** 员工点“检查更新”时才联网：来源和安装源取自 DSH 插件管理器，兼容按 DSH 自己的判断。 */
  async checkUpdate() {
    const runtimeVersion = getDshRuntimeVersion();
    const manager = this.ctx.get('pluginManager');
    if (!manager) return { status: 'local', current: pluginVersion, runtimeVersion };
    let source;
    try { source = (await manager.listBundles()).find(bundle => bundle.name === 'dsh-whalewing')?.source; } catch (error) {
      return { status: 'failed', current: pluginVersion, runtimeVersion, reason: `读不到 DSH 插件列表：${error?.message || error}` };
    }
    const registries = await Promise.resolve().then(() => manager.registries()).catch(() => undefined);
    const compatible = manifest => {
      try { const issue = evaluatePluginCompatibility(manifest, {}, runtimeVersion); return !issue || issue.exempted; } catch { /* 清单格式无效时按不兼容处理 */ return false; }
    };
    return { ...(await checkUpdate({ current: pluginVersion, source, registries, compatible })), runtimeVersion };
  }
  automationIdentity(id, signal) {
    return automationIdentity(this.projectionReader(), id, signal);
  }
  automationClaim(id, signal) {
    return automationClaim(this.projectionReader(), id, signal);
  }
  projectionReader() {
    return (sessionId, nextSignal) => {
      const controller = this.ctx.get('sessionController');
      if (!controller) fail('AUTOMATION_UNAVAILABLE', '宿主会话服务尚未加载');
      return controller.projections({ sessionId }, nextSignal);
    };
  }
  async execute(input, caller) {
    const result = await this.core.execute(input, caller);
    return input.action === 'status' && !input.domain && this.location.notice ? { ...result, locationNotice: this.location.notice } : result;
  }

  async listWorkspaces(signal) {
    abort(signal);
    const registry = this.ctx.get('workspaceRegistry');
    if (!registry) fail('WORKSPACE_UNAVAILABLE', '宿主工作区目录尚未加载，请保留任务并重试');
    const rows = await registry.list();
    abort(signal);
    return rows.map(workspace => ({ workspaceId: workspace.id, path: workspaceDirectory(registry, workspace), sessionIds: workspace.sessionIds }));
  }

  readSourceScope(accept, signal) {
    abort(signal);
    const schedule = sessionSchedule(this.ctx.get('schedule'));
    if (!schedule) fail('SOURCE_UNAVAILABLE', 'DSH 定时服务尚未就绪；新版请检查启动日志并重启 DSH，旧版请确认官方定时任务插件已启用，然后重试');
    // 未适配的 DSH 没有同步读取口：先读计划目录再读工作区，两步之间有很短的窗口，不影响知识整理的结果。
    return (async () => {
      const tasks = await schedule.catalog();
      abort(signal);
      const registry = this.ctx.get('workspaceRegistry');
      if (!registry) fail('WORKSPACE_UNAVAILABLE', '宿主工作区目录尚未加载，请保留任务并重试');
      const workspaces = (await registry.list()).map(workspace => ({ workspaceId: workspace.id, path: workspaceDirectory(registry, workspace), sessionIds: workspace.sessionIds }));
      abort(signal);
      return accept({ tasks, workspaces });
    })();
  }

  async profileDirectory(signal) {
    abort(signal);
    const profile = this.ctx.get('profileContext');
    if (typeof profile?.dir !== 'string' || !path.isAbsolute(profile.dir)) fail('PROFILE_UNAVAILABLE', '宿主当前 profile 位置不可用；未改用全局身份，请检查启动环境');
    const directory = await realpath(profile.dir);
    if (!(await stat(directory)).isDirectory()) fail('PROFILE_UNAVAILABLE', '宿主 profile 位置不是目录');
    abort(signal);
    return directory;
  }

  async projectSkills(signal, options) {
    signal ??= this.core.closing.signal;
    abort(signal);
    const lifecycle = new AbortController(), cancelled = Promise.withResolvers();
    const cancel = () => { lifecycle.abort(signal.reason); cancelled.reject(signal.reason); };
    signal.addEventListener('abort', cancel, { once: true });
    let provider;
    try {
      const projectionCtx = localSkillContext(this.ctx, safeSkillDiscoveryFs(() => this.ctx.get?.('fs'), {
        root: this.skills.root, allowed: options?.allowed, maxReadBytes: options?.maxReadBytes,
      }));
      provider = new FileSystemSkillProvider(projectionCtx, { signal: lifecycle.signal, invalidate() {} }, {
        providerName: 'whalewing-library-candidates', includeDefaultRoots: false, customSkillDirs: [this.skills.root], watch: false, watchFollowSymlinks: false,
      });
      // 目标版 list 的内部 FS 读取未传递取消；只终止本请求等待，race 同时观察迟到拒绝。
      const listing = Promise.resolve().then(() => { abort(signal); return provider.list({ signal }); });
      const value = await Promise.race([listing, cancelled.promise]);
      abort(signal);
      return Array.isArray(value) ? { candidates: value, complete: true } : value;
    } finally { signal.removeEventListener('abort', cancel); lifecycle.abort(); await provider?.dispose(); }
  }

  async skillCandidates(signal) {
    signal = AbortSignal.any([this.core.closing.signal, AbortSignal.timeout(this.vault.limits.operationMs), ...(signal ? [signal] : [])]);
    const operation = this.skills.candidates(signal);
    this.core.pending.add(operation);
    try { return await operation; } finally { this.core.pending.delete(operation); }
  }

}
