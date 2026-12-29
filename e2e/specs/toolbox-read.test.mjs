import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startDsh, removeTree, pluginRoot } from '../support/dsh.mjs';
import { startFakeModel } from '../support/fake-model.mjs';
import { launchBrowser, withPage, openWhaleWing, openTab, scratchFiles, textOf } from '../support/browser.mjs';

// 需求§办公工坊·小鲸看文件内容前先问员工，按文件记住（2026-12-16 用户看原型后选方案二）。
const ExcelJS = createRequire(path.join(pluginRoot, 'package.json'))('exceljs');
let dsh, browser, files, model;
before(async () => {
  model = await startFakeModel();
  [dsh, browser] = await Promise.all([startDsh({ patch: model.patch }), launchBrowser()]);
  files = scratchFiles('whalewing-e2e-read-');
});
after(async () => { await browser?.close(); await dsh?.stop(); await model?.stop(); if (files) removeTree(files.dir); });

async function workbook(name, sheet, rows) {
  const book = new ExcelJS.Workbook(), page = book.addWorksheet(sheet);
  rows.forEach(row => page.addRow(row));
  return files.file(name, Buffer.from(await book.xlsx.writeBuffer()));
}
const toolbox = args => ({ tool: 'whalewing_toolbox', args });
const seen = () => JSON.stringify(model.requests);
const look = (page, name) => process.env.WHALEWING_E2E_LOOK ? page.screenshot({ path: path.join(process.env.WHALEWING_E2E_LOOK, name) }) : undefined;

test('小鲸要看内容时先问：没点头之前内容不到模型；“这一单里这个文件都可以”只管这个文件；“不给看”之后不再打扰', async t => {
  const quote = await workbook('报价单.xlsx', '报价', [['客户', '金额'], ['甲方一号', 100], ['甲方二号', 200], ['甲方三号', 300]]);
  const pay = await workbook('工资表.xlsx', '6月', [['姓名', '工资'], ['机密员工', 88888]]);
  model.script(
    toolbox({ action: 'read', file: 'f1', rows: '2-3', reason: '汇总前先看前两个客户' }),
    toolbox({ action: 'read', file: 'f2', reason: '核对人员成本' }),
    toolbox({ action: 'read', file: 'f2', reason: '真的需要核对' }),
    toolbox({ action: 'read', file: 'f1', sheet: '报价', rows: '4-4', reason: '接着看剩下的' }),
    toolbox({ action: 'finish', message: '三个客户，合计 600。工资表没有看。' }),
  );
  await withPage(browser, t, async ({ page, errors }) => {
    await openWhaleWing(page, dsh.url);
    await openTab(page, '办公工坊');
    const section = page.locator('section.ww-ws[aria-label=办公工坊]');
    await section.locator('input[type=file]').first().setInputFiles([quote, pay]);
    await section.locator('textarea').first().fill('把报价单里每个客户的金额汇总一下');
    await section.getByRole('button', { name: '交给小鲸' }).click();
    const first = section.getByRole('group', { name: '允许小鲸读取「报价单.xlsx」的内容吗？' });
    await first.waitFor({ timeout: 60_000 });
    assert.match(await textOf(first), /第一张工作表，第 2-3 行/);
    assert.match(await textOf(first), /汇总前先看前两个客户/);
    assert.match(await textOf(first), /仅发送给你在 DSH 中配置的对话模型/);
    assert.match(await textOf(section.locator('.ww-ws-status')), /等待文件读取授权/);
    assert.ok(!seen().includes('甲方一号'), '没点头之前，内容没有到模型');
    // 三个按钮排在一条线上；底部“交给小鲸”有自己的边距和圆角（原来和收起的胶囊样式重名，被压扁过）。
    const middles = await first.getByRole('button').evaluateAll(list => list.map(item => { const r = item.getBoundingClientRect(); return Math.round(r.top + r.height / 2); }));
    assert.ok(Math.max(...middles) - Math.min(...middles) <= 1, middles.join(' '));
    const sendStyle = await section.getByRole('button', { name: '交给小鲸' }).evaluate(item => { const style = getComputedStyle(item); return [parseFloat(style.paddingLeft), parseFloat(style.borderTopLeftRadius)]; });
    assert.ok(sendStyle.every(value => value > 4), sendStyle.join(' '));
    await look(page, 'read-permit-wide.png');
    await page.setViewportSize({ width: 1276, height: 640 });
    const box = await first.boundingBox(), frame = await section.boundingBox();
    assert.ok(box.x >= frame.x && box.x + box.width <= frame.x + frame.width + 1, '卡片不撑出页面');
    await first.scrollIntoViewIfNeeded(); await look(page, 'read-permit-short.png');
    await first.getByRole('button', { name: '本任务内允许读取此文件' }).click();
    const second = section.getByRole('group', { name: '允许小鲸读取「工资表.xlsx」的内容吗？' });
    await second.waitFor({ timeout: 60_000 });
    assert.ok(seen().includes('甲方一号') && seen().includes('甲方二号'), '点头之后读到了要的那两行');
    assert.ok(!seen().includes('甲方三号'), '没要的行不给');
    await page.waitForTimeout(500);
    await second.getByRole('button', { name: '拒绝读取' }).click();
    const job = section.locator('.ww-ws-job');
    await job.getByText('三个客户，合计 600。工资表没有看。').waitFor({ timeout: 60_000 });
    assert.equal(await section.getByRole('group', { name: /允许小鲸读取/ }).count(), 0);
    assert.match(await textOf(job), /已授权读取的具体内容见下方记录/);
    assert.doesNotMatch(await textOf(job), /文件未离开本机/, '内容发给过模型，就不再这么写');
    const lines = await job.locator('.ww-ws-seen.read').allInnerTexts();
    assert.equal(lines.length, 3, lines.join('\n'));
    assert.match(lines[0], /^你选择了“本任务内允许读取此文件”：小鲸已读取「报价单\.xlsx」的内容/);
    assert.equal(lines[1], '已拒绝读取：小鲸未读取「工资表.xlsx」的内容。');
    assert.match(lines[2], /小鲸已读取「报价单\.xlsx」的内容（工作表「报价」，第 4 行），未再次询问。$/);
    assert.ok(seen().includes('甲方三号'), '同一个文件第二次看没有再问');
    assert.ok(!seen().includes('机密员工') && !seen().includes('88888'), '工资表的内容从头到尾没有到模型');
    await look(page, 'read-permit-done.png');
    assert.deepEqual(errors, []);
  });
});

