const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const draft = require('../miniprogram/utils/submission-draft');
const routes = require('../miniprogram/config/routes');
const root = path.resolve(__dirname, '..');
function pageHarness(name, submissions, overrides = {}) {
  let page;
  const urls = [];
  const deps = {
    ...require('./helpers/catalog-modules'), '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../utils/form-validation': require('../miniprogram/utils/form-validation'),
    '../../config/env': { mode: 'cloud' }, '../../services/submissions': submissions,
    '../../services/catalog': { async listCats() { return [{ _id: 'cat-1', name: '橘子' }]; } },
    '../../services/ai': { async recognize() { throw Object.assign(new Error('reserved'), { code: 'AI_NOT_CONFIGURED' }); } },
    '../../config/routes': routes, '../../utils/navigation': { navigate(url) { urls.push(url); } },
    '../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft': draft,
    '../../utils/my-records-page': require('../miniprogram/utils/my-records-page'),
    '../../utils/form-guard': require('../miniprogram/utils/form-guard'), ...overrides
  };
  const platform = { stopPullDownRefresh() {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/pages', name, 'index.js'), 'utf8'), {
    Page(value) { page = value; }, require(name) { if (name in deps) return deps[name]; throw new Error('Unexpected ' + name); }, wx: platform, setTimeout, clearTimeout, Array, Object, Number, Promise, encodeURIComponent
  });
  page.data = { ...page.data };
  page.setData = function(value) { Object.assign(this.data, value); };
  return { page, urls, wx: platform };
}
function serviceHarness(mode, call, wx = {}, extra = {}) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/services/submissions.js'), 'utf8'), {
    module, exports: module.exports,
    require(name) { return { '../config/env': { mode }, './cloud': { call }, './auth': { async login() {} }, '../utils/dates': { dateLabel() { return ''; } }, '../utils/submission-draft': draft, ...extra }[name]; },
    getApp() { return { globalData: { user: { role: 'user' } } }; }, wx, Object, Error
  });
  return module.exports;
}
test('投稿详情直达本人单条记录，查看全部后恢复列表', async () => {
  const calls = [];
  const h = pageHarness('my-uploads', {
    async getMine(type, id) { calls.push(['one', type, id]); return { id, status: 'pending' }; },
    async listMine(type) { calls.push(['list', type]); return { items: [] }; },
    presentRecord(record) { return { ...record, _id: record.id }; }
  });
  h.page.onLoad({ type: 'newCats', id: 'new-cat-123' });
  await h.page.onShow();
  assert.deepEqual(calls, [['one', 'newCats', 'new-cat-123']]);
  assert.equal(h.page.data.visibleRecords[0]._id, 'new-cat-123');
  await h.page.showAllUploads();
  assert.deepEqual(calls[1], ['list', 'newCats']);
});
test('照片提交要求手动确认；失败保留草稿及同一请求编号，真实待审核后才显示成功', async () => {
  let calls = 0;
  const keys = [];
  let fail = true;
  const h = pageHarness('upload', { async submitPhoto(value) { calls++; keys.push(value.requestKey); assert.equal(value.confirmedByUser, true); if (fail) throw new Error('网络未连通'); return { status: 'pending' }; } });
  await h.page.onLoad({ catId: 'cat-1' });
  h.page.setData({ uploadSessionId: 'session-1', location: '第二食堂', photoPath: '/local.jpg' });
  await h.page.submit();
  assert.equal(calls, 0); assert.equal(h.page.data.success, false);
  h.page.confirmCat({ detail: { value: ['confirmed'] } });
  await h.page.submit();
  assert.equal(h.page.data.success, false); assert.match(h.page.data.error, /网络未连通/);
  assert.equal(h.page.data.location, '第二食堂');
  fail = false; await h.page.submit();
  assert.equal(h.page.data.success, true); assert.equal(keys[0], keys[1]);
});
test('取消选图保留已上传照片；离开页面后不会回填异步上传结果', async () => {
  let finish;
  let cancel = true;
  const h = pageHarness('upload', {
    async choosePhoto() { if (cancel) throw new Error('chooseMedia:fail cancel'); return { filePath: '/new.jpg', size: 12 }; },
    uploadSelectedPhoto() { return new Promise(resolve => { finish = resolve; }); }
  });
  await h.page.onLoad({});
  h.page.setData({ photoPath: '/old.jpg', uploadSessionId: 'old-session' });
  await h.page.choosePhoto();
  assert.equal(h.page.data.uploadSessionId, 'old-session'); assert.equal(h.page.data.photoError, '');
  cancel = false;
  const pending = h.page.choosePhoto(); await new Promise(resolve => setImmediate(resolve));
  h.page.onUnload(); finish({ uploadSessionId: 'late-session' }); await pending;
  assert.equal(h.page.data.uploadSessionId, '');
});
test('新猫线索复用已上传照片，提交前不会伪造正式档案，提交后共享草稿标记已使用', async () => {
  const id = draft.saveDraft({ photoPath: '/cat.jpg', uploadSessionId: 'existing-session', location: '图书馆', description: '黑白毛色，趴在台阶上。' });
  let uploaded = false;
  const h = pageHarness('new-cat', {
    async uploadSelectedPhoto() { uploaded = true; },
    async submitNewCat(value) { assert.equal(value.uploadSessionId, 'existing-session'); assert.equal(value.estimatedSex, 'unknown'); return { status: 'pending' }; }
  });
  h.page.onLoad({ draftId: id });
  h.page.selectColor({ detail: { value: 4 } });
  assert.equal(h.page.data.success, false); await h.page.submit();
  assert.equal(uploaded, false); assert.equal(h.page.data.success, true);
  assert.equal(draft.getDraft(id).submitted, true); draft.clearDraft(id);
});
test('新猫名字选填、保留建议名并由服务端待审核，超长名字不提交',async()=>{
 const payloads=[],id=draft.saveDraft({uploadSessionId:'session-name',location:'食堂',description:'橘色小猫'});
 const h=pageHarness('new-cat',{submitNewCat:async p=>{payloads.push(p);return {status:'pending'};}});h.page.onLoad({draftId:id});h.page.selectColor({detail:{value:0}});h.page.changeField({detail:{field:'suggestedName',value:'字'.repeat(31)}});await h.page.submit();assert.equal(payloads.length,0);
 h.page.changeField({detail:{field:'suggestedName',value:'  小橘  '}});await h.page.submit();assert.equal(payloads[0].suggestedName,'小橘');assert.equal(h.page.data.success,true);draft.clearDraft(id);
});
test('新猫页返回后同步照片与发现信息，再进入保留名字、毛色和同一请求编号',async()=>{
  const upload=pageHarness('upload',{});await upload.page.onLoad({});
  upload.page.setData({photoPath:'/first.jpg',uploadSessionId:'shared-session',location:'食堂',description:'看到一只猫'});
  upload.page.reportNewCat();const id=upload.page._draftId;
  const child=pageHarness('new-cat',{});child.page.onLoad({draftId:id});
  child.page.changeField({detail:{field:'suggestedName',value:'小花'}});child.page.changeField({detail:{field:'location',value:'图书馆'}});child.page.selectColor({detail:{value:3}});
  child.page.setData({photoPath:'/second.jpg',uploadSessionId:'second-session'});const key=child.page._requestKey;child.page.onUnload();upload.page.onShow();
  assert.equal(upload.page.data.photoPath,'/second.jpg');assert.equal(upload.page.data.uploadSessionId,'second-session');assert.equal(upload.page.data.location,'图书馆');assert.equal(upload.page.data.confirmed,false);
  upload.page.reportNewCat();assert.equal(upload.page._draftId,id);const again=pageHarness('new-cat',{});again.page.onLoad({draftId:id});
  assert.equal(again.page.data.suggestedName,'小花');assert.equal(again.page.data.coatColor,'三花');assert.equal(again.page._requestKey,key);again.page.onUnload();upload.page.onUnload();assert.equal(draft.getDraft(id),null);
});
test('地图选点随上传与新猫草稿往返，取消勾选清空，选填字段提交到对应接口', async () => {
  const point = { mapId: 'example-campus-map', mapVersion: 3, xRatio: .3, yRatio: .4 };
  const payloads = [];
  const api = { submitPhoto: async p => { payloads.push(p); return {status:'pending'}; }, submitNewCat: async p => { payloads.push(p); return {status:'pending'}; } };
  const upload = pageHarness('upload', api); await upload.page.onLoad({catId:'cat-1'});
  upload.page.setData({uploadSessionId:'shared-map-session',location:'食堂',description:'一只橘猫'});
  upload.page.changeField({detail:{field:'discoveredPoint',value:point}}); upload.page.reportNewCat();
  const child = pageHarness('new-cat',api); child.page.onLoad({draftId:upload.page._draftId});
  assert.deepEqual(child.page.data.discoveredPoint,point);
  const next = {...point,xRatio:.6}; child.page.changeField({detail:{field:'discoveredPoint',value:next}}); child.page.onUnload(); upload.page.onShow();
  assert.deepEqual(upload.page.data.discoveredPoint,next);
  upload.page.confirmCat({detail:{value:['confirmed']}}); await upload.page.submit(); assert.deepEqual(payloads[0].discoveredPoint,next);
  const direct = pageHarness('new-cat',api);direct.page.onLoad({});direct.page.setData({uploadSessionId:'new-map-session',location:'图书馆',description:'新猫',coatColor:'橘色'});
  direct.page.changeField({detail:{field:'discoveredPoint',value:point}});await direct.page.submit();assert.deepEqual(payloads[1].discoveredPoint,point);
  const cleared = pageHarness('new-cat',api);cleared.page.onLoad({});cleared.page.setData({uploadSessionId:'clear-map-session',location:'图书馆',description:'新猫',coatColor:'橘色'});
  cleared.page.changeField({detail:{field:'discoveredPoint',value:point}});cleared.page.changeField({detail:{field:'discoveredPoint',value:null}});await cleared.page.submit();assert.equal('discoveredPoint' in payloads[2],false);
  upload.page.onUnload();
});
test('重新读取猫咪不重置用户已选档案，仍需重新核对照片',async()=>{
  const h=pageHarness('upload',{}, {'../../services/catalog':{listCats:async()=>[{_id:'cat-1',name:'橘子'},{_id:'cat-2',name:'奶牛'}]}});await h.page.onLoad({catId:'cat-1'});
  h.page.selectCat({detail:{value:2}});h.page.confirmCat({detail:{value:['confirmed']}});await h.page.loadCats();assert.equal(h.page.data.selectedCatId,'cat-2');assert.equal(h.page.data.confirmed,false);
  h.page.selectCat({detail:{value:0}});await h.page.loadCats();assert.equal(h.page.data.selectedCatId,'');
});
test('从上传页进入新猫后更换的照片仍可带回投给已有档案，独立新猫页保留原用途',async()=>{
  const purposes=[],api={choosePhoto:async()=>({filePath:'/new.jpg'}),uploadSelectedPhoto:async(photo,purpose)=>{purposes.push(purpose);return{uploadSessionId:'next-session'};}};
  const id=draft.saveDraft({uploadSessionId:'original-session'});const linked=pageHarness('new-cat',api);linked.page.onLoad({draftId:id});await linked.page.choosePhoto();linked.page.onUnload();assert.equal(draft.getDraft(id).uploadSessionId,'next-session');draft.clearDraft(id);
  const direct=pageHarness('new-cat',api);direct.page.onLoad({});await direct.page.choosePhoto();assert.deepEqual(purposes,['cat_photo','new_cat']);
});
test('新猫提交后查看上传记录可以直接显示新猫分类',()=>{
  const h=pageHarness('my-uploads',{});h.page.onLoad({type:'newCats'});assert.equal(h.page.data.kind,'newCats');
  const invalid=pageHarness('my-uploads',{});invalid.page.onLoad({type:'unknown'});assert.equal(invalid.page.data.kind,'photos');
});
test('我的记录可从便利贴通知查看本人单条投稿，并在同一页打开各类记录', async () => {
  const calls = [];
  const h = pageHarness('my-uploads', {
    async getMine(type, id) { calls.push([type, id]); return { id, status:'rejected', catId:'cat-1', entryKind:'sticky_note' }; },
    async listMine(type, cursor, status) { calls.push([type, cursor, status]); return { items:[] }; },
    presentRecord(record) { return { ...record, _id:record.id }; }
  });
  h.page.onLoad({ type:'observations', id:'note-1' });
  await h.page.onShow();
  assert.deepEqual(calls[0], ['observations', 'note-1']);
  assert.equal(h.page.data.visibleRecords[0]._id, 'note-1');
  h.page.retrySubmission({ detail:{ id:'note-1' } });
  assert.equal(h.urls[0], routes.cat_notes + '?id=cat-1&retryId=note-1');
  await h.page.showAllUploads();
  await h.page.changeFilter({ detail:{ value:'pending' } });
  await h.page.changeTab({ detail:{ value:'reviews' } });
  assert.deepEqual(calls.slice(1), [['observations', null, 'all'], ['observations', null, 'pending'], ['reviews', null, 'all']]);
});

