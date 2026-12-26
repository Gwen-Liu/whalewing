import { worldNameKey } from './model-world-index.js';
import { modelWorldVendorIds } from './model-world-roster.js';

/**
 * Artificial Analysis 免费接口：开发者脚本生成随包数据，员工填了自己的 Key 后「更新数据」也用它在线更新综合实力。
 * Key 只放在 x-api-key 请求头里发给 AA，不写进快照、日志或返回结果。免费版每天 100 次请求，一次更新按实际页数计。
 */
export const aaEndpoint = 'https://artificialanalysis.ai/api/v2/language/models/free';
export const aaMaxPages = 20;
/** 员工自己申请 Key 的入口：注册账号后在 Insights Platform 里生成。 */
export const aaLinks = Object.freeze({ signup: 'https://artificialanalysis.ai/login', docs: 'https://artificialanalysis.ai/api-reference#free-api' });

/** AA 的厂商名 → 模型世界的厂商 id；名单外的厂商不收录。 */
export const aaCreators = Object.freeze({
  Anthropic: 'anthropic', OpenAI: 'openai', Google: 'google', DeepSeek: 'deepseek', Alibaba: 'alibaba', Kimi: 'moonshotai', 'Z AI': 'zhipuai', 'Z.ai': 'zhipuai',
  'ByteDance Seed': 'bytedance-seed', MiniMax: 'minimax', Tencent: 'tencent', Baidu: 'baidu', Xiaomi: 'xiaomi', LongCat: 'meituan', StepFun: 'stepfun',
  SpaceXAI: 'xai', xAI: 'xai', Meta: 'meta', Mistral: 'mistral', Perplexity: 'perplexity',
});
const efforts = { max: 'max', xhigh: 'xhigh', high: 'high', medium: 'medium', low: 'low', minimal: 'minimal', reasoning: null, 'non-reasoning': 'none' };

/** 拆出名称末尾括号里的思考强度：“Claude Opus 5.5 (Max, Default Fallback)” → 名称 + max；括号里不是强度（如 0902、Preview）则保留在名称里。 */
export function parseAaName(name) {
  const match = name.match(/^(.*\S)\s*\(([^)]*)\)\s*$/);
  if (!match) return { name, effort: null };
  const first = match[2].split(',')[0].trim().toLowerCase();
  return Object.hasOwn(efforts, first) ? { name: match[1], effort: efforts[first] } : { name, effort: null };
}

const order = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', null, 'none'];
const roster = new Set(modelWorldVendorIds);

/** 把 AA 的模型行按“厂商 + 名称”合并成一个模型的多档成绩；没有智能指数的行不收。 */
export function groupAaModels(rows) {
  const groups = new Map();
  for (const row of rows) {
    const vendorId = aaCreators[row?.model_creator?.name];
    const index = row?.evaluations?.artificial_analysis_intelligence_index;
    if (!vendorId || !roster.has(vendorId) || typeof index !== 'number' || !Number.isFinite(index) || typeof row.name !== 'string' || !row.name) continue;
    const { name, effort } = parseAaName(row.name);
    const released = typeof row.release_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.release_date) ? row.release_date : null;
    // 和目录匹配使用同一规则，避免同一型号的大小写、连字符差异导致两行相互覆盖。
    const key = `${vendorId}|${worldNameKey(name)}`;
    if (!groups.has(key)) groups.set(key, { vendorId, name, released, levels: new Map() });
    const group = groups.get(key);
    const cost = row.artificial_analysis_intelligence_index_cost?.cost_per_task?.total_cost;
    // 同一档出现多次时保留分数更高的一条。
    if (!group.levels.has(effort) || group.levels.get(effort)[1] < index) group.levels.set(effort, [effort, Math.round(index * 10) / 10, typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? Math.round(cost * 10000) / 10000 : null]);
    if (released && (!group.released || released > group.released)) group.released = released;
  }
  return [...groups.values()].map(group => ({ ...group, levels: [...group.levels.values()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])) }))
    .sort((a, b) => Math.max(...b.levels.map(level => level[1])) - Math.max(...a.levels.map(level => level[1])) || a.name.localeCompare(b.name));
}

// 版本按数字段排序（5.10 晚于 5.2）。同版只保留最新的一份完整表，换代才淘汰最早的一版。
const versionOrder = new Intl.Collator('en', { numeric: true });
export function aaVersion(value) {
  if (!['string', 'number'].includes(typeof value) || !/^\d{1,6}(?:\.\d{1,6}){0,3}$/.test(String(value))) return null;
  const parts = String(value).split('.').map(Number);
  while (parts.length > 1 && parts.at(-1) === 0) parts.pop();
  return parts.join('.');
}
export function latestAaVersions(candidates) {
  const versions = new Map();
  for (const candidate of candidates) {
    const previous = versions.get(candidate.version);
    if (!previous || previous.asOf < candidate.asOf || (previous.asOf === candidate.asOf && (previous.fetchedAt ?? '') < (candidate.fetchedAt ?? ''))) versions.set(candidate.version, candidate);
  }
  return [...versions.values()].sort((a, b) => versionOrder.compare(b.version, a.version)).slice(0, 2);
}

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

/**
 * 逐页读取 AA 免费接口并整理成随包数据同样的行：[厂商 id, 名称, 发布日期, [[思考强度, 智能指数, 单次任务美元成本], ...]]。
 * getPage(url) 负责带 Key 发请求，返回 { statusCode, content }；这里只认状态码和 JSON 结构。
 */
export async function fetchAaIndex(getPage) {
  const rows = [];
  let version = null;
  for (let page = 1; page <= aaMaxPages; page++) {
    const { statusCode, content } = await getPage(`${aaEndpoint}?page=${page}`);
    if (statusCode === 401 || statusCode === 403) fail('AA_KEY_INVALID', 'Artificial Analysis 拒绝了这个 API Key，请检查后重新填写');
    if (statusCode === 429) fail('AA_RATE_LIMIT', 'Artificial Analysis 今天的免费额度已用完，明天再更新');
    if (statusCode !== 200) fail('AA_FETCH', `Artificial Analysis 返回 ${statusCode}，请稍后重试`);
    let body;
    try { body = JSON.parse(content); } catch { fail('AA_FETCH', 'Artificial Analysis 返回的数据不完整'); }
    if (!body || !Array.isArray(body.data) || typeof body.pagination?.has_more !== 'boolean') fail('AA_FETCH', 'Artificial Analysis 返回的分页数据不完整');
    const current = aaVersion(body.intelligence_index_version);
    if (!current) fail('AA_FETCH', 'Artificial Analysis 返回的指数版本无效');
    if (version !== null && current !== version) fail('AA_FETCH', 'Artificial Analysis 在读取期间切换了指数版本，请稍后重试');
    version = current;
    rows.push(...body.data);
    if (!body.pagination.has_more) break;
    if (page === aaMaxPages || !body.data.length) fail('AA_FETCH', 'Artificial Analysis 返回的数据未能全部读取，请稍后重试');
  }
  const groups = groupAaModels(rows);
  if (!groups.length) fail('AA_FETCH', 'Artificial Analysis 没有返回名单内厂商的智能指数');
  return { version, count: rows.length, rows: groups.map(group => [group.vendorId, group.name, group.released, group.levels]) };
}
