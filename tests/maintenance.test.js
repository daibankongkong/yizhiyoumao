const test = require('node:test');
const assert = require('node:assert/strict');
const { createMaintenance } = require('../cloudfunctions/yzym_volunteerGateway/lib/maintenance');
const { createStore } = require('./helpers/transaction-store');
const identity = { userId: 'u_editor', openid: 'fake-editor', appid: 'fake-app' };
const actor = { _id: identity.userId, _openid: identity.openid, appId: identity.appid, role: 'volunteer', permissions: ['cat.edit'], status: 'active', deletedAt: null };
const fields = { name: '橘子', sex: 'unknown', coatColor: '橘白', ageEstimate: '', breed: '未知', bodySize: 'unknown', neuterStatus: 'unknown', intro: '在校园观察', personalityTags: ['安静'], frequentLocationName: '第二食堂', status: 'active' };
const prefix = 'cloud://example-env.example-bucket/yzym/public/cats/cat_01/';
const cat = { _id: 'cat_01', ...fields, visibility: 'published', deletedAt: null, firstRecordedAt: new Date('2026-10-01Z'), lastSeenAt: new Date('2026-10-09Z'), currentLocationId: 'loc_a', coverPhotoId: 'photo_a', coverFileId: prefix + 'photo_a/original.jpg', updatedAt: new Date() };
const photo = { _id: 'photo_b', catId: cat._id, status: 'approved', deletedAt: null, publicFileId: prefix + 'photo_b/public.jpg', privateFileId: 'secret-original', ownerUserId: 'u_other' };
function harness() {
  const h = createStore({ users: [actor], cats: [cat], cat_photos: [photo], review_logs: [], contributions: [{ _id: 'untouched' }], cat_timeline: [{ _id: 'untouched' }] }, identity);
  const api = createMaintenance(h.runtime);
  h.call = async (event, auth) => { try { return { ok: true, data: await api.handle(event, auth || h.auth()) }; } catch (error) { return { ok: false, code: error.businessCode || 'INTERNAL_ERROR' }; } };
  return h;
}
const edit = patch => ({ action: 'editCat', id: cat._id, expectedVersion: 0, requestKey: 'edit_cat_request_01', reason: '确认性别', cat: { ...fields, sex: 'male' }, ...patch });
test('已领养状态可保存、回读并记录审计，公开档案保留可见', async () => {
  const h = harness();
  const result = await h.call(edit({cat: {...fields, status:'adopted'}, reason:'已确认完成领养'}));
  assert.equal(result.ok,true);
  const detail = await h.call({action:'getCatForMaintenance',id:cat._id});
  assert.equal(detail.data.status,'adopted');
  assert.equal(h.state.cats[0].visibility,'published');
  assert.equal(h.state.review_logs[0].toStatus,'adopted');
  assert.equal(require('../miniprogram/utils/labels').presentCat(h.state.cats[0]).statusLabel,'已领养');
});
test('资料和封面保存使用服务端字段白名单，同一事务写版本与变更记录', async () => {
  const h = harness(), r = await h.call(edit({ coverPhotoId: photo._id, cat: { ...fields, sex: 'male', visibility: 'private', firstRecordedAt: 'tampered', lastSeenAt: 'tampered', currentLocationId: 'tampered', role: 'super_volunteer', coverFileId: 'secret' } }));
  assert.equal(r.ok, true); const saved = h.state.cats[0];
  assert.equal(saved.sex, 'male'); assert.equal(saved.profileVersion, 1); assert.equal(saved.coverFileId, photo.publicFileId);
  assert.equal(saved.visibility, 'published'); assert.deepEqual(saved.firstRecordedAt, cat.firstRecordedAt); assert.deepEqual(saved.lastSeenAt, cat.lastSeenAt);
  assert.equal(saved.currentLocationId, 'loc_a'); assert.equal(saved.role, undefined); assert.equal(saved.updatedBy, actor._id);
  assert.equal(h.state.contributions.length, 1); assert.equal(h.state.cat_timeline.length, 1);
  const log = h.state.review_logs[0]; assert.equal(log.action, 'edit_cat'); assert.equal(log.ownerUserId, null); assert.equal(log.before.sex, 'unknown'); assert.equal(log.after.sex, 'male');
  assert.ok(!JSON.stringify(log).includes('secret-original')); assert.ok(!JSON.stringify(log).includes('fake-editor'));
});
test('网络重试只保存一次；同一请求编号不能改变内容或目标', async () => {
  const h = harness(), first = await h.call(edit());
  assert.deepEqual((await h.call(edit())).data, first.data); assert.equal(h.state.review_logs.length, 1);
  assert.equal((await h.call(edit({ reason: '改动理由' }))).code, 'REQUEST_KEY_REUSED');
  assert.equal((await h.call(edit({ id: 'cat_other' }))).code, 'REQUEST_KEY_REUSED');
  assert.equal(h.state.cats[0].profileVersion, 1);
});
test('并发不同保存仅接受一个版本；过期版本不覆盖新资料', async () => {
  const h = harness(); const results = await Promise.all([h.call(edit()), h.call(edit({ requestKey: 'edit_cat_request_02', cat: { ...fields, name: '小橘' } }))]);
  assert.equal(results.filter(r => r.ok).length, 1); assert.equal(results.find(r => !r.ok).code, 'VERSION_CONFLICT');
  assert.equal(h.state.review_logs.length, 1);
});
test('事务失败时资料、封面、授权写锁和审计全部回滚，原请求可重试', async () => {
  const h = harness(); h.failNextCommit(); assert.equal((await h.call(edit({ coverPhotoId: photo._id }))).code, 'INTERNAL_ERROR');
  assert.deepEqual(h.state.cats[0], cat); assert.equal(h.state.review_logs.length, 0); assert.equal(h.state.users[0].lastReviewActionAt, undefined);
  assert.equal((await h.call(edit({ coverPhotoId: photo._id }))).ok, true);
});
test('普通用户、无cat.edit的志愿者无法读取或保存，客户端伪造角色无效', async () => {
  for (const role of ['user', 'volunteer']) {
    const h = harness(); Object.assign(h.state.users[0], { role, permissions: [] });
    for (const event of [{ action: 'listCatsForMaintenance' }, { action: 'getCatForMaintenance', id: cat._id }, edit({ role: 'super_volunteer', permissions: ['cat.edit'] })]) assert.equal((await h.call(event)).code, 'FORBIDDEN');
    assert.deepEqual(h.state.cats[0], cat);
  }
  const h = harness(); h.state.users[0].role = 'super_volunteer'; h.state.users[0].permissions = []; assert.equal((await h.call(edit())).ok, true);
});
test('每次读取、事务和幂等重试复核真实账号；已撤销授权快照无效', async () => {
  const h = harness(), auth = h.auth(); h.beforeNextTransaction(s => { s.users[0].permissions = []; });
  assert.equal((await h.call(edit(), auth)).code, 'FORBIDDEN');
  h.state.users[0].permissions = ['cat.edit']; await h.call(edit()); h.state.users[0].permissions = [];
  assert.equal((await h.call(edit(), auth)).code, 'FORBIDDEN'); assert.equal((await h.call({ action: 'listCatsForMaintenance' }, auth)).code, 'FORBIDDEN');
  h.state.users[0].permissions = ['cat.edit']; h.state.users[0]._openid = 'fake-another'; assert.equal((await h.call(edit(), auth)).code, 'IDENTITY_MISMATCH');
  h.state.users[0]._openid = identity.openid; h.state.users[0].deletedAt = new Date(); assert.equal((await h.call(edit(), auth)).code, 'ACCOUNT_UNAVAILABLE');
});
test('不能给猫咪选待审、拒绝、已删、他猫、私有、跨环境或不安全路径的封面', async () => {
  const mutations = [p => p.status = 'pending', p => p.status = 'rejected', p => p.deletedAt = new Date(), p => p.catId = 'cat_other',
    p => p.publicFileId = prefix.replace('/public/', '/sealed/') + 'photo.jpg', p => p.publicFileId = prefix.replace('example-env', 'other') + 'photo.jpg',
    p => p.publicFileId = prefix + '../escape.jpg', p => p.publicFileId = prefix + 'file.svg', p => p.publicFileId = prefix.replace('/cat_01/', '/cat_other/') + 'photo.jpg'];
  for (const mutate of mutations) { const h = harness(); mutate(h.state.cat_photos[0]); assert.equal((await h.call(edit({ coverPhotoId: photo._id }))).code, 'INVALID_COVER'); assert.deepEqual(h.state.cats[0], cat); assert.equal(h.state.review_logs.length, 0); }
  assert.equal((await harness().call(edit({ coverPhotoId: 'missing' }))).code, 'INVALID_COVER');
});
test('默认保留封面，不接受客户端任意文件ID；无变化不写审计', async () => {
  const h = harness(); assert.equal((await h.call(edit({ coverFileId: 'secret-original', publicFileId: 'forged' }))).ok, true);
  assert.equal(h.state.cats[0].coverFileId, cat.coverFileId);
  const same = harness(); assert.equal((await same.call(edit({ cat: fields }))).code, 'NO_CHANGE'); assert.equal(same.state.review_logs.length, 0);
});
test('未公开、软删除或不存在档案无法维护，归档状态不自动撤下公开内容', async () => {
  for (const mutate of [c => c.visibility = 'private', c => c.deletedAt = new Date()]) {
    const h = harness(); mutate(h.state.cats[0]); assert.equal((await h.call(edit())).code, 'NOT_FOUND'); assert.equal((await h.call({ action: 'getCatForMaintenance', id: cat._id })).data, null);
  }
  assert.equal((await harness().call(edit({ id: 'missing' }))).code, 'NOT_FOUND');
  const h = harness(); await h.call(edit({ cat: { ...fields, status: 'archived' } })); assert.equal(h.state.cats[0].visibility, 'published');
});
test('分页列表和详情只返回白名单资料，不泄露身份、原图或审核信息', async () => {
  const h = harness(); h.state.cats[0].internalNotes = 'private-note';
  for (let i = 0; i < 23; i++) h.state.cats.push({ ...cat, _id: 'cat_page_' + i });
  const first = (await h.call({ action: 'listCatsForMaintenance' })).data;
  assert.equal(first.items.length, 20); assert.equal(first.nextCursor, 'offset_20'); assert.equal((await h.call({ action: 'listCatsForMaintenance', cursor: first.nextCursor })).data.items.length, 4);
  const details = (await h.call({ action: 'getCatForMaintenance', id: cat._id })).data;
  assert.equal(details.profileVersion, 0); assert.equal(details.coverPhotoId, cat.coverPhotoId);
  for (const secret of ['private-note', '_openid', 'secret-original', 'coverFileId', 'createdBy', 'updatedBy']) assert.ok(!JSON.stringify(details).includes(secret));
});
test('错误类型、枚举、过长字段、重复标签及注入查询被拒绝且不写入', async () => {
  const events = [edit({ id: { $ne: null } }), edit({ expectedVersion: '0' }), edit({ reason: '' }), edit({ coverPhotoId: { $ne: null } }), edit({ cat: [] }),
    ...[{ name: '' }, { status: 'published' }, { neuterStatus: true }, { personalityTags: ['安静', '安静'] }, { personalityTags: Array(7).fill('亲人') }, { coatColor: 'a'.repeat(31) }, { frequentLocationName: '' }, { intro: 'a'.repeat(501) }].map(f => edit({ cat: { ...fields, ...f } })),
    { action: 'listCatsForMaintenance', cursor: { $gt: 0 } }];
  for (const event of events) { const h = harness(); assert.equal((await h.call(event)).code, 'INVALID_ARGUMENT'); assert.equal(h.state.review_logs.length, 0); }
});

