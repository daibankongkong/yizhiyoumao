const PREFIX = 'yzym-private-preview-';
const MAX_BYTES = 2 * 1024 * 1024;
const activeFiles = new Map();
function managed(filePath) {
  if (!wx.env || typeof filePath !== 'string' || !filePath.startsWith(wx.env.USER_DATA_PATH + '/')) return false;
  return /^yzym-private-preview-[a-zA-Z0-9_-]+\.(jpg|png)$/.test(filePath.slice((wx.env.USER_DATA_PATH + '/').length));
}
function invoke(manager, action, options) { return new Promise((resolve, reject) => manager[action](Object.assign({}, options, {success:resolve, fail:reject}))); }
async function cleanup(options = {}) {
  if (!options.preserveActive) activeFiles.clear();
  if (!wx.getFileSystemManager || !wx.env || !wx.env.USER_DATA_PATH) return;
  const manager = wx.getFileSystemManager();
  try {
    const result = await invoke(manager, 'readdir', {dirPath:wx.env.USER_DATA_PATH});
    await Promise.all((result.files || []).filter(name => /^yzym-private-preview-[a-zA-Z0-9_-]+\.(jpg|png)$/.test(name)).map(async name => {
      const filePath = wx.env.USER_DATA_PATH + '/' + name;
      // 正在显示和正在写入的照片都保留；只回收本模块遗留的缓存。
      if (options.preserveActive && activeFiles.get(filePath) > Date.now()) return;
      await remove(filePath);
    }));
  } catch (_) { /* 清理失败不假装读取成功，也不触碰其他本地文件。 */ }
}
async function remove(filePath) {
  if (!managed(filePath)) return;
  activeFiles.delete(filePath);
  await invoke(wx.getFileSystemManager(), 'unlink', { filePath }).catch(() => {});
}
async function available(filePath) {
  if (!managed(filePath) || !(activeFiles.get(filePath) > Date.now())) return false;
  try { await invoke(wx.getFileSystemManager(), 'getFileInfo', { filePath }); return activeFiles.get(filePath) > Date.now(); }
  catch (_) { activeFiles.delete(filePath); return false; }
}
async function show(image, options = {}) {
  if (!image || !['image/jpeg','image/png'].includes(image.mimeType) || !Number.isInteger(image.sizeBytes) || image.sizeBytes < 1 || image.sizeBytes > MAX_BYTES ||
      typeof image.imageBase64 !== 'string' || image.imageBase64.length !== Math.ceil(image.sizeBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.imageBase64)) throw new Error('照片暂时无法查看，请稍后重试');
  await cleanup({ preserveActive: !!options.keepExisting });
  const manager = wx.getFileSystemManager();
  const filePath = wx.env.USER_DATA_PATH + '/' + PREFIX + Date.now() + '-' + Math.random().toString(36).slice(2,10) + (image.mimeType === 'image/png' ? '.png' : '.jpg');
  const discard = () => remove(filePath);
  const storageFull = error => /maximum size.*storage|storage.*limit|quota|no space|ENOSPC/i.test(String(error && (error.errMsg || error.message) || ''));
  // 先登记，防止并发加载另一张照片时将未写完的文件当作遗留缓存删除。
  activeFiles.set(filePath, Date.now() + 120000);
  try {
    try {
      await invoke(manager, 'writeFile', {filePath, data:image.imageBase64, encoding:'base64'});
    } catch (error) {
      if (!storageFull(error)) throw error;
      await cleanup({ preserveActive: true });
      await invoke(manager, 'writeFile', {filePath, data:image.imageBase64, encoding:'base64'});
    }
    await new Promise((resolve,reject) => wx.getImageInfo({src:filePath,success:resolve,fail:reject}));
    activeFiles.set(filePath, Date.now() + 120000);
    setTimeout(discard,120000);
    return filePath;
  } catch (error) {
    await discard();
    if (storageFull(error)) throw Object.assign(new Error('本地照片缓存空间不足，请完全退出小程序后重新打开，再加载照片。'), { code: 'LOCAL_PHOTO_STORAGE_FULL' });
    throw error;
  }
}
module.exports = {show,cleanup,remove,available};
