import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { unzipLimited } from '../src/unzip.js';
import { readBounded } from '../src/bounded-read.js';
import { filesFromZip } from '../src/plugin-packs.js';
import { unpackUpload } from '../src/skills.js';
import { PackMarket } from '../src/pack-market.js';

// 2026-12-11 安全审查：技能和插件包的压缩包原来是先全部解开再数个数和大小，下载是整个读完再量。
const limits = { maxFiles: 500, maxBytes: 32 * 1024 * 1024, maxFileBytes: 16 * 1024 * 1024 };
const MB = 1024 * 1024;

test('压缩包解之前就把关：解开后总大小、文件个数超了不解；目录、垃圾文件、单个超大的跳过不计数', () => {
  const zeros = new Uint8Array(4 * MB);
  // 40 个各 4 MB 的全零文件，压缩包本身不到 200 KB，解开 160 MB。
  const bomb = zipSync(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`skills/a/${i}.bin`, zeros])));
  assert.ok(bomb.length < MB, `压缩包只有 ${bomb.length} 字节`);
  assert.throws(() => unzipLimited(bomb, limits), { code: 'ZIP_LIMIT', kind: 'bytes' });
  assert.throws(() => filesFromZip(bomb), { code: 'PACK_SIZE', message: /最多 32 MB/ });
  assert.throws(() => unpackUpload(bomb), { code: 'SKILL_SIZE', message: /最多 32 MB/ });
  const many = zipSync(Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`skills/a/${i}.md`, strToU8('x')])));
  assert.throws(() => unzipLimited(many, limits), { code: 'ZIP_LIMIT', kind: 'files' });
  assert.throws(() => filesFromZip(many), { code: 'PACK_SIZE', message: /最多 500 个/ });
  assert.throws(() => unpackUpload(many), { code: 'SKILL_SIZE', message: /最多 500 个/ });
  const mixed = zipSync({ 'a/': new Uint8Array(0), './a/SKILL.md': strToU8('正文'), 'a\\b.md': strToU8('乙'), '__MACOSX/._a': strToU8('x'), 'a/.DS_Store': strToU8('x'), '.git/config': strToU8('x'), 'a/big.bin': zeros });
  assert.deepEqual(unzipLimited(mixed, { ...limits, maxFileBytes: MB }).map(file => [file.path, file.bytes.toString('utf8')]), [['a/SKILL.md', '正文'], ['a/b.md', '乙']]);
  assert.throws(() => unzipLimited(strToU8('不是压缩包，只是一段普通的文字'), limits), { code: 'ZIP_FORMAT' });
});

test('压缩包目录里把大小写小了骗不过：实际内容比写的多，解压直接报错，不会多解', () => {
  const zip = zipSync({ 'a.bin': new Uint8Array(MB) });
  // 中央目录里“解开后大小”那四个字节（文件头签名 PK\x01\x02 之后第 24 个字节起）改成 10。
  const at = zip.findIndex((_, i) => zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 0x01 && zip[i + 3] === 0x02);
  assert.ok(at > 0);
  zip.set([10, 0, 0, 0], at + 24);
  assert.throws(() => unzipLimited(zip, limits), { code: 'ZIP_FORMAT' }, 'Deflate 实际解压大于声明值必须直接拒收');
  // Stored 模式伪造解压大小：compressedSize 与 originalSize 不一致也必须拒收。
  const stored = zipSync({ 'b.bin': [new Uint8Array(2048), { level: 0 }] });
  const storedCd = stored.findIndex((_, i) => stored[i] === 0x50 && stored[i + 1] === 0x4b && stored[i + 2] === 0x01 && stored[i + 3] === 0x02);
  assert.ok(storedCd > 0);
  stored.set([10, 0, 0, 0], storedCd + 24);
  assert.throws(() => unzipLimited(stored, limits), { code: 'ZIP_FORMAT' });
  // Deflate 炸弹伪造极小声明尺寸（单条目超 maxFileBytes）：由底层 inflateRawSync maxOutputLength 立即截断，不耗内存。
  const tinyLimit = { maxFiles: 10, maxBytes: 1024, maxFileBytes: 512 };
  const bomb = zipSync({ 'bomb.bin': new Uint8Array(2 * MB) });
  const bombCd = bomb.findIndex((_, i) => bomb[i] === 0x50 && bomb[i + 1] === 0x4b && bomb[i + 2] === 0x01 && bomb[i + 3] === 0x02);
  bomb.set([16, 0, 0, 0], bombCd + 24);
  assert.throws(() => unzipLimited(bomb, tinyLimit), { code: 'ZIP_FORMAT' });
});

