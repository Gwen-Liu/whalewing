import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { outline, plainError, readable, sheetByOrder } from '../src/utilities/result-outline.js';
import { createExecutor } from '../src/utilities/workshop-exec.js';
import { runUtility } from '../src/utilities/worker.js';
import { toolboxAnswer } from '../features/toolbox/tool.js';
import { describeFile } from '../features/toolbox/jobs.js';
import { fileMetaSchema } from '../features/toolbox/contract.js';
import { z } from 'zod';

// 办公工坊：功能项做出来的新文件，没见过的工作表名和表头只给小鲸个数（2026-12-16 用户说“堵上”）。
const entry = (name, sheets, from) => ({ name, meta: { name, type: 'xlsx', size: 10, ...(sheets ? { sheets } : {}) }, ...(from ? { from } : {}) });
const table = (name, headers, rows = 1) => ({ name, rows, headers });
const job = files => ({ files: new Map(Object.entries(files)), reading: { files: new Set(), once: new Set(), denied: new Set() } });
const pay = () => entry('工资表.xlsx', [table('6月', ['姓名', '工资'], 2)]);

test('按姓名拆成多张工作表：原来的表头照写，人名不写，只说第几张；页面自己存的还是真名字', () => {
  const one = job({ f1: pay(), r1: entry('工资表-按姓名拆分.xlsx', [table('员工甲', ['姓名', '工资']), table('员工乙', ['姓名', '工资'])], ['f1']) });
  const told = outline(one, 'r1');
  assert.deepEqual(told.sheets, [{ order: 1, rows: 1, headers: ['姓名', '工资'] }, { order: 2, rows: 1, headers: ['姓名', '工资'] }]);
  const text = toolboxAnswer('run', { step: 1 }, { outputs: [told], summary: '按“姓名”拆成 2 张工作表' });
  assert.doesNotMatch(text, /员工甲|员工乙/);
  assert.match(text, /第 2 张工作表（名字没写出来），数据 1 行，表头：姓名、工资/);
  assert.match(text, /没写出来的工作表名和表头来自文件内容/);
  assert.equal(one.files.get('r1').meta.sheets[0].name, '员工甲');
  // 员工放进来的文件原样写，不多那句提醒。
  assert.equal(outline(one, 'f1'), one.files.get('f1').meta);
  assert.doesNotMatch(toolboxAnswer('run', { step: 1 }, { outputs: [outline(one, 'f1')] }), /没写出来/);
});

test('员工点过“这个文件都可以”的，做出来的结果照写；几个文件合着做的，要全都让看过；来历没记上的不放行', () => {
  const one = job({ f1: pay(), f2: entry('客户.csv'), r1: entry('a.xlsx', [table('员工甲', ['姓名'])], ['f1']), r2: entry('b.xlsx', [table('数据', ['某客户'])], ['r1', 'f2']), r3: entry('c.xlsx', [table('数据', ['x'])], []), r4: entry('d.xlsx', [table('员工丙', ['姓名'])]) });
  one.reading.files.add('f1');
  assert.equal(outline(one, 'r1').sheets[0].name, '员工甲');
  assert.deepEqual(outline(one, 'r2').sheets, [{ name: '数据', rows: 1, headers: [], hidden: 1 }]);
  assert.match(toolboxAnswer('run', { step: 1 }, { outputs: [outline(one, 'r2')] }), /工作表「数据」，数据 1 行，表头：1 个没写出来/);
  one.reading.files.add('f2');
  assert.equal(readable(one, 'r2'), true);
  assert.equal(readable(one, 'r3'), true, '不用文件做的是小鲸自己写的文字');
  assert.equal(readable(one, 'r4'), false);
  assert.equal(outline(one, 'r4').sheets[0].order, 1);
  // 只让看了做出来的那一个，也算：它的名字小鲸读得到。
  const two = job({ f1: pay(), r1: entry('a.xlsx', [table('员工甲', ['姓名'])], ['f1']), r2: entry('b.xlsx', [table('员工甲', ['姓名'])], ['f1']) });
  two.reading.files.add('r1');
  assert.equal(outline(two, 'r1').sheets[0].name, '员工甲');
});

test('核对、关联、合并这些功能项自己起的名字照写；一列都认不出时只给个数', () => {
  const one = job({ f1: pay(), r1: entry('关联结果.xlsx', [table('关联结果', ['姓名', '工资', '工资（查找表）', '工资（查找表1）', '']), table('主表未匹配', ['姓名'])], ['f1']), r2: entry('说明.xlsx', [table('数据', ['甲', '乙', '丙'])], ['f1']) });
  assert.deepEqual(outline(one, 'r1').sheets.map(sheet => [sheet.name, sheet.hidden]), [['关联结果', undefined], ['主表未匹配', undefined]]);
  assert.deepEqual(outline(one, 'r2').sheets, [{ name: '数据', rows: 1, headers: [], hidden: 3 }]);
});

