const PREFIX = require('./storage-config').root + 'yzym/public/announcements/';
function publicIds(record) {
  if (!record || typeof record._id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(record._id)) return [];
  const prefix = PREFIX + record._id + '/';
  return (Array.isArray(record.imageFileIds) ? record.imageFileIds : []).slice(0, 3).filter(id => typeof id === 'string' && id.startsWith(prefix) && /^[A-Za-z0-9_-]{1,100}\/[a-f0-9]{32}\.(jpg|png)$/.test(id.slice(prefix.length)));
}
async function displayedImages(cloud, record, withKeys = false) {
  const ids = publicIds(record);
  if (!ids.length) return [];
  const response = await cloud.getTempFileURL({ fileList: ids.map(fileID => ({ fileID, maxAge: 60 })) });
  return ids.flatMap(id => {
    const file = (response.fileList || []).find(f => f.fileID === id && f.status === 0);
    try { const url = new URL(file && file.tempFileURL); if (url.protocol === 'https:' && !url.username && !url.password) return [Object.assign({ url: url.href }, withKeys ? { key: require('crypto').createHash('sha256').update(id).digest('hex') } : {})]; } catch (_) { /* 不输出错误或替代文件地址。 */ }
    return [];
  });
}
module.exports = { publicIds, displayedImages };
