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


const https = require('https');
function fault(code, message) { return Object.assign(new Error(message), { businessCode: code }); }
function fetchBounded(url, maximum, request = https.get) {
  let parsed;
  try { parsed = new URL(url); } catch (_) { throw fault('UPLOAD_NOT_READY', '照片暂时无法读取，请稍后重试'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw fault('UPLOAD_NOT_READY', '照片暂时无法读取，请稍后重试');
  return new Promise((resolve, reject) => {
    let settled = false, requestHandle;
    const finish = (error, bytes) => { if (settled) return; settled = true; error ? reject(error) : resolve(bytes); };
    try {
      requestHandle = request(parsed, { timeout: 15000, headers: { 'Accept-Encoding': 'identity' } }, response => {
        const abort = error => { finish(error); response.destroy(); if (requestHandle) requestHandle.destroy(); };
        if (response.statusCode !== 200 || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
          abort(fault('UPLOAD_NOT_READY', '照片暂时无法读取，请确认上传完成')); return;
        }
        const lengthHeader = response.headers['content-length'];
        if (lengthHeader !== undefined && (!/^[0-9]+$/.test(String(lengthHeader)) || Number(lengthHeader) > maximum)) {
          abort(fault('INVALID_IMAGE', '照片超过大小限制，请压缩后重试')); return;
        }
        const chunks = []; let length = 0;
        response.on('data', chunk => {
          if (settled) return;
          length += chunk.length;
          if (length > maximum) { abort(fault('INVALID_IMAGE', '照片超过大小限制，请压缩后重试')); return; }
          chunks.push(Buffer.from(chunk));
        });
        response.on('end', () => finish(null, Buffer.concat(chunks, length)));
        response.on('aborted', () => finish(fault('UPLOAD_NOT_READY', '照片读取中断，请重试')));
        response.on('error', () => finish(fault('UPLOAD_NOT_READY', '照片读取失败，请重试')));
      });
      requestHandle.on('error', () => finish(fault('UPLOAD_NOT_READY', '照片读取失败，请重试')));
      requestHandle.on('timeout', () => { finish(fault('UPLOAD_NOT_READY', '照片读取超时，请重试')); requestHandle.destroy(); });
    } catch (_) { finish(fault('UPLOAD_NOT_READY', '照片暂时无法读取，请稍后重试')); }
  });
}
async function downloadBounded(cloud, fileId, maximum, fetcher = fetchBounded) {
  // URL 只由 CloudBase 对已经核验的精确 fileID 签发，客户端不能提供 URL。
  const response = await cloud.getTempFileURL({ fileList: [{ fileID: fileId, maxAge: 60 }] });
  const result = response.fileList && response.fileList.find(item => item.fileID === fileId);
  if (!result || result.status !== 0 || typeof result.tempFileURL !== 'string') throw fault('UPLOAD_NOT_READY', '照片暂时无法读取，请确认上传完成');
  // 不跟随重定向；有无 Content-Length 都最多读取 maximum 字节。
  return fetcher(result.tempFileURL, maximum);
}

const { environmentId, storageBucket } = require('./storage-config');
const DEFAULT_CONFIG = Object.freeze({ environmentId, storageBucket,
  sealedPrefix: 'yzym/sealed/', publicPrefix: 'yzym/public/cats/', maxSizeBytes: 2097152, maxPixels: 8000000, maxDimension: 4096 });
function sealedFile(fileId, ownerId, config = DEFAULT_CONFIG) {
  if (typeof ownerId !== 'string' || !/^u_[a-f0-9]{64}$/.test(ownerId)) throw fault('IMAGE_NOT_AVAILABLE', '照片归属需要核对');
  const prefix = 'cloud://' + config.environmentId + '.' + config.storageBucket + '/' + config.sealedPrefix + ownerId + '/';
  if (typeof fileId !== 'string' || !fileId.startsWith(prefix) || !/^us_[a-f0-9]{64}\/[a-f0-9]{32}\.(jpg|png)$/.test(fileId.slice(prefix.length))) {
    throw fault('IMAGE_NOT_AVAILABLE', '这条记录暂无可核验照片');
  }
  return fileId;
}
function createImages(runtime, deps = {}) {
  const config = Object.assign({}, DEFAULT_CONFIG, deps.config || {});
  const image = deps.image || { normalize };
  const download = deps.download || ((id, maximum) => downloadBounded(runtime.cloud, id, maximum));
  async function preview(fileId, ownerId, expectedHash, timing = {}) {
    sealedFile(fileId, ownerId, config);
    if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) throw fault('IMAGE_CHANGED', '封存照片核验未通过，请重新上传');
    const started = Date.now();
    const bytes = await download(fileId, config.maxSizeBytes);
    timing.downloadMs = Date.now() - started;
    const processing = Date.now();
    if (!Buffer.isBuffer(bytes) || bytes.length > config.maxSizeBytes) throw invalid('照片超过大小限制');
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== expectedHash) throw fault('IMAGE_CHANGED', '封存照片核验未通过，请重新上传');
    // 此路径仅用于与可信哈希一致的封存图；上传时已去除元数据，避免重复有损重编码。
    let dimensions, mimeType;
    if (bytes.length >= 24 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      dimensions = jpegDimensions(bytes); mimeType = 'image/jpeg';
    } else if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.toString('ascii', 12, 16) === 'IHDR') {
      dimensions = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }; mimeType = 'image/png';
    } else throw invalid('封存照片格式需要重新核对');
    checkDimensions(dimensions.width, dimensions.height, config);
    const result = require('./image-preview').imagePreview(Object.assign({ bytes, mimeType }, dimensions));
    timing.processingMs = Date.now() - processing;
    timing.mode = 'hash_verified_sealed';
    return result;
  }
  async function verified(fileId, ownerId, expectedHash) {
    sealedFile(fileId, ownerId, config);
    const bytes = await download(fileId, config.maxSizeBytes);
    if (!Buffer.isBuffer(bytes) || bytes.length > config.maxSizeBytes) throw invalid('照片超过大小限制');
    const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
    if (expectedHash !== undefined && (!/^[a-f0-9]{64}$/.test(expectedHash) || expectedHash !== fileHash)) throw fault('IMAGE_CHANGED', '封存照片核验未通过，请重新上传');
    const sessionId = fileId.slice(('cloud://' + config.environmentId + '.' + config.storageBucket + '/' + config.sealedPrefix + ownerId + '/').length).split('/')[0];
    return Object.assign({}, image.normalize(bytes, config), { fileHash, sessionId });
  }
  async function publish(verifiedImage, catId, sourceId, createdIds) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const cloudPath = config.publicPrefix + catId + '/' + sourceId + '/' + nonce + '.' + verifiedImage.extension;
    const expected = 'cloud://' + config.environmentId + '.' + config.storageBucket + '/' + cloudPath;
    // 仅本次随机副本可被失败清理，永不删除封存原图或他人既有公开图。
    if (runtime.storageLedger) await runtime.storageLedger.track(verifiedImage.sessionId, expected);
    createdIds.push(expected);
    const result = await runtime.cloud.uploadFile({ cloudPath, fileContent: verifiedImage.bytes });
    if (!result || result.fileID !== expected) throw fault('PUBLIC_COPY_FAILED', '公开照片副本创建失败，请重试');
    return expected;
  }
  async function cleanup(ids) {
    if (!ids.length) return;
    try { await runtime.cloud.deleteFile({ fileList: ids.slice() }); } catch (_) { /* 清理故障只留下无数据库引用的副本，不改变审核结果。 */ }
  }
  const commit = async (tx, ids) => { if (runtime.storageLedger) await runtime.storageLedger.commit(tx, ids); };
  return { verified, preview, publish, cleanup, commit, config };
}
module.exports = { createImages, DEFAULT_CONFIG, sealedFile, normalize, checkDimensions, jpegDimensions, fetchBounded, downloadBounded };
