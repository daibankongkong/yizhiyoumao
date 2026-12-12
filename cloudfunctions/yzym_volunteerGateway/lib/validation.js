const crypto = require('crypto');
function invalid(message) { return Object.assign(new Error(message), { businessCode: 'INVALID_ARGUMENT' }); }
function identifier(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw invalid((label || '编号') + '无效');
  return value;
}
function requestKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(value)) throw invalid('请使用有效的操作编号');
  return value;
}
function text(value, label, min, max) {
  if (value === undefined && min === 0) value = '';
  if (typeof value !== 'string') throw invalid(label + '需要填写文字');
  const clean = value.trim();
  if (clean.length < min || clean.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(clean)) throw invalid(label + '长度应为 ' + min + '–' + max + ' 字');
  return clean;
}
function choice(value, allowed, label) { if (!allowed.includes(value)) throw invalid(label + '无效'); return value; }
function version(value) { if (!Number.isInteger(value) || value < 0 || value > 1000000) throw invalid('审核版本无效，请刷新记录'); return value; }
function boolean(value, label) { if (typeof value !== 'boolean') throw invalid(label + '需要明确选择'); return value; }
function offset(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return 0;
  if (typeof cursor !== 'string' || !/^offset_[0-9]{1,5}$/.test(cursor) || Number(cursor.slice(7)) > 10000) throw invalid('分页编号无效');
  return Number(cursor.slice(7));
}
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function id(prefix, ownerId, key) { return prefix + '_' + hash(ownerId + ':' + key); }
function fingerprint(payload) { return hash(JSON.stringify(payload)); }
function cat(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('请填写新猫档案');
  const tags = value.personalityTags === undefined ? [] : value.personalityTags;
  if (!Array.isArray(tags) || tags.length > 6) throw invalid('性格标签最多 6 个');
  const cleaned = tags.map(tag => text(tag, '性格标签', 1, 12));
  if (new Set(cleaned).size !== cleaned.length) throw invalid('性格标签不能重复');
  return { name: text(value.name, '名字', 1, 30), sex: choice(value.sex, ['male', 'female', 'unknown'], '性别'),
    coatColor: text(value.coatColor, '毛色', 1, 30), ageEstimate: text(value.ageEstimate, '年龄估计', 0, 60),
    breed: text(value.breed === undefined ? '未知' : value.breed, '品种', 1, 30), bodySize: choice(value.bodySize, ['small', 'medium', 'large', 'unknown'], '体型'),
    neuterStatus: choice(value.neuterStatus, ['yes', 'no', 'unknown'], '绝育情况'), personalityTags: cleaned, intro: text(value.intro, '简介', 0, 500) };
}
module.exports = { invalid, identifier, requestKey, text, choice, version, boolean, offset, hash, id, fingerprint, cat };