test('旧便利贴通知入口支持查看对应记录，旧观察走独立重投表单', async () => {
  const calls = [];
  const submissions = {
    async getMine(type, id) { calls.push([type, id]); return { id, status: 'rejected', catId: 'cat-1' }; },
    async listMine(type) { calls.push([type, 'all']); return { items: [] }; },
    presentRecord(record) { return { ...record, _id: record.id }; }
  };
  for (const name of ['my-uploads', 'my-observations']) {
    const h = pageHarness(name, submissions);
    h.page.onLoad({ type: 'observations', id: 'legacy-1' });
    await h.page.onShow();
    assert.deepEqual(calls.at(-1), ['observations', 'legacy-1']);
    h.page.retrySubmission({ detail: { id: 'legacy-1' } });
    assert.equal(h.urls[0], routes.observation_create + '?retryId=legacy-1');
    await (name === 'my-uploads' ? h.page.showAllUploads() : h.page.showAll());
    assert.deepEqual(calls.at(-1), ['observations', 'all']);
  }
});

test('通过后的照片、便利贴和新猫线索使用不同提示，只为当前通过的投稿提供结果入口', () => {
  const { presentRecord } = serviceHarness('cloud');
  const photo = presentRecord({ status:'approved', catId:'existing' }, 'photos');
  const note = presentRecord({ status:'approved', catId:'existing', entryKind:'sticky_note' }, 'observations');
  const created = presentRecord({ status:'approved', resolvedCatId:'new-cat', resolutionType:'created' }, 'newCats');
  const merged = presentRecord({ status:'approved', resolvedCatId:'existing', resolutionType:'merged' }, 'newCats');
  assert.match(photo.nextStep, /贡献榜/);
  assert.equal(note.nextStep, '留言已贴到便利贴墙。');
  assert.equal(note.resultLabel, '查看便利贴墙');
  assert.equal(created.resultCatId, 'new-cat');
  assert.match(created.nextStep, /建立档案/);
  assert.match(merged.nextStep, /并入已有猫咪档案/);
  for (const status of ['pending', 'rejected', 'withdrawn']) {
    assert.equal(presentRecord({ status, catId:'existing' }, 'photos').resultCatId, '');
  }
  assert.equal(presentRecord({ status:'approved', catId:'invalid&query' }, 'observations').resultCatId, '');
  const history = presentRecord({ status:'approved', targetType:'observation', catId:'existing' }, 'reviews');
  assert.equal(history.nextStep, '');
  assert.equal(history.resultCatId, '');
});
test('旧观察入口带猫咪编号时打开便利贴墙，无编号时可以从图鉴中选择', async () => {
  const visits = [];
  const overrides = { '../../utils/navigation': { navigate(url, options) { visits.push([url, options.replace]); } } };
  const direct = pageHarness('observation-create', {}, overrides).page;
  await direct.onLoad({ catId: 'cat-1' });
  direct.onReady();
  assert.deepEqual(visits, [[routes.cat_notes + '?id=cat-1&write=1', true]]);

  const picker = pageHarness('observation-create', {}, overrides).page;
  await picker.onLoad();
  picker.onReady();
  picker.openWall({ currentTarget: { dataset: { id: 'unknown' } } });
  assert.equal(visits.length, 1);
  picker.openWall({ currentTarget: { dataset: { id: 'cat-1' } } });
  assert.deepEqual(visits[1], [routes.cat_notes + '?id=cat-1&write=1', true]);
});
test('只有一只公开猫咪时也能明确选中；选择占位项会撤销确认', async () => {
  const h = pageHarness('upload', {});
  await h.page.onLoad({});
  assert.equal(h.page.data.catIndex, -1); assert.equal(h.page.data.catOptions.length, 2);
  h.page.selectCat({ detail: { value: 1 } });
  assert.equal(h.page.data.selectedCatName, '橘子');
  h.page.confirmCat({ detail: { value: ['confirmed'] } });
  h.page.selectCat({ detail: { value: 0 } });
  assert.equal(h.page.data.catIndex, -1); assert.equal(h.page.data.confirmed, false);
});
test('个人记录切换时旧请求不覆盖新分类；分页去重且状态筛选保留', async () => {
  const pending = [];
  const h = pageHarness('my-uploads', { listMine(type, cursor) { return new Promise(resolve => pending.push({ type, cursor, resolve })); }, presentRecord(item) { return { ...item, _id: item.id }; } });
  h.page.onLoad();
  const photos = h.page.loadRecords(false);
  const newCats = h.page.changeTab({ detail: { value: 'newCats' } });
  pending[1].resolve({ items: [{ id: 'report-1', status: 'pending' }], nextCursor: 'next' }); await newCats;
  pending[0].resolve({ items: [{ id: 'old-photo', status: 'approved' }] }); await photos;
  assert.equal(h.page.data.records[0]._id, 'report-1');
  h.page.changeFilter({ detail: { value: 'pending' } });
  const more = h.page.more();
  pending[2].resolve({ items: [{ id: 'report-1', status: 'pending' }, { id: 'report-2', status: 'approved' }], nextCursor: null }); await more;
  assert.equal(h.page.data.records.length, 2); assert.equal(h.page.data.visibleRecords.length, 1);
});
test('审核历史始终读取本人审核记录，分页去重、刷新和迟到响应处理保持正常', async () => {
  const pending = [];
  const h = pageHarness('review-history', {
    listMine(type, cursor) { return new Promise(resolve => pending.push({ type, cursor, resolve })); },
    presentRecord(item, type) { assert.equal(type, 'reviews'); return { ...item, _id: item.id }; }
  });
  h.page.onLoad();
  const first = h.page.onShow();
  assert.equal(pending[0].type, 'reviews'); assert.equal(pending[0].cursor, null);
  pending[0].resolve({ items: [{ id: 'review-1', status: 'approved' }], nextCursor: 'next' }); await first;
  const more = h.page.more();
  assert.equal(pending[1].type, 'reviews'); assert.equal(pending[1].cursor, 'next');
  pending[1].resolve({ items: [{ id: 'review-1' }, { id: 'review-2', status: 'rejected' }] }); await more;
  assert.deepEqual(Array.from(h.page.data.records, row => row._id), ['review-1', 'review-2']);
  const older = h.page.refresh(), newer = h.page.refresh();
  pending[3].resolve({ items: [] }); await newer;
  pending[2].resolve({ items: [{ id: 'stale' }] }); await older;
  assert.equal(h.page.data.records.length, 0);
  const leaving = h.page.refresh(); h.page.onUnload();
  pending[4].resolve({ items: [{ id: 'late' }] }); await leaving;
  assert.equal(h.page.data.records.length, 0);
});
test('演示模式禁止操作，云端上传条件不阻塞本地选图；服务器写入操作覆盖传入 action', async () => {
  let calls = 0; let picked = false;
  const demo = serviceHarness('demo', () => { calls++; });
  await assert.rejects(demo.submitPhoto({}), /演示模式/); assert.equal(calls, 0);
  const gated = serviceHarness('cloud', async () => { calls++; return { uploadsEnabled: false }; }, { async chooseMedia() { picked = true; return { tempFiles: [{ tempFilePath: '/local.jpg', size: 1024 }] }; } });
  assert.equal((await gated.choosePhoto()).filePath, '/local.jpg'); assert.equal(picked, true); assert.equal(calls, 0);
  await assert.rejects(demo.choosePhoto(), /演示模式/);
  let received;
  const online = serviceHarness('cloud', async (name, payload) => { received = payload; return { status: 'pending' }; });
  await online.submitObservation({ action: 'unwantedAction', description: '事实' });
  assert.equal(received.action, 'submitObservation');
});
test('私人照片由云端按本人身份读取后交给本地预览，不使用签名地址', async () => {
  let opened = null;
  const image = {imageBase64:'YWJj',mimeType:'image/png',sizeBytes:3};
  const service = serviceHarness('cloud', async (name, payload) => { assert.equal(payload.action, 'privateImage'); assert.equal(payload.imageIndex, 0); return image; }, {}, {'./private-preview': {async show(value) {opened = value;}}});
  await service.previewMine('photos','own-id'); assert.equal(opened, image);
});
test('表单时间采用中国标准时间，拒绝不存在的日期与未来记录', () => {
  assert.equal(draft.discoveryISO('2026-10-08', '17:30'), '2026-10-08T09:30:00.000Z');
  assert.throws(() => draft.discoveryISO('2026-02-30', '12:00'), /格式不正确/);
  assert.throws(() => draft.discoveryISO('2099-10-08', '17:30'), /晚于现在/);
  assert.throws(() => draft.discoveryISO('2026-10-08', '24:10'), /格式不正确/);
});
test('AI 未配置时由分析接口返回关闭状态，不伪造识别结果', async () => {
  const module = { exports: {} };
  const actions = [];
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/services/ai.js'), 'utf8'), {
    module, Object,
    require(name) { assert.equal(name, './cloud'); return { async call(name, payload) { assert.equal(name, 'aiRecognize'); actions.push(payload.action); throw Object.assign(new Error('disabled'), {code:'AI_NOT_CONFIGURED'}); } }; }
  });
  const result = await module.exports.recognize('session-1');
  assert.deepEqual(actions, ['analyze']);
  assert.equal(result.status, 'not_configured'); assert.equal(result.candidates.length, 0); assert.equal(result.requiresHumanConfirmation, true);
});
test('AI 后续配置后仍调用分析接口，并保留人工确认约定', async () => {
  const module = { exports: {} };
  const actions = [];
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/services/ai.js'), 'utf8'), {
    module, Object,
    require() { return { async call(name, payload) { actions.push(payload.action); if (payload.action === 'capabilities') return { provider: 'future-provider', status: 'ready', configured: true }; assert.equal(payload.uploadSessionId, 'session-2'); return { candidates: [{ catId: 'cat-1', confidence: 0.6 }], requiresHumanConfirmation: true }; } }; }
  });
  const result = await module.exports.recognize('session-2');
  assert.deepEqual(actions, ['analyze']);
  assert.equal(result.candidates[0].catId, 'cat-1'); assert.equal(result.requiresHumanConfirmation, true);
});


