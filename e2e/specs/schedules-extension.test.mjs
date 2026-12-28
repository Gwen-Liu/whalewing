// 扩展登记的定时任务（2026-12-27 改版：统一在 DSH 原生「自动化任务」管理暂停与恢复）：
// 临时 DSH 另外装上测试用团队扩展（tests/fixtures/team-source），它按公开接口登记“团队沉淀”，每天北京时间 02:00、读会话。
// 鲸翼启动后自动建好；员工在 DSH 原生「自动化任务」暂停和恢复时，鲸翼通过 schedule/changed 同步记下 pausedAt / excluded，
// 确保暂停期间的对话绝不被扩展任务读取。
// 任务不能真的到点运行：别在北京时间 01:55–02:05 跑这个文件（同一夹具的知识积累用例也一样）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startDsh } from '../support/dsh.mjs';
import { launchBrowser, withPage, openWhaleWing, openTab } from '../support/browser.mjs';
import { storedTasks, storedWorkspaces, storedExtensionTasks } from '../support/schedules-fixture.mjs';
import { readableWindows, beijingDate } from '../../features/automation/extension-tasks.js';

const teamFixture = fileURLToPath(new URL('../../tests/fixtures/team-source/', import.meta.url));
let dsh, browser;
const digest = () => storedTasks(dsh.home).find(task => task.record.title === '团队沉淀');
const extRecord = () => storedExtensionTasks(dsh.home).find(item => item.sessionId === digest()?.sessionId);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

before(async () => {
  dsh = await startDsh({ extensions: [teamFixture] }); browser = await launchBrowser();
  const deadline = Date.now() + 60_000;
  while (!digest() || !extRecord()?.accepted) {
    if (Date.now() > deadline) throw new Error(`扩展的“团队沉淀”60 秒内没建好，现在有：${storedTasks(dsh.home).map(task => task.record.title).join('、') || '没有'}`);
    await wait(500);
  }
});
after(async () => { await browser?.close(); await dsh?.stop(); });

// 需求§定时任务（扩展登记的任务自动建好，在 DSH 原生「自动化任务」暂停/恢复时同步记录暂停区间，暂停期间的对话不进入可读范围）
test('扩展登记的“团队沉淀”：自动建好在鲸翼定时任务工作区；在 DSH 原生自动化任务暂停/恢复同步记录 pausedAt 与 excluded，暂停期间对话不可读', async t => {
  const stored = digest();
  assert.equal(stored.record.kind, 'daily');
  assert.equal(stored.record.time, '02:00:00.000'); assert.equal(stored.record.timeZone, 'Asia/Shanghai');
  assert.equal(stored.status, 'active', '默认打开');
  assert.equal(storedWorkspaces(dsh.home).find(item => item.sessionIds.includes(stored.sessionId))?.title, '鲸翼定时任务', '任务会话归在侧栏“鲸翼定时任务”工作区');

  await withPage(browser, t, async ({ page, errors, shot }) => {
    await openWhaleWing(page, dsh.url, { assistant: 'float' });
    // 鲸翼不再有独立定时任务页签，也不再隐藏 DSH 左侧的「自动化任务」入口。
    assert.equal(await page.locator('.ww-workbench-header button[data-tab]', { hasText: '定时任务' }).count(), 0);
    await page.getByRole('button', { name: '自动化任务', exact: true }).first().click();
    await page.getByText('团队沉淀', { exact: true }).locator('visible=true').first().click();
    await shot('原生扩展任务详情');

    await page.getByRole('button', { name: '暂停任务', exact: true }).first().click();
    await page.getByRole('button', { name: '恢复任务', exact: true }).first().waitFor();
    const pauseDeadline = Date.now() + 5000;
    while (extRecord()?.pausedAt === undefined && Date.now() < pauseDeadline) await wait(75);
    assert.equal(digest().status, 'paused', 'DSH 存储已暂停');
    assert.equal(typeof extRecord()?.pausedAt, 'number', '原生暂停同步写下 pausedAt');

    await wait(150);
    const pausedMoment = Date.now();
    await wait(250);

    await page.getByRole('button', { name: '恢复任务', exact: true }).first().click();
    await page.getByRole('button', { name: '暂停任务', exact: true }).first().waitFor();
    const resumeDeadline = Date.now() + 5000;
    while ((extRecord()?.pausedAt !== undefined || !(extRecord()?.excluded?.length >= 1)) && Date.now() < resumeDeadline) await wait(75);
    const after = extRecord();
    assert.equal(digest().status, 'active');
    assert.equal(digest().record.id, stored.record.id, '任务 ID 保持不变');
    assert.equal(digest().sessionId, stored.sessionId, '任务会话身份保持不变');
    assert.equal(after.pausedAt, undefined, '恢复后清空 pausedAt');
    assert.ok(after.excluded.some(range => range.from <= pausedMoment && pausedMoment < range.to), '恢复后将暂停区间写入 excluded');
    assert.equal(readableWindows(after, beijingDate(pausedMoment)).some(([a, b]) => a <= pausedMoment && pausedMoment < b), false, '暂停期间的时间点排除在可读范围外');
    assert.equal(storedTasks(dsh.home).filter(task => task.record.title === '团队沉淀').length, 1, '没有重复创建第二条任务');
    assert.deepEqual(errors, []);
  });
});

// 需求§界面通用约定（知识积累自动整理抽屉与每日阅读设置里的定时入口在窄宽和深色下没有横向溢出）
for (const [width, colorScheme] of [[1093, 'light'], [820, 'dark']]) test(`定时任务业务入口在 ${width} 宽${colorScheme === 'dark' ? '、深色' : ''}下没有横向溢出`, async t => {
  await withPage(browser, t, { width, colorScheme }, async ({ page, errors, shot }) => {
    await openWhaleWing(page, dsh.url, { assistant: 'float' });
    await openTab(page, '知识积累');
    await page.getByRole('button', { name: '自动整理', exact: true }).click();
    const drawer = page.locator('dialog.ww-editor[open]').filter({ hasText: '每日记忆与每周思考' });
    await drawer.waitFor();
    await drawer.getByRole('heading', { name: '每日记忆', exact: true }).waitFor();
    // 扩展任务的来源、说明和对话读取范围提示仍可在知识积累的自动整理抽屉中查到，且不泄露给模型的原始指令。
    const extCard = drawer.locator('.ww-kn-task-card').filter({ has: page.getByRole('heading', { name: '团队沉淀', exact: true }) });
    await extCard.waitFor();
    const extText = await extCard.innerText();
    assert.match(extText, /「团队」登记的任务/);
    assert.match(extText, /每天把前一天和工作有关的内容整理成一篇沉淀/);
    assert.match(extText, /这个任务会读你 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2} 以后的对话/);
    assert.doesNotMatch(extText, /Markdown 沉淀|day_sources/, '给模型的说明不直接暴露');
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), true, '没有横向滚动');
    const overflow = await drawer.evaluate(element => element.scrollWidth - element.clientWidth);
    assert.ok(overflow <= 1, `自动整理抽屉没有横向溢出（多出 ${overflow}px）`);
    await shot(`knowledge-drawer-${width}`);
    assert.deepEqual(errors, []);
  });
});
