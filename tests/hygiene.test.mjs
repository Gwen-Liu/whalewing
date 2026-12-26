import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHygiene, tokenizeJs, weightedSkillSize } from '../scripts/hygiene.mjs';
import { teardown } from './teardown.mjs';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const maybeRepo = path.resolve(pluginRoot, '../..');
const repoRoot = await fs.stat(path.join(maybeRepo, '.agents')).then(() => maybeRepo, () => null);

test('真实仓库通过卫生门禁全部阻断项（无本机绝对路径、无死链、无 skip/only）', () => {
  const result = runHygiene({ pluginRoot, repoRoot });
  assert.deepEqual(result.errors, [], `阻断项应清零：${JSON.stringify(result.errors, null, 2)}`);
});

test('反例测试：门禁准确拦截正反斜杠路径泄露、技能死链、各类作弊/裸异常、四空格超载与静默吞错', async t => {
  const defer = teardown(t);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-hygiene-bad-'));
  defer(() => fs.rm(root, { recursive: true, force: true }));

  const fakePlugin = path.join(root, 'plugins/whalewing');
  await fs.mkdir(path.join(fakePlugin, 'src'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'tests'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'e2e/specs'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'examples/demo/tests'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'content/skills/huge-zh'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'content/skills/huge-en'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'content/skills/frontend-slides'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'content/experts'), { recursive: true });
  await fs.mkdir(path.join(root, '.agents/skills/demo'), { recursive: true });
  await fs.mkdir(path.join(root, 'docs'), { recursive: true });

  // 动态拼接完全虚构的坏路径样例（绝不写入任何真实开发机路径），覆盖普通/双反斜杠/A-Z大小写盘符与 Users 目录大小写/Unicode 与点开头及 user王/link:/file:/Linux /home。
  const winBack = ['C:', 'Users', 'alice-demo', 'secret'].join('\\');
  const winEscaped = ['D:', 'Users', 'bob-demo', 'secret'].join('\\\\');
  const winLink = 'link:' + ['D:', 'workspace', 'sample-repo', 'plugins', 'demo'].join('/');
  const winLowerLink = 'link:' + ['d:', 'workspace', 'sample-repo'].join('/');
  const winFile = 'file:' + ['D:', 'Users', 'carol-demo', 'pkg'].join('/');
  const winUnicode = ['D:', 'Users', 'Élodie', 'sample.txt'].join('/');
  const winDotUser = ['C:', 'Users', '.demo', 'work'].join('/');
  const winLowerUsers = ['c:', 'users', 'Élodie', 'demo'].join('/');
  const winUpperUsers = ['D:', 'USERS', '.demo', 'work'].join('/');
  const winUserCjk = ['d:', 'Users', 'user王', 'sample.txt'].join('/');
  const winDriveA = ['A:', 'Users', '.demo', 'work'].join('/');
  const winDriveB = ['B:', 'Users', 'Élodie', 'desk'].join('/');
  const linuxHome = ['', 'home', 'alice-demo', 'work'].join('/');
  const unixLink = 'link:' + ['', 'home', 'alice-demo', 'work'].join('/');
  const unixFile = 'file:' + ['', 'Users', 'bob-demo', 'file.txt'].join('/');

  // 1) 本机绝对路径泄露（覆盖普通/双反斜杠、A-Z 大小写盘符、Users 大小写、Unicode/点开头/user王、link:/file: 与 Unix 路径）
  await fs.writeFile(path.join(root, '.agents/skills/demo/SKILL.md'), `本机在 ${winBack} 运行\n`, 'utf8');
  await fs.writeFile(path.join(fakePlugin, 'tests/leak.test.mjs'), [
    `const a = '${winLink}';`,
    `const b = '${winFile}';`,
    `const c = '${winEscaped}';`,
    `const h = '${linuxHome}';`,
    `const u = '${winUnicode}';`,
    `const d = '${winDotUser}';`,
    `const l = '${winLowerLink}';`,
    `const ul = '${unixLink}';`,
    `const uf = '${unixFile}';`,
    `const lu = '${winLowerUsers}';`,
    `const uu = '${winUpperUsers}';`,
    `const cj = '${winUserCjk}';`,
    `const da = '${winDriveA}';`,
    `const db = '${winDriveB}';`,
  ].join('\n') + '\n', 'utf8');

  // 2) 文档与随包技能相对死链 + 非法百分比编码 URI 不中断整轮扫描
  await fs.writeFile(path.join(root, 'AGENTS.md'), '规则说明 [坏链接](docs/missing.md) 与 [坏转义](./100%.md)\n', 'utf8');
  await fs.writeFile(path.join(fakePlugin, 'content/skills/huge-zh/SKILL.md'), '见 [缺失参考](../nope/SKILL.md)\n' + '字'.repeat(12050), 'utf8');

  // 3) 各类测试作弊与裸异常（含非首属性 skip、字符串原因/括号/拼接 skip、引号键名 'only':true、t.test 子测试跳过、E2E test.only、t.skip、尾逗号、字符串第 2 参、3 参 undefined/void 0 陷阱、示例裸异常）
  await fs.writeFile(path.join(fakePlugin, 'tests/sample.test.mjs'), [
    "test.skip('偷懒跳过', () => {});",
    "test('非首属性跳过', { timeout: 100, skip: true }, () => {});",
    "test('字符串原因跳过', { skip: '暂时略过' }, () => {});",
    "test('括号跳过', { skip: ('括号原因') }, () => {});",
    "test('拼接跳过', { skip: '暂' + '停' }, () => {});",
    "test('引号键名独占', { 'only': true }, () => {});",
    "test('父测试', async t => { await t.test('子测试跳过', { skip: '子项略过' }, () => {}); });",
    "test('父测试左括号拼接', async t => { await t.test('child', { skip: ('暂') + '停' }, () => {}); });",
    "test('父测试括号选项对象', async t => { await t.test('child', ({ skip: true }), () => {}); });",
    "test('父测试右括号拼接', async t => { await t.test('child', { skip: '暂' + ('停') }, () => {}); });",
    "test('动态跳过', t => { t.skip('略过'); });",
    "test('裸异常与陷阱', async () => {",
    '  await assert.rejects(runTask());',
    '  assert.throws(runSync,);',
    "  assert.throws(runSync, '只写了失败说明没写匹配器');",
    "  assert.throws(runSync, undefined, '三参未定义匹配器仍放过任意异常');",
    "  assert.throws(runSync, void 0, '三参 void 0 匹配器同样放过任意异常');",
    "  assert.throws(runSync, void 0 && /不会执行/, '短路后仍是 undefined');",
    "  assert.throws(runSync, void (0 || /忽略/), '括号内的值会被 void 丢弃');",
    "  assert.throws(runSync, void 0 || undefined, '兜底值本身也必须有效');",
    "  assert.throws(runSync, void `${reason || '提示'}`, '模板中的兜底不会改变 void 的结果');",
    '});',
  ].join('\n'), 'utf8');
  await fs.writeFile(path.join(fakePlugin, 'e2e/specs/bad.test.mjs'), "test.only('独占', () => {});\n", 'utf8');
  await fs.writeFile(path.join(fakePlugin, 'examples/demo/tests/demo.test.mjs'), 'assert.throws(() => parse());\n', 'utf8');

  // 4) 英文巨无霸技能（加权超 12000）、frontend-slides 超单设 30000 硬顶、四空格缩进超载专家
  await fs.writeFile(path.join(fakePlugin, 'content/skills/huge-en/SKILL.md'), 'a'.repeat(40100), 'utf8');
  await fs.writeFile(path.join(fakePlugin, 'content/skills/frontend-slides/SKILL.md'), 'a'.repeat(30050), 'utf8');
  const elevenSkills = Array.from({ length: 11 }, (_, i) => `    - skill-${i}`).join('\n');
  await fs.writeFile(path.join(fakePlugin, 'content/experts/overloaded.md'), `---\nname: 超载专家\ndescription: 用于测试四空格缩进技能计数。\nskills:\n${elevenSkills}\n---\n正文\n`, 'utf8');

  // 5) 源码裸空 catch {}、无注释静默兜底 catch { return null; }、AI 波次过程注释
  await fs.writeFile(path.join(fakePlugin, 'src/slop.js'), [
    '// Phase 2: 修复刚才的问题',
    'export function bad() { try { risky(); } catch {} }',
    'export function swallow() { try { risky(); } catch { return null; } }',
  ].join('\n'), 'utf8');

  const result = runHygiene({ pluginRoot: fakePlugin, repoRoot: root });
  const errorsByRule = rule => result.errors.filter(item => item.rule === rule);
  const warnsByRule = rule => result.warnings.filter(item => item.rule === rule);

  assert.deepEqual(
    errorsByRule('private-path').map(item => `${item.file}:${item.line}`).sort(),
    [
      '.agents/skills/demo/SKILL.md:1',
      'plugins/whalewing/tests/leak.test.mjs:1',
      'plugins/whalewing/tests/leak.test.mjs:10',
      'plugins/whalewing/tests/leak.test.mjs:11',
      'plugins/whalewing/tests/leak.test.mjs:12',
      'plugins/whalewing/tests/leak.test.mjs:13',
      'plugins/whalewing/tests/leak.test.mjs:14',
      'plugins/whalewing/tests/leak.test.mjs:2',
      'plugins/whalewing/tests/leak.test.mjs:3',
      'plugins/whalewing/tests/leak.test.mjs:4',
      'plugins/whalewing/tests/leak.test.mjs:5',
      'plugins/whalewing/tests/leak.test.mjs:6',
      'plugins/whalewing/tests/leak.test.mjs:7',
      'plugins/whalewing/tests/leak.test.mjs:8',
      'plugins/whalewing/tests/leak.test.mjs:9',
    ],
    '应按具体文件和行号精准拦住全部 15 处路径泄露（含 A/B 盘符、users/USERS 大小写、user王 Unicode 尾缀及 Unix link:/file:）',
  );
  assert.equal(errorsByRule('dead-link').length, 3, '应拦住文档死链、非法 URI 编码和随包技能死链');
  assert.deepEqual(
    errorsByRule('test-cheat').map(item => `${item.file}:${item.line}`).sort(),
    [
      'plugins/whalewing/e2e/specs/bad.test.mjs:1',
      'plugins/whalewing/tests/sample.test.mjs:1',
      'plugins/whalewing/tests/sample.test.mjs:10',
      'plugins/whalewing/tests/sample.test.mjs:11',
      'plugins/whalewing/tests/sample.test.mjs:2',
      'plugins/whalewing/tests/sample.test.mjs:3',
      'plugins/whalewing/tests/sample.test.mjs:4',
      'plugins/whalewing/tests/sample.test.mjs:5',
      'plugins/whalewing/tests/sample.test.mjs:6',
      'plugins/whalewing/tests/sample.test.mjs:7',
      'plugins/whalewing/tests/sample.test.mjs:8',
      'plugins/whalewing/tests/sample.test.mjs:9',
    ],
    '应按具体文件和行号精准拦住全部 12 处测试作弊（含括号包裹选项对象与带括号静态字符串拼接）',
  );
  assert.deepEqual(
    warnsByRule('bare-rejects').map(item => `${item.file}:${item.line}`).sort(),
    [
      'plugins/whalewing/examples/demo/tests/demo.test.mjs:1',
      'plugins/whalewing/tests/sample.test.mjs:13',
      'plugins/whalewing/tests/sample.test.mjs:14',
      'plugins/whalewing/tests/sample.test.mjs:15',
      'plugins/whalewing/tests/sample.test.mjs:16',
      'plugins/whalewing/tests/sample.test.mjs:17',
      'plugins/whalewing/tests/sample.test.mjs:18',
      'plugins/whalewing/tests/sample.test.mjs:19',
      'plugins/whalewing/tests/sample.test.mjs:20',
      'plugins/whalewing/tests/sample.test.mjs:21',
    ],
    '应按具体文件和行号标出全部 10 处裸异常（单参、尾逗号、字符串第 2 参、3 参 undefined/void 0 与示例测试）',
  );
  assert.equal(warnsByRule('skill-budget').length, 3, '应标出中文超限、英文加权超限与 frontend-slides 超 30K 硬顶');
  assert.equal(warnsByRule('expert-skill-overload').length, 1, '应通过模板解析器拦住四空格缩进的 11 项绑定');
  assert.equal(warnsByRule('bare-catch').length, 2, '应标出无注释空 catch {} 与静默 return null');
  assert.equal(warnsByRule('wave-comment').length, 1, '应标出注释中的 AI 波次残留');
});

