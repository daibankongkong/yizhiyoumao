const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const review = require('../miniprogram/services/review');
const draft = require('../miniprogram/utils/submission-draft');
const enums = require('../miniprogram/config/enums');
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function harness(kind = 'announcement-publish') {
  let page, confirm = true; const uploads = [], saved = [], previews = [], modals = [], navigation = [];
  const caps = { capabilities: async () => ({ role: 'super_volunteer', permissions: ['announcement.publish'] }), mutationKey: review.mutationKey };
  const service = { async upload(photo, progress) { uploads.push(structuredClone(photo)); progress(45); return { uploadSessionId: 'us_' + photo.id }; }, async publish(payload) { saved.push(structuredClone(payload)); return { id: 'ann_1', title: payload.title, imageCount: payload.uploadSessionIds.length }; } };
  const participation = { announcement: async () => ({ title: '通知', body: '已确认的消息', images: [{ url: 'https://example.test/photo' }] }) };
  const wx = { async showModal(options) { modals.push(options); return { confirm }; }, previewImage(options) { previews.push(options); }, navigateTo(options) { navigation.push(options); }, stopPullDownRefresh() {}, showToast() {}, setNavigationBarTitle() {}, navigateBack() {} };
  const modules = { '../../utils/navigation': { navigate(url) { if (wx.navigateTo) wx.navigateTo({url}); }, finish(url) { if (wx.navigateTo) wx.navigateTo({url}); }, back(url) { if (wx.navigateBack) wx.navigateBack(); } }, '../../services/review': caps, '../../services/announcements': service, '../../services/submissions': { choosePhoto: async () => ({ filePath: '/tmp/notice.png' }) }, '../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft': draft, '../../config/enums': enums, '../../services/participation': participation };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../miniprogram/pages', kind, 'index.js'), 'utf8'), { Page(value) { page = value; }, require: name => modules[name], wx, Object, Array, Number, Promise, Date });
  page.data = structuredClone(page.data);
  page.setData = function(patch) { for (const [key, value] of Object.entries(patch)) { const parts = key.split('.'); let target = this.data; for (const k of parts.slice(0, -1)) target = target[k]; target[parts.at(-1)] = value; } };
  const started = page.onLoad(kind === 'announcement-detail' ? { id: 'ann_1' } : {});
  return { page, started, caps, service, participation, uploads, saved, previews, modals, navigation, cancel() { confirm = false; } };
}
async function open(h) { await h.started; await h.page.onShow(); }
function ready(h) { h.page.field({ detail: { field: 'title', value: '校园猫咪观察提示' } }); h.page.field({ detail: { field: 'body', value: '请记录实际看到的情况。' } }); h.page.confirmed({ detail: { value: ['public'] } }); }
const photoEvent = h => ({ currentTarget: { dataset: { id: h.page.data.photos[0].id } } });
test('发布页只允许超级志愿者，伪造单项权限不能获得入口', async () => {
  for (const cap of [{ role: 'user', permissions: ['announcement.publish'] }, { role: 'volunteer', permissions: ['announcement.publish'] }, { role: 'super_volunteer', permissions: [] }]) {
    const h = harness(); h.caps.capabilities = async () => cap; await open(h); await h.page.choose(); await h.page.publish(); assert.equal(h.page.data.allowed, false); assert.equal(h.uploads.length, 0); assert.equal(h.saved.length, 0);
  }
});
test('最多三张照片，添加顺序、上传进度与本地放大预览一致', async () => {
  const h = harness(); await open(h); for (let i = 0; i < 4; i++) await h.page.choose(); assert.equal(h.uploads.length, 3); assert.equal(h.page.data.photos.length, 3); assert.ok(h.page.data.photos.every(p => p.status === 'uploaded' && p.progress === 100));
  h.page.previewPhoto(photoEvent(h)); assert.equal(h.previews[0].urls.length, 3); h.page.togglePreview(); assert.equal(h.page.data.preview, true); h.page.removePhoto(photoEvent(h)); assert.equal(h.page.data.photos.length, 2);
});
test('失败上传可以沿用编号重试；过期会话更换编号；未完成照片阻止发布', async () => {
  const h = harness(); await open(h); h.service.upload = async photo => { h.uploads.push(structuredClone(photo)); throw new Error('网络中断'); }; await h.page.choose(); ready(h); await h.page.publish(); assert.equal(h.saved.length, 0);
  await h.page.retryPhoto(photoEvent(h)); assert.equal(h.uploads[0].requestKey, h.uploads[1].requestKey);
  h.service.upload = async () => { throw Object.assign(new Error('过期'), { code: 'UPLOAD_EXPIRED' }); }; await h.page.retryPhoto(photoEvent(h)); assert.notEqual(h.page.data.photos[0].requestKey, h.uploads[0].requestKey);
});
test('公开确认和弹窗取消阻止发布，双击不会重复调用云端', async () => {
  const h = harness(); await open(h); ready(h); h.page.field({ detail: { field: 'title', value: '已核对通知' } }); await h.page.publish(); assert.equal(h.saved.length, 0); h.page.confirmed({ detail: { value: ['public'] } }); h.cancel(); await h.page.publish(); assert.equal(h.saved.length, 0);
  const yes = harness(); await open(yes); await yes.page.choose(); ready(yes); await Promise.all([yes.page.publish(), yes.page.publish()]); assert.equal(yes.saved.length, 1); assert.equal(yes.saved[0].uploadSessionIds.length, 1); assert.equal(yes.page.data.photos.length, 0); assert.equal(yes.page.data.result.id, 'ann_1'); assert.match(yes.modals[0].content, /将公开/);
});
test('发布网络重试保留草稿与请求编号，撤销权限清除页面资料', async () => {
  const h = harness(); await open(h); ready(h); h.service.publish = async payload => { h.saved.push(structuredClone(payload)); throw new Error('网络中断'); }; await h.page.publish(); await h.page.publish(); assert.equal(h.saved[0].requestKey, h.saved[1].requestKey); assert.equal(h.page.data.form.body, '请记录实际看到的情况。');
  h.service.publish = async () => { throw Object.assign(new Error('撤权'), { code: 'FORBIDDEN' }); }; await h.page.publish(); assert.equal(h.page.data.allowed, false); assert.equal(h.page.data.form.body, ''); assert.equal(h.page.data.result, null);
});
test('发布发现照片过期时，保留本地照片并要求重新上传和重新确认', async () => {
  const h = harness(); await open(h); await h.page.choose(); const key = h.page.data.photos[0].requestKey; ready(h); h.service.publish = async () => { throw Object.assign(new Error('过期'), { code: 'UPLOAD_EXPIRED' }); }; await h.page.publish(); assert.equal(h.page.data.photos[0].status, 'failed'); assert.equal(h.page.data.photos[0].uploadSessionId, ''); assert.notEqual(h.page.data.photos[0].requestKey, key); assert.equal(h.page.data.form.safetyConfirmed, false);
});
test('返回页面保留草稿，离开后迟到上传和发布结果不更新页面', async () => {
  const h = harness(); await open(h); ready(h); await h.page.onShow(); assert.equal(h.page.data.form.body, '请记录实际看到的情况。'); const pending = deferred(), entered = deferred(); h.service.upload = async () => { entered.resolve(); return pending.promise; }; const upload = h.page.choose(); await entered.promise; h.page.onUnload(); pending.resolve({ uploadSessionId: 'late' }); await upload; assert.notEqual(h.page.data.photos[0].uploadSessionId, 'late');
  const p = harness(); await open(p); ready(p); const response = deferred(), posting = deferred(); p.service.publish = async () => { posting.resolve(); return response.promise; }; const publishing = p.page.publish(); await posting.promise; p.page.onUnload(); response.resolve({ id: 'late' }); await publishing; assert.equal(p.page.data.result, null);
});
test('公开照片显示失败可以刷新链接，返回详情重读，迟到旧结果不覆盖新结果', async () => {
  const h = harness('announcement-detail'); await open(h); h.page.imageFailed(); assert.equal(h.page.data.imageError, true); await h.page.load(); assert.equal(h.page.data.imageError, false); await h.page.previewImage({ currentTarget: { dataset: { index: 0 } } }); assert.equal(h.previews[0].current, 'https://example.test/photo');
  const old = deferred(); h.participation.announcement = async () => old.promise; const first = h.page.load(); h.participation.announcement = async () => ({ title: '新版本', images: [] }); await h.page.onShow(); old.resolve({ title: '旧版本', images: [] }); await first; assert.equal(h.page.data.item.title, '新版本');
});
