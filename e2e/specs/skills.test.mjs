import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { zipSync, strToU8 } from 'fflate';
import { startDsh, removeTree } from '../support/dsh.mjs';
import { launchBrowser, withPage, openWhaleWing, openTab, textOf, toast, drawer, modal, dialogButton, isCentered, isRed, discardDrawer } from '../support/browser.mjs';
import { bundledRoot, bundledSkills, skillsRoot, builtinFile, userSkillFile, skillText, seeded, seedSkills, userSkills, sessionIds, normalized } from '../support/skills-fixture.mjs';
import { skillTitle, skillTitles } from '../../src/skill-titles.js';

// 需求§技能：2026-12-23 精简后随包技能共 42 项（18 项自写 + 24 项精选社区开源），独立对照静态清单与目录扫描结果。
const shippedCount = 42;
const expectedBundledNames = Object.keys(skillTitles).sort();

let dsh, browser;
before(async () => { dsh = await startDsh({ seed: ({ home }) => seedSkills(home) }); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await dsh?.stop(); });

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const library = page => page.locator('section.ww-kit-page');
// “已安装”一栏列全部技能（下面按分类再列一遍，不重复数）。
const installed = page => library(page).locator('section[aria-label="已安装"]');
const rows = page => installed(page).locator('.ww-kit-row');
// 2026-11-18 起随包技能（内置、改过的内置）在界面上显示中文名，英文短名写在类型后面（“内置 · whalewing-writing”）、详情里另有一行。
// 测试照旧用英文短名指认技能：名字一列认中文名或英文短名，类型一列认“类型”或“类型 · 英文短名”。
const shownName = name => new RegExp(`^(${escape(name)}|${escape(skillTitle(name))})$`);
/** 列表里名字正好是 name 的那一行；kind 是“类型”一列（个人、内置、内置 · 改过……）。 */
const row = (page, name, kind) => rows(page).filter({ has: page.locator('.ww-kit-name', { hasText: shownName(name) }) }).filter(kind ? { has: page.locator('.ww-kit-type', { hasText: new RegExp(`^${escape(kind)}( · ${escape(name)})?$`) }) } : {});
/** 点开一项技能后右侧的详情抽屉（里面有技能全文）。 */
const detail = page => page.locator('dialog.ww-editor[open]').filter({ has: page.locator('pre.ww-kit-content') });
const searchBox = page => library(page).getByRole('searchbox', { name: '搜索' });
const filterButton = page => library(page).getByRole('button', { name: '筛选', exact: true });
/** 筛选菜单里每一项的名字和数量。菜单收着时也在页面里，直接读，不用点开（详情抽屉开着时也能读）。 */
const filterOptions = page => library(page).locator('.ww-action-menu', { has: page.locator('button[aria-label="筛选"]') }).locator('.ww-menu-surface button').evaluateAll(buttons => buttons.map(button => ({
  label: [...button.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent).join('').trim(), count: Number(button.querySelector('small')?.textContent),
})));
const chipCount = async (page, label) => (await filterOptions(page)).find(item => item.label === label)?.count;
/** 保存、上传后详情抽屉会自己打开；要回到列表先把它关上。 */
async function closeDetail(page) {
  if (!await detail(page).count()) return;
  await page.keyboard.press('Escape');
  await detail(page).waitFor({ state: 'detached' });
}
async function pickFilter(page, label) {
  await filterButton(page).click();
  await page.locator('.ww-menu-surface:popover-open').locator('button').filter({ hasText: label }).click();
}
/** “添加”菜单里的“创建技能”。 */
async function openCreate(page) {
  await library(page).getByRole('button', { name: '添加技能', exact: true }).click();
  await page.locator('.ww-menu-surface:popover-open').getByRole('button', { name: '创建技能' }).click();
}
const identifier = editor => editor.locator('label', { hasText: '技能标识' }).locator('input');
const primary = editor => editor.locator('footer button.ww-primary');
/** 每一行：名字（英文短名）、界面上显示的名字、类型（去掉后面的英文短名）、用途、所在分组。 */
const titled = new Map(Object.entries(skillTitles).map(([name, title]) => [title, name]));
const rowInfo = async page => (await rows(page).evaluateAll(items => items.map(item => ({
  title: item.querySelector('.ww-kit-name').textContent, kind: item.querySelector('.ww-kit-type').textContent,
  description: item.querySelector('.ww-kit-main small')?.getAttribute('title') ?? '', group: item.querySelector('.ww-kit-type').textContent.split(' · ')[0],
})))).map(item => {
  const id = titled.get(item.title), tail = id && ` · ${id}`;
  return id && item.kind.endsWith(tail) ? { ...item, name: id, kind: item.kind.slice(0, -tail.length) } : { ...item, name: item.title };
});

/** 反复读到期望值为止（界面重绘是异步的），超时就按最后一次读到的值报错。 */
async function settled(read, expected, message, timeout = 5_000) {
  for (const end = Date.now() + timeout; ;) {
    const actual = await read();
    try { assert.deepEqual(actual, expected, message); return; } catch (error) { if (Date.now() > end) throw error; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

/**
 * 做一个会弹出右上角提示的动作，等新的那条提示出来（每条新提示都是新元素，旧的会被换掉）。
 * 不先关旧提示，而是等旧的那条被换掉：这样也核对了新提示确实是这次动作弹出来的。
 */
async function nextToast(page, act, kind) {
  const previous = await page.$('.ww-toast');
  await act();
  if (previous) await previous.waitForElementState('hidden');
  const fresh = toast(page, null, kind);
  await fresh.waitFor();
  return fresh;
}

/** 等元素的进场动画播完，截图留证据时才看得清。 */
const animationsDone = locator => locator.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished)));

