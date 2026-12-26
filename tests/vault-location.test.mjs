import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { vaultLocation } from '../src/vault-location.js';
import { WhalewingCore } from '../src/service.js';
import { teardown } from './teardown.mjs';

async function fixture(t) {
  const defer = teardown(t);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-location-'));
  // 测试只使用独占随机目录，不读写本机安装目录或用户知识库；经 teardown LIFO 保证先 dispose 再删目录。
  defer(() => fs.rm(root, { recursive: true, force: true }));
  return { root, defer, home: path.join(root, 'home'), runtime: { platform: 'win32', versions: { electron: 'fixture' }, env: { ELECTRON_RUN_AS_NODE: '1' }, execPath: path.join(root, 'DSH', 'DeepSeek Harness.exe') } };
}

test('Windows桌面默认安装目录同级，CLI不写Node目录，显式配置优先且只读', async t => {
  const { root, home, runtime } = await fixture(t);
  assert.equal(vaultLocation(undefined, home, runtime).root, path.join(root, 'whalewing-vault'));
  assert.equal(vaultLocation(undefined, home, { ...runtime, versions: {} }).root, path.join(home, 'whalewing-vault'));
  assert.equal(vaultLocation(undefined, home, { ...runtime, platform: 'linux' }).root, path.join(home, 'whalewing-vault'));
  assert.equal(vaultLocation(undefined, home, { ...runtime, env: {} }).root, path.join(home, 'whalewing-vault'));
  const explicit = path.join(root, 'existing');
  assert.deepEqual(vaultLocation(explicit, home, runtime), { root: explicit });
  assert.deepEqual(await fs.readdir(root), []);
});

for (const kind of ['home', 'installed']) test(`${kind}旧库与新兄弟库均有材料时保留旧路径，显式配置才切换`, async t => {
  const { root, home, runtime } = await fixture(t);
  const old = kind === 'home' ? path.join(home, 'whalewing-vault') : path.join(root, 'DSH', 'whalewing-vault');
  const sibling = path.join(root, 'whalewing-vault');
  for (const directory of [old, sibling]) {
    await fs.mkdir(path.join(directory, '.whalewing'), { recursive: true });
    await fs.writeFile(path.join(directory, '.whalewing', 'settings.json'), directory);
  }
  assert.equal(vaultLocation(undefined, home, runtime).root, old);
  assert.match(vaultLocation(undefined, home, runtime).notice, /卸载.*删除.*风险/);
  assert.deepEqual(vaultLocation(sibling, home, runtime), { root: sibling });
  for (const directory of [old, sibling]) assert.equal(await fs.readFile(path.join(directory, '.whalewing', 'settings.json'), 'utf8'), directory);
});

test('两种旧库同时存在时保持原DSH_HOME优先级，不合并或抢占', async t => {
  const { root, home, runtime } = await fixture(t);
  const homeVault = path.join(home, 'whalewing-vault'), installedVault = path.join(root, 'DSH', 'whalewing-vault');
  for (const directory of [homeVault, installedVault]) {
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, '笔记.md'), directory);
  }
  assert.equal(vaultLocation(undefined, home, runtime).root, homeVault);
  assert.match(vaultLocation(undefined, home, runtime).notice, /不自动切换或合并/);
  for (const directory of [homeVault, installedVault]) assert.equal(await fs.readFile(path.join(directory, '笔记.md'), 'utf8'), directory);
  assert.equal(await fs.stat(path.join(root, 'whalewing-vault')).then(() => true, () => false), false);
});

test('DSH_HOME与安装父目录重合时，已有home库不被安装内旧库抢占', async t => {
  const { root, runtime } = await fixture(t);
  const homeVault = path.join(root, 'whalewing-vault'), installedVault = path.join(root, 'DSH', 'whalewing-vault');
  for (const directory of [homeVault, installedVault]) {
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, '笔记.md'), directory);
  }
  assert.deepEqual(vaultLocation(undefined, root, runtime), { root: homeVault });
  for (const directory of [homeVault, installedVault]) assert.equal(await fs.readFile(path.join(directory, '笔记.md'), 'utf8'), directory);
});

for (const kind of ['home', 'installed']) test(`${kind}不完整旧库仍保留原位置，空旧目录不阻挡新默认`, async t => {
  const { root, home, runtime } = await fixture(t);
  const old = kind === 'home' ? path.join(home, 'whalewing-vault') : path.join(root, 'DSH', 'whalewing-vault');
  await fs.mkdir(old, { recursive: true });
  assert.equal(vaultLocation(undefined, home, runtime).root, path.join(root, 'whalewing-vault'));
  const original = path.join(old, '未完成笔记.md');
  await fs.writeFile(original, '尚无插件元数据的原材料');
  assert.equal(vaultLocation(undefined, home, runtime).root, old);
  assert.equal(await fs.readFile(original, 'utf8'), '尚无插件元数据的原材料');
  await fs.mkdir(path.join(old, '.whalewing'));
  await fs.writeFile(path.join(old, '.whalewing', 'initializing.json'), '待恢复记录');
  assert.equal(vaultLocation(undefined, home, runtime).root, old);
});

