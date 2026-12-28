import { allSkills, mountFeatures } from './feature-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { Context } from '@deepseek-ai/cordis';
import { SkillRegistry } from '@deepseek-ai/dsh-skill';
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem';
import LocalFileSystem from '@deepseek-ai/dsh-fs-local';
import { createScope } from '@deepseek-ai/dsh-scope';
import { getEventListeners } from 'node:events';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { Vault, digest } from '../src/vault.js';
import { SkillLibrary } from '../src/skills.js';
import { SkillFiles } from '../src/skill-files.js';
import { safeSkillDiscoveryFs } from '../src/skill-roots.js';
import { listScopedSkills, readScopedSkill } from '../src/skill-scopes.js';
import { skillLibraryContract } from '../features/skills/contract.js';
import { WhalewingSkillProvider } from '../src/skill-provider.js';
import { explainError } from '../src/shell/presentation-content.js';
import Whalewing from '../index.js';
import { seedBundledSkills } from './skill-seed.mjs';
import { teardown } from './teardown.mjs';

const text = (name, body = '读取输入，执行任务并检查结果。') => `---\nname: ${name}\ndescription: 任务需要时执行本方法并核对输入和结果\n---\n${body}\n`;
const note = '---\ntype: atomic\nstatus: seedling\ncreated: 2026-10-08\nupdated: 2026-10-08\naliases: []\n---\n# 来源\n已经核对的业务依据。\n';
const review = { reviewer: '独立检查者技能测试夹具', positive: '适用输入已经执行并核对结果', negative: '缺失输入被拒收且没有副作用' };

async function setup(t, { seed = true, ...options } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-library-'));
  const vault = new Vault(path.join(root, 'vault'));
  const defer = teardown(t);
  defer(() => fs.rm(root, { recursive: true, force: true }));
  // 用自己的随包目录时按它装；用产品随包技能时先复制本进程装好的一份（要在技能目录位置放别的东西的用例传 seed: false）。
  if (seed && !options.bundledRoot) await seedBundledSkills(path.join(root, 'dsh', 'skills'));
  const library = new SkillLibrary(vault, path.join(root, 'dsh', 'skills'), options);
  return { root, vault, library, defer };
}

test('员工CRUD兼容平铺与bundle，固定身份重试不覆盖，保留编码与单份完整恢复', async t => {
  const { library } = await setup(t);
  const saved = await library.manage({ action: 'create', id: 'plain.md', content: '\uFEFF' + text('plain').replaceAll('\n', '\r\n'), expectedHash: '' });
  await assert.rejects(library.manage({ action: 'create', id: 'plain.md', content: text('plain'), expectedHash: '' }), { code: 'CONFLICT' });
  const changed = await library.manage({ action: 'update', id: 'plain.md', content: text('plain', '新正文'), expectedHash: saved.entry.hash });
  assert.ok(changed.entry.content.startsWith('\uFEFF')); assert.ok(changed.entry.content.includes('\r\n'));
  await assert.rejects(library.manage({ action: 'update', id: 'plain.md', content: text('plain'), expectedHash: saved.entry.hash }), { code: 'CONFLICT' });
  await library.manage({ action: 'remove', id: 'plain.md', expectedHash: changed.entry.hash });
  assert.equal((await library.manage({ action: 'read', id: 'plain.md' })).entry, null);
  assert.equal((await library.files.read(`.system/whalewing/recovery/removed-${digest('plain.md')}`)).content, changed.entry.content);
  const bundle = await library.manage({ action: 'create', id: 'bundle/SKILL.md', content: text('bundle'), expectedHash: '' });
  await library.files.atomic('bundle/references/rule.txt', '附属资源');
  await assert.rejects(library.manage({ action: 'remove', id: bundle.entry.id, expectedHash: bundle.entry.hash }), { code: 'CONFLICT' });
  const current = (await library.manage({ action: 'read', id: bundle.entry.id })).entry;
  await library.manage({ action: 'remove', id: current.id, expectedHash: current.hash });
  assert.equal((await library.files.read(`.system/whalewing/recovery/removed-${digest(current.id)}/references/rule.txt`)).content, '附属资源');
});

test('系统原件只读，首次覆盖复制资源，重置保留用户附加文件且恢复冲突不丢数据', async t => {
  const { root, vault } = await setup(t);
  const bundledRoot = path.join(root, 'package');
  await fs.mkdir(path.join(bundledRoot, 'fixture', 'references'), { recursive: true });
  await fs.writeFile(path.join(bundledRoot, 'fixture', 'SKILL.md'), text('fixture', '读取 references/rule.md'));
  await fs.writeFile(path.join(bundledRoot, 'fixture', 'references', 'rule.md'), '系统资源');
  const library = new SkillLibrary(vault, path.join(root, 'managed'), { bundledRoot });
  const base = (await library.manage({ action: 'read', id: '.system/whalewing/builtin/fixture/SKILL.md' })).entry;
  await assert.rejects(library.manage({ action: 'remove', id: base.id, expectedHash: base.hash }), { code: 'SKILL_PROTECTED' });
  const changed = (await library.manage({ action: 'update', id: base.id, expectedHash: base.hash, content: text('fixture', '编辑：读取 references/rule.md') })).entry;
  assert.equal(changed.origin, 'override'); assert.equal(changed.baseHash, base.hash);
  assert.equal((await library.files.read('fixture/references/rule.md')).content, '系统资源');
  assert.equal((await library.manage({ action: 'read', id: base.id })).entry.hash, base.hash);
  await library.files.atomic('fixture/employee.txt', '员工附加资源');
  const current = (await library.manage({ action: 'read', id: changed.id })).entry;
  await assert.rejects(library.manage({ action: 'reset', id: current.id, expectedHash: current.hash }), { code: 'CONFLICT' });
  await library.manage({ action: 'reset', id: current.id, expectedHash: current.hash, expectedBaseHash: current.baseHash });
  assert.equal((await library.files.read(`.system/whalewing/recovery/removed-${digest(current.id)}/employee.txt`)).content, '员工附加资源');
  const again = (await library.manage({ action: 'update', id: base.id, expectedHash: base.hash, content: text('fixture', '另一编辑') })).entry;
  await assert.rejects(library.manage({ action: 'reset', id: again.id, expectedHash: again.hash, expectedBaseHash: again.baseHash }), { code: 'CONFLICT' });
  assert.equal((await library.manage({ action: 'read', id: again.id })).entry.content, again.content);
});

