const crypto = require('crypto');
function invalid(message) { return Object.assign(new Error(message), {businessCode:'INVALID_ARGUMENT'}); }
function text(value, label, min, max) {
  if (typeof value !== 'string') throw invalid('请填写' + label);
  const result = value.trim();
  if (result.length < min || result.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(result)) throw invalid(label + '须为 ' + min + '–' + max + ' 字');
  return result;
}
function choice(value, list, label) { if (typeof value !== 'string' || !list.includes(value)) throw invalid(label + '不正确'); return value; }
function identifier(value) { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw invalid('记录编号不正确'); return value; }
function requestKey(value) { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(value)) throw invalid('提交编号不正确'); return value; }
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function id(prefix, userId, key) { return prefix + '_' + hash(userId + ':' + key); }
function fingerprint(value) { return hash(JSON.stringify(value)); }
const DIRECTIONS = ['照片审核','档案维护','地图维护','公告内容','猫咪观察','救助协助'];
function application(event) {
  if (!Array.isArray(event.directions) || !event.directions.length || event.directions.length > DIRECTIONS.length || new Set(event.directions).size !== event.directions.length || event.directions.some(d => !DIRECTIONS.includes(d))) throw invalid('请选择有效的参与方向');
  return {displayName:text(event.displayName,'称呼',1,30),collegeGrade:text(event.collegeGrade,'学院/年级',1,60),
    availableTime:text(event.availableTime,'可参与时间',1,200),
    directions:DIRECTIONS.filter(d=>event.directions.includes(d)),introduction:text(event.introduction,'自我介绍',1,500),reason:text(event.reason,'申请原因',1,500)};
}
module.exports = {invalid,text,choice,identifier,requestKey,id,fingerprint,DIRECTIONS,application};