/** 磁盘上应该认出的技能数：随包系统技能，加上技能目录下一层的员工技能（含企业技能包和系统技能的个人修改）。 */
const expectedTotal = () => bundledSkills.length + userSkills(dsh.home).length;

/** 进鲸翼的技能中心页签，等技能清单读回来、把“内置”展开，核对数量和磁盘一致。返回总数。 */
async function openSkills(page) {
  await openWhaleWing(page, dsh.url);
  await openTab(page, '技能中心');
  await rows(page).first().waitFor();
  const more = installed(page).locator('button.ww-kit-more[aria-expanded=false]');
  if (await more.count()) await more.click();
  const expected = expectedTotal(), summary = await textOf(library(page).locator('.ww-pagehead p'));
  assert.match(summary, new RegExp(`^技能 ${expected} 项`), `技能数应为 ${expected}（随包 ${bundledSkills.length} + 下一层员工技能 ${userSkills(dsh.home).join('、')}），页头写着“${summary}”`);
  return expected;
}

/** 查找并点开一项技能，等右侧抽屉显示它的正文。 */
async function selectSkill(page, name, kind) {
  await searchBox(page).fill(name);
  await row(page, name, kind).click();
  await detail(page).locator('header h2', { hasText: shownName(name) }).waitFor();
}

// SKL-01 需求§技能中心（页签和页标题叫“技能中心”；顶上一行分段、搜索、筛选、排序、添加；“我的”按个人、内置分组；点一行右侧抽屉看全文；随包 42 项）
test('页面叫“技能中心”，顶上一行分段、搜索、筛选、添加，随包系统技能 42 项，按个人、内置分组，点开右侧抽屉看全文', async t => {
  await withPage(browser, t, async ({ page, errors, external }) => {
    const total = await openSkills(page);
    assert.equal(bundledSkills.length, shippedCount, '插件随包 42 项系统技能');
    assert.deepEqual(bundledSkills, expectedBundledNames, '随包技能集合应与独立静态显示名清单一致');
    assert.match(await textOf(page.locator('.ww-workbench-header button[data-tab][aria-pressed=true]')), /技能中心/);
    assert.equal(await textOf(library(page).locator('.ww-pagehead h2')), '技能中心');
    const mine = userSkills(dsh.home).length;
    assert.deepEqual((await filterOptions(page)).map(item => [item.label, item.count]), [['全部', total], ['个人', mine], ['内置', shippedCount]]);
    const toolbar = library(page).locator('.ww-kit-toolbar');
    const middle = box => box.y + box.height / 2;
    const sameRow = boxes => boxes.every(box => Math.abs(middle(box) - middle(boxes[0])) < 12);
    const tabs = await Promise.all(['技能', 'MCP', '插件', '我的', '发现'].map(name => toolbar.getByRole('tab', { name, exact: true }).boundingBox()));
    const actions = await Promise.all([searchBox(page), filterButton(page), library(page).getByRole('button', { name: '添加技能', exact: true })].map(item => item.boundingBox()));
    assert.ok(sameRow(tabs), '“技能 / MCP / 插件”和“我的 / 发现”在同一行');
    assert.ok(sameRow(actions), '搜索、筛选、添加在同一行（放不下时整组换到下一行）');
    const right = Math.max(...actions.map(box => box.x + box.width)), edge = await toolbar.evaluate(element => element.getBoundingClientRect().right);
    assert.ok(edge - right < 4, '右边一组靠右');
    assert.deepEqual(await library(page).locator('[aria-label="按来源筛选"] button').evaluateAll(items => items.map(item => item.firstChild.textContent)), ['个人', '内置'], '下面一排分类：个人、内置');
    const info = await rowInfo(page);
    assert.equal(info.length, total);
    assert.deepEqual(info.filter(item => item.group === '内置').map(item => item.name).sort(), bundledSkills);
    assert.deepEqual(info.filter(item => item.group === '个人').map(item => item.name).sort(), userSkills(dsh.home));
    await selectSkill(page, 'whalewing-writing', '内置');
    const card = detail(page), body = card.locator('pre');
    assert.equal(normalized(await body.innerText()), normalized(fs.readFileSync(builtinFile(dsh.home, 'whalewing-writing'), 'utf8')), '抽屉里是这项技能的正文');
    await card.getByRole('button', { name: '编辑技能' }).waitFor();
    const box = await card.boundingBox();
    assert.ok(page.viewportSize().width - (box.x + box.width) <= 16, '详情从右侧滑出');
    const inner = await card.locator('.ww-editor-body').evaluate(element => { const style = getComputedStyle(element); return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight); });
    assert.ok((await body.boundingBox()).width >= inner - 2, '正文铺满抽屉');
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });
});

