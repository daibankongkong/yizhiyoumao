const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const review = require('../miniprogram/services/review');
const draft = require('../miniprogram/utils/submission-draft');
const tick = () => new Promise(resolve => setImmediate(resolve));
const event = decision => ({ currentTarget: { dataset: { decision } } });
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function harness(overrides = {}, kind = 'review-detail') {
  let page; const urls = [], backs = []; const wx = {stopPullDownRefresh() {}, showModal:async()=>({confirm:true}), pageScrollTo() {}};
  const api = Object.assign({}, review, {
    capabilities: async () => ({ role: 'volunteer', permissions: ['photo.review', 'newCat.review', 'observation.review'] }),
    listQueue: async () => ({ items: [], nextCursor: '' }),
    getReview: async (type, id) => { if (type === 'volunteers') { const rows = await api.listQueue(type); const item = rows.items.find(row=>row.id===id); return item ? {...item,typeLabel:'志愿者权限',canAct:item.role==='volunteer' && Number.isInteger(item.reviewVersion)} : null; } return review.presentDetail({ id, reviewVersion: 0, status: 'pending', hasPhoto: type !== 'applications', imageCount: type === 'applications' ? 0 : 1 }, type); },
    reviewImage: async () => '/private/review.jpg',
    reviewPhoto: async payload => ({ id: payload.id, status: payload.decision, reviewVersion: payload.expectedVersion + 1 }),
    reviewNewCat: async payload => ({ id: payload.id, status: payload.decision, catId: payload.catId || 'new-cat' }),
    reviewObservation: async payload => ({ id: payload.id, status: payload.decision }),
    processFeedback: async payload => ({ id: payload.id, status: payload.status }),
    reviewApplication: async payload => ({ id: payload.id, status: payload.decision }),
    assignPermission: async payload => ({ id: payload.id, role: 'volunteer' }),
    revokeVolunteer: async payload => ({ id: payload.id, role: 'user' }),
    ...overrides
  });
  const catalog = { listCats: async () => [{ _id: 'public-cat-1', name: '橘子' }] };
  const preview = { cleanup: async () => {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../miniprogram/pages/' + kind + '/index.js'), 'utf8'), {
    Page(value) { page = value; },
    require(name) {
      if (name === '../../services/cloud') return { call: async () => ({ version: 0, enabled: true, content: {} }) };
      const deps = { '../../utils/navigation': { async navigate(url,options) { urls.push({url,options}); return true; }, async back(url) { backs.push(url); return true; } }, '../../config/routes': require('../miniprogram/config/routes'), '../../utils/review-return': require('../miniprogram/utils/review-return'), '../../utils/review-detail-page': require('../miniprogram/utils/review-detail-page'), '../../services/review': api, '../../services/catalog': catalog, '../../services/private-preview': preview, '../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft': draft };
      if (name in deps) return deps[name];
      throw new Error(name);
    },
    wx, Date, Number, Object, Array, Promise, JSON
  });
  page.data = structuredClone(page.data);
  page.setData = function (patch) { for (const [key, value] of Object.entries(patch)) { let target = this.data; const parts = key.split('.'); for (const part of parts.slice(0, -1)) target = target[part]; target[parts[parts.length - 1]] = value; } };
  page.onLoad(kind === 'review-detail' ? {type:'photos',id:'record-1'} : {});
  return { page, api, catalog, preview, wx, urls, backs };
}
async function detail(h, type, record) {
  h.page._id = record && record.id || 'record-1'; h.page.setData({type,result:null});
  if (record) h.api.getReview = async () => review.presentDetail(record, type);
  await h.page.onShow(); return h.page;
}
function serviceHarness(mode, cachedUser, respond, catLookup = async () => []) {
  let exports, logins = 0; const calls = [], app = { globalData: { user: cachedUser } };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../miniprogram/services/review.js'), 'utf8'), {
    module: { get exports() { return exports; }, set exports(value) { exports = value; } },
    require(name) {
      return {
        '../config/env': { mode }, './cloud': { async call(name, payload) { calls.push({ name, payload }); return respond ? respond(payload) : { role: 'volunteer', permissions: ['photo.review'] }; } },
        './auth': { async login() { logins += 1; app.globalData.user = { role: 'user' }; } }, './catalog': { getCatsByIds: catLookup }, './private-preview': { show: async image => image },
        '../utils/dates': { dateLabel: () => 'date' }, '../utils/submission-draft': draft
      }[name];
    }, getApp: () => app, Date, Number, Object, Array, Promise, JSON
  });
  return { api: exports, calls, logins: () => logins };
}

