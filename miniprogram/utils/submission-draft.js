// 草稿仅保留在本次小程序运行的内存中，不把临时照片和地点写入本地缓存。
const drafts = Object.create(null);
const pad = value => String(value).padStart(2, '0');
function requestKey() { return 'note_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12); }
function currentDiscovery() {
  const china = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return { date: china.getUTCFullYear() + '-' + pad(china.getUTCMonth() + 1) + '-' + pad(china.getUTCDate()), time: pad(china.getUTCHours()) + ':' + pad(china.getUTCMinutes()) };
}
function discoveryISO(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\d{2}:\d{2}$/.test(time || '')) throw new Error('请选择完整的发现时间');
  const iso = date + 'T' + time + ':00+08:00';
  const stamp = new Date(iso).getTime();
  if (!Number.isFinite(stamp)) throw new Error('发现时间格式不正确');
  const china = new Date(stamp + 8 * 60 * 60 * 1000);
  const roundTrip = china.getUTCFullYear() + '-' + pad(china.getUTCMonth() + 1) + '-' + pad(china.getUTCDate()) + ' ' + pad(china.getUTCHours()) + ':' + pad(china.getUTCMinutes());
  if (roundTrip !== date + ' ' + time) throw new Error('发现时间格式不正确');
  if (china.getUTCFullYear() < 2000) throw new Error('请选择 2000 年之后的发现时间');
  if (stamp > Date.now()) throw new Error('发现时间不能晚于现在');
  return new Date(stamp).toISOString();
}
function saveDraft(value) { const id = requestKey(); drafts[id] = Object.assign({}, value); return id; }
function getDraft(id) { return drafts[id] ? Object.assign({}, drafts[id]) : null; }
function updateDraft(id, value) { if (drafts[id]) drafts[id] = Object.assign({}, drafts[id], value); }
function clearDraft(id) { if (id) delete drafts[id]; }
function statusLabel(status) { return ({ pending: '待审核', approved: '已通过', rejected: '未通过', withdrawn: '已撤回' })[status] || '状态待确认'; }
function errorText(error) {
  let message = (error && (error.message || error.errMsg)) || '暂时无法完成，请稍后重试';
  if (/response size exceeded|EXCEED_MAX_RESPONSE_SIZE|-501000/i.test(message)) message = '照片预览数据过大，暂时无法打开。请稍后重新加载照片';
  else if (/cloud\.callFunction:fail|request:fail/i.test(message)) message = '服务暂时未连上，请检查网络后重试';
  else if (error && error.code === 'UPLOAD_EXPIRED') message = '照片上传已过期，文字仍保留。请重新上传这张照片后再提交';
  else if (error && ['FORBIDDEN','PERMISSION_DENIED','UNAUTHENTICATED','ACCOUNT_UNAVAILABLE'].includes(error.code)) message = /[\u3400-\u9fff]/.test(message) ? message : '当前账号暂无此操作权限，请联系负责人核对';
  else if (!/[\u3400-\u9fff]/.test(message)) message = '操作暂未完成，请检查网络后重试';
  return message;
}
function errorDetails(error) { return [error && error.code ? '错误代码：' + error.code : '', error && error.requestId ? '请求编号：' + error.requestId : ''].filter(Boolean).join('\n'); }
function isCancel(error) { return /cancel/i.test((error && (error.errMsg || error.message)) || ''); }
function submitAttempt(page, method, payload, api) { return require('./submission-attempt').submitAttempt(page, method, payload, api); }
module.exports = { requestKey, currentDiscovery, discoveryISO, saveDraft, getDraft, updateDraft, clearDraft, statusLabel, errorText, errorDetails, isCancel, submitAttempt };