test('只这一次看第 2 行：授权卡、模型实际收到的数据和记录都按原表行号', async t => {
  const file = await workbook('样本.xlsx', '颜色', [['色名', '代码'], ['蓝色', 'BLUE7421'], ['绿色', 'GREEN7382']]);
  const from = model.requests.length, sent = () => JSON.stringify(model.requests.slice(from));
  model.script(
    toolbox({ action: 'read', file: 'f1', rows: '2', reason: '核对第二行' }),
    toolbox({ action: 'finish', message: '已核对第二行。' }),
  );
  await withPage(browser, t, async ({ page, errors }) => {
    await openWhaleWing(page, dsh.url);
    await openTab(page, '办公工坊');
    const section = page.locator('section.ww-ws[aria-label=办公工坊]');
    await section.locator('input[type=file]').first().setInputFiles([file]);
    await section.locator('textarea').first().fill('核对第二行的代码');
    await section.getByRole('button', { name: '交给小鲸' }).click();
    const card = section.getByRole('group', { name: '允许小鲸读取「样本.xlsx」的内容吗？' });
    await card.waitFor({ timeout: 60_000 });
    assert.match(await textOf(card), /第一张工作表，第 2 行/);
    assert.doesNotMatch(sent(), /BLUE7421|GREEN7382/);
    await card.getByRole('button', { name: '仅允许本次读取' }).click();
    await section.getByText('已核对第二行。').waitFor({ timeout: 60_000 });
    assert.match(sent(), /BLUE7421/);
    assert.doesNotMatch(sent(), /GREEN7382/);
    assert.match(await textOf(section.locator('.ww-ws-seen.read')), /仅允许本次读取.*第 2 行/);
    assert.deepEqual(errors, []);
  });
});