test('志愿者服务先连接微信身份，固定云函数动作且演示模式不能调用真实审核', async () => {
  const h = serviceHarness('cloud', null);
  await h.api.reviewPhoto({ action: 'assignPermission', id: 'photo', decision: 'approved' });
  assert.equal(h.logins(), 1);
  assert.equal(h.calls[0].name, 'volunteerGateway');
  assert.equal(h.calls[0].payload.action, 'reviewPhoto');
  await h.api.revokeVolunteer({ id: 'person', operation: 'promote' });
  assert.equal(h.calls[1].payload.operation, 'revoke');
  const demo = serviceHarness('demo', { role: 'super_volunteer' });
  await assert.rejects(demo.api.capabilities(), /连接云开发/);
  assert.equal(demo.calls.length, 0);
});
test('服务按云端角色与权限生成入口，列表卡片不带联系方式或申请长文', () => {
  assert.deepEqual(review.allowedQueues({ role: 'volunteer', permissions: ['photo.review', 'application.review', 'volunteer.manage'] }).map(item => item.value), ['photos']);
  const record = review.presentRecord({ _id: 'private-feedback', status: 'pending', contact: 'private-contact', description: '反馈', ownerUserId: 'private-owner', introduction: 'private-intro' }, 'feedback');
  assert.equal(record.id, 'private-feedback');
  for (const key of ['contact', 'ownerUserId', 'introduction']) assert.equal(key in record, false);
  const volunteer = review.presentRecord({ userId: 'person', role: 'super_volunteer', roleVersion: 2, permissions: ['photo.review'] }, 'volunteers');
  assert.equal(volunteer.role, 'super_volunteer');
  assert.equal(volunteer.reviewVersion, 2);
});
test('权限确认失败不展示工作台，缺少权限的队列不能触发云端读取', async () => {
  const denied = harness({ capabilities: async () => { throw new Error('需要志愿者权限'); } }, 'volunteer-center');
  await denied.page.onShow();
  assert.equal(denied.page.data.allowed, false);
  assert.match(denied.page.data.error, /需要志愿者权限/);
  let reads = 0;
  const h = harness({ capabilities: async () => ({ role: 'volunteer', permissions: ['photo.review'] }), listQueue: async () => { reads += 1; return { items: [] }; } }, 'volunteer-center');
  await h.page.onShow();
  await h.page.changeTab({ detail: { value: 'applications' } });
  await h.page.changeTab({ detail: { value: 'feedback' } });
  assert.equal(reads, 1);
  assert.equal(h.page.data.type, 'photos');
});
test('离开审核详情后旧异步结果不能回填', async () => {
  const late = deferred(), h = harness({getReview:()=>late.promise});
  const loading = h.page.onShow(); await tick(); h.page.onUnload();
  late.resolve(review.presentDetail({id:'record-1',status:'pending',reviewVersion:0},'photos'));await loading;assert.equal(h.page.data.detail,null);
});
test('照片通过必须打开照片并人工确认，未通过必须填写原因', async () => {
  let writes = 0;
  const h = harness({ reviewPhoto: async p => { writes += 1; return { id: p.id, status: p.decision }; } });
  const page = await detail(h, 'photos');
  await page.decide(event('approved'));
  assert.equal(writes, 0); assert.match(page.data.detailError, /勾选/);
  page.confirmSafety({ detail: { value: ['confirmed'] } });
  await page.decide(event('approved'));
  assert.equal(writes, 0); assert.match(page.data.detailError, /查看照片/);
  await page.previewPhoto(); assert.equal(page.data.imageOpened, true);
  await page.decide(event('rejected'));
  assert.equal(writes, 0); assert.match(page.data.detailError, /填写原因/);
  await page.decide(event('approved'));
  assert.equal(writes, 1); assert.equal(page.data.detail, null);
  assert.match(page.data.success, /已保存/);
});
test('审核失败保留详情和草稿，重试沿用编号，重复点击只提交一次', async () => {
  const pending = deferred(), payloads = [];
  const h = harness({ reviewPhoto(payload) { payloads.push(payload); return pending.promise; } });
  const page = await detail(h, 'photos', { id: 'photo', status: 'pending', reviewVersion: 3, hasPhoto: false });
  page.data.form.safetyConfirmed = true; page.data.form.reason = '照片模糊';
  const first = page.decide(event('rejected')); await page.decide(event('rejected'));
  assert.equal(payloads.length, 1);
  pending.reject(new Error('暂时离线')); await first;
  assert.equal(page.data.detail.id, 'photo'); assert.equal(page.data.form.reason, '照片模糊'); assert.equal(page.data.success, '');
  h.api.reviewPhoto = async payload => { payloads.push(payload); throw new Error('仍然离线'); };
  await page.decide(event('rejected'));
  assert.equal(payloads[0].requestKey, payloads[1].requestKey);
  page.field({ detail: { field: 'reason', value: '照片模糊且无法辨认猫咪' } }); page.confirmSafety({detail:{value:['confirmed']}});
  await page.decide(event('rejected'));
  assert.notEqual(payloads[1].requestKey, payloads[2].requestKey);
  assert.equal(payloads[2].expectedVersion, 3);
  assert.equal(payloads[2].safetyConfirmed, true);
});
test('新猫线索关联照片不能单独确认，创建档案与归入已有猫咪分别提交准确结果', async () => {
  let calls = 0;
  const linked = harness({ reviewPhoto: async () => { calls += 1; return {}; } });
  const page = await detail(linked, 'photos', { id: 'photo', newCatReportId: 'report', status: 'pending', reviewVersion: 0, hasPhoto: false });
  page.data.form.safetyConfirmed = true; await page.decide(event('approved'));
  assert.equal(calls, 0); assert.match(page.data.detailError, /新猫审核/);
  let payload;
  const h = harness({ reviewNewCat: async value => { payload = value; return { id: value.id, status: 'approved', catId: 'created-cat' }; } });
  const newPage = await detail(h, 'newCats', { id: 'new-report', status: 'pending', reviewVersion: 0, estimatedSex: 'female', coatColor: '橘白', hasPhoto: true });
  await newPage.previewPhoto(); newPage.data.form.safetyConfirmed = true; newPage.data.form.name = '橘子'; newPage.data.form.intro = '食堂附近发现';
  await newPage.decide(event('approved'));
  assert.equal(payload.resolution, 'created'); assert.equal(payload.cat.name, '橘子'); assert.equal(payload.cat.sex, 'female'); assert.equal(payload.cat.neuterStatus, 'unknown'); assert.equal(payload.cat.coatColor, '橘白'); assert.equal(payload.isValidContribution, true);
  newPage.setData({result:null}); await newPage.loadDetail('newCats','new-report');
  await newPage.changeResolution({ detail: { value: 'merged' } }); newPage.chooseCat({ detail: { value: '1' } });
  newPage.data.form.safetyConfirmed = true; newPage.data.imageOpened = true;
  await newPage.decide(event('approved'));
  assert.equal(payload.resolution, 'merged'); assert.equal(payload.catId, 'public-cat-1'); assert.equal('cat' in payload, false);
});
test('申请由超级志愿者审核，默认六项普通权限；通过前不显示成功', async () => {
  let payload;
  const pending = deferred();
  const h = harness({ capabilities: async () => ({ role: 'super_volunteer', permissions: ['application.review'] }), reviewApplication(value) { payload = value; return pending.promise; } });
  const page = await detail(h, 'applications', { id: 'application', status: 'pending', reviewVersion: 2 });
  assert.equal(page.data.form.permissions.length, 6);
  page.data.form.safetyConfirmed = true;
  const submitting = page.decide(event('approved')); assert.equal(page.data.success, ''); assert.equal(page.data.detail.id, 'application');
  assert.equal(payload.permissions.includes('permission.assign'), false); assert.equal(payload.permissions.includes('feedback.process'), false);
  pending.resolve({ id: 'application', status: 'approved' }); await submitting;
  assert.match(page.data.success, /已保存/); assert.equal(payload.expectedVersion, 2);
});
test('反馈处理必须填写说明，只有云端保存成功后显示结果', async () => {
  let payload;
  const h = harness({ capabilities: async () => ({ role: 'volunteer', permissions: ['feedback.process'] }), processFeedback: async value => { payload = value; return { id: value.id, status: value.status }; } });
  const page = await detail(h, 'feedback', { id: 'feedback', status: 'processing', reviewVersion: 1, contact: 'private' });
  page.data.form.safetyConfirmed = true; await page.decide(event('resolved'));
  assert.equal(payload, undefined); assert.match(page.data.detailError, /处理说明/);
  page.data.form.resultSummary = '已核对并修正地点资料'; await page.decide(event('resolved'));
  assert.equal(payload.status, 'resolved'); assert.equal(payload.resultSummary, '已核对并修正地点资料'); assert.equal('contact' in payload, false); assert.equal(page.data.detail, null);
  assert.equal(payload.reason, payload.resultSummary);
});
test('未通过照片固定不计贡献，多张观察附图必须全部打开后才能通过', async () => {
  let payload, writes = 0;
  const h = harness({ reviewPhoto: async value => { payload = value; return { id: value.id, status: value.decision }; }, reviewObservation: async value => { writes++; return { id: value.id, status: value.decision }; } });
  const page = await detail(h, 'photos', { id: 'photo', status: 'pending', reviewVersion: 0, hasPhoto: true });
  page.data.form.safetyConfirmed = true; page.data.form.reason = '照片不是猫咪'; await page.decide(event('rejected')); assert.equal(payload.isValidContribution, false);
  await detail(h, 'observations', { id: 'observation', status: 'pending', reviewVersion: 0, hasPhoto: true, imageCount: 3 }); page.data.form.safetyConfirmed = true;
  for (let index = 0; index < 2; index++) await page.previewPhoto({ currentTarget: { dataset: { index } } });
  await page.decide(event('approved')); assert.equal(writes, 0); assert.equal(page.data.imageOpened, false);
  await page.previewPhoto({ currentTarget: { dataset: { index: 2 } } }); await page.decide(event('approved')); assert.equal(writes, 1);
});
test('志愿者变更只能分配普通权限，超级志愿者记录不能通过工作台撤销', async () => {
  let payload, writes = 0;
  const records = [review.presentRecord({ userId: 'volunteer', role: 'volunteer', roleVersion: 4, permissions: ['photo.review'] }, 'volunteers'), review.presentRecord({ userId: 'super', role: 'super_volunteer', roleVersion: 1, permissions: [] }, 'volunteers')];
  const h = harness({ capabilities: async () => ({ role: 'super_volunteer', permissions: ['volunteer.manage', 'permission.assign'] }), listQueue: async () => ({ items: records }), assignPermission: async value => { payload = value; writes += 1; return { id: value.id, role: 'volunteer' }; } });
  h.page._id='super';h.page.setData({type:'volunteers'});await h.page.onShow();
  h.page.data.form.safetyConfirmed = true; h.page.data.form.reason = '变更'; await h.page.decide(event('revoke'));
  assert.equal(writes, 0); assert.equal(h.page.data.detail.canAct, false);
  await h.page.loadDetail('volunteers','volunteer');
  h.page.changePermissions({ detail: { value: ['photo.review', 'feedback.process', 'permission.assign', 'super_volunteer'] } });
  h.page.data.form.safetyConfirmed = true; h.page.data.form.reason = '增加反馈处理参与方向'; await h.page.decide(event('permissions'));
  assert.equal(writes, 1); assert.equal(payload.expectedVersion, 4); assert.deepEqual(Array.from(payload.permissions), ['photo.review', 'feedback.process']);
});
test('云端撤销权限后清除私密详情，重新确认只展示新的实际权限', async () => {
  const h = harness({ reviewObservation: async () => { throw Object.assign(new Error('权限已撤销'), { code: 'FORBIDDEN', requestId: 'request-1' }); } });
  const page = await detail(h, 'observations', { id: 'observation', status: 'pending', reviewVersion: 0, hasPhoto: false });
  page.data.form.safetyConfirmed = true; await page.decide(event('approved'));
  assert.equal(page.data.allowed, false); assert.equal(page.data.detail, null); assert.equal(Object.keys(page.data.form).length, 0); assert.match(page.data.errorDiagnostic, /request-1/); assert.doesNotMatch(page.data.error, /request-1/); assert.equal(page.data.success, '');
  h.api.capabilities = async () => ({ role: 'volunteer', permissions: ['cat.edit'] }); await page.refresh();
  assert.equal(page.data.allowed, false); assert.equal(page.data.tabs.length, 0);
});
test('离开工作台后，迟到的审核成功不会回填页面或继续读取队列', async () => {
  const pending = deferred(); let reads = 0;
  const h = harness({ listQueue: async () => { reads += 1; return { items: [] }; }, reviewObservation: () => pending.promise });
  const page = await detail(h, 'observations', { id: 'observation', status: 'pending', reviewVersion: 0, hasPhoto: false });
  page.data.form.safetyConfirmed = true; const submitting = page.decide(event('approved')); const before = reads;
  page.onUnload(); pending.resolve({ id: 'observation', status: 'approved' }); await submitting;
  assert.equal(page.data.success, ''); assert.equal(reads, before);
});