test('整个仓库的压缩包只解要的那个文件夹：仓库里别的文件再多再大也不解、不计数', () => {
  const repo = { 'market-HEAD/README.md': strToU8('说明'), 'market-HEAD/packs/one/.claude-plugin/plugin.json': strToU8('{"name":"one"}'), 'market-HEAD/packs/one/skills/a/SKILL.md': strToU8('技能') };
  for (let i = 0; i < 700; i += 1) repo[`market-HEAD/other/${i}.md`] = strToU8('别的包');
  const zeros = new Uint8Array(8 * MB);
  for (let i = 0; i < 8; i += 1) repo[`market-HEAD/assets/${i}.bin`] = zeros;
  const zip = zipSync(repo);
  assert.deepEqual(filesFromZip(zip, { prefix: 'packs/one' }).map(file => file.path).sort(), ['.claude-plugin/plugin.json', 'skills/a/SKILL.md']);
  assert.deepEqual(filesFromZip(zip, { prefix: './packs/one/' }).length, 2);
  assert.deepEqual(filesFromZip(zip, { prefix: 'packs/none' }), []);
  // 要的就是整个仓库时，上限照样管。
  assert.throws(() => filesFromZip(zip, { prefix: '' }), { code: 'PACK_SIZE' });
});

test('下载边读边数：对方不报长度也只读到上限就停；报的长度超了一口都不读', async () => {
  let pulled = 0, cancelled = false;
  const endless = () => new Response(new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(64 * 1024)); }, cancel() { cancelled = true; } }));
  assert.equal(await readBounded(endless(), MB), null);
  assert.ok(pulled <= 20 && cancelled, `读了 ${pulled} 块就停了，并取消了下载`);
  pulled = 0; cancelled = false;
  const declared = new Response(new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(1)); }, cancel() { cancelled = true; } }), { headers: { 'content-length': String(2 * MB) } });
  assert.equal(await readBounded(declared, MB), null);
  assert.ok(pulled <= 1 && cancelled);
  assert.equal(Buffer.from(await readBounded(new Response('正好够'), 9)).toString('utf8'), '正好够');
  assert.equal(await readBounded(new Response('正好够'), 8), null);
  // 测试里手写的假响应没有可以边读的正文。
  assert.equal((await readBounded({ arrayBuffer: async () => new Uint8Array(5).buffer }, 5)).length, 5);
  assert.equal(await readBounded({ arrayBuffer: async () => new Uint8Array(6).buffer }, 5), null);
});

test('插件包市场：仓库压缩包不报长度、一直发不完时，读到 80 MB 就停并说太大了；市场清单超过 4 MB 不读', async () => {
  let sent = 0;
  const chunk = new Uint8Array(4 * MB);
  const stream = () => new Response(new ReadableStream({ pull(controller) { sent += chunk.length; controller.enqueue(chunk); } }));
  const market = new PackMarket({ files: {} }, { fetch: async () => stream() });
  await assert.rejects(market.request('https://codeload.github.com/o/r/zip/HEAD', new AbortController().signal, 'zip'), { code: 'PACK_SIZE', message: /超过 80 MB/ });
  assert.ok(sent <= 100 * MB, `发了 ${sent / MB} MB 就被停下`);
  sent = 0;
  await assert.rejects(market.request('https://raw.githubusercontent.com/o/r/HEAD/.claude-plugin/marketplace.json', new AbortController().signal, 'market'), { code: 'PACK_REPLY', message: /超过 4 MB/ });
  assert.ok(sent <= 16 * MB);
  const fine = new PackMarket({ files: {} }, { fetch: async () => new Response('{"plugins":[]}') });
  assert.deepEqual(await fine.request('https://x', new AbortController().signal, 'market'), { plugins: [] });
});
