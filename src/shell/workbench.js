import { parts, navGroups } from '../../features/index.js';
import { DEFAULT_PINS, EXTENSION_GROUP, readPins, writePins, readSeen, writeSeen, createNavViews } from './launcher.js';
import { createPresentation } from './presentation.js';
import { assistantNames } from '../assistant-name.js';

const TAB_SLOT = 'whalewing.workbench.tab';
const DOCK_SLOT = 'whalewing.workbench.dock';

/** 外壳只持导航、等待和呈现租约；领域草稿及恢复判断由对应页签持有。 */
export function createWorkbenchService(ctx, { bridge, clients, workbenchSession, t, notify, ui, explainError }) {
  let state = { tab: 'experts', busy: false, revision: 0, recoverySession: '', layout: 'bubble', launcher: false };
  const listeners = new Set(), refreshers = new Map(), guards = new Map(), blockers = new Map();
  const visited = new Set(['experts']);
  const operation = { current: null };
  const presentation = createPresentation(bridge);
  let alive = true, errorShown = false;
  let assistant = null, mounted = false;
  // 离开鲸翼时停在哪个页签；离开期间它被关掉了，回来时在右上角说明（用户 2026-10-28 确认）。
  let leftTab = null, closedWhileAway = null;
  const scopes = new Map(), entering = new Map(), readiness = new Map(), clientErrors = new Map(), clientRetries = new Map(), retrying = new Set();
  // 同一次工作台打开期间，功能仅因连接重置或 Host 换代重建（replaced: true）时保留未保存草稿；功能关闭或离开工作台即清空。
  const drafts = new Map();
  let features = null, retryFeature, manageFeatures, epoch = 0, nextMount = 0, noticeOwner;
  const builtinViews = new Map(), admissions = new Map(), retiringViews = new Set();
  let tabs = [], diagnostics = new Set();
  const tabListeners = new Set();
  // 新订阅建立后，旧订阅的迟到 dispose/reset 也属于旧消息，不能再清除当前资格。
  const olderEpoch = next => next?.subscription < epoch?.subscription || next?.subscription === epoch?.subscription && next?.generation < epoch?.generation;
  // 页头：钉住的常用页签记在本机（pins 为 null 是员工还没动过，用默认的那几个）；tempTab 是没钉住、临时放在页头的那一个。
  let pins = readPins(), tempTab = null;
  // 哪个功能要员工回来看一眼（2026-11-14 办公工坊方案 A：不在那一页时做好了，页签上标个点）：{ 功能 id: { tone, label } }。
  let attention = {};
  const setMark = (id, value, silent = false) => {
    const next = value?.tone ? { tone: String(value.tone), label: String(value.label || '') } : null, before = attention[id];
    if (!next && !before || next && before && next.tone === before.tone && next.label === before.label) return;
    attention = { ...attention };
    if (next) attention[id] = next; else delete attention[id];
    if (!silent) emit({});
  };
  const seen = readSeen();
  const labelOf = entry => (typeof entry?.options.label === 'function' ? entry.options.label() : entry?.options.label) || entry?.options.id || '';
  const atEnd = id => metadata(id).placement === 'end';
  const pinnable = () => tabs.map(entry => entry.options.id).filter(id => !atEnd(id));
  // 钉着的功能一个都不在（比如都关掉了）时，把默认的那几个补在后面，页头不至于空着。
  const storedPins = () => { const ids = pinnable(), own = pins ?? DEFAULT_PINS; return own.some(id => ids.includes(id)) ? own : [...own, ...DEFAULT_PINS.filter(id => !own.includes(id))]; };
  const shownPins = () => { const ids = pinnable(); return storedPins().filter(id => ids.includes(id)); };
  /** 这个页签现在有、但没钉在页头（也不是固定在最右的）。 */
  const loose = id => pinnable().includes(id) && !shownPins().includes(id);
  const emit = patch => { state = { ...state, ...patch, revision: state.revision + 1 }; if (loose(state.tab)) tempTab = state.tab; for (const listener of listeners) listener(); };
  const savePins = next => { pins = next; writePins(next); emit({}); };
  const register = (map, id, fn) => { map.set(id, fn); return () => { if (map.get(id) === fn) map.delete(id); }; };
  const entries = () => tabs;
  const metadata = id => parts.find(part => part.id === id)?.tab || features?.features.find(feature => feature.id === id)?.tab || {};
  const refresh = (id = state.tab, options) => refreshers.get(id)?.(options);
  const setError = (message, action) => {
    if (!message) return;
    errorShown = true;
    notify(message, { kind: 'error', action });
  };
  async function run(task, success, onError, owner) {
    if (operation.current || !alive || owner?.revoked) return;
    const ticket = { owner, cancelled: false, controller: new AbortController() };
    operation.current = ticket; if (owner) owner.operation.current = ticket; errorShown = false; notify(null); emit({ busy: true, recoverySession: '' });
    try {
      const result = await task(ticket.controller.signal);
      if (!ticket.cancelled && alive && !owner?.revoked) {
        if (typeof result === 'function') result();
        if (success && !errorShown) notify(t(success));
      }
    } catch (reason) {
      if (!ticket.cancelled && alive && !owner?.revoked) {
        if (reason.code === 'workbench_identity') emit({ recoverySession: reason.workbenchId || '' });
        const report = owner ? scopes.get(owner.id)?.setError : setError;
        if (reason.recovery) report?.(reason.message, reason.recovery === 'open' ? { label: reason.code === 'SESSION_CREATED_DIFFERENT' ? '打开额外会话' : '打开原会话', run: () => bridge.open(reason.sessionId) } : { label: '重新检查', run: () => run(task, success, onError, owner) });
        else if (!onError?.(reason)) report?.(reason.sessionId ? `${t('expertSelectionFailed')} (${reason.sessionId}): ${reason.message}` : reason.message || t('requestFailed'), reason.sessionId ? { label: t('openCreated'), run: () => bridge.open(reason.sessionId) } : undefined);
      }
    } finally {
      if (owner?.operation.current === ticket) owner.operation.current = null;
      if (operation.current === ticket) { operation.current = null; if (alive) { emit({ busy: false }); if (ticket.cancelled) setError(t('stopped')); } }
    }
  }
  const openTab = id => {
    if (!alive || operation.current || !entries().some(entry => entry.options.id === id)) return;
    const warning = guards.get(state.tab)?.();
    for (const { resolve } of entering.values()) resolve(); entering.clear();
    const ready = refreshers.has(id);
    let pending;
    if (mounted && !visited.has(id)) pending = new Promise(resolve => entering.set(id, { resolve, warning }));
    visited.add(id);
    if (!parts.some(part => part.id === id) && !seen.opened.has(id)) { seen.opened.add(id); writeSeen(seen); }
    emit({ tab: id, launcher: false });
    const result = ready ? refresh(id, { entering: true }) : pending;
    if (warning) notify(warning, { kind: 'info' });
    return result;
  };
  const service = {
    notify, ui, explainError, run: task => run(task), openTab,

    manageFeatures: () => manageFeatures?.(),
    assistant: {
      open: (prompt, options) => assistant?.open(prompt, options),
      setContext: paths => assistant?.setContext(paths),
    },
    internal: {
      bridge, clients, workbenchSession, t, operation, run, setError, entries, metadata, visited, refresh, presentation, drafts,
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      attention: () => attention,
      snapshot: () => state,
      /** 页头现在放哪些：钉住的（按员工排的顺序），和没钉住、临时放着的那一个。 */
      nav() { return { pins: shownPins(), temp: loose(state.tab) ? state.tab : tempTab && loose(tempTab) ? tempTab : null }; },
      /** “全部功能”里的每一项：名字、用途、分组、是不是钉在页头；扩展带来的没打开过标“新装的”。 */
      directory() {
        const shown = shownPins();
        return tabs.map(entry => {
          const id = entry.options.id, part = parts.find(part => part.id === id), meta = metadata(id);
          const key = part ? part.label[0].toUpperCase() + part.label.slice(1) : '';
          return { id, name: labelOf(entry), icon: meta.icon, group: navGroups.includes(meta.group) ? meta.group : EXTENSION_GROUP, purpose: part ? t(`navPurpose${key}`) : meta.summary ? ctx.locale.resolveText(meta.summary) : '', keys: part ? t(`navKeys${key}`) : '', fixed: meta.placement === 'end', pinned: shown.includes(id), extension: !part, fresh: !part && !seen.opened.has(id) };
        });
      },
      pinTab(id) {
        if (!alive || !loose(id)) return;
        if (tempTab === id) tempTab = null;
        savePins([...storedPins(), id]);
        notify(t('navPinDone', { name: labelOf(tabs.find(entry => entry.options.id === id)) }));
      },
      unpinTab(id) {
        const shown = shownPins();
        if (!alive || !shown.includes(id)) return;
        if (shown.length === 1) { notify(t('navKeepOne'), { kind: 'info' }); return; }
        savePins(storedPins().filter(value => value !== id));
        notify(t('navUnpinDone', { name: labelOf(tabs.find(entry => entry.options.id === id)) }));
      },
      /** 把钉住的页签挪到第 index 个（从 0 数，按页头上现在有的那几个算）；拖到哪放到哪用的就是它。位置没变就什么都不做。 */
      movePinTo(id, index) {
        const shown = shownPins(), from = shown.indexOf(id);
        if (!alive || from < 0) return;
        const order = shown.filter(value => value !== id), to = Math.max(0, Math.min(Math.trunc(index), order.length));
        if (to === from) return;
        order.splice(to, 0, id);
        // 钉着但现在不在的功能（比如关掉了）留在原来的格子里，只重排现在有的。
        let next = 0;
        savePins(storedPins().map(value => shown.includes(value) ? order[next++] : value));
      },
      /** 钉住的页签往前（-1）或往后（1）挪一位，键盘上用。 */
      movePin(id, step) { const from = shownPins().indexOf(id); if (from >= 0) service.internal.movePinTo(id, from + step); },
      /** 关掉没钉住的那个页签；正看着它就回到第一个常用页签。 */
      closeTemp() {
        const temp = service.internal.nav().temp;
        if (!alive || !temp || operation.current) return;
        if (state.tab === temp) { const first = shownPins()[0]; if (!first) return; openTab(first); }
        tempTab = null; emit({});
      },
      openLauncher() { if (alive && mounted && !state.launcher) emit({ launcher: true }); },
      closeLauncher() { if (state.launcher) emit({ launcher: false }); },
      // 每个内容实例拿到绑定自己 id 的公共服务；隐藏页的 effect 不会写到当前页。
      scope(id) {
        if (!scopes.has(id) || scopes.get(id).owner.revoked && admissions.has(id)) {
          const owner = { id, revoked: !alive || !admissions.has(id), operation: { current: null } };
          const scopedNotify = (text, options = {}) => {
            if (owner.revoked) return;
            const action = options.action && { ...options.action, run: (...args) => { if (!owner.revoked) return options.action.run(...args); } };
            notify(text, { ...options, action });
            noticeOwner = owner;
          };
          scopes.set(id, Object.assign(Object.create(service), {
            owner, operation: owner.operation, notify: scopedNotify,
            openTab: target => { if (!owner.revoked) return openTab(target); },
            manageFeatures: () => { if (!owner.revoked) return manageFeatures?.(); },
            assistant: {
              open: (prompt, options) => { if (!owner.revoked) return assistant?.open(prompt, options); },
              setContext: paths => { if (!owner.revoked) return assistant?.setContext(paths); },
            },
            setError(message, action) { if (message && !owner.revoked) { errorShown = true; scopedNotify(message, { kind: 'error', action }); } },
            run: (task, success, onError) => run(task, success, onError, owner),
            guardLeave: fn => owner.revoked ? () => {} : register(guards, id, fn),
            /** 页头这个功能的页签上标个点（tone：busy 处理中、done 做好了、failed 没做成；label 是读屏和悬停说的话），传 null 去掉。 */
            setAttention(value) { if (!owner.revoked) setMark(id, value); },
            onRefresh(fn) {
              if (owner.revoked) return () => {};
              const off = register(refreshers, id, fn);
              // 换代重建或异步就绪后才注册 refresher 时，立刻消费保留下来的待刷新标记，避免因父子 effect 次序或连续换代漏掉初始化。
              const pending = entering.get(id);
              if (pending?.remount && alive && mounted && state.tab === id) {
                entering.delete(id);
                pending.resolve(refresh(id, { entering: true, remount: true }));
                if (pending.warning) notify(pending.warning, { kind: 'info' });
              }
              emit({});
              return () => { off(); if (!owner.revoked) emit({}); };
            },
          }));
        }
        return scopes.get(id);
      },
      releaseFeature(id, { client = true, replaced = false, silent = false, entry: priorEntry } = {}) {
        const scope = scopes.get(id);
        if (scope) scope.owner.revoked = true;
        scopes.delete(id);
        if (client) { readiness.delete(id); clientErrors.delete(id); }
        if (!replaced) drafts.delete(id);
        setMark(id, null, silent);
        if (scope && noticeOwner === scope.owner) { noticeOwner = null; notify(null); }
        let patch = {};
        if (operation.current?.owner?.id === id) {
          operation.current.cancelled = true; operation.current.controller.abort(); operation.current = null;
          patch = { ...patch, busy: false, recoverySession: '' };
        }
        const hadRefresher = refreshers.has(id);
        const prevEntering = entering.get(id);
        prevEntering?.resolve(); entering.delete(id);
        visited.delete(id); refreshers.delete(id); guards.delete(id); blockers.delete(id);
        // 功能仍在工作台里、只是换代（首次收到 Host 实例或连接重置后重连）时，保留当前页和访问事实，不踢回默认页也不误报“已关闭”。
        if (alive && state.tab === id && (id === 'experts' || replaced)) visited.add(id);
        if (replaced) {
          // 活动页在换代重建后重新挂接时补做一次刷新；若两次换代之间尚未渲染挂载，也要把待刷新意图延续到最终页面。
          if (alive && mounted && state.tab === id && (hadRefresher || prevEntering)) {
            entering.set(id, { resolve() {}, warning: prevEntering?.warning ?? '', remount: true });
          }
          if (!silent) emit(patch);
          else if (Object.keys(patch).length) state = { ...state, ...patch };
          return;
        }
        const entry = priorEntry ?? tabs.find(value => value.options.id === id);
        if (alive && !mounted && leftTab === id && id !== 'experts') {
          closedWhileAway = typeof entry?.options.label === 'function' ? entry.options.label() : entry?.options.label || id;
          leftTab = null;
        }
        if (alive && state.tab === id && id !== 'experts') {
          const label = typeof entry?.options.label === 'function' ? entry.options.label() : entry?.options.label || id;
          visited.add('experts');
          if (silent) state = { ...state, ...patch, tab: 'experts' };
          else emit({ ...patch, tab: 'experts' });
          notify(`「${label}」已关闭`, { kind: 'info' });
        } else if (!silent) emit(patch);
        else if (Object.keys(patch).length) state = { ...state, ...patch };
      },
      featureSnapshot: () => features,
      /** 小鲸现在的全称、简称，以及是哪个扩展起的名（没有扩展起名时 custom 为 null）。 */
      assistantName: () => ({ ...assistantNames(features?.assistant?.name), custom: features?.assistant ?? null }),
      setFeatures(frame, connectionEpoch = epoch) { if (olderEpoch(connectionEpoch)) return; epoch = connectionEpoch; features = frame; updateTabs(); emit({}); },
      resetFeatures(connectionEpoch) { if (olderEpoch(connectionEpoch)) return; epoch = connectionEpoch; features = null; retiringViews.clear(); updateTabs(); emit({}); },
      featureEnabled: id => Boolean(features?.features.some(feature => feature.id === id && !feature.error && Number.isSafeInteger(feature.instance) && feature.instance > 0)),
      bindBuiltinView(id, component) {
        if (!parts.some(part => part.id === id)) throw new Error('内置视图不在组成清单中');
        const binding = { component }; builtinViews.set(id, binding); updateTabs();
        return () => { if (builtinViews.get(id) === binding) { builtinViews.delete(id); updateTabs(); } };
      },
      mountKey: id => admissions.get(id)?.key,
      dockEnabled: () => admissions.has('assistant'),
      setClientRetry(id, retry) { clientRetries.set(id, retry); return () => { if (clientRetries.get(id) === retry) clientRetries.delete(id); }; },
      featureReady(id, ready) { readiness.set(id, ready); emit({}); },
      featureClientError(id, error) { clientErrors.set(id, error.message); emit({}); },
      featureProblem(id) {
        const error = features?.features.find(feature => feature.id === id)?.error || clientErrors.get(id);
        return error || !readiness.get(id) ? { error, retrying: retrying.has(id) } : null;
      },
      setRetryFeature(fn) { retryFeature = fn; },
      async retryFeature(id) {
        if (!retryFeature || retrying.has(id)) return;
        retrying.add(id); emit({});
        try {
          if (clientErrors.has(id) && clientRetries.has(id)) { clientErrors.delete(id); await clientRetries.get(id)(); }
          else await retryFeature(id);
        }
        catch (error) { setError(error.message, { label: '重试', run: () => service.internal.retryFeature(id) }); }
        finally { retrying.delete(id); emit({}); }
      },
      setManageFeatures(fn) { manageFeatures = fn; emit({}); },
      canManageFeatures: () => Boolean(manageFeatures),
      pageMounted(id) {
        const entry = entering.get(id);
        if (!entry) return;
        // 仅换代重挂（remount）且视图尚未挂出 refresher 时留给 onRefresh 消费；普通切页必须立即结算 openTab，避免故障页签挂起。
        if (entry.remount && !refreshers.has(id)) return;
        entering.delete(id);
        entry.resolve(refresh(id, { entering: true, ...(entry.remount ? { remount: true } : {}) }));
        if (entry.warning) notify(entry.warning, { kind: 'info' });
      },
      clearNoticeOwner() { noticeOwner = null; },
      mount() {
        mounted = true; leftTab = null;
        if (closedWhileAway) { notify(`「${closedWhileAway}」已关闭`, { kind: 'info' }); closedWhileAway = null; }
        announce();
      },
      reset() {
        mounted = false; leftTab = state.tab;
        if (operation.current) { operation.current.cancelled = true; operation.current.controller.abort(); operation.current = null; }
        for (const { resolve } of entering.values()) resolve(); entering.clear();
        visited.clear(); visited.add('experts');
        drafts.clear();
        presentation.clear(); assistant = null;
        retiringViews.clear();
        for (const scope of scopes.values()) scope.owner.revoked = true; scopes.clear();
        refreshers.clear(); guards.clear(); blockers.clear();
        if (noticeOwner) { noticeOwner = null; notify(null); }
        tempTab = null;
        emit({ tab: 'experts', busy: false, recoverySession: '', layout: 'bubble', launcher: false });
      },
      hasRefresh: id => refreshers.has(id),
      registerBlock: (id, fn) => register(blockers, id, fn),
      guarded: () => [...blockers.values()].some(fn => Boolean(fn())),
      bindAssistant(value) { assistant = value; return () => { if (assistant === value) assistant = null; }; },
      assistant: () => assistant,
      assistantChanged: () => emit({}),
      layout(value) { if (state.layout !== value) emit({ layout: value }); },
      ensureWorkbench: (...args) => workbenchSession.ensureWorkbench(...args),
      async restartWorkbench() {
        const tab = state.tab;
        let recovered = false;
        await run(async signal => { await workbenchSession.restartWorkbench(signal); signal.throwIfAborted(); return () => { recovered = true; emit({ recoverySession: '' }); }; });
        if (recovered) return refresh(tab);
      },
      closeRecovery: () => emit({ recoverySession: '' }),
      stop() { if (operation.current) { operation.current.cancelled = true; operation.current.controller.abort(); setError(t('stopHelp')); } },
      dispose() { alive = false; service.internal.reset(); presentation.dispose(); refreshers.clear(); guards.clear(); blockers.clear(); listeners.clear(); assistant = null; },
    },
  };
  function updateTabs() {
    const next = new Map(), problems = new Set();
    const raw = new Map([TAB_SLOT, DOCK_SLOT].map(name => [name, ctx.slots.entries(name)]));
    const liveEntries = new Set([...raw.values()].flat());
    for (const entry of retiringViews) if (!liveEntries.has(entry)) retiringViews.delete(entry);
    for (const name of [TAB_SLOT, DOCK_SLOT]) {
      const groups = new Map();
      // 原生 single 以整个插槽选 winner，id 不隔离位置；先核对整槽再把助手 scope 交给 renderer。
      if (name === DOCK_SLOT) { if (raw.get(name).length) groups.set('assistant', raw.get(name)); }
      else {
        for (const entry of raw.get(name)) {
          const id = entry.options.id;
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id).push(entry);
        }
      }
      for (const [id, group] of groups) {
        const part = parts.find(part => part.id === id), host = features?.features.find(feature => feature.id === id);
        const enabled = host && !host.error && host.api === 1 && host.kind === (part?.kind ?? 'extension') && Number.isSafeInteger(host.instance) && host.instance > 0;
        // 原始登记而非 shadow winner 决定唯一性；registrant 只是原生诊断文案。
        if (group.length !== 1) { problems.add(id); continue; }
        // 可选 Host 先撤销、原生 Client 随后清理是正常关闭，不用短暂残留覆盖“已关闭”回执。
        if (part?.kind === 'optional' && !enabled) continue;
        if (part && (group[0].options.id !== id || name !== (id === 'assistant' ? DOCK_SLOT : TAB_SLOT) || group[0].component !== builtinViews.get(id)?.component)) { problems.add(id); continue; }
        if (!part && name !== TAB_SLOT) { problems.add(id); continue; }
        if (part?.kind !== 'base' && !enabled) {
          // 只记住已接纳后被完整帧撤销、仍待原生清理的同一个视图；新视图不继承这个退场状态。
          const entry = group[0];
          if (features && !host && admissions.get(id)?.entry === entry) retiringViews.add(entry);
          if (features && !retiringViews.has(entry)) problems.add(id);
          continue;
        }
        const entry = group[0], previous = admissions.get(id), instance = host?.instance;
        retiringViews.delete(entry);
        const same = previous?.entry === entry && previous.epoch === epoch && previous.instance === instance;
        next.set(id, same ? previous : { entry, epoch, instance, key: `${id}:${++nextMount}`, name });
      }
    }
    const changed = [];
    for (const [id, previous] of admissions) if (next.get(id) !== previous) changed.push([id, previous.entry, next.has(id)]);
    admissions.clear(); for (const [id, admission] of next) admissions.set(id, admission);
    tabs = [...admissions.values()].filter(value => value.name === TAB_SLOT).map(value => value.entry).sort((a, b) => Number(metadata(a.options.id).placement === 'end') - Number(metadata(b.options.id).placement === 'end') || (a.options.order ?? 0) - (b.options.order ?? 0));
    for (const [id, previousEntry, replaced] of changed) service.internal.releaseFeature(id, { client: false, replaced, silent: true, entry: previousEntry });
    if (changed.length) emit({});
    if ([...problems].some(id => !diagnostics.has(id))) notify('部分功能视图尚未匹配有效登记或存在同名冲突，请检查插件', { kind: 'error', action: { label: '管理功能', run: () => { if (alive) return manageFeatures?.(); } } });
    diagnostics = problems;
    for (const listener of tabListeners) listener();
    announce();
  }
  // 扩展带来的页签先放进“全部功能”，不占页头；第一次出现时在右上角说一声，可以直接钉上。每个扩展只说一次。
  function announce() {
    if (!alive || !mounted) return;
    for (const entry of tabs) {
      const id = entry.options.id;
      if (parts.some(part => part.id === id) || atEnd(id) || seen.told.has(id)) continue;
      seen.told.add(id); writeSeen(seen);
      if (!loose(id)) continue;
      notify(t('navNewFeature', { name: labelOf(entry) }), { kind: 'info', duration: 10000, action: { label: t('navPin'), run: () => service.internal.pinTab(id) } });
    }
  }
  service.internal.tabSnapshot = () => tabs;
  service.internal.subscribeTabs = listener => { tabListeners.add(listener); return () => tabListeners.delete(listener); };
  ctx.effect(() => {
    const offSlots = ctx.slots.subscribe(TAB_SLOT, updateTabs), offDock = ctx.slots.subscribe(DOCK_SLOT, updateTabs), offLocale = ctx.locale.subscribe(updateTabs);
    updateTabs();
    return () => { offSlots(); offDock(); offLocale(); tabListeners.clear(); service.internal.dispose(); };
  });
  return service;
}

