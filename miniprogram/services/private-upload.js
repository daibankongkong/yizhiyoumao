const cloud = require('./cloud');
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PIXELS = 8 * 1000 * 1000;
const MAX_DIMENSION = 4096;

function invoke(fn, args) {
  return new Promise((resolve, reject) => fn(Object.assign({}, args, { success: resolve, fail: reject })));
}
function error(message, code) { return Object.assign(new Error(message), { code }); }
function imageInfo(src) { return invoke(wx.getImageInfo, { src }); }
function fileSize(filePath) { const manager = wx.getFileSystemManager(); return invoke(manager.getFileInfo.bind(manager), { filePath }).then(r => r.size); }

async function prepare(filePath, maxSizeBytes) {
  const [info, initialSize] = await Promise.all([imageInfo(filePath), fileSize(filePath)]);
  let size = initialSize;
  if (!['jpeg', 'jpg', 'png'].includes(String(info.type).toLowerCase())) throw error('请选择 JPG 或 PNG 照片', 'UNSUPPORTED_IMAGE');
  const limit = Math.min(MAX_BYTES, maxSizeBytes || MAX_BYTES);
  if (size <= limit && info.width * info.height <= MAX_PIXELS && Math.max(info.width, info.height) <= MAX_DIMENSION) return { filePath, size };
  for (const [edge, quality] of [[2400, 80], [1800, 70], [1280, 60]]) {
    const ratio = Math.min(1, edge / Math.max(info.width, info.height));
    const result = await invoke(wx.compressImage, { src: filePath, quality, compressedWidth: Math.max(1, Math.floor(info.width * ratio)), compressedHeight: Math.max(1, Math.floor(info.height * ratio)) });
    const [checked, compressedSize] = await Promise.all([imageInfo(result.tempFilePath), fileSize(result.tempFilePath)]);
    size = compressedSize;
    if (size <= limit && checked.width * checked.height <= MAX_PIXELS && Math.max(checked.width, checked.height) <= MAX_DIMENSION) return { filePath: result.tempFilePath, size };
  }
  throw error('照片压缩后仍超过 2MB，请选择一张较小的 JPG 照片', 'IMAGE_TOO_LARGE');
}

async function upload({ filePath, purpose, requestKey, onProgress, onStage }) {
  const notify = (callback, value) => { if (typeof callback === 'function') { try { callback(value); } catch (_) {} } };
  notify(onStage, 'checking');
  const capabilities = await cloud.call('submissions', { action: 'capabilities' });
  if (!capabilities.uploadsEnabled) throw error(capabilities.uploadDisabledReason || '照片上传正在配置，请稍后再试', 'UPLOAD_NOT_READY');
  notify(onStage, 'preparing');
  const prepared = await prepare(filePath, capabilities.maxSizeBytes);
  notify(onStage, 'creating');
  const session = await cloud.call('submissions', { action: 'createUpload', purpose, requestKey });
  if (!session.uploadSessionId || !/^yzym\/pending\/[a-zA-Z0-9/_-]+\.(?:upload|jpg)$/.test(session.cloudPath || '')) throw error('上传会话返回异常，请重试', 'INVALID_UPLOAD_SESSION');
  notify(onStage, 'uploading');
  let lastProgress = -1, transferring = true;
  const progress = value => { const percent = Math.max(0, Math.min(100, Math.floor(Number(value)))); if (transferring && Number.isFinite(percent) && percent > lastProgress) { lastProgress = percent; notify(onProgress, percent); } };
  progress(0);
  const file = await new Promise((resolve, reject) => {
    const task = wx.cloud.uploadFile({ cloudPath: session.cloudPath, filePath: prepared.filePath, success: resolve, fail: reject });
    if (task && typeof task.onProgressUpdate === 'function') task.onProgressUpdate(r => progress(r.progress));
  });
  progress(100);
  transferring = false;
  notify(onStage, 'processing');
  await cloud.call('submissions', { action: 'confirmUpload', uploadSessionId: session.uploadSessionId, fileId: file.fileID });
  notify(onStage, 'complete');
  return { uploadSessionId: session.uploadSessionId, fileId: file.fileID };
}
module.exports = { upload, prepare };
