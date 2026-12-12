const test = require('node:test'), assert = require('node:assert/strict');
const jpeg = require('../cloudfunctions/yzym_volunteerGateway/node_modules/jpeg-js');
const { PNG } = require('../cloudfunctions/yzym_volunteerGateway/node_modules/pngjs');
const { imagePreview, MAX_PREVIEW_BYTES, MAX_EDGE } = require('../cloudfunctions/yzym_volunteerGateway/lib/image-preview');
function pixels(width, height) {
  const data = Buffer.alloc(width * height * 4); let seed = 7;
  for (let i = 0; i < data.length; i += 4) { for (let c = 0; c < 3; c++) { seed = (seed * 1664525 + 1013904223) >>> 0; data[i+c] = seed >>> 24; } data[i+3] = 255; }
  return { width, height, data };
}
for (const mimeType of ['image/jpeg', 'image/png']) test('大图核对预览小于 1MB 响应限制并保留比例和原始字节：' + mimeType, () => {
  const image = pixels(1700, 1100), bytes = mimeType === 'image/png' ? PNG.sync.write(image) : Buffer.from(jpeg.encode(image, 90).data);
  const original = Buffer.from(bytes); assert.ok(bytes.length > MAX_PREVIEW_BYTES);
  const result = imagePreview({ ...image, bytes, mimeType });
  assert.equal(result.previewOnly, true); assert.equal(result.mimeType, 'image/jpeg'); assert.ok(result.sizeBytes <= MAX_PREVIEW_BYTES);
  assert.ok(Buffer.byteLength(JSON.stringify({ ok:true, data: result, requestId: 'x'.repeat(100) })) < 1024*1024);
  const decoded = jpeg.decode(Buffer.from(result.imageBase64, 'base64'));
  assert.ok(Math.max(decoded.width, decoded.height) <= MAX_EDGE); assert.ok(Math.abs(decoded.width / decoded.height - 1700/1100) < .01); assert.deepEqual(bytes, original);
});
test('小图不做二次缩小，不接受任意图片 URL 或缺失字节', () => {
  const image = pixels(4, 3), bytes = PNG.sync.write(image), result = imagePreview({ ...image, bytes, mimeType:'image/png' });
  assert.equal(result.previewOnly, false); assert.deepEqual(Buffer.from(result.imageBase64, 'base64'), bytes);
  assert.throws(() => imagePreview({ bytes:'https://other/image.png', mimeType:'image/png' }));
});