test('正向放行测试：合规写法、带空格尖括号链接、注释示例与英文原版合理体积均不误报', async t => {
  const defer = teardown(t);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whalewing-hygiene-good-'));
  defer(() => fs.rm(root, { recursive: true, force: true }));

  const fakePlugin = path.join(root, 'plugins/whalewing');
  await fs.mkdir(path.join(fakePlugin, 'src'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'tests'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'content/skills/english-skill'), { recursive: true });
  await fs.mkdir(path.join(fakePlugin, 'content/experts'), { recursive: true });
  await fs.mkdir(path.join(root, 'docs/sub dir'), { recursive: true });

  await fs.writeFile(path.join(root, 'docs/ok.md'), '# OK\n', 'utf8');
  await fs.writeFile(path.join(root, 'docs/sub dir/my doc.md'), '# Space\n', 'utf8');
  await fs.writeFile(path.join(root, 'AGENTS.md'), '正常链接 [文档](docs/ok.md "说明")、[带空格](<docs/sub dir/my doc.md>) 与代码块 `[假死链](nope.md)`\n', 'utf8');
  await fs.writeFile(path.join(fakePlugin, 'tests/clean.test.mjs'), [
    '// 注释里的 test.skip(...) 和 assert.rejects(x) 不应误报',
    "const sample = 'test.only(x) assert.throws(y)';",
    "const allowedPaths = ['C:/Users/name/work', 'C:/home/.agents/skills', 'https://example.com/home/alice/work'];",
    "const envReady = true;",
    "test('条件式环境跳过不误报', { skip: !envReady && '缺少可选环境' }, () => {});",
    "test('严密校验', async () => {",
    "  await assert.rejects(runTask(), { code: 'PACK_SIZE' });",
    '  assert.throws(() => parse(), /格式不对/);',
    '  assert.throws(() => parse(), void 0 ?? /格式不对/, "含兜底正则的 void 0 ?? /regex/ 属于合法匹配器，不得误报");',
    '  assert.throws(() => parse(), void 0 || /格式不对/, "按正则匹配");',
    '  assert.throws(() => parse(), void 0 && /未执行/ || /格式不对/);',
    '  assert.throws(() => parse(), err => err.code === "BAD", "自定义失败说明放在第 3 参");',
    '});',
  ].join('\n'), 'utf8');
  assert.deepEqual(tokenizeJs('a && b || c; d ?? /x/').map(t => t.value), ['a', '&&', 'b', '||', 'c', ';', 'd', '??', '/x/']);
  // 15,000 字符英文原文（加权 4,500 <= 12,000）合规放行。
  const english = 'a'.repeat(15000);
  assert.equal(weightedSkillSize(english), 4500);
  await fs.writeFile(path.join(fakePlugin, 'content/skills/english-skill/SKILL.md'), english, 'utf8');
  await fs.writeFile(path.join(fakePlugin, 'content/experts/clean.md'), '---\nname: 精简专家\ndescription: 仅绑定两项技能。\nskills:\n  - a\n  - b\n---\n正文\n', 'utf8');
  await fs.writeFile(path.join(fakePlugin, 'src/clean.js'), [
    "const hint = 'Phase 2 只是界面文案不是过程注释';",
    'export function ok() { try { risky(); } catch { /* 存储不可用时退回内存态 */ return null; } }',
  ].join('\n'), 'utf8');

  const result = runHygiene({ pluginRoot: fakePlugin, repoRoot: root });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test('E2E withPage 默认拦截未捕获 pageerror，业务断言通过也不能假绿', async () => {
  const { withPage } = await import('../e2e/support/browser.mjs');
  let shots = 0, closed = 0;
  const listeners = new Map();
  const fakeBrowser = {
    async newContext() {
      return {
        async route() {},
        async newPage() {
          return {
            on(event, fn) { listeners.set(event, fn); },
            async screenshot() { shots++; },
          };
        },
        async close() { closed++; },
      };
    },
  };
  const fakeT = { filePath: 'fake.test.mjs', name: 'pageerror-guard', diagnostic() {} };
  await assert.rejects(
    withPage(fakeBrowser, fakeT, async () => {
      listeners.get('pageerror')?.(new Error('模拟未捕获渲染错误'));
    }),
    /页面出现未捕获异常：.*模拟未捕获渲染错误/,
  );
  assert.equal(shots, 1, '触发未捕获 pageerror 时应自动留失败截图');
  assert.equal(closed, 1, '失败后仍须关闭浏览器上下文');
});