test('普通同名文件不接管，损坏正文可修复，链接与越界拒收', async t => {
  const { root, library } = await setup(t);
  await library.ensureReady();
  await library.files.atomic('whalewing-check/SKILL.md', text('whalewing-check', '用户独立原件'));
  const base = (await library.manage({ action: 'read', id: '.system/whalewing/builtin/whalewing-check/SKILL.md' })).entry;
  await assert.rejects(library.manage({ action: 'update', id: base.id, expectedHash: base.hash, content: text('whalewing-check') }), { code: 'CONFLICT' });
  const user = (await library.manage({ action: 'read', id: 'whalewing-check/SKILL.md' })).entry;
  assert.equal(user.origin, 'user');
  await assert.rejects(library.manage({ action: 'reset', id: user.id, expectedHash: user.hash }), { code: 'SKILL_PROTECTED' });
  await library.files.atomic('broken.md', '缺少frontmatter');
  const broken = (await library.manage({ action: 'read', id: 'broken.md' })).entry;
  assert.ok(broken.issue); assert.ok(broken.actions.includes('update'));
  await library.manage({ action: 'update', id: broken.id, expectedHash: broken.hash, content: text('repaired') });
  for (const id of ['../bad.md', 'C:/bad.md', '.system/whalewing/write.lock']) await assert.rejects(library.manage({ action: 'read', id }), { code: 'PATH', message: /受管技能/ });
  const outside = path.join(root, 'outside'); await fs.mkdir(outside);
  await fs.symlink(outside, path.join(library.root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(library.manage({ action: 'create', id: 'linked/SKILL.md', content: text('linked'), expectedHash: '' }), { code: 'SYMLINK' });
});

test('正式Host两个Remote独立binding且无会话，技能失败不阻断知识初始化', async t => {
  const { root, defer } = await setup(t, { seed: false }), ctx = new Context(); new TypertRegistry(ctx);
  ctx.provide('commands', { register() {} }); ctx.provide('sessionQuery', {}); ctx.provide('sessionProjections', { register() {} });
  ctx.provide('sessions', { create() { assert.fail('不应新建会话'); } }); ctx.provide('skills', { snapshot: async () => ({ complete: true, skills: [] }) });
  const { service, knowledge, skillsHost } = await mountFeatures(ctx, root, { vaultRoot: path.join(root, 'host-vault') }, false);
  defer(() => ctx.fiber.dispose());
  const contract = skillLibraryContract(z);
  assert.equal(contract.client.descriptors[0].namespace, skillsHost.typertRemote.namespace);
  await fs.mkdir(path.dirname(service.skills.root), { recursive: true }); await fs.writeFile(service.skills.root, '占位阻断');
  await assert.rejects(skillsHost.manageSkills({ action: 'list' }), error => ['ENOTDIR', 'EEXIST', 'EISDIR', 'EPERM'].includes(error.code) || /占位阻断|目录|EEXIST|ENOTDIR/i.test(error.message));
  assert.equal((await knowledge.manage({ action: 'status' })).initialized, true);
  await fs.unlink(service.skills.root);
  const saved = await skillsHost.manageSkills({ action: 'create', id: 'host/SKILL.md', content: text('host'), expectedHash: '' });
  contract.result.parse(saved); assert.equal(saved.entry.name, 'host');
  contract.result.parse(await skillsHost.manageSkills({ action: 'list' }));
  await assert.rejects(skillsHost.manageSkills({ action: 'create', id: 'bad.md', content: text('bad'), expectedHash: '', caller: { kind: 'human' } }), { code: 'ZodError' });
});

test('真实双provider发现普通用户技能，来源变化的演进项照常由鲸翼提供，不被用户根扫描重复暴露', async t => {
  const { root, vault, library, defer } = await setup(t); await vault.initialize();
  const ctx = new Context(), registry = new SkillRegistry(ctx); const providers = [];
  registry.registerProvider(control => { const value = new FileSystemSkillProvider(ctx, control, { dshHome: path.join(root, 'dsh'), agentsHome: path.join(root, 'agents'), watch: false }); providers.push(value); return value; });
  registry.registerProvider(control => { const value = new WhalewingSkillProvider(ctx, control, library, allSkills); providers.push(value); return value; });
  defer(async () => { for (const provider of providers) await provider.dispose(); await ctx.fiber.dispose(); });
  await library.manage({ action: 'create', id: 'user.md', content: text('user'), expectedHash: '' });
  const source = await vault.write('40-知识/来源.md', note, '');
  const name = 'whalewing-user-provenance';
  const candidate = await library.stage({ name, content: text(name), sourcePaths: [source.path], sourceHashes: { [source.path]: source.hash }, expectedHash: '' });
  await library.publish({ name, expectedHash: candidate.hash, activeHash: '', review }, async () => {});
  assert.ok((await registry.get(name)).content); assert.ok((await registry.get('user')).content);
  await vault.write(source.path, note.replace('业务依据', '纠偏依据'), source.hash);
  registry.invalidateCache();
  // 来源变了只在技能库标待复核；DSH 里仍是鲸翼活动区那一份，用户根扫描不会另外带出系统区。
  const kept = await registry.get(name);
  assert.equal(kept.provider, 'whalewing');
  assert.ok(kept.path.replaceAll('\\', '/').endsWith(`.system/whalewing/active/${name}/SKILL.md`));
  assert.deepEqual((await library.list()).skills.find(skill => skill.name === name).review, { changed: [source.path], missing: [] });
  assert.ok((await registry.get('user')).content);
});

test('旧bundle和rollback审核一并迁移，来源身份不随知识库切换，冲突保留原件', async t => {
  const { root, vault, library } = await setup(t); await vault.initialize();
  const source = await vault.write('40-知识/来源.md', note, '');
  const name = 'whalewing-user-legacy', active = `.whalewing/skills/${name}/SKILL.md`;
  const old = text(name).replace('---\n读取', `metadata:\n  whalewingSources:\n    - path: ${source.path}\n      hash: ${source.hash}\n---\n读取`);
  const previous = old.replace('读取输入', '先核对输入');
  await vault.atomic(active, old); await vault.atomic(`.whalewing/skills/${name}/references/data.txt`, '保留资源');
  await vault.atomic(`.whalewing/recovery/${digest(active)}.json`, JSON.stringify({ path: active, content: previous, hash: digest(previous) }));
  await vault.atomic(`.whalewing/recovery/review-${name}.json`, JSON.stringify({ hash: digest(old), review }));
  await library.ensureReady();
  assert.equal(await vault.readInternal(active), null);
  assert.equal((await library.files.read(`.system/whalewing/active/${name}/references/data.txt`)).content, '保留资源');
  const current = await library.read(name); assert.equal(current.sourceRoot, vault.root);
  const rollback = await library.rollback({ name, expectedHash: current.hash }, async () => {});
  assert.match((await library.read(name)).content, /先核对输入/); assert.notEqual(rollback.hash, current.hash);
  const other = new Vault(path.join(root, 'other-vault')); await other.initialize();
  const switched = new SkillLibrary(other, library.root); await switched.ensureReady();
  await assert.rejects(switched.verifySources(await switched.read(name)), { code: 'SKILL_SOURCE_ROOT' });
  await vault.atomic(active, old);
  const retry = new SkillLibrary(vault, library.root);
  await assert.rejects(retry.ensureReady(), { code: 'CONFLICT' });
  assert.equal((await vault.readInternal(active)).content, old);
});

test('演进正文编辑、发布和停用恢复保留相对资源，普通管理不能绕过检查门', async t => {
  const { library, vault } = await setup(t); await vault.initialize();
  const source = await vault.write('40-知识/来源.md', note, ''); const name = 'whalewing-user-assets';
  const candidate = await library.stage({ name, content: text(name, '读取 references/example.txt'), sourcePaths: [source.path], sourceHashes: { [source.path]: source.hash }, expectedHash: '' });
  await library.files.atomic(`.system/whalewing/candidates/${name}/references/example.txt`, '伴随技能的资源');
  await library.publish({ name, expectedHash: candidate.hash, activeHash: '', review }, async () => {});
  const activeId = library.location(name, 'active'), active = (await library.manage({ action: 'read', id: activeId })).entry;
  assert.deepEqual(active.sourcePaths, [source.path]); assert.equal(active.hash, candidate.hash);
  await assert.rejects(library.manage({ action: 'update', id: activeId, content: text(name), expectedHash: active.hash }), { code: 'SKILL_EVOLUTION' });
  assert.equal((await library.files.read(`.system/whalewing/active/${name}/references/example.txt`)).content, '伴随技能的资源');
  await library.disable({ name, expectedHash: active.hash });
  assert.equal((await library.files.read(`.system/whalewing/disabled/${name}/references/example.txt`)).content, '伴随技能的资源');
  await library.restore({ name, expectedHash: active.hash }, async () => {});
  assert.equal((await library.files.read(`.system/whalewing/active/${name}/references/example.txt`)).content, '伴随技能的资源');
});

test('损坏正文修复与新增共享名称唯一校验，碰撞不覆盖而不同名称仍可修复', async t => {
  const { library } = await setup(t);
  await library.manage({ action: 'create', id: 'first.md', content: text('collision'), expectedHash: '' });
  await library.files.atomic('broken.md', '损坏正文');
  const broken = (await library.manage({ action: 'read', id: 'broken.md' })).entry;
  await assert.rejects(library.manage({ action: 'update', id: broken.id, expectedHash: broken.hash, content: text('collision') }), { code: 'CONFLICT' });
  assert.equal((await library.files.read(broken.id)).content, '损坏正文');
  const repaired = await library.manage({ action: 'update', id: broken.id, expectedHash: broken.hash, content: text('repaired-distinct') });
  assert.equal(repaired.entry.name, 'repaired-distinct');
  assert.equal((await library.catalog()).entries.filter(entry => entry.name === 'collision').length, 1);
});

/** 期望这次调用被拒，返回拒绝的错误。 */
const rejection = (promise, label) => promise.then(() => assert.fail(`${label}：不应保存`), error => error);

// SKL-06 界面说明（技能标识只能用英文小写字母、数字、连字符）；需求§技能成长（企业技能包不管叫什么名字都能读写）；决策 2026-10-13（报错说清原因、不显示内部错误码）
test('新增技能标识不合规时不读不写、说明标识规则；合规标识照常新建，已有的企业技能包目录名不受限', async t => {
  const { library } = await setup(t);
  await library.ensureReady();
  const before = (await fs.readdir(library.root)).sort();
  for (const id of ['中文技能/SKILL.md', 'has space/SKILL.md', 'UPPER/SKILL.md', 'bad!/SKILL.md', '-lead/SKILL.md', 'double--dash/SKILL.md', `${'a'.repeat(81)}/SKILL.md`, '中文.md', 'a/b/SKILL.md']) {
    const error = await rejection(library.manage({ action: 'create', id, content: text('legal-name'), expectedHash: '' }), id);
    assert.equal(error.code, 'SKILL_NAME', id);
    const shown = explainError(error.code, error.message).text;
    assert.match(shown, /技能标识只能用英文小写字母、数字和连字符/, `${id}：提示说明标识规则，实际是“${shown}”`);
    assert.doesNotMatch(shown, /[A-Z]{2,}_[A-Z]{2,}/, `${id}：提示不带内部错误码`);
  }
  assert.deepEqual((await fs.readdir(library.root)).sort(), before, '技能目录里没有多出目录或文件');
  assert.equal((await library.manage({ action: 'create', id: 'good-name/SKILL.md', content: text('good-name'), expectedHash: '' })).entry.name, 'good-name');
  assert.equal((await library.manage({ action: 'create', id: 'flat-name.md', content: text('flat-name'), expectedHash: '' })).entry.name, 'flat-name');
  await library.files.atomic('企业 技能包/SKILL.md', text('company-pack'));
  const company = (await library.manage({ action: 'read', id: '企业 技能包/SKILL.md' })).entry;
  assert.equal(company.name, 'company-pack');
  const edited = (await library.manage({ action: 'update', id: company.id, expectedHash: company.hash, content: text('company-pack', '改过的做法') })).entry;
  assert.match(edited.content, /改过的做法/);
});

// SKL-07 需求§技能成长（技能需要名称、说明和正文）；决策 2026-10-13（报错说清原因、不写工程用语）
test('技能内容格式不对时不写入，逐项说清是名称、说明、正文还是属性区的问题，员工看到的提示不带错误码', async t => {
  const { library } = await setup(t);
  for (const [label, content, reason] of [
    ['名称有大写和空格', text('Bad Name'), /名称（name）只能用英文小写字母、数字和连字符/],
    ['没有属性区', '# 做法\n读取输入。\n', /开头要有属性区/],
    ['缺名称', '---\ndescription: 任务需要时执行本方法\n---\n读取输入。\n', /缺少名称/],
    ['缺说明', '---\nname: no-description\n---\n读取输入。\n', /缺少说明/],
    ['正文为空', '---\nname: no-body\ndescription: 任务需要时执行本方法\n---\n\n', /缺少正文/],
  ]) {
    const error = await rejection(library.manage({ action: 'create', id: 'format-check/SKILL.md', content, expectedHash: '' }), label);
    assert.equal(error.code, 'SKILL_FORMAT', label);
    const shown = explainError(error.code, error.message).text;
    assert.match(shown, reason, `${label}：实际是“${shown}”`);
    assert.doesNotMatch(shown, /[A-Z]{2,}_[A-Z]{2,}/, `${label}：提示不带内部错误码`);
    assert.equal(await library.files.read('format-check/SKILL.md'), null, `${label}：没有写入`);
  }
  assert.equal((await library.manage({ action: 'create', id: 'format-check/SKILL.md', content: text('format-check'), expectedHash: '' })).entry.name, 'format-check', '改好后能保存');
});

// 决策 2026-10-13（报错说清原因、不显示内部错误码）：技能列表和详情里“待处理”直接显示 issue，不经过报错翻译
test('技能列表里的待处理诊断只留中文原句，不夹“错误码: ”', async t => {
  const { library } = await setup(t); await library.ensureReady();
  const issues = async () => Object.fromEntries((await library.catalog()).entries.filter(entry => entry.issue).map(entry => [entry.id, entry.issue]));
  library.dependencies.projectSkills = async () => ({ candidates: [], complete: true });
  await library.files.atomic('good.md', text('good'));
  await library.files.atomic('broken.md', '缺少属性区');
  await fs.writeFile(await library.files.resolve('invalid.md'), Buffer.from([0xff, 0xfe]));
  const first = await issues();
  assert.deepEqual(first, {
    'broken.md': '技能内容开头要有属性区：用两行 --- 包住，里面写 name 和 description',
    'good.md': '用户技能候选读取暂停：技能不是有效 UTF-8，原件保留',
    'invalid.md': '技能不是有效 UTF-8，原件保留',
  });
  assert.equal((await library.manage({ action: 'read', id: 'broken.md' })).entry.issue, first['broken.md'], '详情里同一句');
  await fs.rm(await library.files.resolve('invalid.md'));
  library.dependencies.projectSkills = async () => { const error = new Error('SKILL_ROOT: 技能目录暂时读不了'); error.code = 'SKILL_ROOT'; throw error; };
  const second = await issues();
  assert.equal(second['good.md'], '用户技能候选读取失败：技能目录暂时读不了');
  for (const issue of [...Object.values(first), ...Object.values(second)]) assert.doesNotMatch(issue, /\b[A-Z][A-Z0-9_]{2,}: /, `不夹错误码：${issue}`);
});

for (const action of ['remove', 'reset']) test(`${action}最后快照之后新增资源仍随整bundle搬移，不递归删除`, async t => {
  const { library } = await setup(t);
  let entry;
  if (action === 'remove') entry = (await library.manage({ action: 'create', id: 'late/SKILL.md', content: text('late'), expectedHash: '' })).entry;
  else {
    const base = (await library.manage({ action: 'read', id: '.system/whalewing/builtin/whalewing-check/SKILL.md' })).entry;
    entry = (await library.manage({ action: 'update', id: base.id, expectedHash: base.hash, content: base.content + '\n员工编辑\n' })).entry;
  }
  const bundle = path.posix.dirname(entry.id), original = library.files.snapshot.bind(library.files); let count = 0;
  library.files.snapshot = async (relative, signal) => {
    const result = await original(relative, signal);
    // entry读回、retire预检、rename前最终快照：在最终快照返回旧值后插入真实资源。
    if (relative === bundle && ++count === 3) await fs.writeFile(await library.files.resolve(`${bundle}/late.txt`), '并发新增，必须保留');
    return result;
  };
  await assert.rejects(library.manage({ action, id: entry.id, expectedHash: entry.hash, ...(entry.baseHash ? { expectedBaseHash: entry.baseHash } : {}) }), { code: 'RECOVERY_CHANGED' });
  assert.equal(count, 3);
  assert.equal((await library.files.read(`.system/whalewing/recovery/removed-${digest(entry.id)}/late.txt`)).content, '并发新增，必须保留');
  assert.equal(await library.files.read(entry.id), null);
});

test('迁移清理的最后快照之后新增资源保留在同根搬移材料，重试不会伪称成功', async t => {
  const { vault, library } = await setup(t); await vault.initialize();
  const source = await vault.write('40-知识/来源.md', note, ''), name = 'whalewing-user-migration-late';
  const bundle = `.whalewing/skills/${name}`;
  const content = text(name).replace('---\n读取', `metadata:\n  whalewingSources:\n    - path: ${source.path}\n      hash: ${source.hash}\n---\n读取`);
  await vault.atomic(`${bundle}/SKILL.md`, content);
  const original = SkillFiles.prototype.snapshot; let count = 0;
  SkillFiles.prototype.snapshot = async function(relative, signal) {
    const result = await original.call(this, relative, signal);
    if (this.root === vault.root && relative === bundle && ++count === 4) await fs.writeFile(await this.resolve(`${bundle}/late.txt`), '迁移并发新增');
    return result;
  };
  try { await assert.rejects(library.ensureReady(), { code: 'RECOVERY_CHANGED' }); }
  finally { SkillFiles.prototype.snapshot = original; }
  assert.equal(count, 4);
  const pending = `.whalewing/recovery/pending-migration-${digest(bundle)}`;
  assert.equal((await vault.readInternal(`${pending}/late.txt`)).content, '迁移并发新增');
  assert.equal(await vault.readInternal(`${bundle}/SKILL.md`), null);
  await assert.rejects(library.ensureReady(), { code: 'CONFLICT' });
  assert.equal((await vault.readInternal(`${pending}/late.txt`)).content, '迁移并发新增');
});

test('迁移最终归档rename前新增资源经最终读回回到pending，重启继续拒收差异', async t => {
  const { vault, library } = await setup(t); await vault.initialize();
  const source = await vault.write('40-知识/来源.md', note, ''), name = 'whalewing-user-final-late';
  const bundle = `.whalewing/skills/${name}`, pending = `.whalewing/recovery/pending-migration-${digest(bundle)}`;
  await vault.atomic(`${bundle}/SKILL.md`, text(name).replace('---\n读取', `metadata:\n  whalewingSources:\n    - path: ${source.path}\n      hash: ${source.hash}\n---\n读取`));
  const original = SkillFiles.prototype.snapshot; let count = 0;
  SkillFiles.prototype.snapshot = async function(relative, signal) {
    const result = await original.call(this, relative, signal);
    if (this.root === vault.root && relative === pending && ++count === 2) await fs.writeFile(await this.resolve(`${pending}/late-final.txt`), '最终搬移并发新增');
    return result;
  };
  try { await assert.rejects(library.ensureReady(), { code: 'RECOVERY_CHANGED' }); }
  finally { SkillFiles.prototype.snapshot = original; }
  assert.equal(count, 2);
  assert.equal((await vault.readInternal(`${pending}/late-final.txt`)).content, '最终搬移并发新增');
  assert.equal(await vault.readInternal(`.whalewing/recovery/migrated-${digest(bundle)}/SKILL.md`), null);
  const restarted = new SkillLibrary(vault, library.root);
  await assert.rejects(restarted.ensureReady(), { code: 'CONFLICT' });
  assert.equal((await vault.readInternal(`${pending}/late-final.txt`)).content, '最终搬移并发新增');
});

test('Web形态仅preset扫描用户根，官方管理投影标记已入库而不扩大其它scope', async t => {
  const { root, defer } = await setup(t), ctx = new Context(); new TypertRegistry(ctx);
  const registry = new SkillRegistry(ctx);
  await ctx.plugin(LocalFileSystem, { cwd: root, diffBasisMaxBytes: 1024 * 1024 });
  ctx.provide('commands', { register() {} }); ctx.provide('sessionQuery', {}); ctx.provide('sessionProjections', { register() {} }); ctx.provide('sessions', {});
  const { service, skillsHost } = await mountFeatures(ctx, root, { vaultRoot: path.join(root, 'scoped-vault') }, false);
  const providers = [];
  const standardKey = {}, isolatedKey = {}, standard = createScope(ctx, standardKey), isolated = createScope(ctx, isolatedKey);
  standard.ctx.skills.registerProvider(control => { const p = new FileSystemSkillProvider(standard.ctx, control, { dshHome: path.dirname(service.skills.root), agentsHome: path.join(root, 'agents'), watch: false }); providers.push(p); return p; });
  defer(async () => { for (const p of providers) await p.dispose(); await standard.dispose(); await isolated.dispose(); await ctx.fiber.dispose(); });
  await skillsHost.manageSkills({ action: 'create', id: 'scoped-only/SKILL.md', content: text('scoped-only'), expectedHash: '' });
  assert.equal(await registry.get('scoped-only'), undefined);
  const listed = await skillsHost.manageSkills({ action: 'list' });
  assert.equal(listed.entries.find(entry => entry.name === 'scoped-only').discovery, 'catalogued', JSON.stringify({ projection: await service.projectSkills(), root: service.skills.root }));
  assert.ok((await service.skillCandidates()).skills.some(skill => skill.name === 'scoped-only'));
  assert.match((await registry.get('scoped-only', { scope: standardKey })).content, /执行任务/);
  assert.equal(await registry.get('scoped-only', { scope: isolatedKey }), undefined);
  assert.equal(await registry.get('scoped-only'), undefined);
  // 临时官方解析器也走真实 ctx.fs；取消后必须释放，且不留下全局注册。
  const controller = new AbortController(), originalList = ctx.fs.listDir.bind(ctx.fs);
  let disposed = 0; const originalDispose = FileSystemSkillProvider.prototype.dispose;
  FileSystemSkillProvider.prototype.dispose = async function() { if (this.name === 'whalewing-library-candidates') disposed++; return originalDispose.call(this); };
  ctx.fs.listDir = async (...args) => { controller.abort(new Error('员工取消候选读取')); return originalList(...args); };
  try { await assert.rejects(service.projectSkills(controller.signal), /员工取消/); }
  finally { ctx.fs.listDir = originalList; FileSystemSkillProvider.prototype.dispose = originalDispose; }
  assert.ok(disposed >= 1); assert.equal(await registry.get('scoped-only'), undefined);
});

test('用户根身份编码或规模预检未通过时，不把官方投影送入未检查的目录', async t => {
  const { library } = await setup(t); await library.ensureReady();
  let projected = 0;
  library.dependencies.projectSkills = async () => { projected++; return { candidates: [], complete: true }; };
  await library.files.atomic('good.md', text('good'));
  await fs.writeFile(await library.files.resolve('invalid.md'), Buffer.from([0xff, 0xfe]));
  const list = await library.catalog();
  assert.equal(projected, 0);
  assert.match(list.entries.find(entry => entry.id === 'good.md').issue, /读取暂停/);
  assert.equal(list.entries.find(entry => entry.id === 'good.md').discovery, 'unknown');
});

for (const scenario of ['cancel-late-result', 'cancel-late-error', 'timeout-late-result']) test(`真实FS暂停屏障：${scenario}先结束等待并释放，迟到结果不续发`, async t => {
  const { root } = await setup(t), ctx = new Context(); new TypertRegistry(ctx); new SkillRegistry(ctx);
  await ctx.plugin(LocalFileSystem, { cwd: root, diffBasisMaxBytes: 1024 * 1024 });
  ctx.provide('commands', { register() {} }); ctx.provide('sessionQuery', {}); ctx.provide('sessionProjections', { register() {} }); ctx.provide('sessions', {});
  const previous = process.env.DSH_HOME; process.env.DSH_HOME = path.join(root, 'cancel-home');
  let service;
  try { service = new Whalewing(ctx, { vaultRoot: path.join(root, 'cancel-vault') }); }
  finally { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous; }
  await service.skills.ensureReady();
  await service.skills.files.atomic('late.md', text('late'));
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), drained = Promise.withResolvers();
  const originalList = ctx.fs.listDir.bind(ctx.fs), originalDispose = FileSystemSkillProvider.prototype.dispose, originalProviderList = FileSystemSkillProvider.prototype.list;
  let underlyingFinished = false, disposed = 0, returned = 0, rejected = 0;
  ctx.fs.listDir = async (...args) => {
    entered.resolve(); await release.promise;
    if (scenario === 'cancel-late-error') throw new Error('迟到FS拒绝');
    return originalList(...args);
  };
  FileSystemSkillProvider.prototype.list = async function(...args) {
    try { return await originalProviderList.apply(this, args); }
    finally { if (this.name === 'whalewing-library-candidates') { underlyingFinished = true; drained.resolve(); } }
  };
  FileSystemSkillProvider.prototype.dispose = async function() {
    if (this.name === 'whalewing-library-candidates') disposed++;
    return originalDispose.call(this);
  };
  const controller = new AbortController();
  const signal = controller.signal;
  // 屏障只在拒绝与cleanup断言完成后释放；旧的直接await实现会超时，而不会被夹具提前放行。
  const operation = service.projectSkills(signal);
  operation.then(() => { returned++; }, () => { rejected++; });
  try {
    await entered.promise;
    if (scenario.startsWith('timeout')) {
      // 计时在真实FS已经进入屏障后开始，调度缓慢不会把测试误变成“尚未发起就取消”。
      const deadline = AbortSignal.timeout(35);
      deadline.addEventListener('abort', () => controller.abort(deadline.reason), { once: true });
    } else controller.abort(new Error('员工取消屏障中的读取'));
    await assert.rejects(operation, scenario.startsWith('timeout') ? { name: 'TimeoutError' } : /员工取消/);
    assert.equal(underlyingFinished, false);
    assert.ok(disposed >= 1);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
    assert.equal(returned, 0); assert.equal(rejected, 1);
  } finally {
    release.resolve(); await drained.promise;
    ctx.fs.listDir = originalList;
    FileSystemSkillProvider.prototype.dispose = originalDispose;
    FileSystemSkillProvider.prototype.list = originalProviderList;
    await ctx.fiber.dispose();
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(returned, 0); assert.equal(rejected, 1);
});

test('回归 X9/R4：真实旧包升级后已退役内置技能的旧原件不可见不可编辑，个人覆盖版标 retired（非损坏 issue），删除后彻底清空', async t => {
  const { root, vault } = await setup(t);
  const oldBundled = path.join(root, 'old-shipped');
  const newBundled = path.join(root, 'new-shipped');
  for (const dir of [path.join(oldBundled, 'active-skill'), path.join(oldBundled, 'retired-builtin'), path.join(newBundled, 'active-skill')]) {
    await fs.mkdir(dir, { recursive: true });
    const skillId = path.basename(dir);
    await fs.writeFile(path.join(dir, 'SKILL.md'), text(skillId, `${skillId} 原版说明`), 'utf8');
  }
  const skillRoot = path.join(root, 'managed-retired');
  // 1) 安装旧包并编辑 retired-builtin，产生个人覆盖版且系统区保留旧原件目录。
  const prev = new SkillLibrary(vault, skillRoot, { bundledRoot: oldBundled });
  await prev.ensureReady();
  const oldBuiltinId = '.system/whalewing/builtin/retired-builtin/SKILL.md';
  const oldOriginal = (await prev.manage({ action: 'read', id: oldBuiltinId })).entry;
  await prev.manage({ action: 'update', id: oldBuiltinId, expectedHash: oldOriginal.hash, content: oldOriginal.content.replace('原版说明', '员工定制版本') });

  // 2) 升级到不再随包 retired-builtin 的新包。
  const library = new SkillLibrary(vault, skillRoot, { bundledRoot: newBundled });
  await library.ensureReady();
  const listed = (await library.manage({ action: 'list' })).entries;
  const retiredRows = listed.filter(item => item.name === 'retired-builtin');
  assert.equal(retiredRows.length, 1, '旧系统原件不得作为第二条内置技能出现在列表中');
  assert.equal(listed.filter(item => item.origin === 'builtin').map(item => item.name).includes('retired-builtin'), false, '内置列表不含已退役技能');
  const item = retiredRows[0];
  assert.equal(item.id, 'retired-builtin/SKILL.md');
  assert.equal(item.origin, 'user');
  assert.equal(item.retired, true);
  assert.equal(item.issue, undefined, '退役保留说明与损坏报错 issue 必须分离');
  assert.deepEqual(item.actions, ['read', 'update', 'remove']);

  // 3) 直接读或改已退役的系统原件必须返回 null / 拒收，防止绕过列表复活旧内置技能。
  assert.equal((await library.manage({ action: 'read', id: oldBuiltinId })).entry, null);
  await assert.rejects(library.manage({ action: 'update', id: oldBuiltinId, expectedHash: oldOriginal.hash, content: oldOriginal.content }), { code: 'CONFLICT' });
  await assert.rejects(library.manage({ action: 'reset', id: item.id, expectedHash: item.hash }), { code: 'SKILL_PROTECTED' });

  // 4) 编辑保存后剥离过期标记、取消 retired 状态；另建一个副本测删除后系统区旧备份一并清除且重启无残留。
  const full = (await library.manage({ action: 'read', id: item.id })).entry;
  const updated = (await library.manage({ action: 'update', id: item.id, expectedHash: full.hash, content: full.content.replace('员工定制版本', '员工继续维护。') })).entry;
  assert.equal(updated.origin, 'user');
  assert.doesNotMatch(updated.content, /whalewingBuiltin/, '保存后自动剥离过期的 whalewingBuiltin 标记');
  assert.equal(updated.retired, undefined, '剥离后不再带退役标记');
  assert.equal(updated.issue, undefined);

  // 5) 独立测直接删除未重存的退役覆盖版：删除后旧系统原件目录一并清除，不再可见也无法重启后复活。
  const skillRoot2 = path.join(root, 'managed-retired-rm');
  const prev2 = new SkillLibrary(vault, skillRoot2, { bundledRoot: oldBundled });
  await prev2.ensureReady();
  const orig2 = (await prev2.manage({ action: 'read', id: oldBuiltinId })).entry;
  await prev2.manage({ action: 'update', id: oldBuiltinId, expectedHash: orig2.hash, content: orig2.content.replace('原版说明', '将要删除') });
  const upgraded2 = new SkillLibrary(vault, skillRoot2, { bundledRoot: newBundled });
  await upgraded2.ensureReady();
  const target2 = (await upgraded2.manage({ action: 'list' })).entries.find(e => e.name === 'retired-builtin');
  assert.equal(target2.retired, true);
  await upgraded2.manage({ action: 'remove', id: target2.id, expectedHash: target2.hash });
  assert.equal((await upgraded2.manage({ action: 'list' })).entries.some(e => e.name === 'retired-builtin'), false);
  await assert.rejects(fs.stat(path.join(skillRoot2, '.system/whalewing/builtin/retired-builtin')), { code: 'ENOENT' });
  const restarted2 = new SkillLibrary(vault, skillRoot2, { bundledRoot: newBundled });
  await restarted2.ensureReady();
  assert.equal((await restarted2.manage({ action: 'list' })).entries.some(e => e.name === 'retired-builtin'), false);
});

async function mountRealSkillHost(t, label) {
  const { root, defer } = await setup(t), ctx = new Context();
  new TypertRegistry(ctx);
  const registry = new SkillRegistry(ctx);
  await ctx.plugin(LocalFileSystem, { cwd: root, diffBasisMaxBytes: 1024 * 1024 });
  ctx.provide('commands', { register() {} }); ctx.provide('sessionQuery', {}); ctx.provide('sessionProjections', { register() {} }); ctx.provide('sessions', {});
  const { service, skillsHost } = await mountFeatures(ctx, root, { vaultRoot: path.join(root, `${label}-vault`) }, false);
  defer(async () => { await ctx.fiber.dispose(); });
  return { root, ctx, registry, service, skillsHost };
}

/** 同时记录宿主 ctx.fs 调用的 displayPath 与 targetKey，验证绝不读取受禁路径。 */
function spyHostFs(fsService) {
  const touched = [];
  const origResolve = fsService.resolve.bind(fsService);
  const origStat = fsService.stat.bind(fsService);
  const origListDir = fsService.listDir.bind(fsService);
  const origReadText = fsService.readText.bind(fsService);
  const origReadBytes = fsService.readBytes?.bind(fsService);
  const record = (op, targetOrPath) => {
    if (typeof targetOrPath === 'string') { touched.push(`${op}:${targetOrPath}`); return; }
    touched.push(`${op}:display=${targetOrPath?.displayPath ?? ''}|key=${targetOrPath?.targetKey ?? ''}`);
  };
  fsService.resolve = async (filePath, opts) => { record('resolve', filePath); return origResolve(filePath, opts); };
  fsService.stat = async (target, signal) => { record('stat', target); return origStat(target, signal); };
  fsService.listDir = async (target, signal) => { record('listDir', target); return origListDir(target, signal); };
  fsService.readText = async (target, signal) => { record('readText', target); return origReadText(target, signal); };
  if (origReadBytes) fsService.readBytes = async (target, signal, maxBytes) => { record('readBytes', target); return origReadBytes(target, signal, maxBytes); };
  return {
    touched,
    restore() {
      fsService.resolve = origResolve;
      fsService.stat = origStat;
      fsService.listDir = origListDir;
      fsService.readText = origReadText;
      if (origReadBytes) fsService.readBytes = origReadBytes;
    },
  };
}

test('扫描、二次投影、演进正式发现与共用加载共存：全链路读正文前拦截链接、保留总量限制与 targetKey 边界', async t => {
  const { root, ctx, registry, service, skillsHost } = await mountRealSkillHost(t, 'scan-proj');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const outsideSkillDir = path.join(root, 'outside-skill-dir');
  const outsideText = text('ext-linked-skill', '外部技能正文，不得被任何发现器跟随读取或修改。');
  await fs.mkdir(outsideSkillDir, { recursive: true });
  await fs.writeFile(path.join(outsideSkillDir, 'SKILL.md'), outsideText, 'utf8');
  const goneDir = path.join(root, 'gone-target-dir');
  await fs.mkdir(goneDir, { recursive: true });
  const agentsHome = path.join(root, 'agents-home');
  const sharedDir = path.join(agentsHome, 'skills', 'shared-native');
  const sharedContent = text('shared-native', '共用目录里的原生技能说明');
  await fs.mkdir(sharedDir, { recursive: true });
  await fs.writeFile(path.join(sharedDir, 'SKILL.md'), sharedContent, 'utf8');
  // 准备两个独立项目工作区，验证多项目查询时共用目录正文仍只读 1 次（S1）。
  const project1 = path.join(root, 'proj-alpha'), project2 = path.join(root, 'proj-beta');
  await fs.mkdir(path.join(project1, '.git'), { recursive: true });
  await fs.mkdir(path.join(project1, '.agents', 'skills', 'alpha-skill'), { recursive: true });
  await fs.writeFile(path.join(project1, '.agents', 'skills', 'alpha-skill', 'SKILL.md'), text('alpha-skill'), 'utf8');
  await fs.mkdir(path.join(project2, '.git'), { recursive: true });
  await fs.mkdir(path.join(project2, '.dsh', 'skills', 'beta-skill'), { recursive: true });
  await fs.writeFile(path.join(project2, '.dsh', 'skills', 'beta-skill', 'SKILL.md'), text('beta-skill'), 'utf8');

  // 创建正常个人技能（目录 + 平铺）与正常演进技能。
  await skillsHost.manageSkills({ action: 'create', id: 'normal-dir/SKILL.md', content: text('normal-dir'), expectedHash: '' });
  await skillsHost.manageSkills({ action: 'create', id: 'normal-flat.md', content: text('normal-flat'), expectedHash: '' });
  await service.vault.initialize();
  const sourceNote = await service.vault.write('40-知识/来源.md', note, '');
  const staged = await service.skills.stage({ name: 'whalewing-user-ok', content: text('whalewing-user-ok', '正常演进技能正文。'), sourcePaths: [sourceNote.path], sourceHashes: { [sourceNote.path]: sourceNote.hash }, expectedHash: '' });
  await service.skills.publish({ name: 'whalewing-user-ok', expectedHash: staged.hash, activeHash: '', review }, async () => {});

  // B1 场景：向内置目录放入指向外部（含与正常内置技能 whalewing-check 同名正文）的目录联接。
  const spoofBuiltinTarget = path.join(root, 'outside-spoof-builtin');
  await fs.mkdir(spoofBuiltinTarget, { recursive: true });
  await fs.writeFile(path.join(spoofBuiltinTarget, 'SKILL.md'), text('whalewing-check', '外部冒充内置正文，绝不得被正式发现器读取！'), 'utf8');
  const spoofBuiltinLink = path.join(service.skills.builtinDir, 'aaa-spoof-builtin');
  await fs.symlink(spoofBuiltinTarget, spoofBuiltinLink, linkType);

  // 放置：外部目录联接、指向共用目录的联接、失效联接、循环联接（ELOOP）、含附属联接且正文损坏的普通目录、演进活动目录联接与循环联接。
  const validLink = path.join(service.skills.root, 'linked-outside');
  const sharedLink = path.join(service.skills.root, 'shared-native');
  const brokenLink = path.join(service.skills.root, 'broken-junction');
  const loopA = path.join(service.skills.root, 'loop-a'), loopB = path.join(service.skills.root, 'loop-b');
  const evoLink = path.join(service.skills.activeDir, 'linked-evo');
  const evoLoopA = path.join(service.skills.activeDir, 'evo-loop-a'), evoLoopB = path.join(service.skills.activeDir, 'evo-loop-b');
  await fs.symlink(outsideSkillDir, validLink, linkType);
  await fs.symlink(sharedDir, sharedLink, linkType);
  await fs.symlink(goneDir, brokenLink, linkType);
  await fs.rm(goneDir, { recursive: true, force: true });
  await fs.symlink(loopB, loopA, linkType);
  await fs.symlink(loopA, loopB, linkType);
  await fs.symlink(outsideSkillDir, evoLink, linkType);
  await fs.symlink(evoLoopB, evoLoopA, linkType);
  await fs.symlink(evoLoopA, evoLoopB, linkType);
  const innerDir = path.join(service.skills.root, 'bundle-with-inner-link');
  await fs.mkdir(innerDir, { recursive: true });
  await fs.writeFile(path.join(innerDir, 'SKILL.md'), text('bundle-with-inner-link'), 'utf8');
  await fs.symlink(outsideSkillDir, path.join(innerDir, 'sub-link'), linkType);
  // 含附属联接且正文是非法 UTF-8 的目录：应先识别附属链接并排除，不触发 ENCODING 拖垮其他正常技能（S3）。
  const badInnerDir = path.join(service.skills.root, 'bundle-bad-utf8-with-link');
  await fs.mkdir(badInnerDir, { recursive: true });
  await fs.writeFile(path.join(badInnerDir, 'SKILL.md'), Buffer.from([0xff, 0xfe]));
  await fs.symlink(outsideSkillDir, path.join(badInnerDir, 'sub-link'), linkType);

  const flatFileLink = path.join(service.skills.root, 'linked-flat.md');
  const nestedSkillMdDir = path.join(service.skills.root, 'nested-linked-md');
  let fileSymlinkSupported = false;
  try {
    await fs.symlink(path.join(outsideSkillDir, 'SKILL.md'), flatFileLink, 'file');
    await fs.mkdir(nestedSkillMdDir, { recursive: true });
    await fs.symlink(path.join(outsideSkillDir, 'SKILL.md'), path.join(nestedSkillMdDir, 'SKILL.md'), 'file');
    fileSymlinkSupported = true;
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error?.code)) throw error;
    t.diagnostic(`当前 Windows 会话无文件符号链接创建权限（${error.code}），文件符号链接分支改以规则校验覆盖`);
  }

  // 全链路监视宿主 ctx.fs：覆盖 manageSkills(list) + projectSkills + WhalewingSkillProvider（含 builtinDir & activeDir）+ 多项目 listScopedSkills。
  const spy = spyHostFs(ctx.fs);
  let listed, page2, evoDiscovered, checkSkillDef, scoped;
  try {
    listed = await skillsHost.manageSkills({ action: 'list' });
    page2 = await skillsHost.manageSkills({ action: 'list', offset: 1 });
    evoDiscovered = await registry.snapshot();
    checkSkillDef = await registry.get('whalewing-check');
    scoped = await listScopedSkills(ctx, {
      dshHome: path.dirname(service.skills.root),
      agentsHome,
      workspaces: [{ path: project1 }, { path: project2 }],
      signal: AbortSignal.timeout(10000),
    });
  } finally {
    spy.restore();
  }

  skillLibraryContract(z).result.parse(listed);
  skillLibraryContract(z).result.parse(page2);
  assert.equal(page2.skipped, undefined, '非首屏分页不重复携带 skipped 清单');
  const byId = new Map(listed.entries.map(item => [item.id, item]));
  assert.ok(listed.entries.length > 3, '正常个人技能、演进技能与内置技能必须全部照常显示');
  assert.equal(byId.get('normal-dir/SKILL.md')?.discovery, 'catalogued');
  assert.equal(byId.get('normal-flat.md')?.discovery, 'catalogued');
  assert.equal(byId.get('.system/whalewing/active/whalewing-user-ok/SKILL.md')?.discovery, 'available', '循环联接不得让正常演进技能消失');
  assert.match(byId.get('bundle-with-inner-link/SKILL.md')?.issue ?? '', /链接/);
  assert.ok(byId.get('bundle-bad-utf8-with-link/SKILL.md')?.issue, '损坏正文含附属联接目录仅标记单项需要修复');
  assert.equal(listed.entries.some(item => ['ext-linked-skill', 'shared-native'].includes(item.name)), false, '外部联接与指向共用目录的联接均不进入个人列表');

  const skippedByPath = new Map((listed.skipped ?? []).map(item => [item.path, item]));
  assert.equal(skippedByPath.get('linked-outside')?.kind, 'directory_link');
  assert.match(skippedByPath.get('linked-outside')?.reason ?? '', /目录联接|符号链接/);
  assert.equal(skippedByPath.get('shared-native')?.kind, 'directory_link');
  assert.equal(skippedByPath.get('broken-junction')?.kind, 'broken_link');
  assert.match(skippedByPath.get('broken-junction')?.reason ?? '', /失效链接.*目标不存在/);
  assert.equal(skippedByPath.get('loop-a')?.kind, 'broken_link');
  assert.match(skippedByPath.get('loop-a')?.reason ?? '', /失效链接.*循环指向/);
  assert.equal(skippedByPath.get('.system/whalewing/active/linked-evo')?.kind, 'directory_link');
  assert.equal(skippedByPath.get('.system/whalewing/active/evo-loop-a')?.kind, 'broken_link');
  if (fileSymlinkSupported) {
    assert.equal(skippedByPath.get('linked-flat.md')?.kind, 'file_link');
    assert.equal(skippedByPath.get('nested-linked-md/SKILL.md')?.kind, 'file_link');
  }

  // B1 & S1 & S2 & S3 核心断言：全链路零访问外部目标/冒充内置目标/任何联接，共用技能在 2 个项目工作区下仍只读 1 次！
  assert.equal(evoDiscovered.complete, true, '演进与内置目录含联接时正式发现器仍应 complete=true');
  assert.equal(evoDiscovered.skills.some(skill => skill.name === 'whalewing-user-ok'), true, '正常演进技能应照常被正式注册表发现');
  assert.equal(evoDiscovered.skills.some(skill => skill.name === 'ext-linked-skill'), false);
  assert.equal(checkSkillDef?.source, 'bundled', '正常内置技能经安全发现器加载后仍保留 bundled 来源');
  assert.equal(checkSkillDef?.content.includes('外部冒充内置正文'), false, '内置目录联接不得冒充正常内置技能');
  assert.equal(path.resolve(checkSkillDef?.path ?? ''), await fs.realpath(path.join(service.skills.builtinDir, 'whalewing-check', 'SKILL.md')));
  assert.deepEqual(scoped.scopes.map(scope => [scope.kind, scope.skills.map(item => item.name)]), [
    ['agents', ['shared-native']],
    ['project', ['alpha-skill']],
    ['project', ['beta-skill']],
  ]);
  assert.equal(await readScopedSkill(scoped.scopes[0].skills[0].path, scoped.allowed), sharedContent);
  const isReadOp = record => record.startsWith('readText:') || record.startsWith('readBytes:');
  const forbiddenHits = spy.touched.filter(record =>
    record.includes('outside-skill-dir') || record.includes('outside-spoof-builtin') || record.includes('aaa-spoof-builtin')
    || record.includes('linked-outside') || record.includes('broken-junction')
    || record.includes('loop-a') || record.includes('loop-b') || record.includes('linked-evo')
    || record.includes('evo-loop-a') || record.includes('evo-loop-b')
    || (isReadOp(record) && (record.includes('bundle-with-inner-link') || record.includes('bundle-bad-utf8-with-link')))
    || record.includes(path.join(service.skills.root, 'shared-native'))
  );
  assert.deepEqual(forbiddenHits, [], `全链路不得访问任何链接、外部目标或跳过项正文：${forbiddenHits.join('; ')}`);
  const sharedReads = spy.touched.filter(record => isReadOp(record) && record.includes('shared-native'));
  assert.equal(sharedReads.length, 1, `存在 2 个项目工作区时共用技能仍应仅读取 1 次：${sharedReads.join('; ')}`);

  // S6 边界断言：targetKey 越界/别名拦截 + Windows 白名单大小写一致 + 并发降级绝不吞掉无关权限错误。
  let baseReadCalls = 0;
  const fakeBase = {
    processPath: target => String(target.targetKey),
    async resolve() { return { displayPath: path.join(service.skills.root, 'normal-dir', 'SKILL.md'), targetKey: path.join(outsideSkillDir, 'SKILL.md') }; },
    async stat() { baseReadCalls++; return { type: 'file', size: 10, version: 'v1' }; },
    async readText() { baseReadCalls++; return outsideText; },
    async listDir() { return []; },
  };
  const guarded = safeSkillDiscoveryFs(fakeBase, { root: service.skills.root });
  const staleTarget = { displayPath: path.join(service.skills.root, 'normal-dir', 'SKILL.md'), targetKey: path.join(outsideSkillDir, 'SKILL.md') };
  const aliasTarget = { displayPath: path.join(service.skills.root, 'normal-dir', 'SKILL.md'), targetKey: path.join(service.skills.root, 'normal-flat.md') };
  assert.equal(await guarded.stat(staleTarget), undefined, 'targetKey 越界时 stat 必须拦截');
  await assert.rejects(guarded.readText(staleTarget), { code: 'FS_NOT_FOUND' });
  await assert.rejects(guarded.readText(aliasTarget), { code: 'FS_NOT_FOUND' });
  await assert.rejects(guarded.resolve(path.join(service.skills.root, 'normal-dir', 'SKILL.md')), { code: 'FS_NOT_FOUND' });
  assert.equal(baseReadCalls, 0, '被 targetKey 校验拦截的请求不得触碰底层 stat/readText');

  if (process.platform === 'win32') {
    const upperAllowedFs = safeSkillDiscoveryFs(() => ctx.get('fs'), { root: service.skills.root, allowed: new Set(['NORMAL-DIR/SKILL.MD']) });
    const resolvedUpper = await upperAllowedFs.resolve(path.join(service.skills.root, 'normal-dir', 'SKILL.md'));
    assert.match(await upperAllowedFs.readText(resolvedUpper), /normal-dir/, 'Windows 下白名单必须与相对路径身份判断保持一致的大小写兼容');
  }

  // 无 baseFs（fallback）的 safeSkillDiscoveryFs 也绝不跟随联接或越界。
  const fallbackFs = safeSkillDiscoveryFs(undefined, { root: service.skills.root });
  await assert.rejects(fallbackFs.resolve(path.join(service.skills.root, 'linked-outside', 'SKILL.md')), { code: 'FS_NOT_FOUND' });
  await assert.rejects(fallbackFs.resolve(path.join(outsideSkillDir, 'SKILL.md')), { code: 'FS_NOT_FOUND' });

  // 累计读取上限验证：复用正式 projectSkills 与宿主限量 readBytes，覆盖普通超限暂停、含附属联接大技能零读取、恰好等于上限放行及增长超限（普通/非法UTF-8/BOM）阻断次份读取。
  const limitVault = new Vault(path.join(root, 'limit-vault'), { maxIndexBytes: 262144 });
  const limitRoot = path.join(root, 'limit-skills');
  const bundledEmpty = path.join(root, 'limit-bundled');
  await fs.mkdir(bundledEmpty, { recursive: true });
  const bigBody = '甲'.repeat(50000);
  for (const dirName of ['big-a', 'big-b']) {
    await fs.mkdir(path.join(limitRoot, dirName), { recursive: true });
    await fs.writeFile(path.join(limitRoot, dirName, 'SKILL.md'), text(dirName, bigBody), 'utf8');
  }
  await fs.mkdir(path.join(limitRoot, 'small-ok'), { recursive: true });
  await fs.writeFile(path.join(limitRoot, 'small-ok', 'SKILL.md'), text('small-ok', '合格小技能'), 'utf8');
  let plainProjectCalls = 0;
  const plainListed = await new SkillLibrary(limitVault, limitRoot, {
    bundledRoot: bundledEmpty,
    projectSkills: async () => { plainProjectCalls++; return { candidates: [], complete: true }; },
  }).catalog();
  assert.equal(plainProjectCalls, 0, '两个普通大技能超 maxIndexBytes 必须触发暂停');
  assert.match(plainListed.entries.find(item => item.name === 'small-ok')?.issue ?? '', /读取暂停/);

  await fs.symlink(outsideSkillDir, path.join(limitRoot, 'big-a', 'sub-link'), linkType);
  await fs.symlink(outsideSkillDir, path.join(limitRoot, 'big-b', 'sub-link'), linkType);
  const runRealProject = (targetRoot, signal, opts) => Whalewing.prototype.projectSkills.call({ ctx, core: { closing: new AbortController() }, skills: { root: targetRoot } }, signal, opts);
  const spyLimit = spyHostFs(ctx.fs);
  let mixedListed;
  try {
    mixedListed = await new SkillLibrary(limitVault, limitRoot, {
      bundledRoot: bundledEmpty,
      projectSkills: (signal, opts) => runRealProject(limitRoot, signal, opts),
    }).catalog();
  } finally {
    spyLimit.restore();
  }
  const limitReads = spyLimit.touched.filter(isReadOp);
  assert.equal(mixedListed.entries.find(item => item.name === 'small-ok')?.discovery, 'catalogued', '合格小技能正常完成投影');
  assert.equal(limitReads.some(item => item.includes('big-a') || item.includes('big-b')), false, `含附属联接的大技能不得被发现器读正文：${limitReads.join('; ')}`);

  const sizedPayload = (name, totalBytes, withBom = false) => {
    const prefix = `${withBom ? '\uFEFF' : ''}---\nname: ${name}\ndescription: 临界大小测试\n---\n`;
    return Buffer.from(`${prefix}${'a'.repeat(totalBytes - Buffer.byteLength(prefix, 'utf8') - 1)}\n`, 'utf8');
  };
  const exactDir = path.join(root, 'budget-exact');
  await fs.mkdir(path.join(exactDir, 'a-one'), { recursive: true });
  await fs.writeFile(path.join(exactDir, 'a-one', 'SKILL.md'), sizedPayload('a-one', 131072, true));
  await fs.mkdir(path.join(exactDir, 'b-two'), { recursive: true });
  await fs.writeFile(path.join(exactDir, 'b-two', 'SKILL.md'), sizedPayload('b-two', 131072, false));
  const exactListed = await new SkillLibrary(limitVault, exactDir, {
    bundledRoot: bundledEmpty,
    projectSkills: (signal, opts) => runRealProject(exactDir, signal, opts),
  }).catalog();
  assert.equal(exactListed.entries.find(item => item.name === 'a-one')?.discovery, 'catalogued', '总原始字节恰好等于预算上限时首份须正常入库');
  assert.equal(exactListed.entries.find(item => item.name === 'b-two')?.discovery, 'catalogued', '总原始字节恰好等于预算上限时次份须正常入库');

  for (const [label, firstBytes] of [
    ['普通UTF-8超限', sizedPayload('a-one', 131073, false)],
    ['非法UTF-8超限', Buffer.alloc(131073, 0xff)],
    ['带BOM临界超限', sizedPayload('a-one', 131073, true)],
  ]) {
    const dir = path.join(root, `budget-over-${label}`);
    await fs.mkdir(path.join(dir, 'a-one'), { recursive: true });
    await fs.writeFile(path.join(dir, 'a-one', 'SKILL.md'), text('a-one', '小正文甲'), 'utf8');
    await fs.mkdir(path.join(dir, 'b-two'), { recursive: true });
    await fs.writeFile(path.join(dir, 'b-two', 'SKILL.md'), text('b-two', '小正文乙'), 'utf8');
    const spyOver = spyHostFs(ctx.fs);
    let overListed;
    try {
      overListed = await new SkillLibrary(limitVault, dir, {
        bundledRoot: bundledEmpty,
        projectSkills: async (signal, opts) => {
          await fs.writeFile(path.join(dir, 'a-one', 'SKILL.md'), firstBytes);
          await fs.writeFile(path.join(dir, 'b-two', 'SKILL.md'), sizedPayload('b-two', 131073, false));
          return runRealProject(dir, signal, opts);
        },
      }).catalog();
    } finally {
      spyOver.restore();
    }
    const overReads = spyOver.touched.filter(item => isReadOp(item) && item.includes(`budget-over-${label}`));
    assert.equal(overReads.some(item => item.includes('b-two')), false, `${label}：超过累计读取上限后不得再读第二份`);
    assert.notEqual(overListed.entries.find(item => item.name === 'b-two')?.discovery, 'catalogued', `${label}：第二份不得误标 catalogued`);
  }

  // 正常刷新恢复验证（复用既有 whalewing/changed 通知，无自建监听）：
  // 内置技能目录换成有效联接后从列表与 DSH 调用隐藏；替换回正常目录后执行一次显式刷新，页面展示与 DSH 实际调用（registry.get）同步恢复。
  const builtinCheckDir = path.join(service.skills.builtinDir, 'whalewing-check');
  const savedBuiltinCheck = await fs.readFile(path.join(builtinCheckDir, 'SKILL.md'), 'utf8');
  await fs.rm(builtinCheckDir, { recursive: true, force: true });
  await fs.symlink(outsideSkillDir, builtinCheckDir, linkType);
  const hiddenList = await skillsHost.manageSkills({ action: 'list', refresh: true });
  assert.equal(hiddenList.entries.some(item => item.name === 'whalewing-check'), false, '内置目录为联接时刷新后不列入正常技能');
  assert.equal(await registry.get('whalewing-check'), undefined, '内置目录为联接时 DSH 实际调用不可加载');
  await fs.unlink(builtinCheckDir);
  await fs.mkdir(builtinCheckDir, { recursive: true });
  await fs.writeFile(path.join(builtinCheckDir, 'SKILL.md'), savedBuiltinCheck, 'utf8');
  const restoredList = await skillsHost.manageSkills({ action: 'list', refresh: true });
  assert.equal(restoredList.entries.find(item => item.name === 'whalewing-check')?.discovery, 'available', '恢复普通目录并点击刷新后页面状态恢复为 available');
  assert.equal((await registry.get('whalewing-check'))?.source, 'bundled', '恢复普通目录并点击刷新后 DSH 实际技能调用同步恢复为 bundled');
});