test('导出某张工作表时文件名带着表名、报错里写着表名：都换成第几张，接着往下做也不带出来', () => {
  const split = entry('工资表-按姓名拆分.xlsx', [table('员工甲', ['姓名']), table('员工乙', ['姓名'])], ['f1']);
  const one = job({ f1: pay(), r1: split, r2: entry('工资表-按姓名拆分-员工乙.csv', undefined, ['r1']), r3: entry('工资表-按姓名拆分-员工乙.xlsx', [table('数据', ['姓名'])], ['r2']), r4: entry('工资表-6月.csv', undefined, ['f1']) });
  assert.equal(outline(one, 'r2').name, '工资表-按姓名拆分-第2张工作表.csv');
  assert.equal(outline(one, 'r3').name, '工资表-按姓名拆分-第2张工作表.xlsx');
  assert.equal(outline(one, 'r4').name, '工资表-6月.csv', '原来就看得到的表名照写');
  assert.equal(plainError(one, ['r1'], '工作表 员工乙 含合并单元格'), '第 2 张工作表含合并单元格');
  assert.equal(plainError(one, ['f1'], '工作表 6月 含合并单元格'), '工作表 6月 含合并单元格');
});

test('小鲸写“第 2 张工作表”就能指到那一张：真的功能项拆完、接着筛选、导出、看内容都认', async () => {
  assert.equal(sheetByOrder('第 2 张工作表', ['甲', '乙']), '乙');
  assert.equal(sheetByOrder('第2张', ['甲', '乙']), '乙');
  assert.equal(sheetByOrder('第2张', ['第2张', '乙']), '第2张', '真有一张叫这个名字时按名字认');
  assert.equal(sheetByOrder('第 9 张工作表', ['甲']), '第 9 张工作表');
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('6月');
  [['姓名', '工资'], ['员工甲', '100'], ['员工乙', '200']].forEach(row => sheet.addRow(row));
  const exec = createExecutor({ runWorker: request => runUtility(request) });
  const source = new File([await book.xlsx.writeBuffer()], '工资表.xlsx');
  const split = (await exec.run('excel-split-by', [source], { sheetName: '6月', columns: '姓名', splitOutput: 'sheets' })).files[0];
  const next = new File([split.bytes], split.name);
  assert.match((await exec.read(next, 'xlsx', { sheet: '第 2 张工作表' })).text, /员工乙\t200/);
  const json = (await exec.run('excel-json', [next], { sheetName: '第2张工作表' })).files[0];
  assert.match(new TextDecoder().decode(json.bytes), /员工乙/); assert.match(json.name, /员工乙\.json$/);
  const joined = await exec.run('excel-join', [next, source], { main: { file: 'r1', sheet: '第 2 张工作表' }, lookup: { file: 'f1', sheet: '6月' }, leftKey: '姓名', rightKey: '姓名', joinColumns: ['工资'], joinType: 'left' }, undefined, ['r1', 'f1']);
  assert.match(joined.summary, /主表 1 行，匹配 1 行/);
  await assert.rejects(exec.run('excel-clean', [next], { sheetName: '第 9 张工作表' }), /请先读取并选择工作表/);
});

test('按 Excel 原表行号只读取授权的单元格：表头算第一行，保留空行，不附加范围外的表头或相邻记录', async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('未公开的表名');
  sheet.addRows([['颜色', '代码'], ['蓝色', 'BLUE7421'], ['绿色', 'GREEN7382'], [], ['黄色', 'YELLOW7613']]);
  const file = new File([await book.xlsx.writeBuffer()], '样本.xlsx');
  const exec = createExecutor({ runWorker: request => runUtility(request) });
  const read = rows => exec.read(file, 'xlsx', { sheet: '第 1 张工作表', rows });
  assert.deepEqual(await read('2'), { text: '工作表「第 1 张工作表」共 5 行，下面是第 2 行\n蓝色\tBLUE7421', truncated: false });
  assert.equal((await read('1')).text.split('\n').slice(1).join('\n'), '颜色\t代码');
  assert.equal((await read('3-5')).text.split('\n').slice(1).join('\n'), '绿色\tGREEN7382\n\t\n黄色\tYELLOW7613');
  assert.doesNotMatch((await read('4')).text, /蓝色|绿色|黄色|未公开的表名/);
  assert.match((await read('5-20')).text, /第 5 行\n黄色\tYELLOW7613$/);
  await assert.rejects(read('6'), /超出.*范围/);
  for (const invalid of ['0', '3-2', '2,4', '-1', '1.5', '9007199254740992']) await assert.rejects(read(invalid), /范围无效/);
});