const noSubscribe = () => () => {}, noSnapshot = () => null;

export function createWorkbenchView({ React, css, Logo, Modal, ActionMenu, Glyph, useClosedPopover }) {
  const { createElement: h, useRef, useLayoutEffect, useSyncExternalStore } = React;
  const { NavTabs, Launcher } = createNavViews({ React, Glyph, ActionMenu, useClosedPopover });
  function TabContent({ core, id, children }) {
    useLayoutEffect(() => { core.pageMounted(id); }, [core, id]);
    return children;
  }
  return function Workbench({ workbench, t, SessionProvider, renderSlot }) {
    const core = workbench.internal;
    const state = useSyncExternalStore(core.subscribe, core.snapshot, core.snapshot);
    const entries = useSyncExternalStore(core.subscribeTabs, core.tabSnapshot, core.tabSnapshot);
    useLayoutEffect(() => { core.mount(); return () => core.reset(); }, [core]);
    const button = (key, onClick, disabled = false, props = {}) => h('button', { type: 'button', onClick, disabled: state.busy || disabled, ...props }, t(key));
    // 标志、页签和“…”同在一行；“管理功能”“刷新”是低频动作，收进右端菜单。
    const updater = core.updater, UpdateDialog = core.UpdateDialog;
    const update = useSyncExternalStore(updater?.subscribe || noSubscribe, updater?.snapshot || noSnapshot, updater?.snapshot || noSnapshot);
    const head = useRef(null);
    const tools = [h('button', { type: 'button', key: 'arrange', onClick: () => core.openLauncher() }, t('navArrange')), core.canManageFeatures() && h('button', { type: 'button', key: 'manage', onClick: workbench.manageFeatures }, '管理功能'), core.hasRefresh(state.tab) && h(React.Fragment, { key: 'refresh' }, button('refresh', () => core.refresh())),
      updater && h('button', { type: 'button', key: 'update', disabled: update?.phase === 'checking' || update?.phase === 'installing', onClick: () => updater.check('workbench') }, updater.t(update?.phase === 'checking' ? 'checking' : 'check'))].filter(Boolean);
    const tab = entry => {
      const id = entry.options.id, meta = core.metadata(id);
      return h('button', { type: 'button', key: id, 'data-tab': parts.find(part => part.id === id)?.label || id, disabled: state.busy, 'aria-pressed': state.tab === id, className: state.tab === id ? 'ww-selected' : '', onClick: () => workbench.openTab(id) }, typeof entry.options.label === 'function' ? entry.options.label() : entry.options.label, ...(meta.icon ? [h('span', { className: 'ww-tab-icon', 'aria-hidden': true, style: { display: 'inline-block', width: 16, height: 16, flexShrink: 0, backgroundColor: 'currentColor', mask: `url("data:image/svg+xml,${encodeURIComponent(meta.icon)}") center / contain no-repeat`, WebkitMask: `url("data:image/svg+xml,${encodeURIComponent(meta.icon)}") center / contain no-repeat` } })] : []));
    };
    // 放末尾的页签（模型世界）不随功能开关增减，单独成组放在这一行最右，紧挨着“…”；其余页签只有钉住的才在页头（NavTabs）。
    const atEnd = entry => core.metadata(entry.options.id).placement === 'end';
    const endTabs = entries.filter(atEnd);
    return h('div', { className: 'ww-page' }, h('style', { 'data-ww-page-css': '' }, css),
      h('header', { ref: head, className: 'ww-header ww-workbench-header' }, h('h1', null, h(Logo, { size: 24, tone: 'brand' }), t('panel')),
      h(Launcher, { workbench, state, t, anchor: head }),
      h(NavTabs, { workbench, state, entries, t }),
      endTabs.length > 0 && h('div', { className: 'ww-tabs ww-tabs-end' }, ...endTabs.map(tab)),
      tools.length > 0 && h(ActionMenu, { label: t('more'), iconOnly: true }, ...tools)),
      state.busy && h('div', { className: 'ww-busy', role: 'status' }, h('span', { className: 'ww-spinner', 'aria-label': t('loading') }), h('button', { type: 'button', onClick: core.stop }, t('stopWait'))),
      updater && UpdateDialog && h(UpdateDialog, { updater, owner: 'workbench' }),
      state.recoverySession && h(Modal, { title: t('workbenchRecoverTitle'), busy: state.busy, onClose: core.closeRecovery, className: 'ww-confirm' }, h('div', { className: 'ww-confirm-body' }, h('p', null, t('prepareHelp')), h('p', null, h('code', null, state.recoverySession))), h('footer', { className: 'ww-dialog-actions' }, button('inspectWorkbench', () => core.bridge.open(state.recoverySession), core.guarded()), button('prepareWorkbench', core.restartWorkbench, core.guarded(), { className: 'ww-primary' }))),
      h('div', { className: `ww-workspace ww-workspace-${state.layout}` }, h('main', { className: 'ww-view' }, ...entries.filter(entry => state.tab === entry.options.id || (core.visited.has(entry.options.id) && core.metadata(entry.options.id).keepAlive)).map(entry => h('div', { key: core.mountKey(entry.options.id), hidden: state.tab !== entry.options.id, style: { display: state.tab === entry.options.id ? 'contents' : undefined } }, h(TabContent, { core, id: entry.options.id }, renderSlot(TAB_SLOT, { active: state.tab === entry.options.id, workbench: core.scope(entry.options.id), SessionProvider, renderSlot }, { only: entry.options.id }))))), core.dockEnabled() && h(React.Fragment, { key: core.mountKey('assistant') }, renderSlot(DOCK_SLOT, { workbench: core.scope('assistant'), SessionProvider, renderSlot }))));
  };
}
