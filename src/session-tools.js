/**
 * 按会话的用途只留几样工具（2026-12-11 安全审查）。每日资讯这类会话读的是外面来的内容（订阅源里谁都能发帖），
 * 同一个会话里又拿得到员工的私人资料；要是命令行、读写文件、联网抓取都开着，订阅里夹一句指令就可能把资料发出去。
 * 这类会话本来只用自己那一个工具和加载技能，其余的全收起来。做法和办公工坊的会话一样（features/toolbox/host.js）：
 * restrict 让模型一开始就看不到别的工具，guard 在执行前再拦一道（会话自己登记的工具 restrict 管不到）。
 *
 * scope 要有 tools、agents、sessionProjections。applies(session) 判断这个会话归不归这条规则管；
 * 会话的用途是命令回执写进去的，所以 agent 建好时、每次命令做完时各核对一次。返回撤掉全部限制的函数。
 */
export function limitSessionTools(scope, { applies, allow, reason }) {
  const owned = new Map();
  const release = agent => {
    const record = owned.get(agent);
    if (!record) return;
    owned.delete(agent);
    for (const dispose of record) { try { dispose(); } catch { /* 已经撤掉 */ } }
  };
  const sync = agent => {
    if (scope.agents.get(agent.id) !== agent || !applies(agent.session)) { release(agent); return; }
    if (owned.has(agent)) return;
    const record = [];
    owned.set(agent, record);
    // 先装守卫：就算下面的 restrict 没装上，别的工具也执行不了。
    record.push(agent.ctx.tools.guard(exec => allow.includes(exec.name) ? undefined : reason));
    // restrict 写了它不认识的名字会报错（比如那个工具所在的功能没开）：先照全的试，不行就只留这个会话现在看得到的那几个再试。
    // 两次都没装上也不要紧：守卫已经在拦，只是模型会多看到几个用不了的工具。
    const restrict = list => { try { record.push(agent.ctx.tools.restrict({ allow: list })); return true; } catch { /* 宿主不支持收窄时仍由工具守卫兜底拦截 */ return false; } };
    // DSH 0.3.0 的 PTC 模式下 tools.get 只认 run_code，列不出别的工具：这时不再试（照列到的空表会把程序里能调的工具全藏掉），只靠守卫拦。
    if (!restrict(allow)) {
      const known = name => { try { return Boolean(scope.tools.get(name, agent)); } catch { /* 查询受限时按工具不可见处理 */ return false; } };
      if (!known('run_code')) restrict(allow.filter(known));
    }
    record.push(agent.ctx.effect(() => () => { if (owned.get(agent) === record) owned.delete(agent); }, 'whalewing session tools'));
  };
  const offCreated = scope.on('agent/created', ({ agent }) => sync(agent));
  const offEvent = scope.on('session/event', (session, event) => {
    if (event.type !== 'command/done') return;
    const agent = scope.agents.get(session.id);
    if (agent) sync(agent);
  });
  for (const agent of scope.agents.list()) sync(agent);
  const dispose = () => {
    for (const off of [offCreated, offEvent]) { try { off?.(); } catch { /* 已经撤掉 */ } }
    for (const agent of [...owned.keys()]) release(agent);
  };
  scope.effect(() => dispose, 'whalewing session tools');
  return dispose;
}
