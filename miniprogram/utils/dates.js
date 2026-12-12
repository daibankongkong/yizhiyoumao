// 公开档案时间统一按中国标准时间展示，不受模拟器时区影响。
function dateLabel(value, withTime) {
  if (!value) return '待记录';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '待记录';
  const china = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const pad = n => String(n).padStart(2, '0');
  const day = china.getUTCFullYear() + '.' + pad(china.getUTCMonth() + 1) + '.' + pad(china.getUTCDate());
  return withTime ? day + ' ' + pad(china.getUTCHours()) + ':' + pad(china.getUTCMinutes()) : day;
}
module.exports = { dateLabel };
