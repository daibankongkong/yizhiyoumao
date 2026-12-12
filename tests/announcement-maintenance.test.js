const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createStore } = require('./helpers/transaction-store');
const { createAnnouncements } = require('../cloudfunctions/yzym_volunteerGateway/lib/announcements');
const { publicIds, displayedImages } = require('../cloud-shared/announcement-images');
const { PNG } = require('../cloudfunctions/yzym_volunteerGateway/node_modules/pngjs');
const identity = { userId: 'u_' + 'a'.repeat(64), openid: 'test-openid', appid: 'test-app' };
const actor = { _id: identity.userId, _openid: identity.openid, appId: identity.appid, role: 'super_volunteer', status: 'active', deletedAt: null, permissions: [] };
const prefix = 'cloud://example-env.example-bucket/';
const bytes = PNG.sync.write({ width: 2, height: 2, data: Buffer.alloc(16, 255) });
const sessionId = n => 'us_' + String(n).repeat(64);
function harness(count = 1) {
  const sessions = Array.from({ length: count }, (_, i) => ({ _id: sessionId(i + 1), ownerUserId: identity.userId, purpose: 'announcement', status: 'uploaded', deletedAt: null,
    expiresAt: new Date(Date.now() + 100000), sealedFileId: prefix + 'yzym/sealed/' + identity.userId + '/' + sessionId(i + 1) + '/' + 'c'.repeat(32) + '.png', contentHash: crypto.createHash('sha256').update(bytes).digest('hex') }));
  const h = createStore({ users: [actor], upload_sessions: sessions, announcements: [], review_logs: [], contribution_events: [{ _id: 'keep' }] }, identity);
  const files = new Map(), uploaded = [], deleted = []; let downloadHook, uploadHook;
  h.runtime.cloud = {
    async uploadFile({ cloudPath, fileContent }) { const fileID = prefix + cloudPath; files.set(fileID, fileContent); uploaded.push(fileID); if (uploadHook) await uploadHook(); return { fileID }; },
    async deleteFile({ fileList }) { deleted.push(...fileList); fileList.forEach(id => files.delete(id)); return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) }; },
    async getTempFileURL({ fileList }) { return { fileList: fileList.map(p => ({ fileID: p.fileID, status: 0, tempFileURL: 'https://example.test/' + crypto.createHash('sha256').update(p.fileID).digest('hex') })) }; }
  };
  const collect = h.runtime.collection;
  h.runtime.collection = name => {
    if (h.proofReadFailed && name === 'announcements') throw new Error('read unavailable');
    const c=collect(name);return {...c,where(filter){const q=c.where(filter);return {...q,limit(n){const r=q.limit(n);return {...r,async get(){const result=await r.get();if(h.readHook)await h.readHook(name);return result;}};}};}};
  };
  const api = createAnnouncements(h.runtime, { async download() { if (downloadHook) await downloadHook(); return bytes; } });
  return Object.assign(h, { files, uploaded, deleted, api, downloadHook(fn) { downloadHook = fn; }, uploadHook(fn) { uploadHook = fn; },
    async call(event, auth = h.auth()) { try { return { ok: true, data: await api.handle(event, auth) }; } catch (error) { return { ok: false, code: error.businessCode || 'INTERNAL_ERROR' }; } } });
}
const publish = patch => ({ action: 'publishAnnouncement', title: ' 校园观察提示 ', body: '请轻声观察校园猫咪。\n记录看到的事实。', summary: '', category: '喂养提示', isPinned: false, safetyConfirmed: true, uploadSessionIds: [sessionId(1)], requestKey: 'announcement_publish_001', ...patch });