test('内联照片显示成功才完成核对，多图需逐一查看，失效或隐藏会清除核对状态',async()=>{
 const h=harness();await detail(h,'observations',{id:'obs-1',status:'pending',reviewVersion:0,hasPhoto:true,imageCount:3});const p=h.page;assert.equal(p.data.imageOpened,false);
 p.checkedPhoto({detail:{index:0}});p.checkedPhoto({detail:{index:1}});assert.equal(p.data.imageOpened,false);p.checkedPhoto({detail:{index:2}});assert.equal(p.data.imageOpened,true);
 p.resetPhotos();assert.equal(p.data.imageOpened,false);p.checkedPhoto({detail:{index:99}});assert.equal(p.data.imageOpened,false);p.onHide();assert.equal(p.data.detail,null);assert.equal(p.data.privatePreviewPath,'');
});

test('审核新猫时默认带入用户建议名字，志愿者可以改为正式名字', async () => {
  const h = harness();
  const p = await detail(h, 'newCats', { id: 'new-report', status: 'pending', reviewVersion: 0, suggestedName: '小奶糖' });
  assert.equal(p.data.form.name, '小奶糖');
  p.field({ detail: { field: 'name', value: '奶糖' } }); assert.equal(p.data.form.name, '奶糖');
});

test('独立志愿者详情重新读取云端名单与角色版本，不相信入口参数授予权限',async()=>{
  const h=serviceHarness('cloud',{role:'super_volunteer'},p=>p.cursor?{items:[{userId:'person-two',nickname:'观察员',role:'volunteer',roleVersion:6,permissions:['photo.review']}],nextCursor:''}:{items:[{userId:'person-one',role:'super_volunteer',roleVersion:2,permissions:[]}],nextCursor:'page-two'});
  const person=await h.api.getReview('volunteers','person-two');assert.equal(person.reviewVersion,6);assert.equal(person.canAct,true);assert.deepEqual(Array.from(person.permissions),['photo.review']);assert.ok(h.calls.every(c=>c.payload.action==='listVolunteers'));assert.deepEqual(h.calls.map(c=>c.payload.cursor),[null,'page-two']);
  const superPerson=await h.api.getReview('volunteers','person-one');assert.equal(superPerson.canAct,false);
});

