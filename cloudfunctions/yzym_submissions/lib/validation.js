const crypto = require('crypto');
function invalid(message) { return Object.assign(new Error(message), { businessCode: 'INVALID_ARGUMENT' }); }
function identifier(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw invalid(label + '无效');
  return value;
}
function requestKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(value)) throw invalid('请使用有效的提交编号');
  return value;
}
function text(value, label, min, max) {
  if (value === undefined && min === 0) value = '';
  if (typeof value !== 'string') throw invalid(label + '需要填写文字');
  const clean = value.trim();
  if (clean.length < min || clean.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(clean)) throw invalid(label + '长度应为 ' + min + '–' + max + ' 字');
  return clean;
}
function choice(value, allowed, label) {
  if (!allowed.includes(value)) throw invalid(label + '无效');
  return value;
}
function date(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) throw invalid(label + '格式无效');
  const year = Number(value.slice(0, 4)), month = Number(value.slice(5, 7)), day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
      Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) throw invalid(label + '日期无效');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.getTime() > Date.now() || parsed.getUTCFullYear() < 2000) throw invalid(label + '不能是未来时间');
  return parsed;
}
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function id(prefix, ownerId, key) { return prefix + '_' + hash(ownerId + ':' + key); }
function fingerprint(payload) { return hash(JSON.stringify(payload)); }
function uploadFileId(value, session, config) {
  if (typeof value !== 'string' || value.length > 500) throw invalid('上传文件编号无效');
  const match = /^cloud:\/\/([^/]+)\/(.+)$/.exec(value);
  if (!match || match[1] !== config.environmentId + '.' + config.storageBucket || match[2] !== session.cloudPath || /[?#%\\]/.test(match[2])) {
    throw Object.assign(new Error('上传文件与当前会话不一致，请重新选择照片'), { businessCode: 'UPLOAD_MISMATCH' });
  }
  return value;
}
module.exports = { identifier, requestKey, text, choice, date, hash, id, fingerprint, uploadFileId, invalid };