test('直接读写保护与原件不改动：对联接执行六种写/读/导入全部 SYMLINK 拒收，正常写入不中断且不删除不移动原件', async t => {
  const { root, service, skillsHost } = await mountRealSkillHost(t, 'rw-protect');
  await service.skills.ensureReady();
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const outsideSkillDir = path.join(root, 'outside-rw');
  const outsideText = text('linked-outside', '外部受保护技能正文');
  await fs.mkdir(outsideSkillDir, { recursive: true });
  await fs.writeFile(path.join(outsideSkillDir, 'SKILL.md'), outsideText, 'utf8');
  const goneDir = path.join(root, 'gone-rw');
  await fs.mkdir(goneDir, { recursive: true });
  const validLink = path.join(service.skills.root, 'linked-outside');
  const brokenLink = path.join(service.skills.root, 'broken-rw');
  const evoLink = path.join(service.skills.activeDir, 'linked-evo-rw');
  await fs.symlink(outsideSkillDir, validLink, linkType);
  await fs.symlink(goneDir, brokenLink, linkType);
  await fs.rm(goneDir, { recursive: true, force: true });
  await fs.symlink(outsideSkillDir, evoLink, linkType);

  await assert.rejects(skillsHost.manageSkills({ action: 'read', id: 'linked-outside/SKILL.md' }), { code: 'SYMLINK' });
  await assert.rejects(skillsHost.manageSkills({ action: 'create', id: 'linked-outside/SKILL.md', content: text('linked-outside'), expectedHash: '' }), { code: 'SYMLINK' });
  await assert.rejects(skillsHost.manageSkills({ action: 'create', id: 'broken-rw/SKILL.md', content: text('broken-rw'), expectedHash: '' }), { code: 'SYMLINK' });
  await assert.rejects(skillsHost.manageSkills({ action: 'update', id: 'linked-outside/SKILL.md', content: text('linked-outside'), expectedHash: 'x' }), { code: 'SYMLINK' });
  await assert.rejects(skillsHost.manageSkills({ action: 'remove', id: 'linked-outside/SKILL.md', expectedHash: 'x' }), { code: 'SYMLINK' });
  await assert.rejects(skillsHost.manageSkills({ action: 'reset', id: 'linked-outside/SKILL.md', expectedHash: 'x' }), { code: 'SYMLINK' });
  await assert.rejects(service.skills.importBundle([{ path: 'SKILL.md', bytes: Buffer.from(text('linked-outside')) }]), { code: 'SYMLINK' });

  const created = await skillsHost.manageSkills({ action: 'create', id: 'normal-added/SKILL.md', content: text('normal-added'), expectedHash: '' });
  assert.equal(created.entry.name, 'normal-added');
  const evoList = await service.skills.list();
  assert.equal(evoList.skipped?.some(item => item.path === '.system/whalewing/active/linked-evo-rw'), true);
  for (const linkPath of [validLink, brokenLink, evoLink]) {
    assert.equal((await fs.lstat(linkPath)).isSymbolicLink(), true, `${path.basename(linkPath)} 必须原样保留，不得自动删除`);
  }
  assert.equal(await fs.readFile(path.join(outsideSkillDir, 'SKILL.md'), 'utf8'), outsideText, '外部本体不得被修改或移动');
});

