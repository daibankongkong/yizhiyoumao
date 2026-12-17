const config = require('../config/env');
const cloud = require('./cloud');
const auth = require('./auth');
const catalog = require('./catalog');
const preview = require('./private-preview');
const { dateLabel } = require('../utils/dates');
const { requestKey } = require('../utils/submission-draft');
const PERMISSION_OPTIONS = [
  { value: 'photo.review', label: '照片审核' },
  { value: 'newCat.review', label: '新猫审核' },
  { value: 'cat.edit', label: '档案维护' },
  { value: 'location.edit', label: '地图维护' },
  { value: 'timeline.edit', label: '时间线维护' },
  { value: 'observation.review', label: '便利贴处理' },
  { value: 'feedback.process', label: '意见反馈处理' }
];
const DEFAULT_PERMISSIONS = PERMISSION_OPTIONS.slice(0, 6).map(item => item.value);
const QUEUES = [
  { value: 'photos', label: '照片', permission: 'photo.review' },
  { value: 'newCats', label: '新猫', permission: 'newCat.review' },
  { value: 'observations', label: '便利贴', permission: 'observation.review' },
  { value: 'feedback', label: '反馈', permission: 'feedback.process' },
  { value: 'applications', label: '申请', permission: 'application.review', superOnly: true },
  { value: 'volunteers', label: '志愿者', permission: 'volunteer.manage', superOnly: true }
];
const TYPE_LABELS = { photos: '照片审核', newCats: '新猫审核', contributions: '计榜复核', observations: '便利贴', feedback: '意见反馈', applications: '志愿者申请', volunteers: '志愿者权限' };
const STATUS_LABELS = { pending: '待审核', approved: '已通过', rejected: '未通过', withdrawn: '已撤回', processing: '处理中', resolved: '已解决', closed: '已关闭', active: '参与中', disabled: '已停用' };
const CATEGORY_LABELS = { bug: '使用问题', data_error: '资料纠错', suggestion: '改进建议', other: '其他' };
const CAT_STATE_LABELS = { normal: '状态正常', eating: '正在进食', resting: '正在休息', needs_attention: '需要关注', not_seen: '这次没有看到', other: '其他观察' };
const validCatId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
// 审核记录只给出关联编号；用实时公开档案补充名字，不把公开封面当作投稿附图。
async function withCatNames(records, type) {
  if (!['photos', 'observations', 'contributions'].includes(type)) return records;
  const ids = Array.from(new Set(records.filter(Boolean).map(record => record.catId).filter(validCatId)));
  if (!ids.length) return records;
  const names = new Map();
  try {
    for (let start = 0; start < ids.length; start += 20) {
      const cats = await catalog.getCatsByIds(ids.slice(start, start + 20));
      cats.forEach(cat => { if (ids.includes(cat._id) && typeof cat.name === 'string' && cat.name.trim()) names.set(cat._id, cat.name.trim().slice(0, 30)); });
    }
  } catch (_) {
    return records.map(record => record && validCatId(record.catId) ? Object.assign({}, record, { catName: '', catLookupFailed: true }) : record);
  }
  return records.map(record => record && validCatId(record.catId) ? Object.assign({}, record, { catName: names.get(record.catId) || '', catLookupFailed: false }) : record);
}
async function ensureProfile() {
  if (config.mode !== 'cloud') throw Object.assign(new Error('请连接云开发后使用志愿者中心'), { code: 'DEMO_MODE' });
  if (!getApp().globalData.user) await auth.login();
}
async function invoke(action, payload) { await ensureProfile(); return cloud.call('volunteerGateway', Object.assign({}, payload, { action })); }
function capabilities() {
  return invoke('capabilities').then(result => {
    if (!result || !['volunteer', 'super_volunteer'].includes(result.role) || !Array.isArray(result.permissions)) throw Object.assign(new Error('需要志愿者权限'), { code: 'FORBIDDEN' });
    return { role: result.role, permissions: result.permissions.filter(value => typeof value === 'string'),
      canReviewContributions: result.canReviewContributions === true };
  });
}
function allowedQueues(capability) {
  const queues = QUEUES.filter(item => (!item.superOnly || capability.role === 'super_volunteer') && capability.permissions.includes(item.permission));
  // 旧网关尚未支持计榜复核，不显示无法打开的入口。
  if (capability.canReviewContributions && queues.some(item => ['photos','newCats'].includes(item.value))) {
    queues.push({ value: 'contributions', label: TYPE_LABELS.contributions });
  }
  return queues;
}
function presentRecord(record, type) {
  const id = record.id || record._id || record.userId || '';
  const catId = ['photos', 'observations', 'contributions'].includes(type) && validCatId(record.catId) ? record.catId : '';
  const catName = catId && typeof record.catName === 'string' ? record.catName.trim().slice(0, 30) : '';
  const title = catName ? catName + ' · ' + (record.entryKind === 'sticky_note' ? '便利贴留言' : type === 'photos' ? '照片投稿' : '便利贴') : record.entryKind === 'sticky_note' ? '便利贴留言' : type === 'applications' ? (record.displayName || '志愿者申请') : type === 'volunteers' ? (record.nickname || '校园志愿者') : type === 'feedback' ? (CATEGORY_LABELS[record.category] || '意见反馈') : type === 'newCats' ? '待确认的新猫线索' : type === 'photos' ? '猫咪照片' : '校园便利贴';
  const item = { id, type, title, authorName: typeof record.authorName === 'string' ? record.authorName.slice(0, 30) : '', queueLabel: TYPE_LABELS[type] || '', status: record.status || (type === 'volunteers' ? 'active' : ''), statusLabel: STATUS_LABELS[record.status] || (type === 'volunteers' ? (record.role === 'super_volunteer' ? '超级志愿者' : '志愿者') : '状态待确认'), submittedLabel: dateLabel(record.submittedAt || record.createdAt, true), location: record.discoveredLocation || record.locationName || '', description: type === 'applications' ? (record.collegeGrade || '') : type === 'volunteers' ? (record.permissions || []).map(value => (PERMISSION_OPTIONS.find(option => option.value === value) || {}).label || '').filter(Boolean).join(' · ') : (record.description || '').slice(0, 120), hasPhoto: !!record.hasPhoto || !!record.hasImage || Number(record.imageCount) > 0, reviewVersion: type === 'volunteers' ? record.roleVersion : record.reviewVersion };
  if (catId) Object.assign(item, { catId, catName, catLabel: catName || (record.catLookupFailed ? '猫咪信息暂未读取，请打开详情核对' : '关联猫咪档案暂不可用') });
  if (type === 'contributions') {
    item.title = (catName ? catName + ' · ' : '') + (record.newCatReportId ? '新猫线索附图' : '照片投稿');
    item.statusLabel = '待复核';
    item.approvedLabel = dateLabel(record.approvedAt, true);
  }
  if (type === 'observations') item.attachmentLabel = item.hasPhoto ? '含投稿附图' : record.entryKind === 'sticky_note' ? '文字留言 · 未附照片' : '文字观察 · 未附照片';
  if (type === 'volunteers') { item.role = record.role; item.permissions = Array.isArray(record.permissions) ? record.permissions.slice() : []; }
  return item;
}
function presentDetail(record, type) {
  if (!record) return null;
  const identity = presentRecord(record, type);
  if (type === 'contributions') return Object.assign({}, identity, { typeLabel: TYPE_LABELS.contributions,
    description: record.description || '', discoveredLabel: dateLabel(record.discoveredAt, true), imageCount: record.imageCount,
    canAct: record.status === 'approved' && record.contributionReviewStatus === 'pending' && identity.hasPhoto && Number.isInteger(record.reviewVersion) });
  return Object.assign({}, record, identity, { catStateLabel: CAT_STATE_LABELS[record.catState] || '状态待核对', description: record.description || '', discoveredLabel: dateLabel(record.discoveredAt || record.observedAt, true), categoryLabel: CATEGORY_LABELS[record.category] || '其他', typeLabel: record.entryKind === 'sticky_note' ? '便利贴留言' : TYPE_LABELS[type] || '待处理记录', reviewVersion: type === 'volunteers' ? record.roleVersion : record.reviewVersion, canAct: Number.isInteger(type === 'volunteers' ? record.roleVersion : record.reviewVersion) && (type === 'volunteers' ? record.role === 'volunteer' : type === 'feedback' ? ['pending', 'processing'].includes(record.status) : record.status === 'pending'), linkedNewCat: type === 'photos' && !!record.newCatReportId && !record.catId });
}
function queueCounts() { return invoke('queueCounts').then(result => result.counts || {}); }
function listQueue(type, cursor, { includeCatNames = true } = {}) {
  const action = type === 'applications' ? 'listApplications' : type === 'volunteers' ? 'listVolunteers' : 'listQueue';
  const payload = type === 'applications' || type === 'volunteers' ? { cursor: cursor || null } : { type, cursor: cursor || null };
  return invoke(action, payload).then(async result => {
    const items = result.items || [];
    const rows = includeCatNames ? await withCatNames(items, type) : items;
    return { items: rows.map(record => presentRecord(record, type)), nextCursor: result.nextCursor || '' };
  });
}
async function getReview(type, id) {
  if (type === 'volunteers') {
    // 沿用已有、逐页验权的名单接口；不从页面参数接收角色或参与权限。
    let cursor = '';
    for (let page = 0; page < 10; page++) {
      const result = await listQueue(type, cursor);
      const record = result.items.find(item => item.id === id);
      if (record) return Object.assign({}, record, { typeLabel: TYPE_LABELS.volunteers, canAct: record.role === 'volunteer' && Number.isInteger(record.reviewVersion) });
      if (!result.nextCursor || result.nextCursor === cursor) return null;
      cursor = result.nextCursor;
    }
    throw new Error('名单较长，请返回列表刷新后重新选择这位志愿者。');
  }
  return invoke(type === 'applications' ? 'getApplication' : 'getReview', type === 'applications' ? { id } : { type, id }).then(async record => presentDetail((await withCatNames([record], type))[0], type));
}
async function reviewImage(type, id, imageIndex, options = {}) {
  const image = await invoke('reviewImage', { type, id, imageIndex: imageIndex || 0 });
  const path = await preview.show(image, { keepExisting: true });
  return options.withMetadata ? { path, previewToken: image.previewToken || '', expiresAt: Date.now() + 100000 } : path;
}
function checkReviewImage(type, id, imageIndex, previewToken) { return invoke('checkReviewImage', { type, id, imageIndex, previewToken }); }
function mutationKey(page, payload) { const fingerprint = JSON.stringify(payload); if (page._mutationPayload !== fingerprint) { page._mutationPayload = fingerprint; page._mutationKey = requestKey(); } return page._mutationKey; }
function reviewPhoto(payload) { return invoke('reviewPhoto', payload); }
function reviewContribution(payload) { return invoke('reviewContribution', payload); }
function reviewNewCat(payload) { return invoke('reviewNewCat', payload); }
function reviewObservation(payload) { return invoke('reviewObservation', payload); }
function processFeedback(payload) { return invoke('processFeedback', payload); }
function reviewApplication(payload) { return invoke('reviewApplication', payload); }
function assignPermission(payload) { return invoke('assignPermission', payload); }
function revokeVolunteer(payload) { return invoke('manageVolunteer', Object.assign({}, payload, { operation: 'revoke' })); }
module.exports = { PERMISSION_OPTIONS, DEFAULT_PERMISSIONS, ensureProfile, capabilities, allowedQueues, presentRecord, presentDetail, queueCounts, listQueue, getReview, reviewImage, checkReviewImage, mutationKey, reviewPhoto, reviewContribution, reviewNewCat, reviewObservation, processFeedback, reviewApplication, assignPermission, revokeVolunteer };
