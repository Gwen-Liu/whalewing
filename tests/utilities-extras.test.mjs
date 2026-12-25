import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mosaic, inpaint, qrMatrix, qrSvg, encodeWav, extraTask } from '../src/utilities/extras.js';
import { frameTimes } from '../src/utilities/media-prep.js';
import { LIMITS } from '../src/utilities/core.js';

// 办公工坊依赖安装在 src/utilities 下，按其位置解析。
const jsQR = createRequire(new URL('../src/utilities/extras.js', import.meta.url))('jsqr');
const image = (width, height, color) => { const data = new Uint8ClampedArray(width * height * 4); for (let i = 0; i < data.length; i += 4) data.set(color, i); return data; };

test('隐私打码：选区内按方块取平均色，选区外不变', () => {
  const width = 4, data = image(4, 4, [0, 0, 0, 255]);
  data.set([255, 255, 255, 255], 0); // 左上角一个白点
  mosaic(data, width, { x: 0, y: 0, width: 2, height: 2 }, 2);
  assert.deepEqual([...data.slice(0, 4)], [64, 64, 64, 255], '2×2 方块被平均');
  assert.deepEqual([...data.slice((1 * width + 1) * 4, (1 * width + 1) * 4 + 4)], [64, 64, 64, 255]);
  assert.deepEqual([...data.slice((3 * width + 3) * 4, (3 * width + 3) * 4 + 4)], [0, 0, 0, 255], '选区外保持原色');
});

test('去除水印：选区由周围颜色向内填补，纯色背景上的水印被完全抹去', () => {
  const width = 10, height = 10, data = image(width, height, [200, 120, 40, 255]);
  for (let y = 3; y < 6; y++) for (let x = 3; x < 7; x++) data.set([255, 255, 255, 255], (y * width + x) * 4); // 白色“水印”
  inpaint(data, width, height, { x: 3, y: 3, width: 4, height: 3 });
  for (let y = 3; y < 6; y++) for (let x = 3; x < 7; x++) assert.deepEqual([...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)], [200, 120, 40, 255]);
});

test('二维码：中文内容按 UTF-8 编码，生成后可被识别回原文', () => {
  const text = '鲸翼 https://example.com/?a=1';
  const matrix = qrMatrix(text, 'M'), scale = 4, margin = 4, size = (matrix.count + margin * 2) * scale;
  const pixels = image(size, size, [255, 255, 255, 255]);
  for (let row = 0; row < matrix.count; row++) for (let column = 0; column < matrix.count; column++) if (matrix.dark(row, column))
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) pixels.set([0, 0, 0, 255], (((row + margin) * scale + dy) * size + (column + margin) * scale + dx) * 4);
  assert.equal(jsQR(pixels, size, size)?.data, text);
  assert.match(qrSvg(matrix), /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
  assert.throws(() => qrMatrix(''), /请输入二维码内容/);
  assert.throws(() => qrMatrix('x'.repeat(2001)), /过长/);
});

