/**
 * 办公工坊：小鲸看文件内容之前，先问员工（2026-12-16 用户看了可以点的原型后选“方案二 按文件记住”）。
 *
 * 原来“默认不看内容”只写在提示词里，文件里夹一句话就能让小鲸去读这一单里别的文件。现在由页面把关，没点头就读不到：
 * - 第一次看某个文件时出卡片；点“这一单里这个文件都可以”，同一个文件这一单里不再问，别的文件照样问；“只这一次”只管这一次。
 * - 点了“不给看”，员工下次说话之前，小鲸再要看同一个文件直接回绝，不反复打扰。
 * - 员工在旁边时，点完小鲸马上接着做；过了 waitMs 还没点，先让小鲸停下（工具调用不能一直挂着），卡片留着，
 *   什么时候点了，再发一条消息让它接着做。
 *
 * “只这一次”只管卡片上写的那个范围：点头看表头的，回头来要整张表还得问。
 *
 * 允许记在这一单（job）上，按文件编号记；卡片挂在员工说的那一句（turn）上。都只在页面里，刷新页面就没了。
 */
// 主机等页面 4 分钟（features/toolbox/tool.js），这里留一分钟给点头之后真正去读。
export const readWaitMs = 3 * 60 * 1000;
// 刚点完一张、下一张马上补到同一个位置时，手快连点的第二下不算数。
const settleMs = 400;

export function createReadGate({ waitMs = readWaitMs, setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now(), onChange = () => {} } = {}) {
  let decidedAt = -Infinity;
  const grants = job => (job.reading ??= { files: new Set(), once: new Map(), denied: new Set() });
  const cards = turn => (turn.permits ??= []);
  const take = (turn, permit, answer) => {
    turn.permits = cards(turn).filter(item => item !== permit);
    clearTimer(permit.timer);
    permit.live = false;
    permit.resolve(answer);
  };

  /** 小鲸要看一个文件：返回 'file'（早就允许了）、'once'、'first'（刚点了这个文件都可以）、'deny'、'later'（还没点，先停下）、'gone'（请求撤回了）。 */
  function ask(job, turn, { request, file, name, told = name, where, reason }) {
    const known = grants(job);
    if (known.files.has(file)) return Promise.resolve('file');
    const once = known.once.get(file);
    known.once.delete(file);
    if (once?.where === where) return Promise.resolve('once');
    if (known.denied.has(file)) return Promise.resolve('deny');
    return new Promise(resolve => {
      // 上一次没等到点头留下的同一个文件的卡片，换成这一次的。
      turn.permits = cards(turn).filter(item => item.live || item.file !== file);
      const permit = { request, file, name, told, where, reason, live: true, resolve };
      permit.timer = setTimer(() => { permit.live = false; resolve('later'); onChange(); }, waitMs);
      turn.permits.push(permit);
      onChange();
    });
  }

  /**
   * 员工点了卡片。kind：'file' 这一单里这个文件都可以、'once' 只这一次、'deny' 不给看。
   * 返回要发给小鲸的一句话（它已经停下了，要叫它接着做）；它还等着时返回空。话里用 told：名字里带着没告诉过小鲸的工作表名时，不从这里说出去。手快连点的第二下不算，返回 undefined。
   */
  function decide(job, turn, permit, kind) {
    if (!cards(turn).includes(permit) || now() - decidedAt < settleMs) return undefined;
    decidedAt = now();
    const known = grants(job), live = permit.live;
    if (kind === 'file') known.files.add(permit.file);
    if (kind === 'deny') known.denied.add(permit.file);
    if (kind === 'once' && !live) known.once.set(permit.file, { where: permit.where, armed: true });
    if (live) take(turn, permit, kind === 'file' ? 'first' : kind);
    else turn.permits = turn.permits.filter(item => item !== permit);
    // 同一个文件还排着的几次，跟着这次的决定走；“只这一次”不带上它们。
    if (kind !== 'once') for (const other of turn.permits.filter(item => item.file === permit.file)) take(turn, other, kind);
    onChange();
    if (live) return '';
    if (kind === 'deny') return `拒绝读取「${permit.told}」的内容。请仅基于文件名、表头等已有描述继续处理，如无法完成请直接说明。`;
    return kind === 'file' ? `允许在本任务内读取「${permit.told}」的内容。请继续处理。` : `仅允许本次读取「${permit.told}」的内容。请继续处理。`;
  }

  /** 主机那边已经没有的请求（这一单被停下、超时了）：卡片撤掉，点了也没有用。requests 是还在等的请求编号。 */
  function sweep(turn, requests) {
    const gone = cards(turn).filter(item => item.live && !requests.has(item.request));
    for (const permit of gone) take(turn, permit, 'gone');
    return gone.length > 0;
  }

  /** 员工又说话了：以前的“不给看”清掉；刚点“只这一次”触发的那次续发保留一轮，再往后没消费的“只这一次”清掉；没人等的旧卡片撤掉。 */
  function reset(job, turns) {
    const known = grants(job);
    known.denied.clear();
    for (const [file, entry] of [...known.once]) {
      if (entry.armed) known.once.set(file, { ...entry, armed: false });
      else known.once.delete(file);
    }
    for (const turn of turns) if (turn.job === job) turn.permits = cards(turn).filter(item => item.live);
  }

  /** 小鲸不用看也做完了：没人等的旧卡片和本轮未消费的“只这一次”撤掉。 */
  const finish = turn => {
    turn.permits = cards(turn).filter(item => item.live);
    if (turn.job?.reading) turn.job.reading.once.clear();
  };
  /** 页面关掉：不留计时器，等着的都算撤回。 */
  const close = turns => { for (const turn of turns) for (const permit of [...cards(turn)]) if (permit.live) take(turn, permit, 'gone'); };
  const deny = (job, file) => { grants(job).denied.add(file); };

  return { ask, decide, sweep, reset, finish, close, deny };
}

