const crypto = require('crypto');
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');

function invalid(message) { return Object.assign(new Error(message), { businessCode: 'INVALID_IMAGE' }); }
function checkDimensions(width, height, limits) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > limits.maxDimension || height > limits.maxDimension || width * height > limits.maxPixels) {
    throw invalid('图片像素过大，请先压缩图片后重试');
  }
}
function jpegDimensions(bytes) {
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) throw invalid('JPEG 图片格式不完整');
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) throw invalid('JPEG 图片格式不完整');
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (length < 8) throw invalid('JPEG 图片格式不完整');
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  throw invalid('暂不支持这种 JPEG 图片，请转为常见 JPEG 或 PNG');
}
// 从已解码的像素重新采样，不保留 EXIF/GPS；PNG 继续保留透明通道。
function shrink(image, scale) {
  const width = Math.max(1, Math.floor(image.width * scale));
  const height = Math.max(1, Math.floor(image.height * scale));
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const source = (Math.min(image.height - 1, Math.floor((y + .5) * image.height / height)) * image.width +
      Math.min(image.width - 1, Math.floor((x + .5) * image.width / width))) * 4;
    const target = (y * width + x) * 4;
    for (let c = 0; c < 4; c++) data[target + c] = image.data[source + c];
  }
  return { width, height, data };
}
function normalize(bytes, limits) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > limits.maxSizeBytes) {
    throw invalid('图片文件为空、损坏或超过 ' + Math.floor(limits.maxSizeBytes / 1024 / 1024) + 'MB');
  }
  let decoded, mimeType, extension, clean;
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      const dimensions = jpegDimensions(bytes);
      checkDimensions(dimensions.width, dimensions.height, limits);
      decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, tolerantDecoding: false,
        maxResolutionInMP: limits.maxPixels / 1000000, maxMemoryUsageInMB: 160 });
      checkDimensions(decoded.width, decoded.height, limits);
      // 重编码只保留图像像素，去除原照片的 EXIF/GPS 和附加内容。
      clean = Buffer.from(jpeg.encode({ width: decoded.width, height: decoded.height, data: decoded.data }, 85).data);
      mimeType = 'image/jpeg'; extension = 'jpg';
    } else if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.toString('ascii', 12, 16) === 'IHDR') {
      checkDimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20), limits);
      decoded = PNG.sync.read(bytes, { checkCRC: true });
      checkDimensions(decoded.width, decoded.height, limits);
      clean = PNG.sync.write({ width: decoded.width, height: decoded.height, data: decoded.data }, { colorType: 6, inputColorType: 6 });
      mimeType = 'image/png'; extension = 'png';
    } else throw invalid('只支持真实的 JPEG 或 PNG 图片');
  } catch (error) {
    if (error.businessCode) throw error;
    throw invalid('图片无法完整读取，请换一张 JPEG 或 PNG 图片');
  }
  // 原文件合格也可能在重编码后变大，按实测字节数缩小后再编码。
  for (let attempt = 0; clean.length > limits.maxSizeBytes && attempt < 6; attempt++) {
    const scale = Math.min(.75, Math.sqrt(limits.maxSizeBytes / clean.length) * .85);
    decoded = shrink(decoded, scale);
    clean = mimeType === 'image/png'
      ? PNG.sync.write(decoded, { colorType: 6, inputColorType: 6 })
      : Buffer.from(jpeg.encode(decoded, 80).data);
  }
  if (clean.length > limits.maxSizeBytes) throw invalid('照片暂时无法压缩完成，请重新选择后重试');
  return { bytes: clean, mimeType, extension, width: decoded.width, height: decoded.height,
    sizeBytes: clean.length, sourceHash: crypto.createHash('sha256').update(bytes).digest('hex'),
    contentHash: crypto.createHash('sha256').update(clean).digest('hex') };
}
module.exports = { normalize, checkDimensions, jpegDimensions };
