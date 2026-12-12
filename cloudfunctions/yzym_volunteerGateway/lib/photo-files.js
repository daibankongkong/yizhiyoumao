const { DEFAULT_CONFIG } = require('./private-image');
const PREFIX = 'cloud://' + DEFAULT_CONFIG.environmentId + '.' + DEFAULT_CONFIG.storageBucket + '/yzym/public/cats/';
function validFile(file, row, catId = row.catId) {
  if (typeof file !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(catId || '') || !/^[A-Za-z0-9_-]{1,100}$/.test(row._id || '')) return false;
  const root = PREFIX + catId + '/' + row._id + '/';
  return file.startsWith(root) && /^[a-f0-9]{32}\.(jpg|png)$/.test(file.slice(root.length));
}
function obsoleteFiles(row) {
  const history = Array.isArray(row.photoStorageHistory) ? row.photoStorageHistory.slice(0, 100) : [];
  return [...new Set((Array.isArray(row.obsoletePublicFileIds) ? row.obsoletePublicFileIds : []).filter(file =>
    validFile(file, row) || history.some(entry => /^pm_[a-f0-9]{64}$/.test(entry.reviewLogId || '') &&
      Array.isArray(entry.fileIds) && entry.fileIds.includes(file) && validFile(file, row, entry.catId))))];
}
module.exports = { validFile, obsoleteFiles };