test('一直没点：小鲸先停下，卡片留着；后来点“只这一次”，发一条消息接着做，再要看还得问', async t => {
  const file = await workbook('名单.xlsx', '名单', [['姓名'], ['留守的人']]);
  const from = model.requests.length;
  model.script(
    toolbox({ action: 'read', file: 'f1', reason: '看看有谁' }),
    { text: '等你点了我再接着做。' },
    toolbox({ action: 'read', file: 'f1', reason: '看看有谁' }),
    toolbox({ action: 'read', file: 'f1', reason: '再看一遍' }),
    toolbox({ action: 'finish', message: '名单里有一个人。' }),
  );
  await withPage(browser, t, async ({ page, errors }) => {
    // 页面的钟可以拨快：不用真等三分钟。
    await page.clock.install();
    await openWhaleWing(page, dsh.url);
    await openTab(page, '办公工坊');
    const section = page.locator('section.ww-ws[aria-label=办公工坊]');
    await section.locator('input[type=file]').first().setInputFiles([file]);
    await section.locator('textarea').first().fill('告诉我名单里有谁');
    await section.getByRole('button', { name: '交给小鲸' }).click();
    const card = section.getByRole('group', { name: '允许小鲸读取「名单.xlsx」的内容吗？' });
    await card.waitFor({ timeout: 60_000 });
    await page.clock.fastForward(3 * 60 * 1000 + 1000);
    for (let i = 0; i < 100 && model.requests.length < from + 2; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.match(JSON.stringify(model.requests.at(-1)), /员工还没点。先结束这一轮/);
    await card.waitFor();
    assert.match(await textOf(section.locator('.ww-ws-status')), /等待文件读取授权/);
    assert.ok(!seen().includes('留守的人'));
    await card.getByRole('button', { name: '仅允许本次读取' }).click();
    await section.getByText('仅允许本次读取「名单.xlsx」的内容。请继续处理。').waitFor({ timeout: 60_000 });
    await section.locator('.ww-ws-seen.read', { hasText: '你选择了“仅允许本次读取”' }).waitFor({ timeout: 60_000 });
    await card.filter({ hasText: '再看一遍' }).waitFor({ timeout: 60_000 });
    assert.ok(seen().includes('留守的人'), '点头之后读到了');
    await page.clock.fastForward(1000);
    await card.getByRole('button', { name: '拒绝读取' }).click();
    await section.getByText('名单里有一个人。').waitFor({ timeout: 60_000 });
    assert.deepEqual(errors, []);
  });
});

// 2026-12-16 用户说“堵上”：功能项做出来的新文件，没见过的工作表名和表头只给小鲸个数。
test('按姓名拆成多张工作表：人名不到模型，小鲸写“第 2 张工作表”照样能接着做；页面上给员工看的是真名字', async t => {
  const file = await workbook('人员表.xlsx', '在职', [['姓名', '工资'], ['隐名甲', '61001'], ['隐名乙', '61002']]);
  const from = model.requests.length;
  model.script(
    toolbox({ action: 'plan', steps: [{ tool: 'excel-split-by', note: '每个人一张工作表' }, { tool: 'excel-json', note: '导出第二张' }] }),
    toolbox({ action: 'run', step: 1, tool: 'excel-split-by', inputs: ['f1'], options: { sheetName: '在职', columns: '姓名', splitOutput: 'sheets' } }),
    toolbox({ action: 'run', step: 2, tool: 'excel-json', inputs: ['r1-1'], options: { sheetName: '第 2 张工作表' } }),
    toolbox({ action: 'read', file: 'r1-1', sheet: '第 2 张工作表', reason: '看看拆得对不对' }),
    toolbox({ action: 'finish', message: '拆好了，一共两张工作表。', results: ['r1-1', 'r2-1'] }),
  );
  await withPage(browser, t, async ({ page, errors }) => {
    await openWhaleWing(page, dsh.url);
    await openTab(page, '办公工坊');
    const section = page.locator('section.ww-ws[aria-label=办公工坊]');
    await section.locator('input[type=file]').first().setInputFiles([file]);
    await section.locator('textarea').first().fill('每个人拆一张工作表');
    await section.getByRole('button', { name: '交给小鲸' }).click();
    const card = section.getByRole('group', { name: '允许小鲸读取「人员表-按姓名拆分.xlsx」的内容吗？' });
    await card.waitFor({ timeout: 60_000 });
    assert.match(await textOf(card), /工作表「隐名乙」/, '给员工看的写真名字');
    const sent = () => JSON.stringify(model.requests.slice(from));
    assert.match(sent(), /第 1 张工作表（名字没写出来），数据 1 行，表头：姓名、工资/);
    assert.match(sent(), /人员表-按姓名拆分-第2张工作表\.json/);
    await card.getByRole('button', { name: '拒绝读取' }).click();
    await section.getByText('拆好了，一共两张工作表。').waitFor({ timeout: 60_000 });
    await section.locator('.ww-ws-result', { hasText: '人员表-按姓名拆分-隐名乙.json' }).waitFor({ timeout: 60_000 });
    for (const text of ['隐名甲', '隐名乙', '61001', '61002']) assert.ok(!sent().includes(text), `${text} 没有到模型`);
    assert.deepEqual(errors, []);
  });
});

// 2026-12-16 真模型试出来的三处：只想知道列名也带出一行、CSV 多问一次、筛选不能比大小；用户说“三处一起改”。
test('CSV 放进来就给表头，转成 Excel 按大小筛选不用问；只看表头时卡片写明，数据不到模型', async t => {
  const file = files.file('薪资.csv', '\ufeff姓名,部门,工资\n暗名甲,甲组,71001\n暗名乙,乙组,71902\n暗名丙,乙组,\n');
  const plain = files.file('没表头.csv', '暗名丁,71003\n暗名戊,71004\n');
  const from = model.requests.length;
  model.script(
    toolbox({ action: 'plan', steps: [{ tool: 'table-convert', note: '转成 Excel' }, { tool: 'excel-filter', note: '筛出 71500 以上的' }] }),
    toolbox({ action: 'run', step: 1, tool: 'table-convert', inputs: ['f1'], options: { conversion: 'csv-excel' } }),
    toolbox({ action: 'run', step: 2, tool: 'excel-filter', inputs: ['r1-1'], options: { sheetName: '数据', columns: '工资', match: 'gte', value: 71500 } }),
    toolbox({ action: 'read', file: 'r1-1', sheet: '数据', rows: 'header', reason: '确认有哪些列' }),
    toolbox({ action: 'finish', message: '筛好了，一共一个人。', results: ['r2-1'] }),
  );
  await withPage(browser, t, async ({ page, errors }) => {
    await openWhaleWing(page, dsh.url);
    await openTab(page, '办公工坊');
    const section = page.locator('section.ww-ws[aria-label=办公工坊]');
    await section.locator('input[type=file]').first().setInputFiles([file, plain]);
    await section.locator('textarea').first().fill('把工资 71500 以上的筛出来');
    await section.getByRole('button', { name: '交给小鲸' }).click();
    const card = section.getByRole('group', { name: '允许小鲸读取「薪资.xlsx」的内容吗？' });
    await card.waitFor({ timeout: 60_000 });
    assert.match(await textOf(card), /工作表「数据」，只看表头（第一行），不看下面的数据/);
    await look(page, 'read-header-only.png');
    const sent = () => JSON.stringify(model.requests.slice(from));
    assert.match(sent(), /f1 薪资\.csv（CSV，[^）]*数据 3 行，表头：姓名、部门、工资）/);
    assert.match(sent(), /f2 没表头\.csv（CSV，[^）]*数据 1 行）/, '第一行就是数据的 CSV 不给表头');
    assert.match(sent(), /3 行输入，1 行输出；另有 1 行这一列是空的或不是数字，没算进来/);
    await card.getByRole('button', { name: '仅允许本次读取' }).click();
    await section.getByText('筛好了，一共一个人。').waitFor({ timeout: 60_000 });
    assert.match(sent(), /只看了表头\\+n姓名/);
    for (const text of ['暗名', '71001', '71902', '71003']) assert.ok(!sent().includes(text), `${text} 没有到模型`);
    assert.deepEqual(errors, []);
  });
});