test('点击内联照片只轻量复核，关闭放大保留内联文件；文件丢失才重新读取',async()=>{
 let checks=0,reads=0,removed=0;
 const h=harness({checkReviewImage:async()=>{checks++;return {valid:true};},reviewImage:async()=>{reads++;return '/private/reloaded.jpg';}}),page=await detail(h,'photos');
 h.preview.available=async()=>true;h.preview.remove=async()=>{removed++;};
 const cached={detail:{index:0,path:'/private/inline.jpg',previewToken:'a'.repeat(64),expiresAt:Date.now()+100000}};
 await page.inlinePreview(cached);assert.equal(checks,1);assert.equal(reads,0);assert.equal(page.data.privatePreviewPath,cached.detail.path);
 await page.closePrivatePreview();assert.equal(removed,0);assert.equal(page.data.privatePreviewPath,'');
 h.preview.available=async()=>false;await page.inlinePreview(cached);assert.equal(reads,1);assert.equal(checks,1);await page.closePrivatePreview();assert.equal(removed,1);
});
test('放大缓存遇到撤权、内容变化或页面已隐藏时不展示，变化后清空旧核对状态',async()=>{
 const cached={detail:{index:0,path:'/private/inline.jpg',previewToken:'a'.repeat(64),expiresAt:Date.now()+100000}};
 for(const code of ['FORBIDDEN','IMAGE_CHANGED']){
  const h=harness({checkReviewImage:async()=>{throw Object.assign(new Error('状态已变'),{code});}}),page=await detail(h,'photos');h.preview.available=async()=>true;
  page.checkedPhoto({detail:{index:0}});assert.equal(page.data.imageOpened,true);await page.inlinePreview(cached);
  assert.equal(page.data.privatePreviewPath,'');assert.equal(page.data.previewing,false);if(code==='FORBIDDEN')assert.equal(page.data.allowed,false);else{assert.equal(page.data.imageOpened,false);assert.match(page.data.detailError,/重新读取/);}
 }
 const pending=deferred(),h=harness({checkReviewImage:()=>pending.promise}),page=await detail(h,'photos');h.preview.available=async()=>true;
 const opening=page.inlinePreview(cached);await tick();page.onHide();pending.resolve({valid:true});await opening;assert.equal(page.data.privatePreviewPath,'');assert.equal(page.data.detail,null);
});
test('单张照片失效仅撤销该张核对，关闭共享预览不删除其他照片',async()=>{
 const h=harness(),page=await detail(h,'observations',{id:'record-1',reviewVersion:0,status:'pending',hasPhoto:true,imageCount:3});
 for(let index=0;index<3;index++)page.checkedPhoto({detail:{index}});assert.equal(page.data.imageOpened,true);
 page._privatePreviewShared=true;page._sharedPreviewIndex=0;page.setData({privatePreviewPath:'/private/zero'});
 page.resetPhotos({detail:{index:1}});assert.equal(page.data.privatePreviewPath,'/private/zero');assert.equal(page.data.imageOpened,false);assert.deepEqual(page._reviewedImages,[0,2]);
 page.checkedPhoto({detail:{index:1}});assert.equal(page.data.imageOpened,true);
 page.resetPhotos({detail:{index:0}});assert.equal(page.data.privatePreviewPath,'');
});