// SKL-03 需求§技能中心（一行查找：名字或用途）
test('按名字或用途查找技能', async t => {
  await withPage(browser, t, async ({ page, errors }) => {
    await openSkills(page);
    const all = await rowInfo(page);
    for (const query of ['测试', 'web-testing']) {
      // 中文名、英文短名和用途都搜（2026-11-18 起随包技能有中文名）。
      const expected = all.filter(item => `${item.name} ${item.title} ${item.description}`.toLowerCase().includes(query.toLowerCase())).map(item => item.name);
      assert.ok(expected.length > 0, `有名字或用途含“${query}”的技能`);
      await searchBox(page).fill(query);
      await settled(async () => (await rowInfo(page)).map(item => item.name), expected, `查“${query}”`);
    }
    assert.ok((await rowInfo(page)).some(item => item.name === 'whalewing-web-testing'), '按名字查得到');
    await searchBox(page).fill('');
    // 清空后“已安装”回到先露 6 项，点“查看…另有 N 项”再展开。
    await settled(() => rows(page).count(), 6, '清空后回到先露 6 项');
    await installed(page).locator('button.ww-kit-more[aria-expanded=false]').click();
    await settled(() => rows(page).count(), all.length, '展开后恢复全部');
    assert.deepEqual(errors, []);
  });
});

// SKL-04 需求§技能中心（查找和筛选）；空状态文案以界面为准
test('查找或筛选没有结果时说明没找到', async t => {
  await withPage(browser, t, async ({ page, errors }) => {
    const total = await openSkills(page);
    const empty = library(page).locator('.ww-kit-body').getByRole('status').filter({ hasText: '没有匹配的技能' });
    await searchBox(page).fill('鲸翼测试不存在的技能zzz');
    await empty.waitFor();
    assert.equal(await rows(page).count(), 0);
    await searchBox(page).fill(seeded.mine.name);
    await settled(() => rows(page).count(), 1);
    await pickFilter(page, '内置');
    await empty.waitFor();
    assert.equal(await rows(page).count(), 0);
    await pickFilter(page, '全部');
    await searchBox(page).fill('');
    await settled(() => rows(page).count(), 6, '清空后回到先露 6 项');
    await installed(page).locator('button.ww-kit-more[aria-expanded=false]').click();
    await settled(() => rows(page).count(), total);
    assert.deepEqual(errors, []);
  });
});

// SKL-05 需求§技能中心（技能文件放在 ~/.dsh/skills；员工可以新建自己的技能，不需要先开会话）；需求§界面通用约定（编辑用右侧抽屉，成功右上角提示）；需求§数据与隐私（写入后回读）
test('新增个人技能：不用开会话，保存后列在“个人”，磁盘上写进技能目录', async t => {
  await withPage(browser, t, async ({ page, errors, external }) => {
    const name = 'ww-e2e-skl05', content = skillText(name, '鲸翼测试 SKL05：核对发布清单时使用', '# 步骤\n\n1. 逐项核对发布清单。\n2. 缺的项写进备注。\n');
    await openSkills(page);
    const mine = await chipCount(page, '个人'), sessions = sessionIds(dsh.home);
    await openCreate(page);
    const editor = drawer(page, '新增技能');
    await editor.waitFor();
    const box = await editor.boundingBox();
    assert.ok(page.viewportSize().width - (box.x + box.width) <= 16, '从右侧滑出的抽屉');
    await identifier(editor).fill(name);
    await editor.locator('textarea').fill(content);
    await primary(editor).click();
    await editor.waitFor({ state: 'detached' });
    await toast(page, '已保存', 'success').waitFor();
    assert.equal(await textOf(detail(page).locator('header h2')), name, '保存后打开它的详情');
    await closeDetail(page);
    await settled(() => chipCount(page, '个人'), mine + 1, '“个人”多一项');
    await searchBox(page).fill(name);
    await settled(async () => (await rowInfo(page)).map(({ name: item, kind, group }) => [item, kind, group]), [[name, '个人', '个人']]);
    assert.equal(fs.readFileSync(userSkillFile(dsh.home, name), 'utf8'), content, '磁盘上的技能文件和填写的一致');
    assert.deepEqual(sessionIds(dsh.home), sessions, '没有为此开会话');
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });
});

// SKL-05、SKL-07 需求§界面通用约定（编辑技能从右侧滑出同一种抽屉，底部固定操作按钮；按钮写具体动作“保存修改”“创建专家”“添加”，不写“保存专家”这类笼统说法）
test('新增和编辑技能的抽屉，底部按钮写具体动作', async t => {
  await withPage(browser, t, async ({ page, shot }) => {
    await openSkills(page);
    const check = async (title, pattern) => {
      const editor = drawer(page, title);
      await editor.waitFor();
      const box = await editor.boundingBox(), footer = await editor.locator('footer').boundingBox();
      assert.ok(page.viewportSize().width - (box.x + box.width) <= 16, `“${title}”从右侧滑出`);
      assert.ok(box.y + box.height - (footer.y + footer.height) <= 32, `“${title}”的按钮在抽屉底部`);
      const label = await textOf(primary(editor));
      if (title === '新增技能') t.diagnostic(`截图：${await shot('新增技能按钮')}`);
      await discardDrawer(page, editor, '取消');
      assert.match(label, pattern, `“${title}”的主按钮写具体动作，实际是“${label}”`);
    };
    await openCreate(page);
    await check('新增技能', /^(创建技能|添加技能|添加)$/);
    await selectSkill(page, 'whalewing-writing', '内置');
    await detail(page).getByRole('button', { name: '编辑技能' }).click();
    await check('编辑技能', /^保存修改$/);
  });
});