test('照片与新猫投稿等待云端处理后才认定上传完成，AI 未启用无额外请求，重复选图被拦截',async()=>{
 for(const name of ['upload','new-cat']){
  let finish,options,chooses=0,aiCalls=0;
  const h=pageHarness(name,{choosePhoto:async()=>{chooses++;return {filePath:'/selected.jpg'};},uploadSelectedPhoto:async(photo,purpose,callbacks)=>{options=callbacks;callbacks.onStage('uploading');callbacks.onProgress(43);return new Promise(resolve=>{finish=resolve;});}},{'../../services/ai':{recognize:async()=>{aiCalls++;}}});
  await h.page.onLoad({});const uploading=h.page.choosePhoto();await new Promise(resolve=>setImmediate(resolve));await h.page.choosePhoto();
  assert.equal(chooses,1);assert.equal(h.page.data.uploadStage,'uploading');assert.equal(h.page.data.uploadProgress,43);assert.equal(h.page.data.uploadSessionId,'');
  options.onProgress(100);options.onStage('processing');assert.equal(h.page.data.uploading,true);assert.equal(h.page.data.uploadSessionId,'');
  finish({uploadSessionId:'sealed-session'});await uploading;assert.equal(h.page.data.uploadSessionId,'sealed-session');assert.equal(h.page.data.uploading,false);assert.equal(aiCalls,0);
  options.onProgress(25);assert.equal(h.page.data.uploadProgress,100);
 }
});
test('上传页面退出后忽略进度和完成回调，上传服务正确转交进度观察器',async()=>{
 let options,finish;const h=pageHarness('upload',{choosePhoto:async()=>({filePath:'/selected.jpg'}),uploadSelectedPhoto:async(photo,purpose,callbacks)=>{options=callbacks;return new Promise(resolve=>{finish=resolve;});}});
 await h.page.onLoad({});const uploading=h.page.choosePhoto();await new Promise(resolve=>setImmediate(resolve));h.page.onUnload();options.onProgress(90);options.onStage('processing');finish({uploadSessionId:'late'});await uploading;assert.equal(h.page.data.uploadProgress,0);assert.equal(h.page.data.uploadSessionId,'');
 let passed;const onStage=()=>{},onProgress=()=>{};const api=serviceHarness('cloud',async()=>({}),{}, {'./private-upload':{upload:async args=>{passed=args;return {uploadSessionId:'ok'};}}});
 await api.uploadSelectedPhoto({filePath:'photo.jpg'},'cat_photo',{onStage,onProgress});assert.equal(passed.onStage,onStage);assert.equal(passed.onProgress,onProgress);
});