test('新档案字段由维护权限保存并记审计，旧客户端未传时保持既有字段', async () => {
  const h=harness(); const added={aliases:['小橘','橘团'],birthMonth:'2025-05',interactionGuide:'轻声靠近，不强行抱起',adoptionStatus:'open'};
  const event=edit({cat:{...fields,...added}}); assert.equal((await h.call(event)).ok,true);
  for(const key of Object.keys(added)) assert.deepEqual(h.state.cats[0][key],added[key]);
  assert.ok(h.state.review_logs[0].changedFields.includes('interactionGuide'));
  const old=edit({expectedVersion:1,requestKey:'legacy_edit_001',cat:{...fields,name:'新名字'}});
  assert.equal((await h.call(old)).ok,true); for(const key of Object.keys(added)) assert.deepEqual(h.state.cats[0][key],added[key]);
});
test('出生月份、别名、相处指南和领养状态拒绝无效值，不能伪造公开字段', async()=>{
 for(const extra of [{birthMonth:'2026-13'},{birthMonth:'2099-01'},{aliases:['重复','重复']},{aliases:['字'.repeat(21)]},{adoptionStatus:'paid'},{interactionGuide:'字'.repeat(501)}]){
  const h=harness();assert.equal((await h.call(edit({cat:{...fields,...extra}}))).code,'INVALID_ARGUMENT');assert.equal(h.state.review_logs.length,0);
 }
});