// SKL-06 界面提示“技能标识：使用简短的英文小写字母、数字或连字符，保存后保持不变”；需求§界面通用约定（失败右上角提示）
test('反例：技能标识为空时不保存，提示标识规则，已填内容保留', async t => {
  await withPage(browser, t, async ({ page, errors }) => {
    const content = skillText('ww-e2e-skl06-empty', '鲸翼测试 SKL06：空标识');
    await openSkills(page);
    const mine = await chipCount(page, '个人'), onDisk = userSkills(dsh.home);
    await openCreate(page);
    const editor = drawer(page, '新增技能');
    await editor.locator('textarea').fill(content);
    const message = await nextToast(page, () => primary(editor).click(), 'error');
    assert.match(await textOf(message), /英文.*连字符/, '提示标识规则');
    assert.ok(await editor.isVisible(), '抽屉保持打开');
    assert.equal(await editor.locator('textarea').inputValue(), content, '已填内容还在');
    assert.ok(await identifier(editor).isEnabled(), '标识还能填');
    // 抽屉开着时右上角提示也点得到（原来被抽屉挡住）：点提示上的“×”，提示收起，抽屉还开着。
    await message.getByRole('button', { name: '关闭' }).click({ timeout: 5000 });
    await message.waitFor({ state: 'detached' });
    assert.ok(await editor.isVisible(), '只收起提示，抽屉还开着');
    await discardDrawer(page, editor, '取消');
    assert.equal(await chipCount(page, '个人'), mine);
    assert.deepEqual(userSkills(dsh.home), onDisk, '磁盘上没有多出技能');
    assert.deepEqual(errors, []);
  });
});

// SKL-06 界面提示“技能标识：使用简短的英文小写字母、数字或连字符，保存后保持不变”；需求§界面通用约定（失败右上角提示）；决策 2026-10-13（报错说清原因）
test('反例：技能标识含中文或空格时不保存，说明标识规则，改成合法标识后能保存', async t => {
  // 两种填法都试：正文里的名称另取一个合法的（只有标识不合规），或者正文名称跟着写成这个标识。
  const attempts = ['中文技能', 'has space'].flatMap((id, index) => [
    { id, label: `标识“${id}”、正文名称另取合法的`, valid: `ww-e2e-skl06-${index}a`, name: `ww-e2e-skl06-${index}a` },
    { id, label: `标识“${id}”、正文名称也写成它`, valid: `ww-e2e-skl06-${index}b`, name: id },
  ]);
  const cleanup = () => { for (const { id, valid } of attempts) { removeTree(path.join(skillsRoot(dsh.home), id)); removeTree(path.join(skillsRoot(dsh.home), valid)); } };
  try {
    await withPage(browser, t, async ({ page, shot }) => {
      await openSkills(page);
      const results = [];
      for (const attempt of attempts) {
        await openCreate(page);
        const editor = drawer(page, '新增技能');
        await identifier(editor).fill(attempt.id);
        await editor.locator('textarea').fill(skillText(attempt.name, '鲸翼测试 SKL06：标识不合规'));
        // 等这次保存出结果：保存了会关上抽屉并提示成功，被拒会弹出失败提示；两种都是一条新提示。
        const message = await nextToast(page, () => primary(editor).click());
        if (!results.length) { await animationsDone(message); t.diagnostic(`截图：${await shot('中文标识')}`); }
        const result = { label: attempt.label, created: fs.existsSync(path.join(skillsRoot(dsh.home), attempt.id)), kept: await editor.isVisible() };
        if (result.kept) {
          result.message = await textOf(toast(page).locator('.ww-toast-text'));
          result.editable = await identifier(editor).isEnabled();
          if (result.editable) {
            // 改成合法标识（正文名称跟着改）再保存。
            await identifier(editor).fill(attempt.valid);
            await editor.locator('textarea').fill(skillText(attempt.valid, '鲸翼测试 SKL06：改好的标识'));
            await primary(editor).click();
            await editor.waitFor({ state: 'detached' });
            await toast(page, '已保存', 'success').waitFor();
            result.fixed = fs.existsSync(userSkillFile(dsh.home, attempt.valid));
            await closeDetail(page);
          } else {
            await discardDrawer(page, editor, '取消');
          }
        }
        results.push(result);
        // 每次试完把可能建出来的目录删掉，下一次从同样的状态开始。
        cleanup();
      }
      t.diagnostic(results.map(item => `${item.label}：${item.created ? '保存了，磁盘上多出这个目录' : `被拒，提示“${item.message}”，标识框${item.editable ? '能改' : '被锁住'}`}`).join('；'));
      assert.deepEqual(results.filter(item => item.created).map(item => item.label), [], '标识不合规时技能目录里不应多出目录');
      for (const item of results) {
        assert.ok(item.kept, `${item.label}：抽屉保持打开`);
        assert.match(item.message, /英文|连字符/, `${item.label}：提示说明标识规则，实际是“${item.message}”`);
        assert.doesNotMatch(item.message, /[A-Z]{2,}_[A-Z]{2,}/, `${item.label}：提示不带内部错误码`);
        assert.ok(item.editable && item.fixed, `${item.label}：被拒后能改成合法标识并保存`);
      }
    });
  } finally { cleanup(); }
});