test('AI 由用户主动同意后启动，选候选仍撤销确认，上传本身不自动识别',async()=>{
 let calls=0,consents=0;
 const h=pageHarness('upload',{}, {'../../config/env':{mode:'cloud',aiEnabled:true},'../../services/ai':{recognize:async(id,options)=>{calls++;assert.equal(id,'session-ai');assert.equal(options.externalAiConsent,true);return {status:'succeeded',isCat:true,features:['毛色相近'],candidates:[{catId:'cat-1',name:'模型伪造名字',score:1,reasons:['额头花纹相近']},{catId:'not-public',name:'不存在',score:1}]};}}});
 await h.page.onLoad({});h.page.setData({uploadSessionId:'session-ai',confirmed:true});
 // Page functions close over this wx object supplied by the harness; expose showModal for consent tests below.
 h.wx.showModal=async options=>{assert.ok(Array.from(options.confirmText).length<=4);assert.ok(Array.from(options.cancelText).length<=4);consents++;return {confirm:false};};await h.page.recognizePhoto();assert.equal(calls,0);assert.equal(h.page.data.aiLoading,false);
 h.wx.showModal=async()=>{consents++;return {confirm:true};};await h.page.recognizePhoto();assert.equal(calls,1);assert.equal(h.page.data.aiCandidates.length,1);assert.equal(h.page.data.aiCandidates[0].name,'橘子');
 h.page.chooseAiCandidate({currentTarget:{dataset:{index:0}}});assert.equal(h.page.data.selectedCatId,'cat-1');assert.equal(h.page.data.confirmed,false);assert.equal(consents,2);assert.equal(h.page.data.success,false);
});
test('AI 迟到结果、不可用或异常都不覆盖手动选择，也不阻止正常投稿',async()=>{
 let finish;
 const h=pageHarness('upload',{}, {'../../config/env':{mode:'cloud',aiEnabled:true},'../../services/ai':{recognize:()=>new Promise(resolve=>{finish=resolve;})}});
 await h.page.onLoad({});h.wx.showModal=async()=>({confirm:true});h.page.setData({uploadSessionId:'session-ai',selectedCatId:'manual',selectedCatName:'手动选择'});
 const pending=h.page.recognizePhoto();await new Promise(resolve=>setImmediate(resolve));h.page.onHide();finish({status:'succeeded',isCat:true,candidates:[{catId:'cat-1'}]});await pending;
 assert.equal(h.page.data.aiCandidates.length,0);assert.equal(h.page.data.selectedCatId,'manual');assert.equal(h.page.data.aiLoading,false);assert.match(h.page.data.aiNote,/重新尝试.*手动核对/);assert.doesNotMatch(h.page.data.aiNote,/正在/);
 h.page.onShow();h.page._aiConsentSession='session-ai';h.page.data.aiFeatureEnabled=true;
 assert.match(h.page.data.aiNote,/重新尝试.*手动核对/);h.page.setData({aiNote:'已找到候选，请核对。'});h.page.onHide();h.page.onShow();assert.equal(h.page.data.aiNote,'已找到候选，请核对。');
 const same=pageHarness('upload',{}, {'../../config/env':{mode:'cloud',aiEnabled:true},'../../services/ai':{recognize:async()=>{throw new Error('模拟超时');}}});await same.page.onLoad({});same.wx.showModal=async()=>({confirm:true});same.page.setData({uploadSessionId:'session-ai'});await same.page.recognizePhoto();assert.match(same.page.data.aiNote,/手动确认/);assert.equal(same.page.data.aiLoading,false);assert.equal(same.page.data.uploadSessionId,'session-ai');
});