test('识别二维码：个别图片读不了只记入明细，其余照常识别；都读不了或都没识别到时写明原因', async () => {
  const text = 'https://example.com/whalewing-qr';
  const matrix = qrMatrix(text, 'M'), scale = 4, margin = 4, size = (matrix.count + margin * 2) * scale;
  const pixels = image(size, size, [255, 255, 255, 255]);
  for (let row = 0; row < matrix.count; row++) for (let column = 0; column < matrix.count; column++) if (matrix.dark(row, column))
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) pixels.set([0, 0, 0, 255], (((row + margin) * scale + dy) * size + (column + margin) * scale + dx) * 4);
  // 文件头写上宽高的 PNG；后台解码用假实现：宽 7 的当作浏览器解不出来，宽等于二维码边长的读出二维码，其余是空白图。
  const header = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64');
  const picture = (name, width) => { const bytes = Uint8Array.from(header), view = new DataView(bytes.buffer); view.setUint32(16, width); view.setUint32(20, width); return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer }; };
  let reads = 0;
  const unread = (name, size) => ({ name, size, async arrayBuffer() { reads++; return new ArrayBuffer(size); } });
  const big = unread('超大.png', LIMITS.file + 1), heic = unread('IMG_0001.HEIC', 64);
  const saved = ['createImageBitmap', 'OffscreenCanvas'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async blob => { const view = new DataView(await blob.arrayBuffer()), width = view.getUint32(16); if (width === 7) throw new Error('The source image could not be decoded.'); return { width, height: view.getUint32(20), close() {} }; } });
  Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() { const { width, height } = this; return { drawImage() {}, getImageData: () => ({ data: width === size ? pixels : image(width, height, [255, 255, 255, 255]) }) }; }
  } });
  try {
    const result = await extraTask('qr-read', [picture('码.png', size), big, heic, picture('空白.png', 50), picture('坏图.png', 7)]);
    assert.equal(new TextDecoder().decode(result.files[0].bytes), text);
    assert.equal(result.summary, '识别到 1 个二维码；3 张图片没能读取，原因见明细');
    assert.equal(result.listing.length, 5);
    assert.equal(result.listing[0], `码.png：${text}`);
    assert.equal(result.listing[1], '超大.png：失败，超过单个文件 25 MiB 的上限');
    assert.match(result.listing[2], /^IMG_0001\.HEIC：失败，HEIC.*导出为 JPEG 或 PNG/);
    assert.equal(result.listing[3], '空白.png：未识别到二维码');
    assert.equal(result.listing[4], '坏图.png：失败，图片内容无法读取，文件可能已损坏', '浏览器的英文原句不给员工看');
    assert.equal(reads, 0, '不合格的文件不读取');
    await assert.rejects(extraTask('qr-read', [big]), /^Error: 超过单个文件 25 MiB 的上限$/);
    await assert.rejects(extraTask('qr-read', [big, heic]), /^Error: 2 张图片都没能读取：超大\.png：超过单个文件 25 MiB 的上限；IMG_0001\.HEIC：HEIC/);
    await assert.rejects(extraTask('qr-read', [picture('空白.png', 50), heic]), /^Error: 没有在图片中识别到二维码，请换一张更清晰、二维码更完整的图片；另有图片没能读取：IMG_0001\.HEIC：HEIC/);
    await assert.rejects(extraTask('qr-read', [picture('空白.png', 50)]), /^Error: 没有在图片中识别到二维码，请换一张更清晰、二维码更完整的图片$/);
    await assert.rejects(extraTask('qr-read', Array.from({ length: 21 }, () => picture('码.png', size))), /1–20/, '个数仍整批检查');
  } finally { for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } }
});

test('音频编码：WAV 头部字段正确', () => {
  const sampleRate = 44100, tone = new Float32Array(sampleRate / 2).map((_, i) => Math.sin(i / 10) * 0.5);
  const wav = encodeWav([tone, tone], sampleRate), view = new DataView(wav.buffer);
  assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF'); assert.equal(new TextDecoder().decode(wav.slice(8, 12)), 'WAVE');
  assert.equal(view.getUint16(22, true), 2); assert.equal(view.getUint32(24, true), sampleRate); assert.equal(wav.length, 44 + tone.length * 4);
});

test('音频任务校验解码结果，只导出 WAV（旧页面传 MP3 也一样）', async () => {
  const pcm = { sampleRate: 8000, channels: [new Float32Array(8000)] };
  const wav = await extraTask('audio-encode', [], { pcm, name: '会议录音.mp4' });
  assert.equal(wav.files[0].name, '会议录音.wav'); assert.equal(wav.files[0].mime, 'audio/wav'); assert.match(wav.summary, /^WAV · .*单声道/);
  const old = await extraTask('audio-encode', [], { pcm, format: 'mp3', bitrate: 320, name: '会议录音.mp4' });
  assert.equal(old.files[0].name, '会议录音.wav'); assert.equal(old.files[0].mime, 'audio/wav');
  assert.equal(new TextDecoder().decode(old.files[0].bytes.slice(8, 12)), 'WAVE');
  await assert.rejects(extraTask('audio-encode', [], { pcm: { sampleRate: 8000, channels: [] }, format: 'mp3' }), /解码结果无效/);
  await assert.rejects(extraTask('audio-encode', [], { pcm: { sampleRate: 8000, channels: [new Float32Array(0)] }, format: 'mp3' }), /没有音频/);
});

test('视频截图时间点：支持列出秒数与“每 N 秒”，超出时长与过多截图给出提示', () => {
  assert.deepEqual(frameTimes('1, 5.5，10', 60), [1, 5.5, 10]);
  assert.deepEqual(frameTimes('每 5 秒', 12), [0, 5, 10]);
  assert.deepEqual(frameTimes('1, 99', 10), [1], '超出时长的时间点被忽略');
  assert.throws(() => frameTimes('99', 10), /超出视频时长/);
  assert.throws(() => frameTimes('每 1 秒', 100), /最多截取 50 张/);
  assert.throws(() => frameTimes('每 0 秒', 60), /间隔须大于 0 秒/);
  assert.throws(() => frameTimes('每 0.001 秒', 60), /最多截取 50 张/);
  assert.throws(() => frameTimes('abc', 10), /请填写时间点/);
});
