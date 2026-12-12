// 小程序 callFunction 链路最大返回包体为 1MB。预览只改变返回副本，不改封存原图。
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');
const MAX_PREVIEW_BYTES = 540 * 1024;
const MAX_EDGE = 1440;
function response(bytes, mimeType, image, previewOnly) {
  return { imageBase64: bytes.toString('base64'), mimeType, sizeBytes: bytes.length,
    width: image.width, height: image.height, previewOnly };
}
function resize(decoded, scale) {
  const width = Math.max(1, Math.round(decoded.width * scale)), height = Math.max(1, Math.round(decoded.height * scale));
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const source = (Math.min(decoded.height - 1, Math.floor((y + .5) / scale)) * decoded.width + Math.min(decoded.width - 1, Math.floor((x + .5) / scale))) * 4;
    const target = (y * width + x) * 4, alpha = decoded.data[source + 3] / 255;
    for (let c = 0; c < 3; c++) data[target + c] = Math.round(decoded.data[source + c] * alpha + 255 * (1 - alpha));
    data[target + 3] = 255;
  }
  return { width, height, data };
}
function imagePreview(image) {
  if (!image || !Buffer.isBuffer(image.bytes) || !['image/jpeg', 'image/png'].includes(image.mimeType)) throw new Error('Invalid verified image');
  if (image.bytes.length <= MAX_PREVIEW_BYTES) return response(image.bytes, image.mimeType, image, false);
  const decoded = image.mimeType === 'image/png' ? PNG.sync.read(image.bytes, { checkCRC: true }) : jpeg.decode(image.bytes,
    { useTArray: true, formatAsRGBA: true, tolerantDecoding: false, maxResolutionInMP: 8, maxMemoryUsageInMB: 160 });
  let scale = Math.min(1, MAX_EDGE / Math.max(decoded.width, decoded.height), Math.sqrt(1600000 / (decoded.width * decoded.height)));
  for (let attempt = 0; attempt < 6; attempt++) {
    const pixels = resize(decoded, scale);
    const bytes = Buffer.from(jpeg.encode(pixels, attempt ? 72 : 82).data);
    if (bytes.length <= MAX_PREVIEW_BYTES) return response(bytes, 'image/jpeg', pixels, true);
    scale *= .72;
  }
  throw Object.assign(new Error('照片预览暂时无法生成，请稍后重试'), { businessCode: 'IMAGE_PREVIEW_FAILED' });
}
module.exports = { imagePreview, MAX_PREVIEW_BYTES, MAX_EDGE };