test('照片与新猫投稿点选立即进入可见状态，取消恢复旧图；上传时填写资料不被完成回调覆盖', async () => {
  for (const name of ['upload', 'new-cat']) {
    let chooseResolve, uploadResolve, cancel = false;
    const h = pageHarness(name, {
      choosePhoto() { if (cancel) return Promise.reject(new Error('chooseMedia:fail cancel')); return new Promise(resolve => { chooseResolve = resolve; }); },
      uploadSelectedPhoto() { return new Promise(resolve => { uploadResolve = resolve; }); }
    });
    await h.page.onLoad({});
    const pending = h.page.choosePhoto();
    assert.equal(h.page.data.choosingPhoto, true);
    assert.equal(h.page.data.uploadStage, 'selecting');
    assert.equal(h.page.data.uploading, false);
    chooseResolve({ filePath: '/chosen.jpg' }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.page.data.choosingPhoto, false);
    assert.equal(h.page.data.uploading, true);
    h.page.changeField({ detail: { field: 'location', value: '图书馆台阶' } });
    h.page.changeField({ detail: { field: 'description', value: '正在休息' } });
    await h.page.submit(); assert.equal(h.page.data.success, false);
    uploadResolve({ uploadSessionId: 'sealed' }); await pending;
    assert.equal(h.page.data.location, '图书馆台阶');
    assert.equal(h.page.data.description, '正在休息');
    assert.equal(h.page.data.uploadSessionId, 'sealed');
    assert.equal(h.page.data.choosingPhoto, false);
    cancel = true;
    await h.page.choosePhoto();
    assert.equal(h.page.data.photoPath, '/chosen.jpg');
    assert.equal(h.page.data.uploadSessionId, 'sealed');
    assert.equal(h.page.data.choosingPhoto, false);
    assert.equal(h.page.data.photoError, '');
  }
});