test('审核进度逐张去重，照片失效撤销进度；常用原因追加后必须重新核对',async()=>{
 const h=harness();const page=await detail(h,'photos',{id:'progress-photo',status:'pending',reviewVersion:0,hasPhoto:true,imageCount:2});
 page.checkedPhoto({detail:{index:0}});page.checkedPhoto({detail:{index:0}});assert.equal(page.data.checkedImageCount,1);assert.equal(page.data.imageOpened,false);
 page.checkedPhoto({detail:{index:1}});assert.equal(page.data.checkedImageCount,2);assert.equal(page.data.imageOpened,true);page.resetPhotos({detail:{index:0}});assert.equal(page.data.checkedImageCount,1);assert.equal(page.data.imageOpened,false);
 page.data.form.reason='已核对现场';page.data.form.safetyConfirmed=true;page.addReason({detail:{value:0}});assert.match(page.data.form.reason,/已核对现场/);assert.match(page.data.form.reason,/清晰/);assert.equal(page.data.form.safetyConfirmed,false);assert.equal(page.data.result,null);
});


test('审核卡片和详情保留服务端投稿人昵称，卡片不带其他账号资料',()=>{
 const record={id:'photo',status:'pending',reviewVersion:0,authorName:'猫咪观察员',ownerUserId:'private-owner',contact:'secret',_openid:'secret'};
 const card=review.presentRecord(record,'photos'),detail=review.presentDetail(record,'photos');assert.equal(card.authorName,'猫咪观察员');assert.equal(detail.authorName,'猫咪观察员');assert.ok(!('ownerUserId' in card));assert.ok(!('contact' in card));assert.ok(!('_openid' in card));
});

