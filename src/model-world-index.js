import { worldIndexAsOf, worldIndexVersion, worldIndexRows } from './model-world-index-data.js';

/**
 * Artificial Analysis 智能指数：各模型分思考强度的成绩与单次任务成本，数据由 scripts/update-model-index.mjs 从 AA 免费接口生成。
 * 综合实力榜取每个模型最强档的成绩；性价比榜比较每一档的“能力 × 相对消耗”。
 * 成本为跑一次评测任务的美元花费，按 $0.02 = 1 折算成相对消耗。
 */
export { worldIndexAsOf, worldIndexVersion };
export const worldIndexSource = Object.freeze({ name: `Artificial Analysis Intelligence Index v${worldIndexVersion}`, url: 'https://artificialanalysis.ai/leaderboards/models' });
/**
 * 相对消耗的基准：跑一次评测任务 $0.02 记为 1。
 * v4.3 时是 $0.01（GPT-5.6 Luna 轻度一次）；2026-11-18 换 v5 时改：v5 的评测任务更重，两版都测过的 77 个方案 v5 花费中位是 v4.3 的 1.94 倍，
 * 基准跟着翻倍，老方案的相对消耗和原来差不多，7 个档位分到的方案也和原来一样匀（v5 下 9/19/23/13/24/20/9）。v5 只测了 GPT-5.6 Luna 最强档，不能再拿它的轻度当基准。
 */
export const worldCostBase = 0.02;

/** 思考强度：顺序即从强到弱；`null` 表示该模型只有一档（或只标“推理”）。 */
export const worldEfforts = Object.freeze({ max: '最高', xhigh: '极高', high: '高', medium: '中', low: '轻度', minimal: '最低', none: '不思考' });

