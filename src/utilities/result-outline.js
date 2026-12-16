/**
 * 办公工坊：功能项做出来的新文件，怎么告诉小鲸（2026-12-16 用户说“堵上”）。
 *
 * 新文件的工作表名和表头可能就是单元格里的值：工资表按“姓名”拆成多张工作表，工作表名全是人名。
 * 小鲸看内容要员工先点头（read-gate.js），这里不能绕过去。规矩：
 * - 员工放进来的文件里本来就有的工作表名、表头（小鲸早就看得到），和功能项自己起的固定名字，照写；别的只给个数。
 * - 员工已经点过“这一单里这个文件都可以”的文件，和全部由这样的文件做出来的结果，照写。
 * - 页面上给员工看的还是真名字，只有交给小鲸的这一份收着。名字没写出来的工作表，小鲸写“第 2 张工作表”来指定。
 */
const fixed = new Set(['关联结果', '主表未匹配', '查找表重复（未使用）', '合并数据', '仅原表', '仅新表', '两表共有', '数据']);
const base = value => String(value).replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');

// 编号 f 开头是员工放进来的，r 开头是做出来的。按编号认：来历没记上的结果当作没让看，不会漏出去。
const made = id => !/^f/.test(id);

/** 这个文件的内容员工是不是已经让看了。结果文件看它是由哪些文件做出来的；不用文件做的（小鲸自己写的文字）算。 */
export function readable(job, id) {
  if (job.reading?.files.has(id)) return true;
  const from = job.files.get(id)?.from;
  return Array.isArray(from) && from.every(item => readable(job, item));
}

function knownNames(job) {
  const names = new Set(fixed);
  for (const [id, entry] of job.files) {
    if (made(id) && !readable(job, id)) continue;
    for (const sheet of entry.meta.sheets ?? []) { names.add(sheet.name); for (const header of sheet.headers) names.add(header); }
    for (const header of entry.meta.headers ?? []) names.add(header);
  }
  // 关联时重名的列会加“（查找表）”“（查找表1）”，按原来的列名算。
  return value => !String(value).trim() || names.has(value) || names.has(String(value).replace(/（查找表\d*）$/, ''));
}

/** 交给小鲸的文件描述：没见过的工作表名换成第几张，没见过的表头只给个数。 */
export function outline(job, id) {
  const entry = job.files.get(id), { meta } = entry;
  if (!made(id) || readable(job, id)) return meta;
  const known = knownNames(job);
  const shown = { ...meta, name: plainName(job, entry.from ?? [], meta.name) };
  // CSV 没有工作表，表头直接记在文件上。
  if (meta.headers) {
    shown.headers = meta.headers.filter(known);
    if (shown.headers.length < meta.headers.length) shown.hidden = meta.headers.length - shown.headers.length;
  }
  if (meta.sheets) shown.sheets = meta.sheets.map((sheet, index) => {
    const headers = sheet.headers.filter(known), hidden = sheet.headers.length - headers.length;
    return { ...(known(sheet.name) ? { name: sheet.name } : { order: index + 1 }), ...(sheet.rows !== undefined ? { rows: sheet.rows } : {}), headers, ...(hidden ? { hidden } : {}) };
  });
  return shown;
}

/** 做这个结果的文件里，哪些工作表名没告诉过小鲸。 */
function hiddenSheets(job, inputs) {
  const known = knownNames(job);
  return inputs.filter(id => !readable(job, id)).flatMap(id => (job.files.get(id)?.meta.sheets ?? []).map((sheet, index) => ({ name: sheet.name, order: index + 1 }))).filter(sheet => !known(sheet.name));
}
/** 导出某张工作表时，文件名是“原名-工作表名.csv”：工作表名没说过的，换成第几张；原名里带着的也一样。 */
function plainName(job, inputs, name) {
  const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, tail = dot > 0 ? name.slice(dot) : '';
  // 一步接一步时，前面那个文件的名字里可能已经带着：换成交给小鲸的那个名字。
  for (const id of inputs) {
    const entry = job.files.get(id);
    if (!entry || !made(id) || readable(job, id)) continue;
    const real = base(entry.meta.name), shown = base(outline(job, id).name);
    if (real !== shown && stem.startsWith(real)) return plainName(job, inputs.filter(item => item !== id), shown + name.slice(real.length));
  }
  for (const sheet of hiddenSheets(job, inputs)) if (stem.endsWith(`-${base(sheet.name)}`)) return `${stem.slice(0, -base(sheet.name).length)}第${sheet.order}张工作表${tail}`;
  return name;
}

/** 报错里写了没说过的工作表名（“工作表 某某 含合并单元格”），换成第几张再交给小鲸。 */
export function plainError(job, inputs, message) {
  let text = String(message);
  for (const sheet of hiddenSheets(job, inputs)) text = text.replaceAll(`工作表 ${sheet.name} `, `第 ${sheet.order} 张工作表`);
  return text;
}

/** 小鲸写的“第 2 张工作表”换成真名字；真有一张就叫这个名字时按名字认。 */
export function sheetByOrder(value, names) {
  const match = /^第\s*(\d+)\s*张(?:工作表)?$/.exec(String(value ?? '').trim());
  if (!match || names.includes(value)) return value;
  return names[Number(match[1]) - 1] ?? value;
}