test('只看表头：Excel 和 CSV 都只给第一行，不带数据；工作表名照小鲸自己写的说，不把没告诉过它的带出去', async () => {
  const book = new ExcelJS.Workbook();
  for (const name of ['员工甲', '员工乙']) { const sheet = book.addWorksheet(name); sheet.addRow(['姓名', '工资']); sheet.addRow([name, '88888']); }
  const exec = createExecutor({ runWorker: request => runUtility(request) });
  const file = new File([await book.xlsx.writeBuffer()], '拆开.xlsx');
  assert.deepEqual(await exec.read(file, 'xlsx', { sheet: '第 2 张工作表', rows: 'header' }), { text: '工作表「第 2 张工作表」数据 1 行，只看了表头\n姓名\t工资', truncated: false });
  assert.equal((await exec.read(file, 'xlsx', { rows: 'header' })).text, '第一张工作表数据 1 行，只看了表头\n姓名\t工资');
  await assert.rejects(exec.read(file, 'xlsx', { sheet: '没有', rows: 'header' }), /找不到这张工作表/);
  assert.equal((await exec.read(new File(['姓名,工资\n员工甲,88888\n'], 'a.csv'), 'csv', { rows: 'header' })).text, '数据 1 行，只看了表头\n姓名\t工资');
});

test('CSV 的表头：放进来的照写，转成 Excel 以后也认得；没写表头、第一行就是数据的不给；做出来的 CSV 没见过的列只给个数', async () => {
  const exec = createExecutor({ runWorker: request => runUtility(request) });
  assert.deepEqual(await exec.csvHeaders(new File(['\ufeff姓名,部门,工资\r\n员工甲,甲组,100\r\n员工乙,乙组,200\r\n'], 'a.csv')), { headers: ['姓名', '部门', '工资'], rows: 2, data: false });
  for (const first of ['员工甲,甲组,8201', '员工甲,2021-03-01', '员工甲,a@example.com']) assert.equal((await exec.csvHeaders(new File([`${first}\n`], 'a.csv'))).data, true, first);
  await assert.rejects(exec.csvHeaders(new File([new Uint8Array([0xd0, 0xd5, 0x2c, 0x61])], 'gbk.csv')), /UTF-8/);
  const csv = (name, headers, from) => ({ name, meta: { name, type: 'csv', size: 10, rows: 2, ...(headers ? { headers } : {}) }, ...(from ? { from } : {}) });
  const one = job({ f1: csv('工资表.csv', ['姓名', '工资']), r1: entry('工资表.xlsx', [table('数据', ['姓名', '工资'], 2)], ['f1']), r2: csv('结果.csv', ['姓名', '员工甲'], ['f1']), f2: csv('没表头.csv'), r3: entry('没表头.xlsx', [table('数据', ['员工甲', '8201'], 1)], ['f2']) });
  assert.deepEqual(outline(one, 'r1').sheets, [{ name: '数据', rows: 2, headers: ['姓名', '工资'] }]);
  const text = toolboxAnswer('run', { step: 1 }, { outputs: [outline(one, 'r2')] });
  assert.match(text, /数据 2 行，表头：姓名，另有 1 个没写出来/); assert.doesNotMatch(text, /员工甲/); assert.match(text, /rows 写 header/);
  assert.deepEqual(outline(one, 'r3').sheets, [{ name: '数据', rows: 1, headers: [], hidden: 2 }]);
  assert.equal(describeFile({ id: 'f1', ...one.files.get('f1').meta }), '- f1 工资表.csv（CSV，10 B，数据 2 行，表头：姓名、工资）');
  assert.ok(fileMetaSchema(z).safeParse({ id: 'f1', ...one.files.get('f1').meta }).success, '主机收得下');
});

test('按字段拆成超过 40 张工作表（上限 200）：excel-headers 与概要脱敏仍完整覆盖，不因超 40 张失效', async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('明细');
  sheet.addRow(['姓名', '金额']);
  for (let i = 1; i <= 45; i++) sheet.addRow([`绝密客户${i}`, String(i * 100)]);
  const exec = createExecutor({ runWorker: request => runUtility(request) });
  const source = new File([await book.xlsx.writeBuffer()], '客户明细.xlsx');
  const split = (await exec.run('excel-split-by', [source], { sheetName: '明细', columns: '姓名', splitOutput: 'sheets' })).files[0];
  const sheets = await exec.headers([new File([split.bytes], split.name)]);
  assert.equal(sheets.length, 45);
  const one = job({ f1: entry('客户明细.xlsx', [table('明细', ['姓名', '金额'], 45)]), r1: entry(split.name, sheets, ['f1']) });
  const told = outline(one, 'r1');
  assert.equal(told.sheets.length, 45);
  assert.ok(told.sheets.every(row => !row.name && row.order > 0), '全部 45 张衍生表名均已隐去');
  assert.doesNotMatch(toolboxAnswer('run', { step: 1 }, { outputs: [told] }), /绝密客户/);
});