test('文字观察从公开档案补充猫名，批量去重；档案封面不会被当作投稿附图', async () => {
 const row={id:'obs-one',catId:'cat-one',catState:'normal',status:'pending',reviewVersion:0,hasPhoto:false,imageCount:0,description:'项圈已取下',ownerUserId:'private-owner'};
 const lookups=[]; const h=serviceHarness('cloud',{role:'volunteer'},p=>p.action==='listQueue'?{items:[row,{...row,id:'obs-two'}]}:row,async ids=>{lookups.push(Array.from(ids));return[{_id:'cat-one',name:'浅浅',coverFileId:'https://public.test/reference'}];});
 const queue=await h.api.listQueue('observations'); assert.deepEqual(lookups,[['cat-one']]);
 assert.equal(queue.items[0].title,'浅浅 · 便利贴'); assert.equal(queue.items[0].catId,'cat-one'); assert.equal(queue.items[0].attachmentLabel,'文字观察 · 未附照片');
 assert.equal(queue.items[0].hasPhoto,false); assert.ok(!('coverFileId' in queue.items[0])); assert.ok(!('ownerUserId' in queue.items[0]));
 const record=await h.api.getReview('observations','obs-one'); assert.equal(record.catName,'浅浅'); assert.equal(record.catStateLabel,'状态正常'); assert.equal(record.imageCount,0); assert.equal(record.hasPhoto,false);
});

