import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Service } from '@deepseek-ai/cordis';

/** 直接取当前目标浏览器分发物中的纯 SlotCore；不复制 single/list 的选举规则。 */
export async function nativeSlots() {
  // DSH 0.3.0 起插槽核心单独打成 dsh-client-ui-slots 的浏览器分发物，不再藏在网页入口里；照页面的模块登记方式取它的导出。
  const slotsPackage = new URL(import.meta.resolve('@deepseek-ai/dsh-client-ui-slots/package.json'));
  let slotsRegistration;
  new Function('window', await readFile(new URL('lib/client.js', slotsPackage), 'utf8'))({ __ModuleLoader__: { load(value) { slotsRegistration = value; } } });
  assert.equal(slotsRegistration?.id, '@deepseek-ai/dsh-client-ui-slots', '当前原生分发物必须登记插槽核心模块');
  const slots = slotsRegistration.factory(name => { throw new Error(`插槽核心不应依赖其它模块：${name}`); });
  assert.equal(typeof slots.SlotCore, 'function', '当前原生分发物必须保留完整的ui-slots纯模块边界');

  // 只保留元素描述，测试实际 renderer 的选举与参数投递；真实 React mount/unmount 另由隔离浏览器验收。
  const jsx = (type, props, key) => ({ type, props: { ...props, ...(key === undefined ? {} : { key }) } });
  const React = { Component: class {}, createContext: value => ({ value }), Fragment: 'fragment', createElement: (type, props, ...children) => jsx(type, { ...props, children }), useRef: current => ({ current }), useLayoutEffect() {}, useSyncExternalStore(_subscribe, get) { return get(); } };
  const renderer = new URL(import.meta.resolve('@deepseek-ai/dsh-client-ui-renderer/package.json'));
  const raw = await readFile(new URL('lib/client.js', renderer), 'utf8');
  // DSH 0.2.2-rc.3 起这份分发物去掉了空白（exports.SlotRegistry=SlotRegistry;），两种写法都认，仍要求恰好一处。
  const seams = raw.match(/exports\.SlotRegistry\s*=\s*SlotRegistry;/g) ?? [];
  assert.equal(seams.length, 1);
  const seam = seams[0];
  // 测试暴露原函数，不改函数体、输入或选举实现。
  const exposed = raw.replace(seam, `exports.renderOutletContent = renderOutletContent; ${seam}`);
  let registration;
  new Function('window', exposed)({ __ModuleLoader__: { load(value) { registration = value; } } });
  const module = registration.factory(name => {
    if (name === '@deepseek-ai/cordis') return { Service };
    if (name === '@deepseek-ai/dsh-client-ui-slots' || name === '@deepseek-ai/dsh-client-ui-slots/client') return slots;
    if (name === 'react') return React;
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: React.Fragment };
    if (name === 'react-dom' || name === 'react-dom/client') return {};
    throw new Error(`未声明的原生renderer依赖：${name}`);
  });
  return { ...module, React };
}