const relative = cost => cost === null ? null : Math.round(cost / worldCostBase * 100) / 100;
/** 名称归一：小写，点、空格、括号、下划线都换成短横线，用于和模型目录的 id 对上（“GPT-6.1 Sol” ↔ “gpt-6.1-sol”）。 */
export const worldNameKey = value => value.toLowerCase().replace(/^[^/]*\//, '').replace(/[\s._()'/]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
/** 名称归一后仍对不上的个别型号。 */
const aliases = Object.freeze({ 'deepseek|deepseek-v4-flash-vision': 'deepseek-v4-flash-vision-exp', 'mistral|mistral-large-4-preview': 'mistral-large-4' });

/** 由数据行得到每个模型的各档成绩，按思考强度从高到低排列；随包数据和在线更新的数据用同一种行。 */
export const worldIndexFrom = rows => Object.freeze(rows.map(([vendorId, name, released, levels]) => Object.freeze({
  vendorId, name, released, key: worldNameKey(name),
  efforts: Object.freeze(levels.map(([effort, index, cost]) => Object.freeze({ effort, index, cost: relative(cost) }))),
})));
export const worldIndex = worldIndexFrom(worldIndexRows);

/**
 * 每一代都按同厂商同名对到目录。别名只能借用尚无正名成绩的条目；其余有分的型号
 * 即使未给发布日期或已发布超过一年，也独立保留。两版共享同一套目录标识。
 */
export function matchWorldIndex(models, entries = worldIndex, otherEntries = []) {
  const scored = new Set([...entries, ...otherEntries].map(item => `${item.vendorId}|${item.key}`));
  const byKey = new Map();
  for (const model of models) {
    const key = `${model.vendorId}|${worldNameKey(model.id)}`;
    if (!byKey.has(key)) byKey.set(key, model.id);
  }
  const matched = new Map(), missing = [];
  for (const entry of entries) {
    const key = `${entry.vendorId}|${entry.key}`;
    const alias = aliases[key] && `${entry.vendorId}|${aliases[key]}`;
    const id = byKey.get(key) ?? (alias && !scored.has(alias) ? byKey.get(alias) : undefined);
    const target = id ?? `${entry.vendorId}/${entry.key}`;
    if (matched.has(target)) throw new Error(`AA 型号匹配重复：${target}`);
    matched.set(target, entry);
    if (!id) missing.push({ ...entry, id: target });
  }
  return { matched, missing };
}

/** 最强档：指数最高者；同分取思考强度更高的一档（列表按强度从高到低排列）。 */
export function strongestEffort(efforts) {
  return efforts.reduce((best, item) => !best || item.index > best.index ? item : best, null);
}

/**
 * 梯队按 AA 指数划分（按 AA 榜单显示的整数）：T0 ≥ 50，T1 ≥ 30，T2 ≥ 20，其余 T3。
 * 2026-11-18 随包数据从 v4.3 换成 v5（用户说“现在就换”）时重定：v5 比 v4.3 难，顶尖模型分数差不多、中游普遍低十来分，
 * 照搬 v4.3 的 52 / 44 / 34，两版都测过的 42 个模型只有 17 个档位不变；这一组有 36 个不变，T0 的 50 正好在 v5 分数的断层上（50 → 46.5）。
 */
export const worldTierFloors = Object.freeze([['T0', 49.5], ['T1', 29.5], ['T2', 19.5]]);
/** 界面上写的门槛（显示的整数），从上面这组生成，换门槛只改一处。 */
export const worldTierText = () => worldTierFloors.map(([tier, floor]) => `${tier} ≥ ${floor + 0.5}`).join('，');
export const worldTierFor = index => index === null ? null : worldTierFloors.find(([, floor]) => index >= floor)?.[0] ?? 'T3';

// 服务端默认榜和界面切换上代时，按同样的最强档规则算分，绝不拿另一代的指数补空。
export function worldOverall(efforts) {
  const best = strongestEffort(efforts);
  const overall = best?.index ?? null;
  return { overall, tier: worldTierFor(overall), effort: best?.effort ?? null };
}

/** 性价比按相对消耗分档；每档推荐能力最强的“模型 + 思考强度”，同分取更省者。 */
export const worldCostBands = Object.freeze([
  { id: 'c5', max: 5, name: '极省（≤ 5）' }, { id: 'c20', max: 20, name: '省（≤ 20）' }, { id: 'c50', max: 50, name: '经济（≤ 50）' },
  { id: 'c100', max: 100, name: '均衡（≤ 100）' }, { id: 'c200', max: 200, name: '偏贵（≤ 200）' }, { id: 'c400', max: 400, name: '贵（≤ 400）' }, { id: 'c-max', max: null, name: '不计成本（> 400）' },
]);

/**
 * 性价比榜：每一档“模型 + 思考强度”都是一个方案。
 * 先看消耗：按相对消耗落入档位，档内选能力最强者；`frontier` 标记没有任何方案比它更省且不弱的“同价最强”方案。
 */
export function worldValuePlans(entries) {
  const plans = entries.flatMap(entry => entry.efforts.filter(item => item.cost !== null).map(item => ({ key: `${entry.id}#${item.effort ?? 'default'}`, modelId: entry.id, name: entry.name, vendorId: entry.vendorId, effort: item.effort, index: item.index, cost: item.cost })));
  for (const plan of plans) plan.frontier = !plans.some(other => other !== plan && other.cost <= plan.cost && other.index >= plan.index && (other.cost < plan.cost || other.index > plan.index));
  plans.sort((a, b) => b.index - a.index || a.cost - b.cost || a.key.localeCompare(b.key));
  let floor = 0;
  const bands = worldCostBands.map(band => {
    const inside = plans.filter(plan => plan.cost > floor && (band.max === null || plan.cost <= band.max) || floor === 0 && plan.cost === 0);
    floor = band.max ?? Infinity;
    return { id: band.id, name: band.name, best: inside[0] ?? null, alternatives: inside.slice(1, 4) };
  });
  return { bands, plans };
}
