/**
 * 本例收尾按“后建先拆”执行：先关技能发现器、宿主这些还开着监听的东西，最后删临时目录。
 * node:test 的 t.after 按注册先后执行；临时目录往往最先建、最先登记删除，
 * 目录先被删掉时，DSH 的技能监听会重新挂到还在的上级目录（一路退到系统临时目录），
 * 赶上关闭时可能漏掉一个监听，测试进程就一直退不出去（2026-12-16 全量回归里卡过一个半小时）。
 * 用法：const defer = teardown(t); defer(() => fs.rm(dir, ...)); ...; defer(() => provider.dispose());
 */
const stacks = new WeakMap();

export function teardown(t) {
  let steps = stacks.get(t);
  if (!steps) {
    steps = [];
    stacks.set(t, steps);
    t.after(async () => {
      let failure;
      while (steps.length) {
        try { await steps.pop()(); } catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
    });
  }
  return step => { steps.push(step); };
}
