// 定时任务（2026-12-27 改版：取消鲸翼独立页签，通用管理统一用 DSH 原生「自动化任务」，业务专属能力留在知识积累、每日阅读、专家详情）：
// - 每日记忆、每周思考、每日资讯默认自动建好，不隐藏 DSH 原生「自动化任务」入口；
// - 知识积累「自动整理」抽屉：每日记忆与每周思考的状态/上次运行/处理范围/执行记录/打开空白原会话提示/跳转 DSH 管理，以及取消后重新设置并启用（不真正提交）；
// - 每日阅读「阅读设置」：每日资讯固定每天 08:00 计划块、执行记录、打开空白会话提示、跳转 DSH 管理及在 DSH 原生暂停恢复；
// - 专家详情「定时任务」子页：查看结果未知与补发时间的执行记录弹窗、新建一年后任务、表单校验、规则与之后三次时间预览、草稿放弃确认、在 DSH 原生删除后任务消失且会话保留。
// 任务绝不能真的到点运行：新建的任务定在一年后，用例结束前在 DSH 原生页面删除；不提交每日记忆/每周思考重建。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startDsh } from '../support/dsh.mjs';
import { launchBrowser, withPage, openWhaleWing, openTab, toast, modal, dialogButton, isCentered, isRed } from '../support/browser.mjs';
import { seedDeliveredTask, seedUpgradeProfile, storedTasks, storedWorkspaces, beijingParts, beijingTime, nextClockRuns, shortBeijing } from '../support/schedules-fixture.mjs';