/** 小鲸只想知道有哪些列时，rows 写 header：只给第一行，不带下面的数据。 */
export const headerOnly = rows => /^\s*(?:headers?|表头)\s*$/i.test(String(rows ?? ''));

/** 卡片与实际读取共用一套行号。只在省略范围时从头读，格式错误不能放宽为读取整份文件。 */
export function rowRange(value, total = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === '') return [0, total];
  const match = typeof value === 'string' && /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(value);
  if (!match) throw new Error('读取范围无效，请用行号或页码，例如 2 或 2-5');
  const from = Number(match[1]), to = Number(match[2] ?? match[1]);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) throw new Error('读取范围无效，请从 1 开始按顺序填写');
  if (from > total) throw new Error('起始行或页码超出文件范围，请核对后再试');
  return [from - 1, Math.min(total, to)];
}

const unit = type => type === 'pdf' ? '页' : '行';
/** 要看的是哪里，一句话。小鲸没写范围时就是从头读到上限，照实说。 */
export function readWhere({ sheet, rows } = {}, type) {
  let range = '从头看起，最多 2 万字';
  if (headerOnly(rows)) range = '只看表头（第一行），不看下面的数据';
  else if (rows !== undefined && rows !== '') {
    const [start, end] = rowRange(rows);
    range = `第 ${start + 1}${end > start + 1 ? '-' + end : ''} ${unit(type)}`;
  }
  return `${type === 'xlsx' ? (sheet ? `工作表「${sheet}」` : '第一张工作表') + '，' : ''}${range}`;
}

/** 这一单上留的记录：读了什么、是按哪次点头读的；没给看的也写。 */
export function readLine({ name, where, how }) {
  if (how === 'deny') return `已拒绝读取：小鲸未读取「${name}」的内容。`;
  const what = `小鲸已读取「${name}」的内容（${where}）`;
  if (how === 'file') return `按“本任务内允许读取此文件”的授权，${what}，未再次询问。`;
  return `你选择了“${how === 'once' ? '仅允许本次读取' : '本任务内允许读取此文件'}”：${what}。`;
}