// SKL-06 需求§技能中心（技能需要名称、说明和正文）；决策 2026-10-13（报错说清原因、不写工程用语）；需求§界面通用约定（失败右上角提示）
test('反例：技能内容里的名称不合规时不保存，提示说清原因、不显示内部错误码，改好后能保存', async t => {
  const name = 'ww-e2e-skl06-c';
  try {
    await withPage(browser, t, async ({ page, shot }) => {
      await openSkills(page);
      const mine = await chipCount(page, '个人');
      await openCreate(page);
      const editor = drawer(page, '新增技能');
      await identifier(editor).fill(name);
      const bad = skillText('Bad Name', '鲸翼测试 SKL06：名称有大写和空格');
      await editor.locator('textarea').fill(bad);
      const message = await nextToast(page, () => primary(editor).click(), 'error');
      assert.ok(await editor.isVisible(), '抽屉保持打开');
      assert.equal(await editor.locator('textarea').inputValue(), bad, '已填内容还在');
      assert.equal(fs.existsSync(path.join(skillsRoot(dsh.home), name)), false, '磁盘上没有写入');
      assert.equal(await chipCount(page, '个人'), mine);
      const text = await textOf(message.locator('.ww-toast-text'));
      await animationsDone(message);
      t.diagnostic(`截图：${await shot('名称不合规')}`);
      assert.doesNotMatch(text, /[A-Z]{2,}_[A-Z]{2,}/, `提示不应带内部错误码：${text}`);
      assert.match(text, /名称|名字/, `提示指出是名称的问题：${text}`);
      const good = skillText(name, '鲸翼测试 SKL06：改好的名称');
      await editor.locator('textarea').fill(good);
      await primary(editor).click();
      await editor.waitFor({ state: 'detached' });
      await toast(page, '已保存', 'success').waitFor();
      assert.equal(fs.readFileSync(userSkillFile(dsh.home, name), 'utf8'), good);
    });
  } finally { removeTree(path.join(skillsRoot(dsh.home), name)); }
});

// SKL-07 需求§技能中心（员工编辑系统技能会生成一份覆盖，重置就恢复原件）；决策 2026-10-23；需求§界面通用约定（重置用居中确认，成功右上角提示）
test('编辑系统技能生成个人修改，恢复系统原件后正文回到原件、个人修改移走', async t => {
  await withPage(browser, t, async ({ page, errors }) => {
    const name = 'whalewing-writing', mark = '<!-- 鲸翼测试-SKL07 -->';
    const shipped = fs.readFileSync(path.join(bundledRoot, name, 'SKILL.md'), 'utf8');
    await openSkills(page);
    const mine = await chipCount(page, '个人');
    await selectSkill(page, name, '内置');
    await detail(page).getByRole('button', { name: '编辑技能' }).click();
    const editor = drawer(page, '编辑技能');
    await editor.waitFor();
    assert.match(await textOf(editor.locator('.ww-notice')), /系统原件保留.*个人修改/, '说明编辑会另存个人修改');
    const original = await editor.locator('textarea').inputValue();
    await editor.locator('textarea').fill(`${original.trimEnd()}\n\n${mark}\n`);
    await primary(editor).click();
    await editor.waitFor({ state: 'detached' });
    await toast(page, '已保存', 'success').waitFor();
    assert.ok((await detail(page).locator('pre').innerText()).includes(mark), '右侧显示改过的正文');
    await row(page, name, '内置 · 改过').waitFor();
    assert.equal(await row(page, name, '内置').count(), 0, '改过的内置技能只显示改过的那一行');
    assert.equal(await chipCount(page, '个人'), mine, '改过的内置技能仍算内置');
    assert.equal(await chipCount(page, '内置'), shippedCount);
    const override = fs.readFileSync(userSkillFile(dsh.home, name), 'utf8');
    assert.ok(override.includes(mark) && /whalewingBuiltin/.test(override), '个人修改另存在技能目录下一层');
    assert.equal(fs.readFileSync(builtinFile(dsh.home, name), 'utf8'), shipped, '系统原件没被改');
    await detail(page).getByRole('button', { name: '恢复系统原件' }).click();
    const confirm = modal(page, '恢复系统原件');
    await confirm.waitFor();
    assert.ok(await isCentered(page, confirm), '确认框居中');
    assert.deepEqual(await confirm.locator('footer button').allInnerTexts(), ['取消', '恢复系统原件']);
    await dialogButton(confirm, '恢复系统原件').click();
    await confirm.waitFor({ state: 'detached' });
    await toast(page, '已恢复系统原件', 'success').waitFor();
    assert.equal(normalized(await detail(page).locator('pre').innerText()), normalized(shipped), '右侧回到系统原件');
    assert.equal(fs.existsSync(path.join(skillsRoot(dsh.home), name)), false, '个人修改从技能目录移走');
    assert.equal(fs.readFileSync(builtinFile(dsh.home, name), 'utf8'), shipped);
    await settled(() => row(page, name, '内置 · 改过').count(), 0);
    await row(page, name, '内置').waitFor();
    assert.equal(await chipCount(page, '个人'), mine);
    assert.deepEqual(errors, []);
  });
});

