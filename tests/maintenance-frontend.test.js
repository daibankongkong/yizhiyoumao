const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const review = require('../miniprogram/services/review');
const draft = require('../miniprogram/utils/submission-draft');
const cat = { id: 'cat_test', profileVersion: 0, name: '橘子', sex: 'unknown', ageEstimate: '', coatColor: '橘色', breed: '未知', bodySize: 'unknown', neuterStatus: 'unknown', personalityTags: [], frequentLocationName: '食堂', intro: '', status: 'active' };
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function harness(overrides = {}) {
  let page; const calls = [], api = { listCats: async () => ({ items: [{ id: cat.id, name: cat.name }], nextCursor: '' }), getCat: async () => ({ ...cat }), editCat: async payload => { calls.push(payload); return { id: payload.id }; }, ...overrides };
  const caps = { capabilities: async () => ({ role: 'volunteer', permissions: ['cat.edit'] }), mutationKey: review.mutationKey };
  const catalog = { listRecords: async () => ({ catAvailable: true, items: [{ _id: 'photo_public', imageUrl: 'https://example.test/photo.jpg' }], nextCursor: '' }) };
  const modals = []; let confirm = true;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../miniprogram/pages/cat-maintain/index.js'), 'utf8'), {
    Page(value) { page = value; }, require(name) { return { '../../utils/cat-community-data': require('../miniprogram/utils/cat-community-data'), '../../services/maintenance': api, '../../utils/navigation': { navigate(url) { if (wx.navigateTo) wx.navigateTo({url}); }, back(url) { if (wx.navigateBack) wx.navigateBack(); } }, '../../services/review': caps, '../../services/catalog': catalog, '../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft': draft }[name]; },
    wx: { async showModal(options) { modals.push(options); return { confirm }; }, navigateTo() {} }, Date, Number, Object, Array, Set, Promise, JSON, encodeURIComponent
  });
  page.data = structuredClone(page.data);
  page.setData = function(patch) { for (const [key, value] of Object.entries(patch)) { let target = this.data; const parts = key.split('.'); for (const k of parts.slice(0, -1)) target = target[k]; target[parts.at(-1)] = value; } };
  page.onLoad();
  return { page, api, caps, catalog, calls, modals, cancel() { confirm = false; } };
}
async function open(h) { await h.page.onShow(); await h.page.open({ currentTarget: { dataset: { id: cat.id } } }); }
function field(h, key, value) { h.page.field({ detail: { field: key, value } }); }
test('无维护权限不加载档案，页面只读取已批准相册', async () => {
  const h = harness(); let reads = 0; h.api.listCats = async () => { reads++; return { items: [] }; }; h.caps.capabilities = async () => ({ permissions: [] });
  await h.page.onShow(); assert.equal(h.page.data.allowed, false); assert.equal(reads, 0);
  const authorized = harness(); let album = ''; authorized.catalog.listRecords = async (_, type) => { album = type; return { catAvailable: true, items: [], nextCursor: '' }; };
  await open(authorized); assert.equal(album, 'album'); assert.equal(authorized.page.data.form.coverPhotoId, null);
});
test('保存前需要填写理由与明确确认；取消不写云端', async () => {
  const h = harness(); await open(h); await h.page.save(); assert.equal(h.calls.length, 0); assert.equal(h.modals.length, 0);
  field(h, 'reason', '更新简介'); field(h, 'intro', '校园观察'); h.cancel(); await h.page.save(); assert.equal(h.calls.length, 0); assert.equal(h.page.data.submitting, false); assert.ok(h.page.data.detail);
});
test('失败重试复用请求编号，修改草稿后换编号，保存不传任意fileID', async () => {
  const h = harness(); const attempts = []; h.api.editCat = async payload => { attempts.push(structuredClone(payload)); throw new Error('network'); };
  await open(h); field(h, 'reason', '更新简介'); field(h, 'intro', '校园观察'); await h.page.save(); await h.page.save();
  assert.equal(attempts.length, 2); assert.equal(attempts[0].requestKey, attempts[1].requestKey);
  field(h, 'intro', '新的客观观察'); await h.page.save(); assert.notEqual(attempts[1].requestKey, attempts[2].requestKey);
  assert.equal(attempts[2].coverPhotoId, null); assert.equal('coverFileId' in attempts[2].cat, false);
});
test('过期版本保留草稿但禁止再次覆盖；重新读取须经确认', async () => {
  const h = harness(); let saves = 0; h.api.editCat = async () => { saves++; throw Object.assign(new Error('版本变化'), { code: 'VERSION_CONFLICT' }); };
  await open(h); field(h, 'reason', '更新简介'); field(h, 'intro', '保留我的草稿'); await h.page.save();
  assert.equal(h.page.data.conflict, true); assert.equal(h.page.data.form.intro, '保留我的草稿'); await h.page.save(); assert.equal(saves, 1);
  h.cancel(); await h.page.reloadDetail(); assert.equal(h.page.data.form.intro, '保留我的草稿');
});
test('保存时发生撤权清除表单和照片，重复点击不会重复提交', async () => {
  const wait = deferred(), h = harness(); let saves = 0; h.api.editCat = async () => { saves++; await wait.promise; throw Object.assign(new Error('撤权'), { code: 'FORBIDDEN' }); };
  await open(h); field(h, 'reason', '更新'); const first = h.page.save(); await new Promise(r => setImmediate(r)); await h.page.save();
  assert.equal(saves, 1); wait.resolve(); await first; assert.equal(h.page.data.allowed, false); assert.equal(h.page.data.detail, null); assert.equal(Object.keys(h.page.data.form).length, 0); assert.equal(h.page.data.photos.length, 0);
});
test('返回列表或离开页面后，旧详情与相册结果不能重新显示', async () => {
  const wait = deferred(), h = harness({ getCat: async () => wait.promise }); await h.page.onShow(); const opening = h.page.open({ currentTarget: { dataset: { id: cat.id } } });
  h.page.close(); wait.resolve(cat); await opening; assert.equal(h.page.data.detail, null);
  const photos = deferred(), other = harness(); other.catalog.listRecords = async () => photos.promise; await other.page.onShow();
  const pending = other.page.open({ currentTarget: { dataset: { id: cat.id } } }); await new Promise(r => setImmediate(r)); other.page.onUnload();
  photos.resolve({ catAvailable: true, items: [{ _id: 'photo', imageUrl: 'https://example.test/photo' }] }); await pending; assert.equal(other.page.data.photos.length, 0);
});
test('只能选择当前相册有图照片；后台返回后保留未提交草稿，成功后清空', async () => {
  const h = harness(); await open(h); field(h, 'reason', '调整封面');
  h.page.chooseCover({ currentTarget: { dataset: { id: 'forged' } } }); assert.equal(h.page.data.form.coverPhotoId, null);
  h.page.chooseCover({ currentTarget: { dataset: { id: 'photo_public' } } }); assert.equal(h.page.data.form.coverPhotoId, 'photo_public');
  await h.page.onShow(); assert.equal(h.page.data.form.reason, '调整封面'); await h.page.save(); assert.equal(h.calls[0].coverPhotoId, 'photo_public'); assert.equal(h.page.data.detail, null); assert.equal(h.page.data.savedId, cat.id);
});
test('照片列表按原猫咪编号进入编辑，返回保留名字搜索；伪造入口不读取详情', async () => {
  const h = harness(); await h.page.onShow(); let reads = 0; h.api.getCat = async () => { reads++; return { ...cat }; };
  h.page.searchCats({ detail: { value: '橘' } });
  await h.page.open({ detail: { id: 'outside_list' } }); assert.equal(reads, 0);
  await h.page.open({ detail: { id: cat.id } }); assert.equal(h.page.data.detail.id, cat.id); assert.equal(reads, 1);
  await h.page.close(); assert.equal(h.page.data.detail, null); assert.equal(h.page.data.catQuery, '橘');
});

test('选择已领养提示同步，取消保留另一项，保存确认展示修改前后',async()=>{
 const h=harness();await open(h);
 await h.page.choose({currentTarget:{dataset:{field:'status'}},detail:{value:3}});
 assert.equal(h.page.data.form.status,'adopted');assert.equal(h.page.data.form.adoptionStatus,'adopted');assert.match(h.modals[0].title,/同步/);
 field(h,'reason','已向负责人确认领养');await h.page.save();assert.equal(h.calls[0].cat.adoptionStatus,'adopted');assert.match(h.modals.at(-1).content,/状态：正常活动 → 已领养/);assert.match(h.modals.at(-1).content,/领养情况/);
 const cancelled=harness();await open(cancelled);cancelled.cancel();await cancelled.page.choose({currentTarget:{dataset:{field:'status'}},detail:{value:3}});assert.equal(cancelled.page.data.form.adoptionStatus,'unknown');assert.equal(cancelled.page.data.adoptionMismatch,true);
});