test('未选择照片时可以直接进入新猫投稿；上传中不能跳转，已有照片继续复用草稿', async () => {
  const h = pageHarness('upload', {}); await h.page.onLoad({});
  h.page.reportNewCat(); assert.equal(h.urls[0], routes.new_cat);
  assert.equal(h.page._draftId, undefined);
  h.page.setData({ choosingPhoto: true }); h.page.reportNewCat(); assert.equal(h.urls.length, 1);
  h.page.setData({ choosingPhoto: false, uploading: true }); h.page.reportNewCat(); assert.equal(h.urls.length, 1);
  h.page.setData({ uploading: false, photoPath: '/local.jpg', uploadSessionId: 'existing' });
  h.page.reportNewCat(); assert.ok(h.urls[1].startsWith(routes.new_cat + '?draftId='));
  assert.equal(draft.getDraft(h.page._draftId).uploadSessionId, 'existing');
  h.page.onUnload();
});
test('转为新猫线索保留尚未选照片的文字与地图点，结果未明时禁止跨类型重复投稿', async () => {
  const h=pageHarness('upload',{}); await h.page.onLoad({});
  h.page.setData({location:'食堂',description:'黑白花纹',discoveredPoint:{mapId:'map-one',xRatio:.3,yRatio:.4}});
  h.page.reportNewCat(); const shared=draft.getDraft(h.page._draftId);
  assert.equal(shared.location,'食堂'); assert.equal(shared.description,'黑白花纹'); assert.equal(shared.discoveredPoint.xRatio,.3);
  h.page.setData({submissionUncertain:true}); h.page.reportNewCat(); assert.equal(h.urls.length,1); h.page.onUnload();
});
test('模糊和多猫识别提示换图且不展示不确定候选，不覆盖已手选档案',async()=>{
 for(const quality of ['unclear','multiple']){
  const h=pageHarness('upload',{}, {'../../config/env':{mode:'cloud',aiEnabled:true},'../../services/ai':{recognize:async()=>({status:'succeeded',isCat:true,quality,matchStatus:'uncertain',candidates:[{catId:'cat-1',reasons:['不确定']} ]})}});
  await h.page.onLoad({});h.wx.showModal=async()=>({confirm:true});
  h.page.setData({uploadSessionId:'session-ai',selectedCatId:'manual',selectedCatName:'手动选择'});
  await h.page.recognizePhoto();assert.equal(h.page.data.aiCandidates.length,0);assert.equal(h.page.data.selectedCatId,'manual');assert.match(h.page.data.aiNote,/手动核对/);
  assert.match(h.page.data.aiNote,quality==='multiple'?/多只猫/:/不够清楚/);assert.equal(h.page.data.aiLoading,false);
 }
});

