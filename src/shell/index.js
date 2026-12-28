import { createClients } from './clients.js';
import { zh, en, css, explainError } from './presentation-content.js';
import { registerPluginPage } from './plugin-page.js';
import { UPDATE_LOCALE, createUpdater, createUpdateDialog } from './update.js';
import { connectRemote } from './remote.js';
import { createWorkbenchService, createWorkbenchView } from './workbench.js';
import { startFeatures } from './features.js';
import { workbenchContract } from '../workbench-contract.js';
import { createSharedUi } from './ui.js';
import { assistantTextArgs } from '../assistant-name.js';
import { internalCommands } from '../internal-commands.js';

const Silent = () => null;

/** DSH工厂只接实际使用的宿主资源；组合只接线，领域通过实际模块形成依赖闭包。 */
export function createShell(require, validator, avatars) {
  const { z, formatFileMention } = validator;
  const React = require('react');
  const { createElement: h, useRef, useState, useEffect, useSyncExternalStore } = React;
  // 取不到时提示照常显示在原处，只是弹窗开着时点不到。
  let createPortal = null;
  try { createPortal = require('react-dom').createPortal ?? null; } catch { /* 宿主没提供 react-dom。 */ }
  const NS = 'whalewing';
  const { Glyph, Avatar, ActionMenu, useClosedPopover, Modal, ConfirmDialog, Drawer, useDiscard, Logo, PageHead, avatarArt, presetAvatars } = createSharedUi(React, avatars);
  const kit = { React, loadChunk: path => require.async(path), Glyph, Avatar, ActionMenu, useClosedPopover, Modal, ConfirmDialog, Drawer, useDiscard, Logo, PageHead, z, avatarArt, presetAvatars, css, formatFileMention };
  const Workbench = createWorkbenchView({ React, css, Logo, Modal, ActionMenu, Glyph, useClosedPopover });
  const UpdateDialog = createUpdateDialog({ React, Modal });

  function registerUi(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), '鲸翼文案');
      // 词条里的 {assistant}、{assistantShort} 换成小鲸现在的名字：扩展起了名就用扩展的，名字随功能快照送来。
      const bound = ctx.locale.bind(NS);
      let workbench;
      const t = (key, args) => bound(key, { ...assistantTextArgs(workbench?.internal.featureSnapshot()?.assistant?.name), ...args });
      // 扩展登记的来源名是 { zh, en }，按 DSH 当前语言取一份。
      kit.resolveText = value => ctx.locale.resolveText(value);
      const { bridge, clients, workbenchSession } = createClients(ctx, t, z, explainError);
      let toast = null;
      let toastTimer;
      let toastSeq = 0;
      let disposed = false;
      const listeners = new Set();
      // 提示统一出现在右上角：成功 4 秒、失败 8 秒后自动收起；带操作按钮的提示等员工处理，给了 duration（如“撤销”）的到时收起。
      // 鼠标停在提示上或键盘焦点进到提示里时暂停计时，离开后按剩下的时间接着走，来得及点“撤销”。
      let toastLeft = 0, toastSince = 0;
      const countdown = ms => { if (disposed) return; toastLeft = ms; toastSince = Date.now(); toastTimer = setTimeout(() => publish(null), ms); };
      const publish = (message, options = {}) => {
        // 新的全局提示顶掉旧提示时，解除上一个功能作用域的所有权，防止离开鲸翼卸载工作台时误杀本条全局提示。
        workbench?.internal.clearNoticeOwner?.();
        clearTimeout(toastTimer); toastTimer = undefined; toastLeft = 0;
        if (disposed) return;
        toast = message ? { id: ++toastSeq, text: String(message), kind: options.kind || 'success', action: options.action || null } : null;
        if (toast && (!toast.action || options.duration)) countdown(options.duration || (toast.kind === 'error' ? 8000 : 4000));
        for (const listener of listeners) listener();
      };
      const holdToast = () => { if (!toastTimer) return; clearTimeout(toastTimer); toastTimer = undefined; toastLeft = Math.max(0, toastLeft - (Date.now() - toastSince)); };
      const releaseToast = () => { if (!disposed && toast && !toastTimer && toastLeft) countdown(Math.max(1500, toastLeft)); };
      const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
      const snapshot = () => toast;
      bridge.bindNotify(publish);
      const toastMarks = { success: '✓', error: '!', info: 'i' };
      /**
       * 弹窗、抽屉用 showModal 打开时，浏览器把弹层外面的东西都设成点不到，右上角提示也一样（看得见，点不了“重试”和“×”）。
       * 所以提示显示期间留意最上面那个还开着的模态弹层，提示放进它里面；弹层关了再回到原处。叠着几层时取文档里最后一个。
       */
      const topModal = () => [...document.querySelectorAll('dialog[open]')].filter(dialog => dialog.matches(':modal')).at(-1) || null;
      const hasPageCss = () => typeof document !== 'undefined' && Boolean(document.querySelector?.('style[data-ww-page-css]'));
      function useOverlayHost(active) {
        const [, redraw] = useState(0);
        // 渲染时直接定位置：提示一出现就在对的地方；离开鲸翼卸载弹窗和页面样式时同步迁回外层并补带样式。
        const host = active && createPortal ? topModal() : null;
        const pageCss = active ? hasPageCss() : true;
        const shown = useRef({ host, pageCss });
        shown.current = { host, pageCss };
        useEffect(() => {
          if (!active || typeof MutationObserver !== 'function') return;
          const check = () => {
            const nextHost = createPortal ? topModal() : null, nextCss = hasPageCss();
            if (nextHost !== shown.current.host || nextCss !== shown.current.pageCss) redraw(value => value + 1);
          };
          check();
          const observer = new MutationObserver(check);
          observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
          return () => observer.disconnect();
        }, [active]);
        return { host, pageCss };
      }
      function Toast() {
        const value = useSyncExternalStore(subscribe, snapshot, snapshot);
        const element = useRef(null);
        const { host, pageCss } = useOverlayHost(Boolean(value));
        useEffect(() => {
          const node = element.current;
          // 放进浏览器顶层：盖在编辑弹窗之上，也不受页面布局影响；每条新提示、每次换到别的弹层里都排到最上面。
          try { if (node?.matches(':popover-open')) node.hidePopover(); node?.showPopover?.(); } catch { /* 不支持顶层时按普通浮层显示。 */ }
        }, [value?.id, host, pageCss]);
        if (!value) return null;
        // 鲸翼页面开着时这份样式已经在页面里了。再带一份会排到按需加载的办公工坊、模型世界样式后面，把它们同样分量的规则盖掉
        // （2026-11-14 实测：办公工坊开始页弹提示后标题变小、输入框变成等宽字），所以只在页面没开着时带上。
        const notice = h(React.Fragment, null, !pageCss && h('style', null, css), h('div', { ref: element, key: value.id, popover: 'manual', className: `ww-toast ww-toast-${value.kind}`, onMouseEnter: holdToast, onMouseLeave: releaseToast, onFocus: holdToast, onBlur: releaseToast },
          h('span', { className: 'ww-toast-mark', 'aria-hidden': true }, toastMarks[value.kind] || toastMarks.info),
          h('span', { className: 'ww-toast-text', role: value.kind === 'error' ? 'alert' : 'status' }, value.text),
          value.action && h('button', { type: 'button', className: 'ww-toast-action', onClick: () => { publish(null); return value.action.run(); } }, value.action.label),
          h('button', { type: 'button', className: 'ww-toast-close', onClick: () => publish(null), 'aria-label': t('toastClose') }, '×')));
        return host ? createPortal(notice, host) : notice;
      }
      // 标准字形作为文字标识，不维护第二套图标库或读取宿主 DOM。
      function Icon({ size }) { return h(Logo, { size }); }
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'whalewing', order: 20, locale: NS, label: () => t('panel') }, Icon));
      workbench = createWorkbenchService(ctx, { bridge, clients, workbenchSession, t, notify: publish, ui: { ConfirmDialog, Drawer, Modal, ActionMenu, Logo }, explainError: (error, extraGuide) => extraGuide?.[error.code] || explainError(error.code, error.message).text });
      workbench.internal.kit = kit;
      ctx.effect(() => ctx.locale.register('whalewingUpdate', UPDATE_LOCALE), '鲸翼更新文案');
      const updater = createUpdater(ctx, { notify: publish });
      ctx.effect(() => () => updater.dispose(), '鲸翼检查更新');
      workbench.internal.updater = updater;
      workbench.internal.UpdateDialog = UpdateDialog;
      ctx.provide('whalewingWorkbench', workbench);
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'whalewing', locale: NS, children: { 'whalewing.workbench.tab': { kind: 'list', scope: 'root' }, 'whalewing.workbench.dock': { kind: 'single', scope: 'root' }, 'whalewing.assistant.conversation': { kind: 'single', scope: 'session' }, 'whalewing.experts.conversation': { kind: 'single', scope: 'session' } }, inject: () => ({ bridge, clients, workbenchSession, notify: publish, workbench }) }, Workbench));
      startFeatures(ctx, workbench);
      registerPluginPage(ctx, workbench, React);
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'whalewing-notice', locale: NS }, Toast));
      // 鲸翼给会话记专家、记派工、挂工作区、记办公工坊单子用的是 DSH 命令，DSH 会把它当成“运行了命令”画在对话里，
      // 露出一行 JSON（2026-11-14 真模型手测时看到）。这几条只给程序用，对话里不画；DSH 没有不显示的命令选项，按命令名登记空视图。
      for (const key of internalCommands) ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({ name: 'conversation.chat.commandview', key }, Silent));
      ctx.effect(() => () => { disposed = true; clearTimeout(toastTimer); toastTimer = undefined; bridge.bindNotify(() => {}); listeners.clear(); toast = null; }, '鲸翼提示释放');
  }
  return {
    inject: ['slots', 'locale', 'remote', 'remote.commands', 'remote.session', 'remote.agentPresets', 'sessions', 'workspaces', 'uiWorkspace', 'inputTriggers'],
    apply(ctx) {
      registerUi(ctx);
      const reconnect = connectRemote(ctx, workbenchContract(z).client, () => {}, error => ctx.whalewingWorkbench.notify(error.message, { kind: 'error', action: { label: '重试连接', run: () => reconnect() } }));
    },
  };
}
