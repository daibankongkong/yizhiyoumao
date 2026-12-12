const test = require('node:test');
const assert = require('node:assert/strict');
const jpeg = require('../cloudfunctions/yzym_submissions/node_modules/jpeg-js');
const { PNG } = require('../cloudfunctions/yzym_submissions/node_modules/pngjs');
const limits = { maxSizeBytes: 2 * 1024 * 1024, maxPixels: 8000000, maxDimension: 4096 };
const implementations = [
  require('../cloudfunctions/yzym_submissions/lib/image'),
  require('../cloudfunctions/yzym_aiRecognize/lib/image'),
  require('../cloudfunctions/yzym_volunteerGateway/lib/private-image')
];
test('低质量大照片重编码膨胀时，自动缩小并保持可解码、大小与元数据一致', () => {
  const width = 1800, height = 1800, data = Buffer.alloc(width * height * 4);
  let seed = 17;
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; data[i + c] = seed >>> 24; }
    data[i + 3] = 255;
  }
  const source = Buffer.from(jpeg.encode({ width, height, data }, 25).data);
  assert.ok(source.length < limits.maxSizeBytes);
  const decoded = jpeg.decode(source);
  assert.ok(jpeg.encode(decoded, 85).data.length > limits.maxSizeBytes, '复现旧版重编码超限');
  for (const implementation of implementations) {
    const result = implementation.normalize(source, limits);
    assert.ok(result.sizeBytes <= limits.maxSizeBytes);
    assert.equal(result.sizeBytes, result.bytes.length);
    assert.ok(result.width < width);
    const checked = jpeg.decode(result.bytes);
    assert.equal(checked.width, result.width); assert.equal(checked.height, result.height);
    assert.match(result.sourceHash, /^[a-f0-9]{64}$/);
  }
});
test('PNG缩图继续保留透明通道，原始大小和像素限制仍拒绝超限输入', () => {
  const data = Buffer.alloc(128 * 128 * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 97 + (i >>> 8)) % 256;
  const source = PNG.sync.write({ width: 128, height: 128, data });
  const decoded = PNG.sync.read(source);
  for (const implementation of implementations) {
    assert.throws(() => implementation.normalize(source, { ...limits, maxSizeBytes: source.length - 1 }), { businessCode: 'INVALID_IMAGE' });
    assert.throws(() => implementation.normalize(source, { ...limits, maxPixels: 100 }), { businessCode: 'INVALID_IMAGE' });
    const result = implementation.normalize(source, limits);
    assert.equal(result.mimeType, 'image/png');
    assert.deepEqual(PNG.sync.read(result.bytes).data, decoded.data);
  }
});
