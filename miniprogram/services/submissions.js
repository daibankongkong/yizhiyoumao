const config = require('../config/env');
const { call } = require('./cloud');
const auth = require('./auth');
const { dateLabel } = require('../utils/dates');
const { requestKey, statusLabel } = require('../utils/submission-draft');
function requireCloud() { if (config.mode !== 'cloud') throw Object.assign(new Error('演示模式无法提交真实记录，请连接云环境后使用'), { code: 'DEMO_MODE' }); }
async function ensureIdentity() { requireCloud(); if (!getApp().globalData.user) await auth.login(); }
async function invoke(action, payload) { await ensureIdentity(); return call('submissions', Object.assign({}, payload, { action })); }
async function choosePhoto() {
  // 相册选择是本地操作；网络条件检查统一放在实际上传前，避免点击后空等。
  requireCloud();
  const chosen = await wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['compressed'] });
  const file = chosen.tempFiles && chosen.tempFiles[0];
  if (!file || !file.tempFilePath) throw new Error('没有读取到照片，请重新选择');
  return { filePath: file.tempFilePath, size: file.size || 0 };
}
async function uploadSelectedPhoto(photo, purpose, options = {}) {
  await ensureIdentity();
  const { upload } = require('./private-upload');
  return upload({ filePath: photo.filePath, size: photo.size, purpose, requestKey: requestKey(), onStage: options.onStage, onProgress: options.onProgress });
}
function submitPhoto(payload) { return invoke('submitPhoto', payload); }
function submitObservation(payload) { return invoke('submitObservation', payload); }
function submitNewCat(payload) { return invoke('submitNewCat', payload); }
function listMine(type, cursor, status = 'all') { return invoke('listMine', Object.assign({ type, status }, cursor ? { cursor } : {})); }
function getMine(type, id) { return invoke('getMine', { type, id }); }
async function getRejected(type, id) {
  if (!['photos','newCats','observations'].includes(type)) throw new Error('这类记录暂不支持重新投稿');
  const record = await getMine(type, id);
  if (!record || record.status !== 'rejected') throw new Error('记录状态已有变化，请返回“我的记录”刷新后查看');
  if (type === 'photos' && record.newCatReportId) throw new Error('请到“我的记录”的新猫线索分类修改对应线索');
  return record;
}
function recordNextStep(item, type) {
  if (type === 'reviews') return '';
  if (item.status === 'pending') return '等待志愿者审核。通过前不会公开。';
  if (item.status === 'rejected') return type === 'photos' && item.newCatReportId
    ? '请到新猫线索里查看原因并修改。' : '可以按审核说明修改后重新投稿。';
  if (item.status === 'withdrawn') return '内容已撤回，当前不会公开展示。';
  if (item.status !== 'approved') return '';
  if (type === 'photos') return '审核已通过。确认有效的照片会计入贡献榜，猫粮按活动规则核对。';
  if (type === 'observations') return item.entryKind === 'sticky_note' ? '留言已贴到便利贴墙。' : '这条观察记录已通过审核。';
  if (type === 'newCats' && item.resolutionType === 'created') return '已为这只猫建立档案。';
  if (type === 'newCats' && item.resolutionType === 'merged') return '这条线索已并入已有猫咪档案。';
  return '审核已通过。';
}
function presentRecord(item, type) {
  const recordType = item.type || type;
  const names = { photos: '猫咪照片', newCats: '新猫线索', observations: '便利贴', reviews: '审核记录', cat_photo: '照片审核', new_cat: '新猫审核', observation: '便利贴处理' };
  const targetNames = { photo: '照片审核', new_cat_report: '新猫线索审核', observation: '便利贴处理', application: '志愿者申请审核', contribution: '计榜复核' };
  const contributionLabel = recordType === 'reviews' && item.targetType === 'contribution'
    && ({ approved: '已计榜', rejected: '未计榜' })[item.status];
  const title = recordType === 'observations' ? (item.entryKind === 'sticky_note' ? '便利贴留言' : '观察记录') : recordType === 'reviews' ? targetNames[item.targetType] || '审核记录' : (item.newCatReportId ? '新猫线索附图' : names[recordType] || '我的记录');
  const catId = recordType === 'newCats' ? item.resolvedCatId : item.catId;
  const resultCatId = item.status === 'approved' && ['photos', 'newCats', 'observations'].includes(recordType)
    && typeof catId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(catId) ? catId : '';
  return Object.assign({}, item, {
    _id: item.id || item._id, recordType,
    title: item.catName ? item.catName + ' · ' + title : recordType === 'newCats' && item.suggestedName ? item.suggestedName + ' · ' + title : title,
    statusLabel: contributionLabel || (recordType === 'reviews' && !item.status ? '已处理' : statusLabel(item.status)),
    locationLabel: item.discoveredLocation || item.locationName || '',
    discoveryLabel: item.discoveredAt || item.observedAt ? dateLabel(item.discoveredAt || item.observedAt, true) : '',
    createdLabel: dateLabel(item.submittedAt || item.createdAt, true),
    reviewNote: item.reviewReason || '', hasImage: item.hasImage === true || item.imageCount > 0,
    canRetry: item.status === 'rejected' && ['photos','newCats','observations'].includes(recordType) && !(recordType === 'photos' && item.newCatReportId),
    nextStep: recordNextStep(item, recordType), resultCatId,
    resultLabel: resultCatId ? (recordType === 'observations' ? '查看便利贴墙' : '查看猫咪档案') : ''
  });
}
async function previewMine(type, id, imageIndex = 0) {
  const image = await invoke('privateImage', { type, id, imageIndex });
  return require('./private-preview').show(image);
}
module.exports = { choosePhoto, uploadSelectedPhoto, submitPhoto, submitObservation, submitNewCat, listMine, getMine, getRejected, presentRecord, previewMine };