test('移除模拟安装目录后兄弟知识库正文和附件仍在，不依赖安装目录存在', async t => {
  const { root, home, runtime } = await fixture(t);
  const installation = path.dirname(runtime.execPath), sibling = path.join(root, 'whalewing-vault');
  await fs.mkdir(installation); await fs.writeFile(runtime.execPath, '模拟程序');
  await fs.mkdir(path.join(sibling, '附件'), { recursive: true });
  await fs.writeFile(path.join(sibling, '笔记.md'), '员工自己的知识');
  const attachment = Buffer.from([0, 1, 254, 255]);
  await fs.writeFile(path.join(sibling, '附件', '原件.bin'), attachment);
  assert.equal(vaultLocation(undefined, home, runtime).root, sibling);
  // 只删除 mkdtemp 下的模拟安装子目录，以证实普通兄弟目录不在其递归删除范围内。
  assert.equal(path.dirname(path.resolve(installation)), root);
  assert.notEqual(installation, sibling);
  await fs.rm(installation, { recursive: true, force: true });
  assert.equal(vaultLocation(undefined, home, runtime).root, sibling);
  assert.equal(await fs.readFile(path.join(sibling, '笔记.md'), 'utf8'), '员工自己的知识');
  assert.deepEqual(await fs.readFile(path.join(sibling, '附件', '原件.bin')), attachment);
});

test('旧库和中断库保留原路径并提示，不因新默认目录覆盖或静默合并', async t => {
  const { home, runtime } = await fixture(t);
  const old = path.join(home, 'whalewing-vault');
  await fs.mkdir(path.join(old, '.whalewing'), { recursive: true });
  const marker = path.join(old, '.whalewing', 'initializing.json');
  await fs.writeFile(marker, '原恢复证据');
  assert.equal(vaultLocation(undefined, home, runtime).root, old);
  assert.match(vaultLocation(undefined, home, runtime).notice, /原有知识库/);
  assert.equal(await fs.readFile(marker, 'utf8'), '原恢复证据');
  await fs.rename(marker, path.join(old, '.whalewing', 'settings.json'));
  assert.equal(vaultLocation(undefined, home, runtime).root, old);
});

test('首个知识请求自动建库，并发只初始化一次，不登记来源', async t => {
  const { root, defer } = await fixture(t);
  const core = new WhalewingCore(path.join(root, 'vault'), { skillsRoot: path.join(root, 'skills'), schedule: () => undefined });
  defer(() => core.dispose());
  const initialize = core.vault.initialize.bind(core.vault);
  let count = 0;
  core.vault.initialize = async (...args) => { count++; return initialize(...args); };
  const statuses = await Promise.all(Array.from({ length: 5 }, () => core.execute({ action: 'status' }, { kind: 'human' })));
  assert.equal(count, 1);
  assert.ok(statuses.every(value => value.initialized && value.root === core.vault.root));
  assert.deepEqual((await core.vault.settings()).sources, []);
  // 22 篇随包内容：根入口、首页、3 份规则、14 个模板，加三篇关于自己的起步笔记。
  assert.equal((await core.vault.files()).length, 22);
  await core.execute({ action: 'status' }, { kind: 'model' });
  assert.equal(count, 1);
});

// 在首次建库的恢复标记处暂停真实文件写入，控制请求取消与宿主退出的先后顺序。
function pauseMarker(core) {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const atomic = core.vault.atomic.bind(core.vault);
  core.vault.atomic = async (...args) => {
    if (args[0] === '.whalewing/initializing.json') { entered.resolve(); await resume.promise; }
    return atomic(...args);
  };
  return { entered: entered.promise, resume: resume.resolve };
}

test('首次建库期间刷新：旧页面取消只结束自己的等待，新页面共享原任务且能读到目录', async t => {
  const { root, defer } = await fixture(t);
  const core = new WhalewingCore(path.join(root, 'vault'), { skillsRoot: path.join(root, 'skills'), schedule: () => undefined });
  const marker = pauseMarker(core);
  defer(async () => { marker.resume(); await core.dispose(); });
  const controller = new AbortController();
  const actions = [];
  const dispatch = core.dispatch.bind(core);
  core.dispatch = (args, caller) => { actions.push(args.action); return dispatch(args, caller); };
  const first = core.execute({ action: 'status' }, { kind: 'human', signal: controller.signal });
  await marker.entered;
  const opening = core.ready;
  controller.abort();
  let left = false;
  const cancelled = assert.rejects(first, { name: 'AbortError' }).then(() => { left = true; });
  await new Promise(setImmediate);
  const leftBeforeResume = left;
  assert.equal(core.ready, opening, '取消单个页面不能释放初始化占位');
  const current = core.execute({ action: 'status' }, { kind: 'human' });
  const browse = core.execute({ action: 'browse', directory: '' }, { kind: 'human' });
  marker.resume();
  const [, status, directory] = await Promise.all([cancelled, current, browse]);
  assert.equal(leftBeforeResume, true, '无需等磁盘写入完成才通知旧页面取消');
  assert.deepEqual(actions.sort(), ['browse', 'status'], '旧页面取消后不再执行它的业务请求');
  assert.equal(status.initialized, true);
  assert.ok(directory.folders.some(entry => entry.path === '00-系统'));
  assert.equal(core.ready, undefined);
  assert.equal((await core.vault.files()).length, 22);
});

