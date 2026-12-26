import path from 'node:path';
import fsPromises from 'node:fs/promises';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm';
import { deskLimits } from './contract.js';
import { providerProfiles } from '../../src/llm-profiles.js';
import { probeQuestion, probeGrade } from '../../src/model-world-probe.js';
import { addUsage, channelOf, dayOf, emptyUsage, foldUsage, pruneLedger, usageOf, usageTokens, usageWindow, dayShift } from '../../src/model-world-mine.js';

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const abortError = (message = '操作已取消') => Object.assign(new Error(message), { name: 'AbortError', code: 'ABORTED' });
const isAbortError = (error, signal) => Boolean(signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORTED');
const raceAbort = (promise, signal) => {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
};
const recordKey = record => `${record.testId}|${record.classic ? 1 : 0}|${record.provider}\n${record.model}`;
const emptyState = today => ({ version: 1, mapping: {}, ledger: { since: today, backfilled: false, days: {} }, runs: [] });

/**
 * 模型世界里和员工自己有关的部分：读 DSH 配好的模型和默认模型、按天按模型记用量、手动对应型号、
 * 给会话选模型、改默认模型，以及模型测智（不建会话，直接调一次模型）。
 * 只在员工操作时才改 DSH 的设置；账本、对应关系和测智记录只存在本机 profile 目录里。
 */
export class ModelDesk {
  /**
   * root：放账本和测智记录的目录。services()：现取 DSH 服务 { sessionController, modelController, agentDefaultModel, llm, settings }，
   * DSH 重载插件后不留旧引用。stored：契约里的落盘校验。
   */
  constructor({ root, services, stored, fileSystem = fsPromises, writeAtomic = writeFileAtomic, now = () => Date.now(), flushMs = 5000, closingSignal = null, backfillMs = 30000 }) {
    if (!path.isAbsolute(root)) fail('DESK_PATH', '模型世界数据目录须为绝对路径');
    this.root = path.resolve(root); this.file = path.join(this.root, 'desk.json'); this.replies = path.join(this.root, 'probes');
    this.services = services; this.stored = stored; this.fs = fileSystem; this.writeAtomic = writeAtomic; this.now = now; this.flushMs = flushMs;
    this.closingSignal = closingSignal; this.backfillMs = backfillMs;
    this.state = null; this.loading = null; this.backfilling = null; this.saving = Promise.resolve(); this.timer = null;
    this.revision = 0; this.savedRevision = 0; this.dirty = false; this.disposing = false; this.disposed = new AbortController(); this.lastPruneDay = null;
    // 已确认删除的测智轮次墓碑与同轮在途探测控制器：防止删除后迟到的模型回答重新建出该轮次。
    this.deletedRuns = new Set(); this.activeProbes = new Map();
    // 会话 → 当前用的渠道和型号；会话 id → 本次启动后已经逐次记下的用量（补记历史时要扣掉，免得记两遍；补记完即清空）。
    this.routes = new WeakMap(); this.live = new Map(); this.queue = [];
  }
  markDeletedRun(runId) {
    this.deletedRuns.delete(runId);
    this.deletedRuns.add(runId);
    this.#trimDeletedRuns();
  }
  #trimDeletedRuns() {
    // 保留最近 200 轮；更早但还在查目录、调模型或排队写入的轮次，等最后一个请求退出再清理。
    let older = this.deletedRuns.size - 200;
    for (const id of this.deletedRuns) {
      if (older-- <= 0) break;
      if (!this.activeProbes.has(id)) this.deletedRuns.delete(id);
    }
  }
  today() { return dayOf(this.now()); }
  markDirty() { this.revision += 1; this.dirty = true; }
  async load() {
    return this.loading ??= (async () => {
      let state = emptyState(this.today()), text = null;
      try { text = await this.fs.readFile(this.file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (text !== null) {
        let parsed = null;
        try { parsed = this.stored.safeParse(JSON.parse(text)); } catch { parsed = null; }
        // 读得到但对不上格式：原文件改名留着，不覆盖也不删，从空的开始记；改名失败如实报错，绝不静默覆写原文件。
        if (parsed?.success) state = parsed.data;
        else {
          try { await this.fs.rename(this.file, path.join(this.root, `desk.unreadable-${this.now()}.json`)); }
          catch (error) { fail('DESK_STORAGE', `模型世界记录文件已损坏且无法备份改名（${error.message}），未做覆盖`); }
        }
      }
      this.state = state;
      const today = this.today();
      const beforeDays = Object.keys(this.state.ledger.days).length;
      pruneLedger(this.state.ledger, today, deskLimits.days);
      if (Object.keys(this.state.ledger.days).length !== beforeDays) this.markDirty();
      this.lastPruneDay = today;
      for (const item of this.queue.splice(0)) this.fold(item.provider, item.model, item.usage, item.sessionId);
    })().catch(error => { this.loading = null; throw error; });
  }
  enqueueWrite(task) {
    clearTimeout(this.timer); this.timer = null;
    const run = this.saving.catch(() => { /* 上一次失败由原调用方接收，继续串行处理后续写入 */ }).then(async () => {
      try { return await task(); }
      finally {
        // 写入失败或写入期间又有新用量进来时，只要仍脏且未进入卸载，必须恢复定时落盘，避免用量滞留内存。
        if (this.dirty && this.timer === null && !this.disposing) this.scheduleSave();
      }
    });
    this.saving = run;
    return run;
  }
  save() {
    return this.enqueueWrite(async () => {
      // 在串行写队列内记录本次目标版本号，写入期间若有新变更到来，不得清掉 dirty，须继续排队落盘。
      const targetRevision = this.revision;
      const text = JSON.stringify(this.state);
      await this.fs.mkdir(this.root, { recursive: true });
      await this.writeAtomic(this.file, text, { mode: 0o600 });
      if (targetRevision > this.savedRevision) this.savedRevision = targetRevision;
      this.dirty = this.revision > this.savedRevision;
    });
  }
  scheduleSave() {
    if (!this.dirty || this.disposing) return;
    if (this.timer === null) { this.timer = setTimeout(() => { this.timer = null; if (this.dirty) this.save().catch(() => { /* 定时写盘失败保持 dirty，下次修改或退出继续重试 */ }); }, this.flushMs); this.timer.unref?.(); }
  }

  // ---- 用量 ----
  fold(provider, model, usage, sessionId) {
    const today = this.today();
    if (this.lastPruneDay !== today) { pruneLedger(this.state.ledger, today, deskLimits.days); this.lastPruneDay = today; }
    foldUsage(this.state.ledger, today, provider, model, usage);
    if (sessionId && !this.state.ledger.backfilled) addUsage(this.live.get(sessionId) ?? this.live.set(sessionId, emptyUsage()).get(sessionId), usage);
    this.markDirty();
    this.scheduleSave();
  }
  /** 接 DSH 的会话事件：记下会话当前用的渠道和型号，每收到一条模型回复就把这次调用的用量记进当天的账。 */
  observe(session, event) {
    try {
      const data = event?.data;
      if (event?.type === 'request/header') { const config = data?.header?.config; if (config?.provider) this.routes.set(session, { provider: String(config.provider), model: String(config.model ?? '') }); }
      else if (event?.type === 'request/context') { if (data?.provider) this.routes.set(session, { provider: String(data.provider), model: String(data.model ?? '') }); }
      else if (event?.type === 'assistant/message') {
        const route = this.routes.get(session);
        if (!data?.usage || !route?.provider) return;
        const item = { provider: route.provider.slice(0, 120), model: (route.model || 'unknown').slice(0, 160), usage: usageOf(data.usage), sessionId: typeof session?.id === 'string' ? session.id : null };
        if (this.state) this.fold(item.provider, item.model, item.usage, item.sessionId); else this.queue.push(item);
      }
    } catch { /* 一条读不懂的事件不能影响会话。 */ }
  }
  /** 装这一版之前的用量：按每个会话的累计数补记一次，归到会话最后活动那天和它最后用的型号；同飞合并防并发重复补记，且响应宿主关闭与调用者独立取消。 */
  async backfill(signal) {
    signal?.throwIfAborted();
    if (this.state.ledger.backfilled) return;
    if (!this.backfilling) {
      const sharedSignal = AbortSignal.any([
        this.disposed.signal,
        ...(this.closingSignal ? [this.closingSignal] : []),
        AbortSignal.timeout(this.backfillMs),
      ]);
      const job = (async () => {
        const { sessionController } = this.services();
        if (this.state.ledger.backfilled || typeof sessionController?.list !== 'function') return;
        sharedSignal.throwIfAborted();
        const listed = await raceAbort(sessionController.list({}, sharedSignal), sharedSignal);
        sharedSignal.throwIfAborted();
        for (const item of listed?.items ?? []) {
          const values = item?.projections?.values ?? {}, route = values.modelSelection?.lastUsed, total = values.tokenUsage;
          const time = new Date(item?.updatedAt ?? NaN).getTime();
          if (!route?.provider || !route?.model || !total || !Number.isFinite(time)) continue;
          const usage = usageOf(total, 0), seen = this.live.get(item.sessionId);
          if (seen) for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) usage[key] = Math.max(0, usage[key] - seen[key]);
          if (usageTokens(usage) > 0) foldUsage(this.state.ledger, dayOf(time), String(route.provider).slice(0, 120), String(route.model).slice(0, 160), usage);
        }
        this.state.ledger.backfilled = true;
        this.live.clear();
        pruneLedger(this.state.ledger, this.today(), deskLimits.days);
        this.markDirty();
        await this.save();
      })().finally(() => { if (this.backfilling === job) this.backfilling = null; });
      // 单个调用者取消退出后，后台共享任务若最终拒绝不得产生未处理的拒绝。
      job.catch(() => { /* 错误由其余等待者或后续重试接收 */ });
      this.backfilling = job;
    }
    await raceAbort(this.backfilling, signal);
    signal?.throwIfAborted();
  }
  async usage(input, signal) {
    try { await this.backfill(signal); }
    catch (error) { if (isAbortError(error, signal) || this.disposed.signal.aborted || this.closingSignal?.aborted) throw error; /* 补记不成不影响看已经记下的。 */ }
    const today = this.today(), window = usageWindow(this.state.ledger, dayShift(today, 1 - input.days), today);
    return { today, since: this.state.ledger.since, backfilled: this.state.ledger.backfilled, days: window.days, rows: window.rows.slice(0, deskLimits.used) };
  }

  // ---- 配好的模型 ----
  async catalog() {
    // DSH 0.3.0 起模型目录由设置控制器的 modelController 给（原来在会话控制器上）。
    const { modelController } = this.services();
    if (typeof modelController?.catalog !== 'function') return null;
    return modelController.catalog();
  }
  /** 渠道的接口地址只用来判断是官方、转发站还是本机；读不到就算不知道。 */
  bases() {
    const { settings, llm } = this.services(), out = {};
    try { for (const item of llm?.listConfigurableProviders?.() ?? []) if (item?.provider && item.defaultBaseURL) out[item.provider] = item.defaultBaseURL; } catch { /* 没有这个接口 */ }
    // 员工在 DSH 模型设置里给渠道填的地址优先（自己加的中转渠道只有这里有地址）。
    for (const [id, value] of providerProfiles({ settings, llm }, { redactSecrets: true })) if (typeof value?.baseURL === 'string' && value.baseURL) out[id] = value.baseURL;
    return out;
  }
  async mine(signal) {
    const { sessionController, modelController, agentDefaultModel, llm } = this.services();
    const supported = { catalog: typeof modelController?.catalog === 'function', setDefault: typeof agentDefaultModel?.saveSelection === 'function' && typeof agentDefaultModel?.currentSelection === 'function', probe: typeof llm?.prepareCall === 'function', selectModel: typeof sessionController?.resolveAgent === 'function' };
    let groups = [], defaultModel = null, issues = [];
    if (supported.catalog) {
      const catalog = await this.catalog(); signal?.throwIfAborted();
      const bases = this.bases();
      issues = (catalog.failures ?? []).slice(0, deskLimits.issues).map(item => `${item.name ?? item.id ?? '渠道'}：${item.message ?? '读取失败'}`.slice(0, 1000));
      groups = (catalog.groups ?? []).slice(0, deskLimits.groups).map(group => ({
        id: group.id, name: group.name || group.id, ...channelOf(group.id, bases[group.id]),
        models: (group.models ?? []).slice(0, deskLimits.models).map(model => ({ id: model.id, name: model.name || model.id, efforts: (model.reasoning?.efforts ?? []).slice(0, 12).map(effort => ({ id: effort.id, name: effort.name || effort.id })), defaultEffort: model.reasoning?.defaultEffort ?? null, contextWindow: null })),
      }));
      if (catalog.default?.provider && catalog.default?.model) defaultModel = { provider: catalog.default.provider, model: catalog.default.model, ...(catalog.default.reasoningEffort ? { effort: catalog.default.reasoningEffort } : {}) };
    }
    try { await this.backfill(signal); }
    catch (error) { if (isAbortError(error, signal) || this.disposed.signal.aborted || this.closingSignal?.aborted) throw error; /* 历史补记失败不阻断查看模型目录。 */ }
    const used = new Map();
    for (const [day, providers] of Object.entries(this.state.ledger.days)) for (const [provider, models] of Object.entries(providers)) for (const [model, usage] of Object.entries(models)) {
      const key = `${provider}\n${model}`, row = used.get(key) ?? used.set(key, { provider, model, calls: 0, tokens: 0, lastDay: day }).get(key);
      row.calls += usage.calls; row.tokens += usageTokens(usage); if (day > row.lastDay) row.lastDay = day;
    }
    return { supported, defaultModel, groups, mapping: { ...this.state.mapping }, used: [...used.values()].sort((a, b) => b.tokens - a.tokens).slice(0, deskLimits.used), issues };
  }
  /** 目标必须是 DSH 目录里真有的型号和思考档位。 */
  async target(input) {
    const catalog = await this.catalog();
    const model = catalog?.groups?.find(group => group.id === input.provider)?.models?.find(item => item.id === input.model);
    if (!model) fail('DESK_MODEL_MISSING', '这个型号已经不在 DSH 的模型列表里了，请重新读取');
    if (input.effort !== undefined && !model.reasoning?.efforts?.some(effort => effort.id === input.effort)) fail('DESK_MODEL_MISSING', '这个型号没有这一档思考强度，请重新读取');
    return { provider: input.provider, model: input.model, ...(input.effort ? { reasoningEffort: input.effort } : {}) };
  }
  async setMapping(input) {
    return this.enqueueWrite(async () => {
      const key = `${input.provider}\n${input.model}`;
      const nextMapping = { ...this.state.mapping };
      if (input.modelId === null) delete nextMapping[key]; else nextMapping[key] = input.modelId;
      const targetRevision = this.revision;
      await this.fs.mkdir(this.root, { recursive: true });
      await this.writeAtomic(this.file, JSON.stringify({ ...this.state, mapping: nextMapping }), { mode: 0o600 });
      this.state.mapping = nextMapping;
      if (targetRevision > this.savedRevision) this.savedRevision = targetRevision;
      this.dirty = this.revision > this.savedRevision;
      return { mapping: { ...this.state.mapping } };
    });
  }
  /** 改 DSH 的默认模型：新开的对话用它，已有对话不变。界面上先确认过才会调到这里。 */
  async setDefault(input) {
    const { agentDefaultModel } = this.services();
    if (typeof agentDefaultModel?.saveSelection !== 'function') fail('DESK_UNAVAILABLE', '当前 DSH 不支持在这里改默认模型，请到 DSH 的模型设置里改');
    const selected = await this.target(input);
    await agentDefaultModel.saveSelection(selected);
    const current = agentDefaultModel.currentSelection?.();
    if (current && (current.provider !== selected.provider || current.model !== selected.model)) fail('DESK_READBACK', '默认模型没有改成，请到 DSH 的模型设置里核对');
    return { defaultModel: { provider: selected.provider, model: selected.model, ...(selected.reasoningEffort ? { effort: selected.reasoningEffort } : {}) } };
  }
  /** 只给这一个会话选模型，不动默认模型。 */
  async selectModel(input) {
    const { sessionController } = this.services();
    if (typeof sessionController?.resolveAgent !== 'function') fail('DESK_UNAVAILABLE', '当前 DSH 不支持在这里给对话选模型');
    const selected = await this.target(input);
    const agent = (await sessionController.resolveAgent(input.sessionId))?.agent;
    if (typeof agent?.model?.select !== 'function') fail('DESK_UNAVAILABLE', '对话已经建好，但没能选上模型，请在对话里手动选');
    agent.model.select(selected);
    return { sessionId: input.sessionId, selected: { provider: selected.provider, model: selected.model, ...(selected.reasoningEffort ? { effort: selected.reasoningEffort } : {}) } };
  }

  // ---- 模型测智 ----
  /** 直接调一次模型，不建会话。失败（没配 Key、被限流、超时）记成这一格的错误，不抛给整轮。 */
  async probe(input, signal) {
    const runAbort = new AbortController();
    const effectiveSignal = AbortSignal.any([runAbort.signal, ...(signal ? [signal] : [])]);
    let activeGroup = this.activeProbes.get(input.runId);
    if (!activeGroup) { activeGroup = new Set(); this.activeProbes.set(input.runId, activeGroup); }
    activeGroup.add(runAbort);
    try {
      if (this.deletedRuns.has(input.runId)) runAbort.abort(abortError('这一轮测智已删除'));
      return await this.#runProbe(input, effectiveSignal);
    } finally {
      activeGroup.delete(runAbort);
      if (activeGroup.size === 0) {
        this.activeProbes.delete(input.runId);
        this.#trimDeletedRuns();
      }
    }
  }
  async #runProbe(input, effectiveSignal) {
    const { llm } = this.services();
    if (typeof llm?.prepareCall !== 'function') fail('DESK_UNAVAILABLE', '当前 DSH 不能直接调用模型，模型测智用不了');
    const selected = await this.target(input), question = probeQuestion(input.testId, input.seed, input.classic), started = this.now();
    let reply = '', usage = null, finish = 'stop', error = null;
    try {
      effectiveSignal.throwIfAborted();
      const call = await llm.prepareCall(selected, effectiveSignal);
      effectiveSignal.throwIfAborted();
      const assembler = new BlockAssembler();
      for await (const chunk of call.stream({ ...call.config, messages: [createUserMessage({ content: [{ type: 'text', text: question.prompt }], source: { kind: 'whalewing-model-probe' } })], purpose: 'whalewing-model-probe', signal: effectiveSignal })) { effectiveSignal.throwIfAborted(); assembler.push(chunk); }
      const end = assembler.finish;
      finish = String(end?.kind ?? 'stop').slice(0, 40);
      reply = assembler.blocks().filter(block => block.type === 'text').map(block => block.text).join('').slice(0, deskLimits.reply);
      if (assembler.usage) usage = usageOf(assembler.usage);
      if (end?.kind === 'error' || end?.kind === 'aborted') error = `模型没有答完（${end.failure?.code ?? end.kind}）${end.failure?.message ? `：${end.failure.message}` : ''}`.slice(0, 1000);
      else if (end?.kind === 'max-tokens') error = '回答太长，被模型的输出上限截断了';
    } catch (failure) {
      if (effectiveSignal.aborted) { finish = 'aborted'; error = '已停止或超时'; }
      else { finish = 'error'; error = `调用没有成功：${failure?.message ?? failure}`.slice(0, 1000); }
    }
    if (usage) this.fold(selected.provider, selected.model, usage, null);
    const judged = probeGrade(question, reply);
    const record = {
      runId: input.runId, at: new Date(this.now()).toISOString(), testId: input.testId, seed: question.seed, classic: input.classic, provider: selected.provider, model: selected.model, effort: selected.reasoningEffort ?? null,
      ms: Math.max(0, Math.round(this.now() - started)), usage, finish, error,
      grade: { made: judged.made, pass: error && !reply ? false : judged.pass, answer: judged.answer === null ? null : String(judged.answer).slice(0, 400), expect: judged.expect, note: (error && !reply ? error : judged.note).slice(0, 400) },
    };
    if (!this.deletedRuns.has(record.runId)) await this.keep(record, reply);
    return { ...record, reply };
  }
  replyFile(runId) { return path.join(this.replies, `${runId}.json`); }
  async readRepliesState(runId) {
    let text;
    try { text = await this.fs.readFile(this.replyFile(runId), 'utf8'); }
    catch (error) { if (error?.code === 'ENOENT') return { replies: {}, existed: false }; fail('DESK_STORAGE', `测智回答文件读取失败（${error?.message || error}）`); }
    let value;
    try { value = JSON.parse(text); } catch { fail('DESK_STORAGE', '测智回答文件已损坏，未覆盖原件'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('DESK_STORAGE', '测智回答文件格式无效，未覆盖原件');
    return { replies: value, existed: true };
  }
  async readReplies(runId) {
    return (await this.readRepliesState(runId)).replies;
  }
  /** 记进这一轮：在串行队列内先构造候选记录并写好回答与索引，索引落盘后再提交内存并清理被淘汰的旧回答；索引写盘失败时尽力撤回本次回答，撤回也失败则一并上报。 */
  keep(record, reply) {
    return this.enqueueWrite(async () => {
      // 该轮已确认删除时，迟到的模型回答不得重新建出记录或写回答文件。
      if (this.deletedRuns.has(record.runId)) return;
      const key = recordKey(record);
      const nextRuns = this.state.runs.map(item => item.runId === record.runId ? { ...item, records: [...item.records] } : item);
      let run = nextRuns.find(item => item.runId === record.runId);
      if (!run) { run = { runId: record.runId, at: record.at, stars: {}, records: [] }; nextRuns.unshift(run); }
      const at = run.records.findIndex(item => recordKey(item) === key);
      if (at >= 0) run.records[at] = record; else if (run.records.length < deskLimits.records) run.records.push(record);
      const keptRuns = nextRuns.slice(0, deskLimits.runs);
      const dropped = nextRuns.slice(deskLimits.runs);
      await this.fs.mkdir(this.replies, { recursive: true });
      const { replies: prevReplies, existed: hadReplyFile } = await this.readRepliesState(record.runId);
      const nextReplies = { ...prevReplies, [key]: reply };
      await this.writeAtomic(this.replyFile(record.runId), JSON.stringify(nextReplies), { mode: 0o600 });
      const targetRevision = this.revision;
      const candidateState = { ...this.state, runs: keptRuns };
      try {
        await this.fs.mkdir(this.root, { recursive: true });
        await this.writeAtomic(this.file, JSON.stringify(candidateState), { mode: 0o600 });
      } catch (error) {
        let rollbackError = null;
        try {
          if (hadReplyFile) await this.writeAtomic(this.replyFile(record.runId), JSON.stringify(prevReplies), { mode: 0o600 });
          else await this.fs.rm(this.replyFile(record.runId), { force: true });
        } catch (rbError) { rollbackError = rbError; }
        if (rollbackError) fail('DESK_STORAGE', `测智索引写入失败（${error?.message || error}），且回答文件回滚失败（${rollbackError?.message || rollbackError}）`);
        throw error;
      }
      this.state.runs = keptRuns;
      if (targetRevision > this.savedRevision) this.savedRevision = targetRevision;
      this.dirty = this.revision > this.savedRevision;
      for (const old of dropped) await this.fs.rm(this.replyFile(old.runId), { force: true }).catch(() => { /* 已退出索引的过期回答清理失败不影响新记录 */ });
    });
  }
  run(runId) { return this.state.runs.find(item => item.runId === runId) ?? fail('DESK_RUN_MISSING', '这一轮测智记录已经不在了'); }
  async probeRun(input) {
    const run = this.run(input.runId), replies = await this.readReplies(run.runId);
    return { runId: run.runId, at: run.at, stars: { ...run.stars }, records: run.records.map(record => ({ ...record, reply: String(replies[recordKey(record)] ?? '').slice(0, deskLimits.reply) })) };
  }
  async probeStar(input) {
    return this.enqueueWrite(async () => {
      const index = this.state.runs.findIndex(item => item.runId === input.runId);
      if (index < 0) fail('DESK_RUN_MISSING', '这一轮测智记录已经不在了');
      const stars = { ...this.state.runs[index].stars };
      if (input.key === null) delete stars[input.row]; else stars[input.row] = input.key;
      const nextRuns = this.state.runs.map((item, i) => i === index ? { ...item, stars } : item);
      const targetRevision = this.revision;
      await this.fs.mkdir(this.root, { recursive: true });
      await this.writeAtomic(this.file, JSON.stringify({ ...this.state, runs: nextRuns }), { mode: 0o600 });
      this.state.runs = nextRuns;
      if (targetRevision > this.savedRevision) this.savedRevision = targetRevision;
      this.dirty = this.revision > this.savedRevision;
      return { runId: input.runId, stars: { ...stars } };
    });
  }
  async probeDelete(input) {
    return this.enqueueWrite(async () => {
      const at = this.state.runs.findIndex(item => item.runId === input.runId);
      if (at >= 0) {
        const nextRuns = this.state.runs.filter((_, index) => index !== at);
        const targetRevision = this.revision;
        await this.fs.mkdir(this.root, { recursive: true });
        await this.writeAtomic(this.file, JSON.stringify({ ...this.state, runs: nextRuns }), { mode: 0o600 });
        this.state.runs = nextRuns;
        if (targetRevision > this.savedRevision) this.savedRevision = targetRevision;
        this.dirty = this.revision > this.savedRevision;
      }
      this.markDeletedRun(input.runId);
      const inflight = this.activeProbes.get(input.runId);
      if (inflight) for (const controller of inflight) controller.abort(abortError('这一轮测智已删除'));
      if (at >= 0) await this.fs.rm(this.replyFile(input.runId), { force: true }).catch(() => { /* 索引已删除该轮次，残留回答清理失败不阻塞 */ });
      return { runs: structuredClone(this.state.runs) };
    });
  }

  async execute(input, signal) {
    await this.load(); signal?.throwIfAborted();
    switch (input.action) {
      case 'mine': return this.mine(signal);
      case 'setMapping': return this.setMapping(input);
      case 'setDefault': return this.setDefault(input);
      case 'selectModel': return this.selectModel(input);
      case 'usage': return this.usage(input, signal);
      case 'probe': return this.probe(input, signal);
      case 'probes': return { runs: structuredClone(this.state.runs) };
      case 'probeRun': return this.probeRun(input);
      case 'probeStar': return this.probeStar(input);
      case 'probeDelete': return this.probeDelete(input);
      default: return fail('DESK_INPUT', '未知操作');
    }
  }
  /** 退出前中止在途补记并冲刷全部未落盘的最新版账本，若最终仍写盘失败则如实上抛。 */
  async dispose() {
    this.disposing = true;
    clearTimeout(this.timer); this.timer = null;
    this.disposed.abort(abortError('模型世界已关闭'));
    if (this.backfilling) await this.backfilling.catch(() => { /* 关闭时中止补记，继续落盘已有账本 */ });
    // 等待在途写队列收尾；之前已向原调用方报错的业务/写入错误不重复当成退出失败，仅当仍有未落盘脏数据且冲刷失败时上抛。
    await this.saving.catch(() => { /* 原错误已返回原调用方，剩余未落盘脏数据由下方统一冲刷 */ });
    let lastError = null;
    while (this.state && this.dirty) {
      const rev = this.revision;
      try { await this.save(); lastError = null; }
      catch (error) { lastError = error; if (this.revision === rev) break; }
    }
    if (lastError) throw lastError;
  }
}