let dsh, browser, seeded;
before(async () => {
  dsh = await startDsh({ seed: dirs => { seeded = seedDeliveredTask(dirs, { expertId: 'development', expertName: '研发专家' }); } });
  browser = await launchBrowser();
  // 每日资讯、每日记忆、每周思考都在 DSH 启动后自动建，等三个都写到磁盘再开始。
  const titles = () => storedTasks(dsh.home).map(task => task.record.title), deadline = Date.now() + 60_000;
  while (!['每日资讯', '每日记忆', '每周思考'].every(title => titles().includes(title))) {
    if (Date.now() > deadline) throw new Error(`默认任务 60 秒内没建好，现在有：${titles().join('、') || '没有'}`);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
});
after(async () => { await browser?.close(); await dsh?.stop(); });

const day = 24 * 3600_000;
const visibleText = (page, text) => page.getByText(text, { exact: true }).locator('visible=true');
const activeTasks = () => storedTasks(dsh.home).filter(task => task.status === 'active');
const newsTask = () => storedTasks(dsh.home).find(task => task.record.title === '每日资讯');
const uniqueTitle = label => `鲸翼测试-${label}-${randomUUID().slice(0, 4)}`;
const listedRuns = text => [...(text.split('之后三次：')[1] ?? '').matchAll(/(\d{1,2})\/(\d{1,2}) (\d{2}):(\d{2})/g)].map(match => match.slice(1).map(Number));
const asParts = time => { const p = beijingParts(time); return [p.month, p.day, p.hour, p.minute]; };

/** 一年后北京时间 03:00（避开 00:05–00:25 和 07:50–08:10），给“指定时间一次”用。 */
function aYearLater() {
  const p = beijingParts(Date.now() + 365 * day), pad = value => String(value).padStart(2, '0');
  return { iso: `${p.year}-${pad(p.month)}-${pad(p.day)}T03:00:00+08:00`, time: beijingTime(p.year, p.month, p.day, 3, 0), parts: p };
}

/** 切到 DSH 原生「自动化任务」面板并等待列表加载。 */
async function openNativeSchedules(page, expectTitle = '每日资讯') {
  await page.getByRole('button', { name: '自动化任务', exact: true }).first().click();
  await visibleText(page, expectTitle).first().waitFor();
}

/** 在 DSH 原生「自动化任务」页面删除一条任务；verifyCancel 为真时先验证点取消保留任务与下次时间。 */
async function deleteInNativeSchedules(page, title, { verifyCancel = false } = {}) {
  await openNativeSchedules(page, title);
  await visibleText(page, title).first().click();
  if (verifyCancel) {
    const before = storedTasks(dsh.home).find(task => task.record.title === title);
    assert.ok(before, `取消删除前存在「${title}」`);
    await page.getByRole('button', { name: '自动化任务操作', exact: true }).first().click();
    await page.getByRole('menuitem', { name: '删除任务' }).or(page.getByRole('button', { name: '删除任务' })).first().click();
    await page.getByRole('button', { name: '确认删除', exact: true }).waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).last().click();
    await page.getByRole('button', { name: '确认删除', exact: true }).waitFor({ state: 'hidden' });
    const afterCancel = storedTasks(dsh.home).find(task => task.record.title === title);
    assert.deepEqual(afterCancel, before, `点取消后原任务「${title}」的完整记录、ID、会话与下次时间均原样保留`);
  }
  await page.getByRole('button', { name: '自动化任务操作', exact: true }).first().click();
  await page.getByRole('menuitem', { name: '删除任务' }).or(page.getByRole('button', { name: '删除任务' })).first().click();
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  const deadline = Date.now() + 10_000;
  while (storedTasks(dsh.home).some(task => task.record.title === title) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  assert.equal(storedTasks(dsh.home).some(task => task.record.title === title), false, `原生删除后磁盘不再有「${title}」`);
}

/** 打开知识积累页的「自动整理」右侧抽屉。 */
async function openKnowledgeTaskDrawer(page) {
  await openWhaleWing(page, dsh.url, { assistant: 'float' });
  await openTab(page, '知识积累');
  await page.getByRole('button', { name: '自动整理', exact: true }).click();
  const drawer = page.locator('dialog.ww-editor[open]').filter({ hasText: '每日记忆与每周思考' });
  await drawer.waitFor();
  await drawer.locator('.ww-kn-task-card').first().waitFor();
  return drawer;
}

/** 打开研发专家详情的「定时任务」子页。 */
async function openDevExpertSchedules(page) {
  await openWhaleWing(page, dsh.url, { assistant: 'float' });
  // 研发专家如果尚未在左栏，先从专家库打开它。
  const pane = page.locator('.ww-expert-pane');
  const inRoster = page.locator('nav.ww-roster').getByRole('button', { name: /研发专家/ });
  if (await inRoster.count()) {
    await inRoster.first().click();
  } else {
    const libraryBtn = page.getByRole('button', { name: /专家库|去专家库挑一位/ }).first();
    await libraryBtn.click();
    await page.locator('.ww-lib-open', { hasText: '研发专家' }).click();
  }
  await pane.locator('h2', { hasText: '研发专家' }).waitFor();
  await pane.getByRole('button', { name: '详情', exact: true }).click();
  const detail = page.locator('dialog.ww-expert-detail[open]');
  await detail.waitFor();
  await detail.getByRole('tab', { name: '定时任务' }).click();
  return detail;
}

// ===================== 入口与默认任务 =====================

test('鲸翼不再有独立定时任务页签、不隐藏原生自动化任务；三个默认任务自动建好并在原生页与鲸翼业务入口可见', async t => {
  const now = Date.now();
  await withPage(browser, t, async ({ page, errors, external }) => {
    await openWhaleWing(page, dsh.url, { assistant: 'float' });
    assert.equal(await page.locator('.ww-workbench-header button[data-tab]', { hasText: '定时任务' }).count(), 0, '页头没有定时任务页签');
    await page.locator('.ww-launch').click();
    await page.waitForFunction(() => document.querySelector('.ww-launcher')?.matches(':popover-open'));
    assert.equal(await page.locator('.ww-launcher-name', { hasText: '定时任务' }).count(), 0, '全部功能里也没有定时任务');
    await page.keyboard.press('Escape');

    const news = newsTask();
    const memory = storedTasks(dsh.home).find(task => task.record.title === '每日记忆');
    const thinking = storedTasks(dsh.home).find(task => task.record.title === '每周思考');
    assert.ok(news && memory && thinking, '三个内置任务都已自动建好');
    assert.equal(news.record.kind, 'daily'); assert.equal(news.record.timeZone, 'Asia/Shanghai'); assert.match(news.record.time, /^08:00/);
    assert.equal(Date.parse(news.record.scheduledAt), nextClockRuns(now, { hour: 8, minute: 0 }, 1)[0], '每日资讯下次是北京时间的下一个 08:00');
    assert.equal(memory.record.kind, 'daily'); assert.match(memory.record.time, /^01:00/); assert.equal(memory.record.timeZone, 'Asia/Shanghai');
    assert.equal(thinking.record.kind, 'weekly'); assert.match(thinking.record.time, /^07:00/); assert.deepEqual(thinking.record.weekdays, [1]);
    for (const task of [news, memory, thinking]) {
      assert.equal(storedWorkspaces(dsh.home).find(item => item.sessionIds.includes(task.sessionId))?.title, '鲸翼定时任务', `${task.record.title} 会话在鲸翼定时任务目录`);
    }

    // DSH 左侧原生「自动化任务」入口可见且列出这三个内置任务。
    await openNativeSchedules(page);
    for (const title of ['每日资讯', '每日记忆', '每周思考', seeded.title]) {
      await visibleText(page, title).first().waitFor();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });
});

// ===================== 专家详情：状态点、执行记录、新建、校验、规则预览、放弃草稿 =====================

test('专家详情定时任务：只有送达回执的任务写“结果未知”画空心圈，执行记录在居中弹窗里逐次列出计划时间、结果与补发时间', async t => {
  const before = JSON.stringify(storedTasks(dsh.home).find(task => task.record.title === seeded.title));
  await withPage(browser, t, async ({ page, errors }) => {
    const detail = await openDevExpertSchedules(page);
    const card = detail.locator('.ww-kn-task-card').filter({ hasText: seeded.title });
    await card.waitFor();
    const runText = await card.locator('.ww-kn-task-run').innerText();
    const [older, latest] = seeded.deliveries;
    assert.equal(await card.locator('.ww-kn-task-run .ww-dot').getAttribute('class'), 'ww-dot ww-dot-idle', '结果未知画空心圈');
    assert.match(runText, /结果未知/, `写结果：${runText}`);
    assert.ok(runText.includes(shortBeijing(Date.parse(latest.scheduledAt))), `写计划时间：${runText}`);
    assert.ok(runText.includes(shortBeijing(Date.parse(latest.deliveredAt))) && /补/.test(runText), `晚送达写补发时间：${runText}`);

    await card.getByRole('button', { name: '执行记录', exact: true }).click();
    const history = modal(page, `执行记录 · ${seeded.title}`);
    await history.waitFor();
    assert.equal(await isCentered(page, history), true, '居中');
    assert.match(await history.locator('.ww-confirm-body > p').first().innerText(), /结果未知/);
    const rows = await history.locator('.ww-task-runs li').allInnerTexts();
    assert.equal(rows.length, seeded.deliveries.length);
    assert.ok(rows[0].startsWith(`${shortBeijing(Date.parse(latest.scheduledAt))} · 结果未知`), rows[0]);
    assert.ok(rows[0].includes(shortBeijing(Date.parse(latest.deliveredAt))) && /补/.test(rows[0]), rows[0]);
    assert.equal(rows[1], `${shortBeijing(Date.parse(older.scheduledAt))} · 结果未知`);
    assert.equal(await history.locator('.ww-task-runs .ww-dot-idle').count(), 2);
    await dialogButton(history, '关闭').click();
    await history.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  });
  assert.equal(JSON.stringify(storedTasks(dsh.home).find(task => task.record.title === seeded.title)), before, '查看记录不改动任务和送达数据');
});

test('专家详情新建定时任务：无工作目录、名称指令校验、六种规则与跨周末预览、不合法 Cron 原样说明、放弃草稿居中确认', async t => {
  const tuesday = beijingTime(2026, 10, 27, 10, 0), friday = beijingTime(2026, 10, 30, 10, 0);
  const tasksBefore = JSON.stringify(storedTasks(dsh.home));
  await withPage(browser, t, async ({ page, errors }) => {
    await page.clock.setFixedTime(new Date(tuesday));
    const detail = await openDevExpertSchedules(page);
    await detail.getByRole('button', { name: '加定时任务' }).click();
    const form = detail.locator('.ww-kn-task-form');
    await form.waitFor();
    const labels = await form.locator('label.ww-field').evaluateAll(fields => fields.map(field => field.firstChild.textContent.trim()));
    assert.ok(!labels.some(label => /目录/.test(label)), `没有工作目录字段：${labels.join('、')}`);
    assert.equal(await form.getByRole('button', { name: /个工作区/ }).count(), 0, '专家任务不显示工作区选择器');

    const submit = form.getByRole('button', { name: '确认创建计划' });
    const name = form.getByRole('textbox', { name: '任务名称' }), prompt = form.getByRole('textbox', { name: '工作指令' });
    assert.equal(await submit.isDisabled(), true, '都没填不可提交');
    await name.fill('   '); await prompt.fill('  ');
    assert.equal(await submit.isDisabled(), true, '纯空格不可提交');

    const preview = form.locator('.ww-task-preview'), rule = form.getByRole('combobox', { name: '时间规则' });
    const check = async (description, expected, label) => {
      const text = await preview.innerText();
      assert.ok(text.startsWith(`${description} · 之后三次：`), `${label}：${text}`);
      assert.deepEqual(listedRuns(text), expected.map(asParts), `${label}：${text}`);
    };
    await rule.selectOption('daily');
    await form.getByLabel('每日时间').fill('00:15');
    await check('每天 00:15', nextClockRuns(tuesday, { hour: 0, minute: 15 }), '每天 00:15');

    await rule.selectOption('weekly');
    await form.getByLabel('每日时间').fill('08:00');
    const workdays = { hour: 8, minute: 0, weekdays: [1, 2, 3, 4, 5] };
    await check('每个工作日 08:00', nextClockRuns(tuesday, workdays), '每周一到五 08:00');

    await rule.selectOption('cron');
    await form.getByRole('textbox', { name: 'Cron 表达式' }).fill('0 8 * * 1-5');
    await check('每个工作日 08:00', nextClockRuns(tuesday, workdays), 'Cron 0 8 * * 1-5');
    for (const expression of ['abc def', '0 8 * * MON', '0 8 L * *']) {
      await form.getByRole('textbox', { name: 'Cron 表达式' }).fill(expression);
      assert.equal(await preview.innerText(), `按 Cron 表达式：${expression}`);
    }

    await rule.selectOption('every_seconds');
    await form.getByRole('spinbutton', { name: '秒数' }).fill('3600');
    await check('每小时', [1, 2, 3].map(hours => tuesday + hours * 3600_000), '固定间隔 3600 秒');

    await page.clock.setFixedTime(new Date(friday));
    await rule.selectOption('weekly');
    await check('每个工作日 08:00', nextClockRuns(friday, workdays), '星期五之后跳过周末');

    // 草稿放弃确认：先点取消保留，再点放弃修改关闭。
    await name.fill('保留测试草稿');
    await prompt.fill('草稿里的工作指令');
    await form.getByRole('button', { name: '取消', exact: true }).click();
    const drop = modal(page, '放弃修改');
    await drop.waitFor();
    assert.equal(await isCentered(page, drop), true, '居中');
    assert.equal(await isRed(dialogButton(drop, '放弃修改')), true, '确认按钮是红色');
    await drop.locator('footer').getByRole('button', { name: '取消', exact: true }).click();
    await drop.waitFor({ state: 'detached' });
    assert.equal(await name.inputValue(), '保留测试草稿', '取消后保留草稿');

    await form.getByRole('button', { name: '取消', exact: true }).click();
    await drop.waitFor();
    await dialogButton(drop, '放弃修改').click();
    await form.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  });
  assert.equal(JSON.stringify(storedTasks(dsh.home)), tasksBefore, '未提交草稿不创建任何任务');
});

test('专家详情真正新建一年后任务：同步出现在专家详情、磁盘 whalewing-tasks 与 DSH 原生页；在 DSH 原生删除后任务消失、会话保留', async t => {
  const title = uniqueTitle('EXP-SCHED');
  const at = aYearLater(), prompt = '专家测试定时任务，定在一年后，用例结束前在原生页删除';
  await withPage(browser, t, async ({ page, errors, external }) => {
    const detail = await openDevExpertSchedules(page);
    await detail.getByRole('button', { name: '加定时任务' }).click();
    const form = detail.locator('.ww-kn-task-form');
    await form.getByRole('textbox', { name: '任务名称' }).fill(title);
    await form.getByRole('textbox', { name: '工作指令' }).fill(prompt);
    await form.getByRole('combobox', { name: '时间规则' }).selectOption('at');
    await form.getByRole('textbox', { name: '时间（含时区的 ISO 日期）' }).fill(at.iso);
    await form.getByRole('button', { name: '确认创建计划' }).click();
    await toast(page, '定时任务已保存', 'success').waitFor();
    await form.waitFor({ state: 'detached' });

    const card = detail.locator('.ww-kn-task-card').filter({ hasText: title });
    await card.waitFor();
    const stored = activeTasks().find(task => task.record.title === title);
    assert.ok(stored, 'DSH 定时服务里有这条任务');
    assert.equal(stored.record.kind, 'at');
    assert.equal(Date.parse(stored.record.scheduledAt), at.time);
    assert.equal(stored.record.prompt, prompt, '指令原样保存，没有追加工作区清单');
    const workspace = storedWorkspaces(dsh.home).find(item => item.sessionIds.includes(stored.sessionId));
    assert.equal(workspace?.title, '鲸翼定时任务');
    assert.equal(path.basename(workspace.path), 'whalewing-tasks');
    assert.equal(fs.realpathSync.native(path.dirname(workspace.path)), fs.realpathSync.native(dsh.home));

    // 点「在 DSH 管理」跳转到 DSH 原生「自动化任务」并提示任务名。
    await card.getByRole('button', { name: '在 DSH 管理', exact: true }).click();
    await toast(page, title, 'info').waitFor();
    await visibleText(page, title).first().waitFor();

    // 在 DSH 原生页面先取消删除验证任务与下次时间原样保留，再确认删除验证磁盘任务消失但原任务会话记录保留。
    await deleteInNativeSchedules(page, title, { verifyCancel: true });
    assert.ok(storedWorkspaces(dsh.home).some(item => item.sessionIds.includes(stored.sessionId)), '任务会话还在“鲸翼定时任务”工作区里');
    assert.ok(fs.readdirSync(path.join(dsh.home, 'sessions'), { recursive: true }).some(entry => String(entry).endsWith(stored.sessionId)), '会话记录还在磁盘上');
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });
});

// ===================== 知识积累：自动整理抽屉（每日记忆、每周思考） =====================

test('知识积累自动整理抽屉：展示每日记忆与每周思考，修改处理范围、空历史弹窗、空白原会话提示、在 DSH 管理跳转，删除后不再自动重建', async t => {
  const now = beijingTime(2026, 10, 27, 10, 0);
  await withPage(browser, t, async ({ page, errors }) => {
    await page.clock.setFixedTime(new Date(now));
    const drawer = await openKnowledgeTaskDrawer(page);
    const memoryCard = drawer.locator('.ww-kn-task-card').filter({ has: page.getByRole('heading', { name: '每日记忆', exact: true }) });
    const thinkingCard = drawer.locator('.ww-kn-task-card').filter({ has: page.getByRole('heading', { name: '每周思考', exact: true }) });
    await memoryCard.waitFor();
    await thinkingCard.waitFor();

    // 每日记忆说明完整（普通对话、排除子任务和自动任务、写入内容）且默认全部工作区；点「修改处理范围」能看到工作区多选。
    const memoryText = await memoryCard.innerText();
    for (const phrase of ['普通对话', '不含子任务和自动任务', '日记、任务记录和项目进展', '处理范围：全部工作区']) {
      assert.ok(memoryText.includes(phrase), `每日记忆说明缺少「${phrase}」：${memoryText}`);
    }
    await memoryCard.getByRole('button', { name: '修改处理范围', exact: true }).click();
    const workspaces = storedWorkspaces(dsh.home);
    const scopeBtn = memoryCard.getByRole('button', { name: `已选 ${workspaces.length} 个工作区` });
    await scopeBtn.click();
    const picker = page.getByRole('dialog', { name: `已选 ${workspaces.length} 个工作区` });
    await picker.waitFor();
    assert.equal(await picker.getByRole('checkbox', { name: '全部工作区' }).isChecked(), true);
    await scopeBtn.click();
    await memoryCard.getByRole('button', { name: '取消', exact: true }).click();

    // 没运行过时点「打开原会话」提示还没运行过，不打开空白会话；点「执行记录」弹空记录居中框。
    await memoryCard.getByRole('button', { name: '打开原会话', exact: true }).click();
    await toast(page, /「每日记忆」还没运行过，任务会话里还没有内容/, 'info').waitFor();
    await memoryCard.getByRole('button', { name: '执行记录', exact: true }).click();
    const empty = modal(page, '执行记录 · 每日记忆');
    await empty.waitFor();
    assert.equal(await isCentered(page, empty), true);
    assert.match(await empty.innerText(), /没有执行记录/);
    await dialogButton(empty, '关闭').click();
    await empty.waitFor({ state: 'detached' });

    // 点「在 DSH 管理」直达 DSH 原生自动化任务并提示任务名。
    await memoryCard.getByRole('button', { name: '在 DSH 管理', exact: true }).click();
    await toast(page, '每日记忆', 'info').waitFor();
    await visibleText(page, '每日记忆').first().waitFor();

    // 在 DSH 原生删除每日记忆和每周思考后，刷新不再自动建回来，抽屉里出现「设置并启用」。
    await deleteInNativeSchedules(page, '每日记忆');
    await deleteInNativeSchedules(page, '每周思考');
    const drawerAfter = await openKnowledgeTaskDrawer(page);
    const memDisabled = drawerAfter.locator('.ww-kn-task-card').filter({ has: page.getByRole('heading', { name: '每日记忆', exact: true }) });
    const thinkDisabled = drawerAfter.locator('.ww-kn-task-card').filter({ has: page.getByRole('heading', { name: '每周思考', exact: true }) });
    assert.match(await memDisabled.innerText(), /未启用/);
    assert.match(await thinkDisabled.innerText(), /未启用/);

    // 每日记忆设置表单：带工作区处理范围，默认每天 01:00 且精确核对之后三次运行时间；草稿开启时每周思考的“设置并启用”禁用，不得静默覆盖草稿。
    await memDisabled.getByRole('button', { name: '设置并启用', exact: true }).click();
    assert.equal(await thinkDisabled.getByRole('button', { name: '设置并启用', exact: true }).isDisabled(), true, '已有草稿时不能开启第二个草稿');
    const memPreview = await memDisabled.locator('.ww-task-preview').innerText();
    assert.ok(memPreview.startsWith('每天 01:00 · 之后三次：'), memPreview);
    assert.deepEqual(listedRuns(memPreview), nextClockRuns(now, { hour: 1, minute: 0 }).map(asParts), `每日记忆之后三次时间精确匹配：${memPreview}`);
    assert.equal(await memDisabled.getByRole('button', { name: /个工作区/ }).count(), 1);
    await memDisabled.getByRole('button', { name: '取消', exact: true }).click();

    // 每周思考设置表单：不带工作区处理范围，说明不读对话，默认每周一 07:00 且精确核对之后三次运行时间；同时每日记忆的“设置并启用”禁用。
    await thinkDisabled.getByRole('button', { name: '设置并启用', exact: true }).click();
    assert.equal(await memDisabled.getByRole('button', { name: '设置并启用', exact: true }).isDisabled(), true, '每周思考草稿开启时每日记忆不能再开第二个草稿');
    assert.match(await thinkDisabled.innerText(), /不读 DSH 对话/);
    assert.equal(await thinkDisabled.getByRole('button', { name: /个工作区/ }).count(), 0);
    const thinkPreview = await thinkDisabled.locator('.ww-task-preview').innerText();
    assert.ok(thinkPreview.startsWith('每周一 07:00 · 之后三次：'), thinkPreview);
    assert.deepEqual(listedRuns(thinkPreview), nextClockRuns(now, { hour: 7, minute: 0, weekdays: [1] }).map(asParts), `每周思考之后三次时间精确匹配：${thinkPreview}`);

    // 有草稿时点抽屉「关闭」弹居中红色放弃确认框。
    await drawerAfter.locator('footer').getByRole('button', { name: '关闭', exact: true }).click();
    const discard = modal(page, '放弃任务草稿');
    await discard.waitFor();
    assert.equal(await isCentered(page, discard), true);
    assert.equal(await isRed(dialogButton(discard, '放弃任务草稿')), true);
    await dialogButton(discard, '放弃任务草稿').click();
    await drawerAfter.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  });
  assert.equal(storedTasks(dsh.home).some(task => ['每日记忆', '每周思考'].includes(task.record.title)), false, '未提交前没有重建每日记忆或每周思考');
});

// ===================== 每日阅读：阅读设置中的每日资讯计划块与原生暂停恢复 =====================

test('每日阅读设置展示每日资讯固定 08:00 计划、执行记录和空白原会话提示；在 DSH 原生暂停恢复后下次仍为北京时间 08:00', async t => {
  const news = newsTask(), storedBefore = JSON.stringify(news);
  await withPage(browser, t, async ({ page, errors }) => {
    await openWhaleWing(page, dsh.url, { assistant: 'float' });
    await openTab(page, '每日阅读');
    await page.locator('.ww-read .ww-read-board').waitFor();
    await page.locator('.ww-read > .ww-news-header').getByRole('button', { name: '阅读设置', exact: true }).click();
    const block = page.locator('.ww-news-schedule');
    await block.waitFor();
    const text = await block.innerText();
    assert.match(text, /每日资讯/);
    assert.match(text, /08:00/);

    // 还没跑过时点「打开生成会话」提示还没运行过，不打开空白会话。
    await block.getByRole('button', { name: '打开生成会话', exact: true }).click();
    await toast(page, /「每日资讯」还没运行过，任务会话里还没有内容/, 'info').waitFor();
    assert.equal(await page.locator(`[data-conversation-session="${news.sessionId}"]`).isVisible(), false);

    // 执行记录弹窗为空。
    await block.getByRole('button', { name: '执行记录', exact: true }).click();
    const history = modal(page, '执行记录 · 每日资讯');
    await history.waitFor();
    assert.equal(await history.locator('.ww-task-runs li').count(), 0);
    await dialogButton(history, '关闭').click();
    await history.waitFor({ state: 'detached' });
    assert.equal(JSON.stringify(newsTask()), storedBefore, '只读查看不产生送达');

    // 点「在 DSH 管理」跳转到 DSH 原生自动化任务，在原生页暂停后回每日阅读设置核对立即变「已暂停」（并测「···」里的刷新），再恢复并核对下次 08:00 与刷新变回「已启用」。
    await block.getByRole('button', { name: '在 DSH 管理', exact: true }).click();
    await toast(page, '每日资讯', 'info').waitFor();
    await visibleText(page, '每日资讯').first().click();
    await page.getByRole('button', { name: '暂停任务', exact: true }).first().click();
    await page.getByRole('button', { name: '恢复任务', exact: true }).first().waitFor();
    assert.equal(newsTask().status, 'paused', 'DSH 存储已暂停');

    await page.getByRole('button', { name: '鲸翼', exact: true }).first().click();
    await page.locator('.ww-workbench-header').waitFor();
    await openTab(page, '每日阅读');
    await page.locator('.ww-read .ww-read-board').waitFor();
    // 首页同步读取真实任务状态：已暂停时不得再写死每天 08:00 自动整理，并明确区分 08:00 分期规则。
    const pausedHomeNotice = page.locator('.ww-read .ww-read-today[data-kind="paused"]');
    await pausedHomeNotice.waitFor();
    const pausedHomeText = await pausedHomeNotice.innerText();
    assert.match(pausedHomeText, /每日资讯已暂停，不会自动整理（资讯按北京时间 08:00 分期）/);
    assert.doesNotMatch(pausedHomeText, /当前按「每天 08:00」自动整理|每天北京时间 08:00 整理/);
    await pausedHomeNotice.getByRole('button', { name: '现在生成一期', exact: true }).waitFor();
    await pausedHomeNotice.getByRole('button', { name: '在 DSH 管理', exact: true }).waitFor();
    assert.match(await page.locator('.ww-read .ww-read-tip .ww-read-tipcard').innerText(), /每日资讯已暂停，暂不自动整理技巧/);

    await page.locator('.ww-read > .ww-news-header').getByRole('button', { name: '阅读设置', exact: true }).click();
    await page.locator('.ww-news-schedule').waitFor();
    await page.locator('.ww-news-schedule .ww-kn-task-head small').getByText(/已暂停/).waitFor();
    await page.locator('.ww-workbench-header').getByRole('button', { name: '更多操作', exact: true }).click();
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.locator('.ww-news-schedule .ww-kn-task-head small').getByText(/已暂停/).waitFor();

    await page.locator('.ww-news-schedule').getByRole('button', { name: '在 DSH 管理', exact: true }).click();
    await page.getByRole('button', { name: '已暂停', exact: true }).first().click();
    await visibleText(page, '每日资讯').first().click();
    await page.getByRole('button', { name: '恢复任务', exact: true }).first().click();
    await page.getByRole('button', { name: '暂停任务', exact: true }).first().waitFor();
    assert.equal(newsTask().status, 'active');
    assert.equal(Date.parse(newsTask().record.scheduledAt), nextClockRuns(Date.now(), { hour: 8, minute: 0 }, 1)[0], '恢复后从下一个北京时间 08:00 继续');

    await page.getByRole('button', { name: '鲸翼', exact: true }).first().click();
    await page.locator('.ww-workbench-header').waitFor();
    await openTab(page, '每日阅读');
    await page.locator('.ww-read .ww-read-board').waitFor();
    // 恢复后首页回到真实执行规则（每天 08:00）与 08:00 分期说明。
    const resumedHomeNotice = page.locator('.ww-read .ww-read-today[data-kind="none"]');
    await resumedHomeNotice.waitFor();
    assert.match(await resumedHomeNotice.innerText(), /当前按「每天 08:00」自动整理，DSH 需要开着（资讯按北京时间 08:00 分期）/);
    await page.locator('.ww-read > .ww-news-header').getByRole('button', { name: '阅读设置', exact: true }).click();
    await page.locator('.ww-news-schedule .ww-kn-task-head small').getByText(/已启用/).waitFor();
    assert.deepEqual(errors, []);
  });
});

// ===================== 升级兼容与 07:30 切期显示 =====================

test('从已有旧任务与旧页头偏好升级：原任务 ID/会话/暂停态/历史原样保留且不重复建任务；旧 localStorage 兼容回退；07:30 提前执行按 08:00 分期标上一期', async t => {
  let upgraded, seed;
  try {
    upgraded = await startDsh({ seed: dirs => { seed = seedUpgradeProfile(dirs); } });
    // 等插件完全启动稳定，确认不会覆写或重复创建任何一条既有内置任务。
    await new Promise(resolve => setTimeout(resolve, 2500));
    const afterStart = storedTasks(upgraded.home);
    assert.equal(afterStart.length, 4, `升级启动后仍只有既有 4 条任务，不重复新建：${afterStart.map(x => x.record.title).join('、')}`);
    for (const expected of Object.values(seed.items)) {
      const actual = afterStart.find(task => task.record.id === expected.id);
      assert.ok(actual, `既有任务 ID 保留：${expected.id}`);
      assert.equal(actual.sessionId, expected.sessionId, `既有会话 ID 保留：${expected.title}`);
      assert.equal(actual.status, expected.status, `既有状态保留（含每日记忆 paused）：${expected.title}`);
      if (expected.delivery) {
        assert.equal(actual.deliveryHistory?.records?.length, 1, `既有历史保留：${expected.title}`);
      }
    }

    // 1) 旧版 localStorage 只钉了被撤销的 automation：不报错、自动回退到新默认四个页签；知识抽屉如实展示已暂停的每日记忆。
    await withPage(browser, t, async ({ page, errors }) => {
      await page.addInitScript(() => { window.localStorage.setItem('whalewing.header.pins.v1', JSON.stringify({ pins: ['automation'] })); });
      await openWhaleWing(page, upgraded.url, { assistant: 'float' });
      const tabs = await page.locator('.ww-workbench-header nav.ww-tabs:not(.ww-tabs-end) > button').allInnerTexts();
      assert.deepEqual(tabs.map(x => x.trim()), ['专家团队', '知识积累', '技能中心', '办公工坊'], '旧偏好只剩 automation 时回退为新默认四页签');

      await openTab(page, '知识积累');
      await page.getByRole('button', { name: '自动整理', exact: true }).click();
      const drawer = page.locator('dialog.ww-editor[open]').filter({ hasText: '每日记忆与每周思考' });
      await drawer.waitFor();
      const memCard = drawer.locator('.ww-kn-task-card').filter({ has: page.getByRole('heading', { name: '每日记忆', exact: true }) });
      await memCard.waitFor();
      assert.match(await memCard.innerText(), /已暂停/, '既有暂停态每日记忆原样展示');
      await drawer.locator('footer').getByRole('button', { name: '关闭', exact: true }).click();

      // 2) 每日阅读 → 阅读设置：07:30 北京时间那次送达标注的是上一期期次日期（按 08:00 切期，不当今天）。
      await openTab(page, '每日阅读');
      await page.locator('.ww-read .ww-read-board').waitFor();
      await page.locator('.ww-read > .ww-news-header').getByRole('button', { name: '阅读设置', exact: true }).click();
      const newsBlock = page.locator('.ww-news-schedule');
      await newsBlock.waitFor();
      const newsText = await newsBlock.innerText();
      assert.match(newsText, /07:30/, `展示实际执行时间 07:30：${newsText}`);
      assert.ok(newsText.includes(`对应 ${seed.earlyIssueShort} 期`), `07:30 执行按 08:00 分期标为上一期（${seed.earlyIssueShort}）：${newsText}`);
      assert.deepEqual(errors, []);
    });

    // 3) 旧版 localStorage 含自定义顺序 + automation：过滤 automation，保留其余顺序；专家详情展示既有自定义任务与历史。
    await withPage(browser, t, async ({ page, errors }) => {
      await page.addInitScript(() => { window.localStorage.setItem('whalewing.header.pins.v1', JSON.stringify({ pins: ['knowledge', 'automation', 'experts'] })); });
      await openWhaleWing(page, upgraded.url, { assistant: 'float' });
      const tabs = await page.locator('.ww-workbench-header nav.ww-tabs:not(.ww-tabs-end) > button').allInnerTexts();
      assert.deepEqual(tabs.map(x => x.trim()), ['知识积累', '专家团队'], '过滤旧 automation，保留自定义顺序');

      const libraryBtn = page.getByRole('button', { name: /专家库|去专家库挑一位/ }).first();
      await libraryBtn.click();
      await page.locator('.ww-lib-open', { hasText: '研发专家' }).click();
      await page.locator('.ww-expert-pane').getByRole('button', { name: '详情', exact: true }).click();
      const detail = page.locator('dialog.ww-expert-detail[open]');
      await detail.waitFor();
      await detail.getByRole('tab', { name: '定时任务' }).click();
      const card = detail.locator('.ww-kn-task-card').filter({ hasText: '旧版专家巡检' });
      await card.waitFor();
      await card.getByRole('button', { name: '执行记录', exact: true }).click();
      const history = modal(page, '执行记录 · 旧版专家巡检');
      await history.waitFor();
      assert.equal(await history.locator('.ww-task-runs li').count(), 1, '既有专家任务送达历史完整保留');
      await dialogButton(history, '关闭').click();
      assert.deepEqual(errors, []);
    });
  } finally {
    await upgraded?.stop();
  }
});