test('唯一请求同步取消后，共享任务的失败仍会清理；已取消的请求不会另起建库', async t => {
  const { root, defer } = await fixture(t);
  const core = new WhalewingCore(path.join(root, 'vault'), { skillsRoot: path.join(root, 'skills'), schedule: () => undefined });
  defer(() => core.dispose());
  await fs.mkdir(core.vault.root);
  await fs.writeFile(path.join(core.vault.root, 'other.txt'), '不要覆盖');
  const controller = new AbortController();
  const pending = core.execute({ action: 'status' }, { kind: 'human', signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await core.dispose();
  assert.equal(core.ready, undefined);
  assert.equal(core.pending.size, 0);
  await assert.rejects(core.ensureReady(controller.signal), { name: 'AbortError' });
  assert.deepEqual(await fs.readdir(core.vault.root), ['other.txt']);
});

test('首次写恢复标记时卸载：等写入结束再释放锁，保留取消原因，新实例可以继续建库', async t => {
  const { root, defer } = await fixture(t);
  const changes = [];
  const create = () => new WhalewingCore(path.join(root, 'vault'), { skillsRoot: path.join(root, 'skills'), schedule: () => undefined, changed: () => changes.push('changed') });
  const core = create();
  const marker = pauseMarker(core);
  defer(async () => { marker.resume(); await core.dispose(); });
  const controller = new AbortController();
  const first = core.execute({ action: 'status' }, { kind: 'human', signal: controller.signal });
  await marker.entered;
  const opening = core.ready;
  controller.abort();
  const cancelled = assert.rejects(first, { name: 'AbortError' });
  await new Promise(setImmediate);
  let closed = false;
  const stopping = core.dispose().then(() => { closed = true; });
  const interrupted = assert.rejects(opening, /鲸翼已卸载/);
  await new Promise(setImmediate);
  const closedEarly = closed;
  marker.resume();
  await Promise.all([cancelled, interrupted, stopping]);
  assert.equal(closedEarly, false);
  assert.deepEqual(changes, []);
  assert.deepEqual(await fs.readdir(path.join(core.vault.root, '.whalewing')), ['initializing.json']);
  const reopened = create();
  defer(() => reopened.dispose());
  assert.equal((await reopened.execute({ action: 'status' }, { kind: 'human' })).initialized, true);
  assert.equal((await reopened.vault.files()).length, 22);
});

test('建库中取消保留只读的 AbortError，未带恢复标记的陌生目录仍拒绝接管', async t => {
  const { root, defer } = await fixture(t);
  const core = new WhalewingCore(path.join(root, 'vault'), { skillsRoot: path.join(root, 'skills'), schedule: () => undefined });
  const marker = pauseMarker(core);
  defer(async () => { marker.resume(); await core.dispose(); });
  const controller = new AbortController();
  const operation = core.vault.initialize(controller.signal);
  await marker.entered;
  controller.abort();
  marker.resume();
  await assert.rejects(operation, error => error === controller.signal.reason && error.name === 'AbortError');
  const hidden = path.join(core.vault.root, '.whalewing');
  assert.deepEqual(await fs.readdir(hidden), ['initializing.json']);
  await fs.rename(path.join(hidden, 'initializing.json'), path.join(root, 'saved-marker.json'));
  await assert.rejects(core.vault.initialize(), { code: 'ROOT_NOT_EMPTY' });
});

test('自动初始化拒绝陌生非空目录且失败可重试，原件字节保持', async t => {
  const { root, defer } = await fixture(t);
  const core = new WhalewingCore(path.join(root, 'vault'), { skillsRoot: path.join(root, 'skills'), schedule: () => undefined });
  defer(() => core.dispose());
  await fs.mkdir(core.vault.root);
  const original = path.join(core.vault.root, 'original.txt');
  await fs.writeFile(original, '不可覆盖的原件');
  await assert.rejects(core.execute({ action: 'status' }, { kind: 'human' }), { code: 'ROOT_NOT_EMPTY' });
  assert.equal(await fs.readFile(original, 'utf8'), '不可覆盖的原件');
  // 模拟用户将误选目录里的原件保留到正确位置后，从原入口重试。
  await fs.rename(original, path.join(root, 'original.txt'));
  assert.equal((await core.execute({ action: 'status' }, { kind: 'human' })).initialized, true);
  assert.equal(await fs.readFile(path.join(root, 'original.txt'), 'utf8'), '不可覆盖的原件');
});