// SKL-08 需求§界面通用约定（重置用居中确认框，右下角“取消 + 确认”）
test('反例：恢复系统原件时点“取消”，个人修改还在', async t => {
  const name = 'whalewing-clarify', mark = '<!-- 鲸翼测试-SKL08 -->';
  try {
    await withPage(browser, t, async ({ page, errors }) => {
      await openSkills(page);
      await selectSkill(page, name, '内置');
      await detail(page).getByRole('button', { name: '编辑技能' }).click();
      const editor = drawer(page, '编辑技能');
      const original = await editor.locator('textarea').inputValue();
      await editor.locator('textarea').fill(`${original.trimEnd()}\n\n${mark}\n`);
      await primary(editor).click();
      await editor.waitFor({ state: 'detached' });
      await toast(page, '已保存', 'success').waitFor();
      await row(page, name, '内置 · 改过').waitFor();
      const saved = fs.readFileSync(userSkillFile(dsh.home, name), 'utf8');
      await detail(page).getByRole('button', { name: '恢复系统原件' }).click();
      const confirm = modal(page, '恢复系统原件');
      await confirm.waitFor();
      await dialogButton(confirm, '取消').click();
      await confirm.waitFor({ state: 'detached' });
      assert.equal(fs.readFileSync(userSkillFile(dsh.home, name), 'utf8'), saved, '个人修改原样还在');
      assert.ok((await detail(page).locator('pre').innerText()).includes(mark), '右侧仍是改过的正文');
      assert.equal(await row(page, name, '内置 · 改过').count(), 1);
      assert.equal(await toast(page, '已恢复系统原件').count(), 0);
      // 收尾：真的恢复原件，不影响后面的用例。
      await detail(page).getByRole('button', { name: '恢复系统原件' }).click();
      await confirm.waitFor();
      await dialogButton(confirm, '恢复系统原件').click();
      await toast(page, '已恢复系统原件', 'success').waitFor();
      assert.equal(fs.existsSync(path.join(skillsRoot(dsh.home), name)), false);
      assert.deepEqual(errors, []);
    });
  } finally { removeTree(path.join(skillsRoot(dsh.home), name)); }
});

// SKL-09 需求§技能中心（员工可以删除自己的技能）；需求§界面通用约定（删除居中确认、确认按钮红色、成功右上角提示）
test('删除个人技能：居中红色确认，删除后“个人”少一项，技能目录里也没有了', async t => {
  await withPage(browser, t, async ({ page, errors }) => {
    const { name } = seeded.mine;
    await openSkills(page);
    const mine = await chipCount(page, '个人');
    await selectSkill(page, name, '个人');
    await detail(page).getByRole('button', { name: '删除用户技能' }).click();
    const confirm = modal(page, '删除技能');
    await confirm.waitFor();
    assert.ok(await isCentered(page, confirm), '确认框居中');
    assert.match(await textOf(confirm), /确认删除这项个人技能/);
    assert.deepEqual(await confirm.locator('footer button').allInnerTexts(), ['取消', '删除用户技能']);
    assert.ok(await isRed(dialogButton(confirm, '删除用户技能')), '确认按钮是红色');
    await dialogButton(confirm, '删除用户技能').click();
    await confirm.waitFor({ state: 'detached' });
    await toast(page, '已删除', 'success').waitFor();
    await settled(() => chipCount(page, '个人'), mine - 1, '“个人”少一项');
    assert.equal(await row(page, name).count(), 0, '列表里没有了');
    await detail(page).waitFor({ state: 'detached' });
    assert.equal(fs.existsSync(path.join(skillsRoot(dsh.home), name)), false, '技能目录里没有了');
    assert.deepEqual(errors, []);
  });
});

// SKL-11 需求§技能中心（企业技能包直接放在 ~/.dsh/skills 下一层，不管叫什么名字，技能库都能扫描、编辑、删除）；决策 2026-10-16、2026-10-19
test('企业技能包放在技能目录下一层：刷新就能扫到，能查看、编辑、删除', async t => {
  const later = 'ww-e2e-company-y';
  try {
    await withPage(browser, t, async ({ page, errors }) => {
      const { name, description } = seeded.company;
      await openSkills(page);
      assert.deepEqual((await rowInfo(page)).filter(item => item.name === name).map(({ kind, group }) => [kind, group]), [['个人', '个人']]);
      // DSH 运行中又放进来一个企业技能，点“…”里的“刷新”就扫到。
      fs.mkdirSync(path.join(skillsRoot(dsh.home), later));
      fs.writeFileSync(userSkillFile(dsh.home, later), skillText(later, '鲸翼测试企业技能包：运行中放进来的'));
      const total = expectedTotal();
      await page.locator('.ww-workbench-header').getByRole('button', { name: '更多操作' }).click();
      await page.locator('.ww-menu-surface:popover-open').getByRole('button', { name: '刷新' }).click();
      await library(page).locator('.ww-pagehead p', { hasText: new RegExp(`^技能 ${total} 项`) }).waitFor();
      await row(page, later, '个人').waitFor();
      // 查看
      await selectSkill(page, name, '个人');
      assert.equal(normalized(await detail(page).locator('pre').innerText()), normalized(skillText(name, description)));
      // 编辑
      await detail(page).getByRole('button', { name: '编辑技能' }).click();
      const editor = drawer(page, '编辑技能');
      const edited = `${(await editor.locator('textarea').inputValue()).trimEnd()}\n2. 鲸翼测试 SKL11 补充的一步。\n`;
      await editor.locator('textarea').fill(edited);
      await primary(editor).click();
      await editor.waitFor({ state: 'detached' });
      await toast(page, '已保存', 'success').waitFor();
      assert.equal(fs.readFileSync(userSkillFile(dsh.home, name), 'utf8'), edited, '改动写回企业技能包的文件');
      // 删除
      await detail(page).getByRole('button', { name: '删除用户技能' }).click();
      const confirm = modal(page, '删除技能');
      await dialogButton(confirm, '删除用户技能').click();
      await confirm.waitFor({ state: 'detached' });
      await toast(page, '已删除', 'success').waitFor();
      assert.equal(fs.existsSync(path.join(skillsRoot(dsh.home), name)), false, '企业技能包的目录移走了');
      assert.deepEqual(errors, []);
    });
  } finally { removeTree(path.join(skillsRoot(dsh.home), later)); }
});