const { createGateway } = require('../cloudfunctions/yzym_participation/lib/gateway');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
async function published(count=1) { const h=harness(count+1); const result=await h.call(publish({ uploadSessionIds:Array.from({length:count},(_,i)=>sessionId(i+1)) })); assert.equal(result.ok,true); h.id=result.data.id; return h; }
function edit(h,patch={}) { const r=h.state.announcements[0]; return { action:'editAnnouncement',id:h.id,expectedVersion:r.publishVersion,title:r.title,body:r.body,summary:r.summary,category:r.category,isPinned:r.isPinned,
  photos:r.imageFileIds.map(id=>({kind:'existing',key:hash(id)})),reason:'补充已核对内容',safetyConfirmed:true,requestKey:'maintenance_edit_001',...patch }; }
function withdraw(h,patch={}) { return { action:'withdrawAnnouncement',id:h.id,expectedVersion:h.state.announcements[0].publishVersion,reason:'信息已过期',safetyConfirmed:true,requestKey:'maintenance_withdraw_001',...patch }; }
test('公告维护列表、详情和历史仅实际有效超级志愿者可读，包括异步读后撤权',async()=>{
  for(const role of ['user','volunteer']) { const h=await published(); const auth=h.auth(); h.state.users[0].role=role; h.state.users[0].permissions=['announcement.publish']; for(const action of ['listAnnouncementsForMaintenance','getAnnouncementForMaintenance','announcementHistory','cleanupAnnouncementPhotos']) assert.equal((await h.call({action,id:h.id},auth)).code,'FORBIDDEN'); }
  const h=await published(),auth=h.auth(); h.runtime.cloud.getTempFileURL=async()=>{h.state.users[0].role='user';return{fileList:[]};}; assert.equal((await h.call({action:'getAnnouncementForMaintenance',id:h.id},auth)).code,'FORBIDDEN');
});
test('编辑原子更新版本与完整文字历史，保留原发布时间和发布人，照片不计贡献',async()=>{
  const h=await published(),old=structuredClone(h.state.announcements[0]); const r=await h.call(edit(h,{title:'更新后的提示',body:'新正文',category:'重要通知',isPinned:true,publisherUserId:'fake',publishedAt:new Date(0)})); assert.equal(r.ok,true); assert.equal(r.data.publishVersion,2);
  const row=h.state.announcements[0]; assert.equal(row.title,'更新后的提示'); assert.deepEqual(row.publishedAt,old.publishedAt); assert.equal(row.publisherUserId,old.publisherUserId); assert.deepEqual(row.imageFileIds,old.imageFileIds);
  const audit=h.state.review_logs[1]; assert.equal(audit.before.body,old.body); assert.equal(audit.after.body,'新正文'); assert.equal(audit.reason,'补充已核对内容'); assert.equal(h.state.contribution_events.length,1); assert.equal(h.deleted.length,0);
});
test('详情返回照片的不可逆选择键，历史白名单不泄露身份、会话及云存储地址',async()=>{
  const h=await published(); const get=await h.call({action:'getAnnouncementForMaintenance',id:h.id}); assert.equal(get.data.photos[0].key,hash(h.state.announcements[0].imageFileIds[0])); assert.ok(!JSON.stringify(get.data).includes('cloud://'));
  await h.call(edit(h,{title:'第二版'})); const history=await h.call({action:'announcementHistory',id:h.id}); assert.equal(history.data.items.length,2); assert.equal(history.data.items[0].after.body,h.state.announcements[0].body);
  for(const privateValue of [identity.openid,identity.userId,'cloud://','sealedFileId','uploadSessionIds','requestFingerprint']) assert.ok(!JSON.stringify(history.data).includes(privateValue));
});
test('照片移除与新增按选择顺序生效，旧副本清理，封存原图和保留图不删除',async()=>{
  const h=await published(2),old=h.state.announcements[0].imageFileIds.slice(); const r=await h.call(edit(h,{photos:[{kind:'upload',uploadSessionId:sessionId(3)},{kind:'existing',key:hash(old[1])}]})); assert.equal(r.ok,true); assert.equal(r.data.photoCleanupPending,false);
  const row=h.state.announcements[0]; assert.equal(row.imageFileIds[1],old[1]); assert.ok(row.imageFileIds[0].includes('/'+sessionId(3)+'/')); assert.ok(h.deleted.includes(old[0])); assert.ok(!h.deleted.includes(old[1])); assert.ok(h.deleted.every(id=>id.includes('/yzym/public/announcements/'))); assert.equal(h.state.upload_sessions[2].status,'consumed');
});
test('拒绝跨公告照片、重复照片、任意fileID、第四张图及未知kind',async()=>{
  for(const photos of [[{kind:'existing',key:'f'.repeat(64)}],[{kind:'existing',key:'bad'}],[{kind:'upload',uploadSessionId:sessionId(2)},{kind:'upload',uploadSessionId:sessionId(2)}],[{kind:'public',fileID:'cloud://x'}],[1,2,3,4]]) { const h=await published(); assert.equal((await h.call(edit(h,{photos}))).ok,false); assert.equal(h.state.announcements[0].publishVersion,1); assert.equal(h.state.review_logs.length,1); }
});
test('新增图仍必须属于当前用户且为公告用途，封存哈希变化不能提交',async()=>{
  for(const patch of [{ownerUserId:'other'},{purpose:'cat_photo'},{expiresAt:new Date(0)},{status:'consumed'},{contentHash:'0'.repeat(64)}]) { const h=await published();Object.assign(h.state.upload_sessions[1],patch);assert.equal((await h.call(edit(h,{photos:[{kind:'upload',uploadSessionId:sessionId(2)}]}))).ok,false);assert.equal(h.state.announcements[0].publishVersion,1); }
});
test('版本冲突、原因未填写、未确认和无变化均不修改公告',async()=>{
  for(const patch of [{expectedVersion:0},{expectedVersion:2},{reason:''},{safetyConfirmed:false},{}]) { const h=await published();const r=await h.call(edit(h,patch));assert.equal(r.ok,false);assert.equal(h.state.review_logs.length,1);assert.equal(h.state.announcements[0].publishVersion,1); }
});
test('并发编辑同请求只增加一个版本，不同内容同编号拒绝，重试也重新验权',async()=>{
  const h=await published(),p=edit(h,{title:'修订标题'});const r=await Promise.all([h.call(p),h.call(p),h.call(p)]);assert.ok(r.every(x=>x.ok));assert.equal(h.state.announcements[0].publishVersion,2);assert.equal(h.state.review_logs.length,2);assert.equal((await h.call({...p,title:'另一内容'})).code,'REQUEST_KEY_REUSED');
  const auth=h.auth();h.state.users[0].role='user';assert.equal((await h.call(p,auth)).code,'FORBIDDEN');
});
test('并发不同编辑只接受同版本的一个操作，冲突不能覆盖已保存内容',async()=>{
  const h=await published(),a=edit(h,{title:'A'}),b=edit(h,{title:'B',requestKey:'maintenance_edit_002'});const results=await Promise.all([h.call(a),h.call(b)]);assert.equal(results.filter(r=>r.ok).length,1);assert.equal(results.find(r=>!r.ok).code,'VERSION_CONFLICT');assert.equal(h.state.review_logs.length,2);
});
test('新增照片后撤权或最终事务失败，保留旧版且不消费会话，清理本次无引用图',async()=>{
  for(const fail of ['revoke','commit']) { const h=await published(),auth=h.auth(),old=h.state.announcements[0].imageFileIds.slice();h.uploadHook(()=>{if(fail==='revoke')h.state.users[0].role='user';else h.failNextCommit();});const r=await h.call(edit(h,{photos:[{kind:'upload',uploadSessionId:sessionId(2)}]}),auth);assert.equal(r.ok,false);assert.equal(h.state.announcements[0].publishVersion,1);assert.deepEqual(h.state.announcements[0].imageFileIds,old);assert.equal(h.state.upload_sessions[1].status,'uploaded');assert.equal(h.files.size,1); }
});
test('编辑成功但回应丢失可恢复结果，不删除实际新公开图',async()=>{
  const h=await published(),run=h.runtime.db.runTransaction;let lost=false;h.uploadHook(()=>{lost=true;});h.runtime.db.runTransaction=async fn=>{const result=await run(fn);if(lost){lost=false;throw new Error('lost ack');}return result;};const r=await h.call(edit(h,{photos:[{kind:'upload',uploadSessionId:sessionId(2)}]}));assert.equal(r.ok,true);assert.equal(h.state.announcements[0].publishVersion,2);assert.equal(h.files.size,1);assert.ok(h.files.has(h.state.announcements[0].imageFileIds[0]));
});
test('撤回隐藏公开详情和列表，留存历史，重复请求不重复撤回，不提供恢复',async()=>{
  const h=await published(),old=h.state.announcements[0].imageFileIds.slice(),p=withdraw(h);const r=await h.call(p);assert.equal(r.ok,true);assert.equal(r.data.status,'withdrawn');assert.equal(r.data.publishVersion,2);assert.equal(h.files.size,0);assert.deepEqual(h.deleted,old);assert.deepEqual(h.state.announcements[0].imageFileIds,[]);
  const pub=createGateway(h.runtime, {load() { throw new Error("not called"); }});assert.equal(await pub.handle({action:'announcement',id:h.id},{identity,user:null}),null);assert.equal((await h.call({action:'listAnnouncementsForMaintenance',status:'published'})).data.items.length,0);assert.equal((await h.call({action:'listAnnouncementsForMaintenance',status:'withdrawn'})).data.items.length,1);assert.equal((await h.call(p)).ok,true);assert.equal((await h.call(edit(h,{title:'恢复'}))).code,'ANNOUNCEMENT_WITHDRAWN');assert.equal(h.state.review_logs[1].before.body,publish().body);assert.equal(h.state.review_logs[1].after.status,'withdrawn');
});
test('清理失败不把已成功撤回误报失败，队列可重试且只删除旧公开副本',async()=>{
  const h=await published(),old=h.state.announcements[0].imageFileIds.slice(),remove=h.runtime.cloud.deleteFile;h.runtime.cloud.deleteFile=async()=>{throw new Error('storage unavailable');};const r=await h.call(withdraw(h));assert.equal(r.ok,true);assert.equal(r.data.photoCleanupPending,true);assert.deepEqual(h.state.announcements[0].obsoletePublicFileIds,old);h.runtime.cloud.deleteFile=remove;assert.equal((await h.call({action:'cleanupAnnouncementPhotos',id:h.id})).data.photoCleanupPending,false);assert.equal(h.files.size,0);
});
test('部分清理只移除服务确认成功的队列项，外来路径和现有图不被删除',async()=>{
  const h=await published(2),old=h.state.announcements[0].imageFileIds.slice();h.state.announcements[0].obsoletePublicFileIds=['cloud://private/secret',old[1]];let calls=[];h.runtime.cloud.deleteFile=async({fileList})=>{calls.push(...fileList);return{fileList:fileList.map((fileID,i)=>({fileID,status:i===0?0:-1}))};};const r=await h.call(withdraw(h));assert.equal(r.ok,true);assert.equal(r.data.photoCleanupPending,true);assert.equal(calls.length,2);assert.ok(calls.every(id=>old.includes(id)));assert.equal(h.state.announcements[0].obsoletePublicFileIds.length,1);
});
test('提交后清理读取失败仍返回成功与待核对状态，不误导再次写入',async()=>{
  const h=await published(),p=withdraw(h),run=h.runtime.db.runTransaction;let count=0;h.runtime.db.runTransaction=async fn=>{const r=await run(fn);if(++count===2)h.proofReadFailed=true;return r;};const r=await h.call(p);assert.equal(r.ok,true);assert.equal(r.data.photoCleanupPending,true);assert.equal(h.state.announcements[0].status,'withdrawn');
});
test('读取照片链接期间撤回或版本变化，公开详情不返回旧内容',async()=>{
  for(const change of ['withdraw','edit']){const h=await published();h.runtime.cloud.getTempFileURL=async()=>{if(change==='withdraw')h.state.announcements[0].status='withdrawn';else h.state.announcements[0].publishVersion=2;return{fileList:[]};};assert.equal(await createGateway(h.runtime, {load() { throw new Error("not called"); }}).handle({action:'announcement',id:h.id},{identity,user:null}),null);}
});
test('维护详情读取遇到版本更新时拒绝混合版本，缺失链接明确标识',async()=>{
  const h=await published();h.runtime.cloud.getTempFileURL=async()=>({fileList:[]});assert.equal((await h.call({action:'getAnnouncementForMaintenance',id:h.id})).data.imagesUnavailable,true);h.runtime.cloud.getTempFileURL=async()=>{h.state.announcements[0].publishVersion=2;return{fileList:[]};};assert.equal((await h.call({action:'getAnnouncementForMaintenance',id:h.id})).code,'VERSION_CONFLICT');
});
test('保存核验回读同账号、同请求、同内容审计，返回已保存版本且不再次写入',async()=>{
  const h=await published(),p=edit(h,{title:'经过核对的修订'}),saved=await h.call(p);assert.equal(saved.ok,true);
  const before=structuredClone(h.state),uploaded=h.uploaded.length,deleted=h.deleted.length;
  const result=await h.call({...p,action:'confirmAnnouncementEdit',reviewLogId:saved.data.reviewLogId});
  assert.equal(result.ok,true);assert.equal(result.data.verified,true);assert.equal(result.data.publishVersion,2);assert.equal(result.data.latestVersion,2);assert.equal(result.data.latestChanged,false);
  assert.deepEqual(h.state,before);assert.equal(h.uploaded.length,uploaded);assert.equal(h.deleted.length,deleted);
});
test('没有编辑审计不能核验成功，发布记录不能充当编辑证明',async()=>{
  const h=await published(),before=structuredClone(h.state);const result=await h.call({...edit(h,{title:'尚未保存'}),action:'confirmAnnouncementEdit'});
  assert.equal(result.code,'SAVE_NOT_CONFIRMED');assert.deepEqual(h.state,before);
});
test('编辑核验拒绝其他内容、编号和损坏审计，不能返回错误成功回执',async()=>{
  const cases=[(log,p)=>({title:'不是保存的标题'}),(log,p)=>({reviewLogId:'annm_'+'f'.repeat(64)}),
    log=>{log.result.id='ann_other';return{};},log=>{log.result.publishVersion=1;return{};},log=>{log.operatorUserId='other';return{};},log=>{log.action='publish_announcement';return{};},log=>{log.deletedAt=new Date();return{};}];
  for(const change of cases){const h=await published(),p=edit(h,{title:'修订'});await h.call(p);const patch=change(h.state.review_logs[1],p);assert.equal((await h.call({...p,...patch,action:'confirmAnnouncementEdit'})).code,'SAVE_RECEIPT_MISMATCH');}
});
test('核验已保存编辑时区分之后的撤回，不把当前公告误称仍公开',async()=>{
  const h=await published(),p=edit(h,{title:'修订'});await h.call(p);await h.call(withdraw(h));
  const r=await h.call({...p,action:'confirmAnnouncementEdit'});assert.equal(r.ok,true);assert.equal(r.data.publishVersion,2);assert.equal(r.data.latestVersion,3);assert.equal(r.data.latestStatus,'withdrawn');assert.equal(r.data.latestChanged,true);
});
test('保存核验不能绕过撤权，读审计后再撤权也不返回私有数据',async()=>{
  const h=await published(),p=edit(h,{title:'修订'});await h.call(p);const auth=h.auth();
  h.readHook=name=>{if(name==='review_logs')h.state.users[0].role='user';};
  assert.equal((await h.call({...p,action:'confirmAnnouncementEdit'},auth)).code,'FORBIDDEN');
  assert.equal((await h.call({...p,action:'confirmAnnouncementEdit'},auth)).code,'FORBIDDEN');
});