test('档案撤回或读取失败时保留观察内容，清除旧猫名，不伪造投稿照片', async () => {
 for(const failed of [false,true]) {
  const row={id:'obs',catId:'cat-one',catName:'已过期的名字',hasPhoto:false,imageCount:0,description:'保留原始文字',status:'pending',reviewVersion:0};
  const h=serviceHarness('cloud',{role:'volunteer'},()=>({items:[row]}),async()=>{if(failed)throw Error('offline');return[];});
  const result=await h.api.listQueue('observations'); const record=result.items[0];
  assert.equal(record.description,'保留原始文字'); assert.equal(record.catName,''); assert.equal(record.hasPhoto,false);
  assert.match(record.catLabel,failed?/暂未读取/:/暂不可用/);
 }
});

test('审核读取被拒绝时不读公开参考档案，非猫咪队列也不会额外查询猫咪', async () => {
 let reads=0; const denied=serviceHarness('cloud',{role:'volunteer'},()=>{throw Error('FORBIDDEN');},async()=>{reads++;return[];});
 await assert.rejects(denied.api.listQueue('observations'),/FORBIDDEN/); assert.equal(reads,0);
 const feedback=serviceHarness('cloud',{role:'volunteer'},()=>({items:[{id:'feedback',catId:'cat-one',description:'反馈'}]}),async()=>{reads++;return[];});
 await feedback.api.listQueue('feedback'); assert.equal(reads,0);
});

test('无附图观察可以核对档案后处理，参考图不能被计为已查看的投稿照片', async () => {
 let previews=0,writes=0; const h=harness({reviewImage:async()=>{previews++;return'/private/not-expected';},reviewObservation:async p=>{writes++;return{id:p.id,status:p.decision};}});
 const page=await detail(h,'observations',{id:'obs',catId:'cat-one',catName:'浅浅',catState:'normal',status:'pending',reviewVersion:0,hasPhoto:false,imageCount:0});
 assert.equal(page.data.detail.catName,'浅浅'); assert.equal(page.data.detail.catStateLabel,'状态正常'); assert.equal(page.data.detail.imageIndexes.length,0);
 await page.previewPhoto(); page.checkedPhoto({detail:{index:0}}); assert.equal(previews,0); assert.equal(page.data.checkedImageCount,0); assert.equal(page.data.imageOpened,false);
 await page.decide(event('approved')); assert.equal(writes,0);
 page.confirmSafety({detail:{value:['confirmed']}}); await page.decide(event('approved')); assert.equal(writes,1);
});