// SKL-12 需求§技能中心（DSH 只扫 ~/.dsh/skills 下一层，再深一层的目录认不出来）；决策 2026-10-19
test('反例：再深一层的技能目录不被认出来，数量不变', async t => {
  await withPage(browser, t, async ({ page, errors }) => {
    const { dir, name, description } = seeded.nested;
    const file = path.join(skillsRoot(dsh.home), dir, name, 'SKILL.md'), before = fs.readFileSync(file, 'utf8');
    const total = await openSkills(page);
    assert.equal(await chipCount(page, '全部'), total, '只算随包技能和下一层的技能');
    const info = await rowInfo(page);
    assert.equal(info.some(item => [name, dir].includes(item.name) || item.description === description), false, '列表里没有再深一层的技能');
    for (const query of [name, dir, '再深一层']) {
      await searchBox(page).fill(query);
      await library(page).locator('.ww-kit-body').getByRole('status').filter({ hasText: '没有匹配的技能' }).waitFor();
    }
    assert.equal(fs.readFileSync(file, 'utf8'), before, '这份文件原样留着，没被改动或删除');
    assert.deepEqual(errors, []);
  });
});

// SKL-18 需求§技能中心（上传技能：.zip 或 SKILL.md，外面套一层文件夹也认，同名不覆盖，装好后打开详情）
test('上传技能：压缩包外面套一层文件夹也认，装好后列在“个人”并打开详情；同名再传不覆盖', async t => {
  const name = 'ww-e2e-skl18', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-e2e-upload-'));
  try {
    await withPage(browser, t, async ({ page, errors, external }) => {
      await openSkills(page);
      const mine = await chipCount(page, '个人');
      const zip = path.join(dir, `${name}.zip`);
      fs.writeFileSync(zip, zipSync({ [`${name}/SKILL.md`]: strToU8(skillText(name, '鲸翼测试 SKL18：上传的技能')), [`${name}/scripts/run.py`]: strToU8('print(1)\n'), [`__MACOSX/${name}/._SKILL.md`]: strToU8('x') }));
      await library(page).locator('input[type=file]').setInputFiles(zip);
      await toast(page, `已上传技能「${name}」`, 'success').waitFor();
      await detail(page).locator('header h2', { hasText: name }).waitFor();
      assert.equal(fs.readFileSync(path.join(skillsRoot(dsh.home), name, 'scripts', 'run.py'), 'utf8'), 'print(1)\n', '带的脚本一起装进技能文件夹');
      assert.equal(fs.existsSync(path.join(skillsRoot(dsh.home), name, '__MACOSX')), false, '系统垃圾文件不要');
      await page.keyboard.press('Escape');
      await detail(page).waitFor({ state: 'detached' });
      assert.equal(await chipCount(page, '个人'), mine + 1);
      await library(page).locator('input[type=file]').setInputFiles(zip);
      const message = toast(page, '同名', 'error');
      await message.waitFor();
      assert.equal(await chipCount(page, '个人'), mine + 1, '同名不覆盖、不多出一项');
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    });
  } finally { removeTree(path.join(skillsRoot(dsh.home), name)); removeTree(dir); }
});