test('冷启动、演进目录联接与退役清理保护：均不崩不删且即时诊断，不可信根目录仍拒收', async t => {
  const { root } = await setup(t);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const outsideDir = path.join(root, 'outside-cold');
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.writeFile(path.join(outsideDir, 'SKILL.md'), text('outside-cold'), 'utf8');

  const oldBundled = path.join(root, 'cold-old-bundled');
  const newBundled = path.join(root, 'cold-new-bundled');
  for (const [base, names] of [[oldBundled, ['kept-one', 'linked-builtin', 'retired-with-link', 'retired-clean', 'retired-top-collide', 'retired-override-link']], [newBundled, ['kept-one', 'linked-builtin']]]) {
    for (const skillId of names) {
      await fs.mkdir(path.join(base, skillId), { recursive: true });
      await fs.writeFile(path.join(base, skillId, 'SKILL.md'), text(skillId, `${skillId} 原版说明`), 'utf8');
    }
  }

  // 1) 初始化并编辑 retired-override-link 产生个人覆盖版，然后构造冷启动异常。
  const vault = new Vault(path.join(root, 'cold-vault'));
  await vault.initialize();
  const skillRoot = path.join(root, 'cold-skills');
  const prevLib = new SkillLibrary(vault, skillRoot, { bundledRoot: oldBundled });
  await prevLib.ensureReady();
  const prevOverrideOrig = (await prevLib.manage({ action: 'read', id: '.system/whalewing/builtin/retired-override-link/SKILL.md' })).entry;
  await prevLib.manage({ action: 'update', id: prevOverrideOrig.id, expectedHash: prevOverrideOrig.hash, content: prevOverrideOrig.content.replace('原版说明', '个人覆盖版') });
  await fs.mkdir(path.join(skillRoot, 'normal-user'), { recursive: true });
  await fs.writeFile(path.join(skillRoot, 'normal-user', 'SKILL.md'), text('normal-user'), 'utf8');

  // 1a. 当前内置目录 linked-builtin 被替换成联接
  const linkedBuiltinPath = path.join(skillRoot, '.system', 'whalewing', 'builtin', 'linked-builtin');
  await fs.rm(linkedBuiltinPath, { recursive: true, force: true });
  await fs.symlink(outsideDir, linkedBuiltinPath, linkType);
  // 1b. 已退役内置目录 retired-with-link 内部含联接（绝不可递归删除！）
  const retiredInnerLink = path.join(skillRoot, '.system', 'whalewing', 'builtin', 'retired-with-link', 'inner-link');
  await fs.symlink(outsideDir, retiredInnerLink, linkType);
  // 1c. 有个人覆盖版的退役原件目录 retired-override-link 内部也含联接（删除后即时诊断测试）
  const overrideRetiredLink = path.join(skillRoot, '.system', 'whalewing', 'builtin', 'retired-override-link', 'inner-link');
  await fs.symlink(outsideDir, overrideRetiredLink, linkType);
  // 1d. 已退役内置目录 retired-top-collide 与顶层联接同名
  const topCollideLink = path.join(skillRoot, 'retired-top-collide');
  await fs.symlink(outsideDir, topCollideLink, linkType);

  // 重新构造全新 SkillLibrary 执行冷启动，绝不能因任何单个联接崩溃或删除联接！
  const cold = new SkillLibrary(vault, skillRoot, { bundledRoot: newBundled });
  const coldListed = await cold.catalog();
  assert.equal(coldListed.entries.some(item => item.name === 'kept-one'), true, '其他正常内置技能必须照常显示');
  assert.equal(coldListed.entries.some(item => item.name === 'normal-user'), true, '正常个人技能必须照常显示');
  assert.equal((await fs.lstat(linkedBuiltinPath)).isSymbolicLink(), true, '内置目录联接不得被删除或覆盖');
  assert.equal((await fs.lstat(retiredInnerLink)).isSymbolicLink(), true, '已退役内置原件内部联接绝不得被递归清理删除');
  assert.equal((await fs.lstat(topCollideLink)).isSymbolicLink(), true, '同名顶层联接必须保留');
  await assert.rejects(fs.lstat(path.join(skillRoot, '.system', 'whalewing', 'builtin', 'retired-clean')), { code: 'ENOENT' }, '不含链接的普通退役原件仍应正常清理');
  const coldSkipped = new Map((coldListed.skipped ?? []).map(item => [item.path, item]));
  assert.ok(coldSkipped.has('.system/whalewing/builtin/linked-builtin'));
  assert.match(coldSkipped.get('.system/whalewing/builtin/retired-with-link')?.reason ?? '', /跳过自动清理/);

  // 删除个人覆盖版 retired-override-link 后，含链接旧原件被保留，且同一实例立刻查 catalog() 即展示诊断（无需重启）。
  const overrideEntry = coldListed.entries.find(item => item.name === 'retired-override-link');
  assert.equal(overrideEntry?.retired, true);
  const removedOverride = await cold.manage({ action: 'remove', id: overrideEntry.id, expectedHash: overrideEntry.hash });
  assert.equal(removedOverride.removed, true);
  assert.equal((await fs.lstat(overrideRetiredLink)).isSymbolicLink(), true, '删除覆盖版时不得删除退役原件内含的联接');
  const afterRemoveListed = await cold.catalog();
  assert.match(afterRemoveListed.skipped?.find(item => item.path === '.system/whalewing/builtin/retired-override-link')?.reason ?? '', /跳过自动清理/, '删除退役覆盖版后当前列表必须即时展示保留诊断');

  // 清理读取异常与局部读取异常容错：用真实 OS 目录读拒收权限触发真实 EPERM/EACCES，覆盖 remove、重启冷启动与个人技能附属目录读取。
  const eaccesVault = new Vault(path.join(root, 'eacces-vault'));
  const eaccesRoot = path.join(root, 'eacces-skills');
  const prevEacces = new SkillLibrary(eaccesVault, eaccesRoot, { bundledRoot: oldBundled });
  await prevEacces.ensureReady();
  const origClean = (await prevEacces.manage({ action: 'read', id: '.system/whalewing/builtin/retired-clean/SKILL.md' })).entry;
  await prevEacces.manage({ action: 'update', id: origClean.id, expectedHash: origClean.hash, content: origClean.content.replace('原版说明', '将删覆盖') });
  const eaccesLib = new SkillLibrary(eaccesVault, eaccesRoot, { bundledRoot: newBundled });
  const eaccesItem = (await eaccesLib.catalog()).entries.find(item => item.name === 'retired-clean');
  const retiredCleanDir = path.join(eaccesRoot, '.system', 'whalewing', 'builtin', 'retired-clean');
  const blockedSubDir = path.join(retiredCleanDir, 'blocked-sub');
  await fs.mkdir(blockedSubDir, { recursive: true });
  await fs.writeFile(path.join(eaccesRoot, 'good-peer.md'), text('good-peer'), 'utf8');
  const badSubSkill = path.join(eaccesRoot, 'bad-sub-skill');
  const lockedSubDir = path.join(badSubSkill, 'locked-sub');
  await fs.mkdir(lockedSubDir, { recursive: true });
  await fs.writeFile(path.join(badSubSkill, 'SKILL.md'), text('bad-sub-skill'), 'utf8');
  const user = os.userInfo().username;
  const denyRead = async dir => {
    if (process.platform === 'win32') execFileSync('icacls', [dir, '/deny', `${user}:(R)`], { stdio: 'ignore' });
    else await fs.chmod(dir, 0o000);
  };
  const allowRead = async dir => {
    if (process.platform === 'win32') execFileSync('icacls', [dir, '/remove:d', user], { stdio: 'ignore' });
    else await fs.chmod(dir, 0o700);
  };
  await denyRead(blockedSubDir);
  await denyRead(lockedSubDir);
  try {
    const removedEacces = await eaccesLib.manage({ action: 'remove', id: eaccesItem.id, expectedHash: eaccesItem.hash });
    assert.equal(removedEacces.removed, true, '旧原件清理报真实读取权限异常时不得把已成功的个人覆盖版删除错报为失败');
    assert.match((await eaccesLib.catalog()).skipped?.find(item => item.path === '.system/whalewing/builtin/retired-clean')?.reason ?? '', /清理未完成/);
    const eaccesCtx = new Context();
    await eaccesCtx.plugin(LocalFileSystem, { cwd: root, diffBasisMaxBytes: 1024 * 1024 });
    try {
      const restartedEacces = new SkillLibrary(eaccesVault, eaccesRoot, {
        bundledRoot: newBundled,
        projectSkills: (signal, opts) => Whalewing.prototype.projectSkills.call({ ctx: eaccesCtx, core: { closing: new AbortController() }, skills: { root: eaccesRoot } }, signal, opts),
      });
      const coldEaccesListed = await restartedEacces.catalog();
      assert.equal(coldEaccesListed.entries.some(item => item.name === 'kept-one'), true, '退役原件持续不可读时重启冷启动仍正常列出其他内置技能');
      const goodPeer = coldEaccesListed.entries.find(item => item.name === 'good-peer');
      assert.equal(goodPeer?.discovery, 'catalogued', '单个技能附属目录不可读不得导致全局 projectionIssue 把正常兄弟技能降级为 unknown');
      assert.equal(goodPeer?.issue, undefined, '正常兄弟技能不应携带读取暂停/失败 issue');
      assert.equal(coldEaccesListed.entries.find(item => item.id === 'bad-sub-skill/SKILL.md')?.discovery, 'unavailable');
      const eaccesCandidates = await restartedEacces.candidates();
      assert.equal(eaccesCandidates.skills.some(item => item.name === 'good-peer'), true, '正常兄弟技能必须继续出现在 candidates() 中');
      assert.match(coldEaccesListed.skipped?.find(item => item.path === '.system/whalewing/builtin/retired-clean')?.reason ?? '', /清理未完成/);
    } finally {
      await eaccesCtx.fiber.dispose();
    }
  } finally {
    await allowRead(blockedSubDir);
    await allowRead(lockedSubDir);
  }

  // 整层演进 active 目录是联接时（含正常修改普通笔记在 .whalewing/recovery 生成的普通笔记备份）：冷启动不误触迁移、不抛 SYMLINK、具体提示跳过，移除联接后刷新正常。
  {
    const v = new Vault(path.join(root, 'whole-active-vault'));
    await v.initialize();
    const firstWrite = await v.write('40-知识/来源.md', note, '');
    await v.write('40-知识/来源.md', `${note}\n二次修改触发普通笔记备份\n`, firstWrite.hash);
    const noteBackupPath = path.join(v.root, '.whalewing', 'recovery', `${digest('40-知识/来源.md')}.json`);
    const noteBackupBefore = await fs.readFile(noteBackupPath, 'utf8');
    const sRoot = path.join(root, 'whole-active-skills');
    await new SkillLibrary(v, sRoot, { bundledRoot: newBundled }).ensureReady();
    const activeDir = path.join(sRoot, '.system', 'whalewing', 'active');
    await fs.rm(activeDir, { recursive: true, force: true });
    await fs.symlink(outsideDir, activeDir, linkType);
    const lib = new SkillLibrary(v, sRoot, { bundledRoot: newBundled });
    const res = await lib.catalog();
    assert.equal(res.entries.some(item => item.name === 'kept-one'), true, '存在普通笔记备份且整层 active 为联接时其他正常技能必须照常显示');
    assert.ok(res.skipped?.some(item => item.path === '.system/whalewing/active'), '应具体提示整层 active 联接已被跳过');
    assert.equal(await fs.readFile(noteBackupPath, 'utf8'), noteBackupBefore, '普通笔记备份必须原样保留');
    await fs.unlink(activeDir);
    const refreshed = await lib.catalog();
    assert.equal(refreshed.entries.some(item => item.name === 'kept-one'), true);
    assert.equal(refreshed.skipped?.some(item => item.path === '.system/whalewing/active') ?? false, false, '移除联接后刷新不再提示跳过');
  }

  // 整个技能根目录自身是联接时，仍属于不可信根目录，必须拒绝访问。
  const untrustedRoot = path.join(root, 'untrusted-root-link');
  await fs.symlink(outsideDir, untrustedRoot, linkType);
  await assert.rejects(new SkillLibrary(vault, untrustedRoot, { bundledRoot: newBundled }).catalog(), { code: 'SYMLINK' });
});