test('计榜复核由网关能力与原审核权限共同决定，列表和详情展示原猫、原通过时间', async () => {
  const caps = {role:'volunteer',permissions:['newCat.review'],canReviewContributions:true};
  const row = {id:'linked-photo',newCatReportId:'report',catId:'cat-one',reviewVersion:1,status:'approved',hasPhoto:true,imageCount:1,
    contributionReviewStatus:'pending',approvedAt:'2026-12-09T02:00:00Z',ownerUserId:'hidden'};
  const h=serviceHarness('cloud',{},p=>p.action==='capabilities'?caps:p.action==='listQueue'?{items:[row]}:row, async()=>[{_id:'cat-one',name:'橘子'}]);
  const cap=await h.api.capabilities();
  assert.deepEqual(Array.from(h.api.allowedQueues(cap),item=>item.value),['newCats','contributions']);
  assert.deepEqual(Array.from(h.api.allowedQueues({ role:caps.role, permissions:caps.permissions }),item=>item.value),['newCats']);
  assert.equal(h.api.allowedQueues({...caps,permissions:['feedback.process']}).some(item=>item.value==='contributions'),false);
  const list=await h.api.listQueue('contributions'), record=await h.api.getReview('contributions','linked-photo');
  assert.match(list.items[0].title,/橘子.*新猫线索附图/);
  assert.equal(record.canAct,true); assert.equal(record.statusLabel,'待复核'); assert.ok(record.approvedLabel);
  assert.ok(!('ownerUserId' in record));
  assert.equal(review.presentDetail({...row,contributionReviewStatus:'approved'},'contributions').canAct,false);
  assert.equal(review.presentDetail({...row,status:'withdrawn'},'contributions').canAct,false);
  await h.api.reviewContribution({id:row.id,action:'reviewPhoto'});
  assert.equal(h.calls.at(-1).payload.action,'reviewContribution');
  const center=harness({capabilities:async()=>caps,listQueue:async type=>({items:type==='contributions'?[list.items[0]]:[]})},'volunteer-center');
  await center.page.onShow(); await center.page.changeTab({detail:{value:'contributions'}});
  assert.equal(center.page.data.queueTitle,'计榜复核');
  await center.page.openReview({detail:{id:row.id}});
  assert.match(center.urls.at(-1).url,/type=contributions&id=linked-photo/);
});

test('计榜复核须放大核对且绑定预览凭据，过期重看，不计榜留说明，提交不触发重新审核', async () => {
  for (const decision of ['approved','rejected']) {
    const calls=[], token='a'.repeat(64);
    const h=harness({
      capabilities:async()=>({role:'volunteer',permissions:['photo.review'],canReviewContributions:true}),
      checkReviewImage:async(type,id,index,proof)=>({valid:type==='contributions' && id==='photo-one' && index===0 && proof===token}),
      reviewContribution:async p=>{calls.push(p);return{id:p.id,type:'contributions',status:p.decision,isValidContribution:p.decision==='approved'};},
      reviewPhoto:async()=>assert.fail('不能重新审核公开照片')
    });
    h.preview.available=async()=>true;
    const page=await detail(h,'contributions',{id:'photo-one',status:'approved',hasPhoto:true,imageCount:1,reviewVersion:2,contributionReviewStatus:'pending'});
    const open=()=>page.inlinePreview({detail:{index:0,previewToken:token,expiresAt:Date.now()+30000,path:'/private/preview'}});
    const confirm=()=>page.confirmSafety({detail:{value:['confirmed']}});
    page.checkedPhoto({detail:{index:0}}); confirm(); await page.decide(event(decision));
    assert.equal(calls.length,0); assert.match(page.data.detailError,/点开/);
    await open(); confirm(); page.resetPhotos({detail:{index:0}});
    assert.equal(page.data.form.safetyConfirmed, false);
    confirm(); await page.decide(event(decision));
    assert.equal(calls.length,0); assert.equal(page.data.imageOpened,false);
    await open(); page.closePrivatePreview(); confirm();
    if (decision==='rejected') {
      await page.decide(event(decision)); assert.equal(calls.length,0); assert.match(page.data.detailError,/原因/);
      page.field({detail:{field:'reason',value:'照片重复'}}); confirm();
    }
    await page.decide(event(decision)); assert.equal(calls.length,1);
    assert.equal(calls[0].expectedVersion,2); assert.equal(calls[0].previewToken,token); assert.equal(calls[0].safetyConfirmed,true);
    assert.equal(page.data.detail,null); assert.match(page.data.success,decision==='approved'?/首次审核通过时间/:/照片仍然公开/);
  }
});