// 2026-12-28 回归：技能目录遇到目录联接、指向 .agents/skills 的联接与失效联接共存时，正常技能与共用技能照常显示且不重复，界面具体提示跳过的目录与原因，不弹笼统“目标位置不能使用”。
test('技能目录存在有效联接、失效联接与共用目录联接共存时：正常与共用技能照常显示不重复，具体提示跳过目录和原因且不删不改联接与本体', async t => {
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-e2e-skill-links-'));
  const extTarget = path.join(temp, 'ext-target');
  const goneTarget = path.join(temp, 'gone-target');
  const normalName = 'ww-e2e-normal-link-peer';
  const sharedName = 'ww-e2e-shared-link-skill';
  const extSkillName = 'ww-e2e-ext-never-shown';
  const extLinkPath = path.join(skillsRoot(dsh.home), 'ww-e2e-ext-junction');
  const sharedLinkPath = path.join(skillsRoot(dsh.home), sharedName);
  const brokenLinkPath = path.join(skillsRoot(dsh.home), 'ww-e2e-broken-junction');
  const sharedTarget = path.join(dsh.agents, 'skills', sharedName);
  const normalDir = path.join(skillsRoot(dsh.home), normalName);
  const extContent = skillText(extSkillName, '外部目录技能，不应被跟随读取');
  const sharedContent = skillText(sharedName, '共用目录技能，应由 DSH 原生加载且在鲸翼只读展示');
  try {
    fs.mkdirSync(extTarget, { recursive: true });
    fs.writeFileSync(path.join(extTarget, 'SKILL.md'), extContent, 'utf8');
    fs.mkdirSync(goneTarget, { recursive: true });
    fs.mkdirSync(sharedTarget, { recursive: true });
    fs.writeFileSync(path.join(sharedTarget, 'SKILL.md'), sharedContent, 'utf8');
    fs.mkdirSync(normalDir, { recursive: true });
    fs.writeFileSync(path.join(normalDir, 'SKILL.md'), skillText(normalName, '与目录联接共存的正常个人技能'), 'utf8');
    fs.symlinkSync(extTarget, extLinkPath, linkType);
    fs.symlinkSync(sharedTarget, sharedLinkPath, linkType);
    fs.symlinkSync(goneTarget, brokenLinkPath, linkType);
    fs.rmSync(goneTarget, { recursive: true, force: true });

    await withPage(browser, t, async ({ page, errors, external, shot }) => {
      await openWhaleWing(page, dsh.url);
      await openTab(page, '技能中心');
      await rows(page).first().waitFor();
      const more = installed(page).locator('button.ww-kit-more[aria-expanded=false]');
      if (await more.count()) await more.click();

      // 1) 绝不显示为 0：42 项内置 + 当前磁盘普通个人技能 + 1 项 .agents/skills 共用技能，且页头明确标出跳过 3 个链接。
      const expectedMine = userSkills(dsh.home).length;
      const expectedAll = bundledSkills.length + expectedMine + 1;
      const summary = await textOf(library(page).locator('.ww-pagehead p'));
      assert.match(summary, new RegExp(`^技能 ${expectedAll} 项`), `含链接共存时技能总数应为 ${expectedAll}，实际：${summary}`);
      assert.match(summary, /共用 1/, `页头应计入共用技能：${summary}`);
      assert.match(summary, /已跳过 3 个链接/, `页头应显示已跳过 3 个链接：${summary}`);
      assert.equal(await chipCount(page, '全部'), expectedAll);
      assert.equal(await chipCount(page, '个人'), expectedMine);
      assert.equal(await chipCount(page, '共用'), 1);
      assert.equal(await chipCount(page, '内置'), shippedCount);

      // 2) 逐条 li 精确验证被跳过的目录和原因，不弹出笼统的“目标位置不能使用”。
      const notice = library(page).locator('.ww-notice.ww-warn[aria-label="已跳过的链接项"]');
      await notice.waitFor();
      const noticeLines = (await notice.locator('li').allInnerTexts()).map(line => line.replace(/\s+/g, ' ').trim());
      assert.equal(noticeLines.length, 3, `应逐条列出 3 个被跳过的链接：${noticeLines.join(' | ')}`);
      assert.ok(noticeLines.some(line => /^ww-e2e-ext-junction：\s*(目录联接|符号链接)/.test(line)), `缺少外部联接条目：${noticeLines.join(' | ')}`);
      assert.ok(noticeLines.some(line => new RegExp(`^${escape(sharedName)}：\\s*(目录联接|符号链接)`).test(line)), `缺少共用目录联接条目：${noticeLines.join(' | ')}`);
      assert.ok(noticeLines.some(line => /^ww-e2e-broken-junction：\s*失效链接（指向的目标不存在）/.test(line)), `缺少失效联接条目：${noticeLines.join(' | ')}`);
      assert.equal(await toast(page, '目标位置不能使用').count(), 0, '不得弹出笼统的“目标位置不能使用”提示');
      t.diagnostic(`截图：${await shot('技能目录含联接容错')}`);

      // 3) 正常技能照常显示；共用技能仅在“共用”展示一次且只读；外部联接目标绝不混入。
      const info = await rowInfo(page);
      assert.equal(info.filter(item => item.name === normalName && item.group === '个人').length, 1, '正常个人技能照常显示');
      assert.equal(info.filter(item => item.name === sharedName).length, 1, '共用技能只显示一份，不与跳过的个人目录联接重复');
      assert.equal(info.find(item => item.name === sharedName)?.group, '共用');
      assert.equal(info.some(item => item.name === extSkillName), false, '外部联接目标不得出现在列表中');

      await selectSkill(page, sharedName, '共用');
      assert.equal(normalized(await detail(page).locator('pre').innerText()), normalized(sharedContent));
      assert.equal(await detail(page).getByRole('button', { name: '编辑技能' }).count(), 0, '共用技能在鲸翼只读');
      assert.equal(await detail(page).getByRole('button', { name: '删除用户技能' }).count(), 0, '共用技能不能在鲸翼删除');
      await closeDetail(page);

      // 4) 磁盘核对：3 个联接原样保留未删除，外部与共用技能本体一字未动。
      for (const linkPath of [extLinkPath, sharedLinkPath, brokenLinkPath]) {
        assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, `${path.basename(linkPath)} 必须原样保留`);
      }
      assert.equal(fs.readFileSync(path.join(extTarget, 'SKILL.md'), 'utf8'), extContent);
      assert.equal(fs.readFileSync(path.join(sharedTarget, 'SKILL.md'), 'utf8'), sharedContent);

      // 5) 移除联接后点击“刷新”，跳过提示框消失，正常技能与共用技能照常显示。
      removeTree(extLinkPath);
      removeTree(sharedLinkPath);
      removeTree(brokenLinkPath);
      await page.locator('.ww-workbench-header').getByRole('button', { name: '更多操作' }).click();
      await page.locator('.ww-menu-surface:popover-open').getByRole('button', { name: '刷新' }).click();
      await notice.waitFor({ state: 'detached' });
      const refreshedSummary = await textOf(library(page).locator('.ww-pagehead p'));
      assert.doesNotMatch(refreshedSummary, /已跳过/, `移除联接刷新后页头不应再提示已跳过：${refreshedSummary}`);
      assert.match(refreshedSummary, new RegExp(`^技能 ${expectedAll} 项`), `移除联接刷新后正常与共用技能数不变：${refreshedSummary}`);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    });
  } finally {
    removeTree(extLinkPath);
    removeTree(sharedLinkPath);
    removeTree(brokenLinkPath);
    removeTree(normalDir);
    removeTree(sharedTarget);
    removeTree(temp);
  }
});