test('新猫提交结果不明后核对成功，同步上传页共享状态，返回不会再次投稿',async()=>{
 let fail=true;const id=draft.saveDraft({photoPath:'/cat.jpg',uploadSessionId:'shared',location:'食堂',description:'看到一只猫',coatColor:'橘色'});
 const h=pageHarness('new-cat',{submitNewCat:async()=>{if(fail)throw new Error('timeout');return{id:'new-cat-confirmed',status:'pending'};}});await h.page.onLoad({draftId:id});
 await h.page.submit();assert.equal(h.page.data.submissionUncertain,true);fail=false;await h.page.submit();assert.equal(h.page.data.success,true);assert.equal(draft.getDraft(id).submitted,true);assert.equal(draft.getDraft(id).submittedRecordId,'new-cat-confirmed');draft.clearDraft(id);h.page.onUnload();
});


test('我的投稿状态切换重新查询全部匹配记录，旧状态迟到响应与游标不能污染新状态',async()=>{
 for(const name of ['my-uploads','my-observations']){
  let resolve; const pending={promise:new Promise(r=>{resolve=r;}),resolve:value=>resolve(value)};const calls=[];
  const api={presentRecord:r=>r,listMine:async(type,cursor,status)=>{calls.push({type,cursor,status});if(status==='all')return pending.promise;return {items:[{_id:cursor?'p2':'p1',status:'pending'}],nextCursor:cursor?null:'offset_20'};}};
  const h=pageHarness(name,api);h.page.onLoad();const old=h.page.onShow();await h.page.changeFilter({detail:{value:'pending'}});assert.equal(h.page.data.visibleRecords[0]._id,'p1');
  pending.resolve({items:[{_id:'old',status:'approved'}],nextCursor:'old_cursor'});await old;await h.page.more();assert.equal(h.page.data.visibleRecords.length,2);assert.equal(calls[2].status,'pending');assert.equal(calls[2].cursor,'offset_20');
 }
});
test('投稿缺项定位到具体字段且不提交，网络失败不误报为漏填',async()=>{
 const h=pageHarness('upload',{submitPhoto:async()=>{throw Error('offline');}});await h.page.onLoad({});
 await h.page.submit();assert.equal(h.page.data.invalidField,'photo');
 h.page.setData({uploadSessionId:'session',catIndex:0});await h.page.submit();assert.equal(h.page.data.invalidField,'cat');
 h.page.confirmCat({detail:{value:['confirmed']}});assert.equal(h.page.data.invalidField,'');
 const reveals=[];h.page.selectComponent=()=>({reveal:(...args)=>reveals.push(args)});await h.page.submit();assert.equal(reveals[0][0],'location');
 h.page.setData({location:'食堂'});await h.page.submit();assert.equal(h.page.data.invalidField,'');assert.equal(reveals.length,1);
});
