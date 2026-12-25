import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as NativeManagerTools from '@deepseek-ai/dsh-plugin-manager/tools';
import { createUserMessage } from '@deepseek-ai/dsh-llm';

const toolName = 'plugin_manager';
const packageRoot = fileURLToPath(new URL('../../', import.meta.url));

/** 只装配原生能力；包管理操作、审批与结果解释仍由 DSH 持有。 */
export function applyManagement(ctx) {
  ctx.inject(['whalewingExperts', 'agents'], scope => {
    const lastTurn = new WeakMap();
    // cordis 4.1 起作用域卸载后不能再取服务；在途的请求等回来时专家功能可能已经卸载，这时一律当作没选小鲸。
    const selected = agent => scope.fiber.state === 2 && scope.whalewingExperts.selectedFor(agent) === 'manager';
    scope.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
      const decision = await next();
      if (decision.kind === 'reject' || signal.aborted || !decision.messages.length || !selected(agent) || lastTurn.get(agent) === turn) return decision;
      lastTurn.set(agent, turn);
      const ready = Boolean(scope.get('tools')?.get(toolName, agent));
      const text = [
        '【鲸翼插件管理上下文 · 非用户原话】',
        `当前安装包目录：${packageRoot}`,
        ...['README.md', 'EXTENDING.md', 'MAINTAINING.md', 'examples/feature-starter', 'examples/stateful-feature'].map(name => `${name}：${path.join(packageRoot, name)}`),
        `原生 plugin_manager：${ready ? '当前会话可见，执行仍经原生批准' : '当前会话尚不可用；保留其它能力，检查原生依赖与模式限制' }。`,
        '管理任务按 whalewing-plugin-management 技能加载上述文档；安装目录不等于可写开发仓库。此上下文仅适用于本轮小鲸身份。',
      ].join('\n');
      return { ...decision, messages: [...decision.messages, createUserMessage({ source: { kind: 'whalewing-plugin-management' }, content: [{ type: 'text', text }] })] };
    }, { prepend: true });
    scope.on('session/event', (session, event) => {
      if (event.type === 'command/done') {
        const agent = scope.agents.get(session.id);
        if (agent && !selected(agent)) lastTurn.delete(agent);
      }
    });
    scope.inject(['tools', 'pluginManager', 'sandboxPolicy'], ready => {
      const records = new Map();
      const ended = new WeakSet();
      let closing = false;
      function stop(agent) {
        const record = records.get(agent);
        if (!record) return;
        records.delete(agent);
        record.controller.abort(new Error('助手的管理范围已退出；已接收的操作仍需核对原生结果'));
        record.guard(); record.around(); record.agentCleanup?.();
        // 撤注册不等待进行中的工具调用，避免自卸载形成自等。
        void record.fork?.dispose();
      }
      // DSH 0.3.0 删了 tools.view：原生是否已经提供、是否被限制藏起来，只能从根注册表列得到的条目判断。
      // 会话看得到就是已有；部署层有、会话却看不到就是被限制藏了，都不补入。PTC 下两边都列不到，照常补入。
      const lookup = read => { try { return read(); } catch { /* 查询受限时按工具不可见处理 */ return undefined; } };
      function sync(agent) {
        if (closing) return;
        const record = records.get(agent);
        if (ended.has(agent) || !selected(agent)) { stop(agent); return; }
        const visible = lookup(() => ready.tools.get(toolName, agent));
        const deployed = Boolean(lookup(() => ready.tools.getAll().some(tool => tool.name === toolName)));
        if (record?.installing) {
          // 注册会同步发布 tools/change，先识别自有定义，覆盖插件就绪前的实际调用。
          if (!deployed) record.definition ??= visible;
          return;
        }
        if (record) {
          // 原生祖先层后来提供同名能力时撤回自己的覆盖。
          if (deployed) stop(agent);
          return;
        }
        if (visible || deployed) return;
        const own = { controller: new AbortController(), installing: true };
        records.set(agent, own);
        // 按这次调用实际运行的定义认自己的（DSH 0.3.0 起调用带 definition）；PTC 下取不到定义时按会话认。
        const isOwn = exec => exec.name === toolName && (own.definition ? exec.definition === own.definition : exec.agent === agent);
        own.guard = agent.ctx.tools.guard(exec => {
          if (isOwn(exec) && (own.controller.signal.aborted || exec.agent !== agent || !selected(exec.agent))) return '助手的管理身份已变化，请从当前主会话重新核对';
        });
        own.around = agent.ctx.on('tools/execute', async (exec, next) => {
          if (!isOwn(exec)) return next();
          const original = exec.signal;
          exec.signal = AbortSignal.any([original, own.controller.signal]);
          try { return await next(); }
          finally { exec.signal = original; }
        });
        own.agentCleanup = agent.ctx.effect(() => () => {
          if (records.get(agent) === own) { ended.add(agent); stop(agent); }
        }, 'whalewing assistant management lifetime');
        own.fork = agent.ctx.plugin(NativeManagerTools);
        own.definition = lookup(() => ready.tools.get(toolName, agent));
        Promise.resolve(own.fork).then(() => {
          if (records.get(agent) !== own) return;
          own.definition = lookup(() => ready.tools.get(toolName, agent));
          own.installing = false;
          sync(agent);
        }, () => { if (records.get(agent) === own) stop(agent); });
      }
      ready.on('agent/created', ({ agent }) => sync(agent));
      ready.on('session/event', (session, event) => {
        if (event.type === 'command/done') {
          const agent = ready.agents.get(session.id);
          if (agent) sync(agent);
        }
      });
      ready.on('tools/change', () => { for (const agent of ready.agents.list()) sync(agent); });
      ready.effect(() => () => {
        closing = true;
        for (const agent of [...records.keys()]) stop(agent);
      }, 'whalewing assistant management scope');
      for (const agent of ready.agents.list()) sync(agent);
    });
  });
}