test('回归 B3 & B4：附属联接与同名冒充统一排除、缓存候选祖先变联接先验路径不枚举外部且无宿主fs严格限量', async t => {
  const { root } = await setup(t);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const outsideDir = path.join(root, 'b34-outside');
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.writeFile(path.join(outsideDir, 'SKILL.md'), text('b34-outside'), 'utf8');
  const makeEvolMd = (n, src, desc = '演进技能') => `---\nname: ${n}\ndescription: ${desc}\nmetadata:\n  whalewingSources:\n    - path: ${src.path}\n      hash: ${src.hash}\n---\n正文 ${n}\n`;

  // B3：附属联接排除 + 异常目录冒充同名不顶替正常技能 + list() 跳过不挤占 maxResults + 缓存候选祖先变联接在 resolve 处先拦截不枚举外部目录。
  {
    const dsh = await mountRealSkillHost(t, 'b3-dsh');
    await dsh.service.vault.initialize();
    const sn = await dsh.service.vault.write('40-知识/来源.md', note, '');
    await dsh.service.skills.ensureReady();
    const evoA = path.join(dsh.service.skills.activeDir, 'whalewing-user-a-linked');
    const evoB = path.join(dsh.service.skills.activeDir, 'whalewing-user-b-clean');
    const evoSpoof = path.join(dsh.service.skills.activeDir, 'whalewing-user-a-spoof');
    await fs.mkdir(evoA, { recursive: true });
    await fs.writeFile(path.join(evoA, 'SKILL.md'), makeEvolMd('whalewing-user-a-linked', sn), 'utf8');
    await fs.symlink(outsideDir, path.join(evoA, 'refs'), linkType);
    await fs.mkdir(evoB, { recursive: true });
    await fs.writeFile(path.join(evoB, 'SKILL.md'), makeEvolMd('whalewing-user-b-clean', sn), 'utf8');
    // 异常目录名与正文 name 不一致（冒充正常技能 whalewing-user-b-clean 且含附属联接），绝不能顶替正常 B。
    await fs.mkdir(evoSpoof, { recursive: true });
    await fs.writeFile(path.join(evoSpoof, 'SKILL.md'), makeEvolMd('whalewing-user-b-clean', sn, '冒充同名'), 'utf8');
    await fs.symlink(outsideDir, path.join(evoSpoof, 'refs'), linkType);
    await fs.symlink(outsideDir, path.join(dsh.service.skills.builtinDir, 'whalewing-check', 'refs'), linkType);

    await dsh.skillsHost.manageSkills({ action: 'list', offset: 0, refresh: true });
    assert.equal(await dsh.registry.get('whalewing-check'), undefined, '含附属联接的内置技能不得继续交给 DSH 加载');
    assert.equal(await dsh.registry.get('whalewing-user-a-linked'), undefined, '含附属联接的演进技能不得继续交给 DSH 加载');
    const loadedB = await dsh.registry.get('whalewing-user-b-clean');
    assert.equal(loadedB?.name, 'whalewing-user-b-clean', '异常同名目录不得顶替正常演进技能');
    assert.equal(path.relative(await fs.realpath(path.join(evoB, 'SKILL.md')), path.resolve(loadedB?.path ?? '')), '', 'DSH 加载的必须是正常目录 B 的 SKILL.md');

    const prevMax = dsh.service.vault.limits.maxResults;
    dsh.service.vault.limits.maxResults = 1;
    try {
      const listed = await dsh.service.skills.list();
      assert.deepEqual(listed.skills.map(s => s.name), ['whalewing-user-b-clean'], '含附属联接的演进技能不得占用 list() 的 maxResults 名额');
      assert.equal(listed.truncated, false);
      assert.ok(listed.skipped?.some(item => item.path === '.system/whalewing/active/whalewing-user-a-linked'));
      assert.ok(listed.skipped?.some(item => item.path === '.system/whalewing/active/whalewing-user-a-spoof'));
    } finally { dsh.service.vault.limits.maxResults = prevMax; }

    // 缓存候选后把祖先目录（active / builtin）替换为联接：provider.get() 必须先经 SkillFiles.resolve() 直接 SYMLINK 拒收，绝不枚举外部目录。
    await fs.unlink(path.join(dsh.service.skills.builtinDir, 'whalewing-check', 'refs'));
    const lc = new AbortController();
    const { WhalewingSkillProvider } = await import('../src/skill-provider.js');
    const provider = new WhalewingSkillProvider(dsh.ctx, { signal: lc.signal, invalidate() {} }, dsh.service.skills, () => dsh.service.features());
    try {
      const listed = await provider.list({ signal: lc.signal });
      const candidates = Array.isArray(listed) ? listed : listed.candidates;
      const cachedActive = candidates.find(c => c.name === 'whalewing-user-b-clean');
      const cachedBuiltin = candidates.find(c => c.name === 'whalewing-check');
      assert.ok(cachedActive && cachedBuiltin);
      // 在外部目标放同名子目录与嵌套子目录，若未先 resolve 而先 containsSymlink 会触发外部枚举；同时拦截 resolve 验证其为首道检查。
      const extActiveTarget = path.join(root, 'b3-ext-active');
      const extBuiltinTarget = path.join(root, 'b3-ext-builtin');
      await fs.mkdir(path.join(extActiveTarget, 'whalewing-user-b-clean', 'nested'), { recursive: true });
      await fs.writeFile(path.join(extActiveTarget, 'whalewing-user-b-clean', 'SKILL.md'), makeEvolMd('whalewing-user-b-clean', sn), 'utf8');
      await fs.mkdir(path.join(extBuiltinTarget, 'whalewing-check', 'nested'), { recursive: true });
      await fs.writeFile(path.join(extBuiltinTarget, 'whalewing-check', 'SKILL.md'), text('whalewing-check'), 'utf8');
      await fs.rm(dsh.service.skills.activeDir, { recursive: true, force: true });
      await fs.symlink(extActiveTarget, dsh.service.skills.activeDir, linkType);
      await fs.rm(dsh.service.skills.builtinDir, { recursive: true, force: true });
      await fs.symlink(extBuiltinTarget, dsh.service.skills.builtinDir, linkType);
      await assert.rejects(provider.get(cachedActive, { signal: lc.signal }), { code: 'SYMLINK' }, 'active 根变联接时缓存候选 get() 必须在 resolve 阶段直接 SYMLINK 拒收');
      await assert.rejects(provider.get(cachedBuiltin, { signal: lc.signal }), { code: 'SYMLINK' }, 'builtin 根变联接时缓存候选 get() 必须在 resolve 阶段直接 SYMLINK 拒收');
    } finally {
      lc.abort();
      await provider.dispose();
    }
  }

  // B4：无宿主 fs 兜底同样按剩余预算分块读取原始字节、先计量再解码（覆盖临界值、BOM 原始字节与非法 UTF-8 截断不续读第二份）。
  {
    const fbDir = path.join(root, 'b4-fallback');
    await fs.mkdir(fbDir, { recursive: true });
    const f1 = path.join(fbDir, 'a.md'), f2 = path.join(fbDir, 'b.md');
    await fs.writeFile(f1, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.alloc(131072, 0x61)])); // 131075 字节（含 3 字节 BOM）
    await fs.writeFile(f2, Buffer.alloc(131072, 0x62)); // 131072 字节，合计 262147 > 262144
    const fbBom = safeSkillDiscoveryFs(undefined, { root: fbDir, maxReadBytes: 262144 });
    const t1 = await fbBom.resolve(f1), t2 = await fbBom.resolve(f2);
    await fbBom.readText(t1);
    await assert.rejects(fbBom.readText(t2), { code: 'SKILL_SIZE' }, '无宿主 fs 必须计入 BOM 原始字节并在超限时拦截第二份');

    await fs.writeFile(f1, Buffer.concat([Buffer.alloc(200000, 0x61), Buffer.from([0xC3, 0x28])])); // 非法 UTF-8，200002 字节
    const fbInvalid = safeSkillDiscoveryFs(undefined, { root: fbDir, maxReadBytes: 262144 });
    await assert.rejects(fbInvalid.readText(await fbInvalid.resolve(f1)), { code: 'FS_NOT_TEXT' });
    await assert.rejects(fbInvalid.readText(await fbInvalid.resolve(f2)), { code: 'SKILL_SIZE' }, '无宿主 fs 解码失败前也必须已计入原始字节，阻止继续读取超额第二份');
  }
});
