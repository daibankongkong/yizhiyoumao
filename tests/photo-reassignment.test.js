const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { createStore } = require('./helpers/transaction-store');
const { createPhotoReassignment } = require('../cloudfunctions/yzym_volunteerGateway/lib/photo-reassignment');
const { createContentWithdrawals } = require('../cloudfunctions/yzym_volunteerGateway/lib/content-withdrawals');
const { DEFAULT_CONFIG } = require('../cloudfunctions/yzym_volunteerGateway/lib/private-image');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const root = 'cloud://' + DEFAULT_CONFIG.environmentId + '.' + DEFAULT_CONFIG.storageBucket + '/';
const identity = { userId:'u_'+'a'.repeat(64), openid:'tester', appid:'test-app' }, owner = 'u_'+'b'.repeat(64);
const oldFile = root+'yzym/public/cats/cat_one/photo_one/'+'a'.repeat(32)+'.jpg';
const privateFile = root+'yzym/sealed/'+owner+'/us_'+'c'.repeat(64)+'/'+'d'.repeat(32)+'.jpg', bytes = Buffer.from('verified photo bytes');
const eventId = 'tl_'+hash('photo:photo_one:new_photo');
function harness() {
  const h = createStore({ users:[{ _id:identity.userId, _openid:identity.openid, appId:identity.appid, status:'active', role:'super_volunteer', permissions:[], deletedAt:null }],
    cats:[{ _id:'cat_one', deletedAt:null, visibility:'published', coverPhotoId:'photo_one', coverFileId:oldFile, profileVersion:2, firstRecordedAt:new Date(0),lastSeenAt:new Date(1) }, { _id:'cat_two', deletedAt:null, visibility:'published', coverPhotoId:'target_cover',coverFileId:'target existing cover' }],
    cat_photos:[{ _id:'photo_one', catId:'cat_one', ownerUserId:owner, deletedAt:null, status:'approved', reviewVersion:1, fileHash:hash(bytes), privateFileId:privateFile, publicFileId:oldFile,thumbnailFileId:oldFile,isValidContribution:true,approvedAt:new Date(2) }],
    cat_timeline:[{ _id:eventId, catId:'cat_one', sourceType:'photo', sourceId:'photo_one',eventType:'new_photo',visibility:'published',deletedAt:null }],
    contribution_events:[{ _id:'claim', photoId:'photo_one', ownerUserId:owner,eligible:true,approvedAt:new Date(2),deletedAt:null }], new_cat_reports:[], review_logs:[] }, identity);
  h.created=[]; h.deleted=[];
  h.runtime.cloud={ uploadFile:async({cloudPath})=>{ const id=root+cloudPath; h.created.push(id); if (h.afterPublish) await h.afterPublish(); return {fileID:id}; }, deleteFile:async({fileList})=>{h.deleted.push(...fileList);return {fileList:fileList.map(fileID=>({fileID,status:0}))};} };
  const deps={download:async()=>bytes,image:{normalize:()=>({bytes,extension:'jpg',mimeType:'image/jpeg',width:1,height:1})}};
  h.api=createPhotoReassignment(h.runtime,deps);
  h.p={id:'photo_one',targetCatId:'cat_two',expectedVersion:1,reason:'核对花纹后改归属',safetyConfirmed:true,requestKey:'photo_move_001'};
  h.call=async(action='reassignPhoto',patch={},auth=h.auth())=>{try{return {ok:true,data:await h.api.handle({...h.p,...patch,action},auth)};}catch(e){return {ok:false,code:e.businessCode||'INTERNAL_ERROR',message:e.message};}};
  return h;
}
test('改归属原子迁移相册/时间线并清除旧封面，保留原上传者、有效贡献及历史时间',async()=>{
  const h=harness(),contribution=structuredClone(h.state.contribution_events),original=structuredClone(h.state.cat_photos[0]),r=await h.call();assert.equal(r.ok,true,r.message);
  const photo=h.state.cat_photos[0]; assert.equal(photo.catId,'cat_two'); assert.equal(photo.reviewVersion,2); assert.equal(photo.ownerUserId,owner); assert.equal(photo.privateFileId,privateFile); assert.equal(photo.approvedAt.getTime(),original.approvedAt.getTime()); assert.equal(photo.isValidContribution,true);
  assert.ok(photo.publicFileId.startsWith(root+'yzym/public/cats/cat_two/photo_one/'));assert.deepEqual(h.state.contribution_events,contribution);assert.equal(h.state.cat_timeline[0].catId,'cat_two');assert.equal(h.state.cats[0].coverFileId,''); assert.equal(h.state.cats[0].profileVersion,3);assert.equal(h.state.cats[0].lastSeenAt.getTime(),1);assert.equal(h.state.cats[1].coverFileId,'target existing cover');assert.deepEqual(h.deleted,[oldFile]);assert.equal(h.state.review_logs[0].action,'reassign_photo');
  const before=structuredClone(h.state);assert.equal((await h.call('confirmPhotoReassignment')).data.verified,true);assert.deepEqual(h.state,before);
});
test('角色/授予方向/身份/版本/确认/目标档案均由云端重新校验',async()=>{
  for(const patch of [{role:'user',permissions:['photo.review']},{role:'volunteer',permissions:['cat.edit']},{status:'disabled'},{_openid:'other'}]){const h=harness(),auth=h.auth();Object.assign(h.state.users[0],patch);assert.equal((await h.call(undefined,{},auth)).ok,false);assert.equal(h.created.length,0);}
  for(const patch of [{expectedVersion:0},{safetyConfirmed:false},{reason:''},{targetCatId:'cat_one'},{targetCatId:{$ne:null}}]){const h=harness();assert.equal((await h.call(undefined,patch)).ok,false);assert.equal(h.created.length,0);}
  const h=harness();h.state.cats[1].visibility='hidden';assert.equal((await h.call()).code,'CAT_NOT_AVAILABLE');
  const permitted=harness();permitted.state.users[0].role='volunteer';permitted.state.users[0].permissions=['photo.review'];assert.equal((await permitted.call()).ok,true);
});
test('并发相同请求只提交一次、只保留一个副本，重用请求号更改目标或原因拒绝',async()=>{
  const h=harness(),r=await Promise.all([h.call(),h.call()]);assert.ok(r.every(x=>x.ok));assert.equal(h.state.review_logs.length,1);assert.equal(h.state.cat_photos[0].reviewVersion,2);assert.ok(!h.deleted.includes(h.state.cat_photos[0].publicFileId));assert.equal((await h.call(undefined,{reason:'其他原因'})).code,'REQUEST_KEY_REUSED');
});
test('上传副本后撤权或最终事务失败不改变原相册，也不误删原图',async()=>{
  for(const mode of ['permission','commit']){const h=harness();h.afterPublish=()=>{if(mode==='permission')h.state.users[0].role='user';else h.failNextCommit();};assert.equal((await h.call()).ok,false);assert.equal(h.state.cat_photos[0].catId,'cat_one');assert.equal(h.state.cats[0].coverFileId,oldFile);assert.equal(h.state.review_logs.length,0);assert.deepEqual(h.deleted,h.created);assert.ok(!h.deleted.includes(oldFile));assert.ok(!h.deleted.includes(privateFile));}
});
test('事务成功但回执丢失可恢复；核验拒绝其他请求或后续版本',async()=>{
  const h=harness(),run=h.runtime.db.runTransaction;let calls=0;h.runtime.db.runTransaction=async fn=>{const r=await run(fn);if(++calls===2)throw Error('lost ack');return r;};assert.equal((await h.call()).ok,true);assert.equal((await h.call('confirmPhotoReassignment',{reason:'篡改'})).code,'SAVE_RECEIPT_MISMATCH');h.state.cat_photos[0].reviewVersion=3;assert.equal((await h.call('confirmPhotoReassignment')).code,'SAVE_RECEIPT_MISMATCH');
});
test('旧副本清理失败保留精确历史，移动后撤回仍能清理旧猫路径',async()=>{
  const h=harness(),remove=h.runtime.cloud.deleteFile;h.runtime.cloud.deleteFile=async()=>{throw Error('offline');};assert.equal((await h.call()).data.photoCleanupPending,true);const current=h.state.cat_photos[0].publicFileId;h.state.cat_photos[0].obsoletePublicFileIds.push(root+'yzym/public/cats/other/photo_one/'+'f'.repeat(32)+'.jpg',privateFile);h.runtime.cloud.deleteFile=remove;
  const api=createContentWithdrawals(h.runtime);await api.handle({action:'withdrawPublishedContent',type:'photos',id:'photo_one',expectedVersion:2,reason:'无法确认猫咪',safetyConfirmed:true,requestKey:'withdraw_after_move'},h.auth());assert.equal(h.state.cat_photos[0].status,'withdrawn');assert.deepEqual(new Set(h.deleted),new Set([oldFile,current]));assert.equal(h.state.cat_timeline[0].visibility,'hidden');
});
test('初始新猫照片保留上报解析历史并隐藏错误首次事件；关联破损全部回滚',async()=>{
  for(const broken of [false,true]){const h=harness();h.state.cat_photos[0].newCatReportId='report_one';h.state.new_cat_reports.push({_id:'report_one',deletedAt:null,initialPhotoId:broken?'other':'photo_one',ownerUserId:owner,resolvedCatId:'cat_one'});h.state.cat_timeline.push({_id:'tl_'+hash('new_cat_report:report_one:first_found'),catId:'cat_one',sourceType:'new_cat_report',sourceId:'report_one',eventType:'first_found',visibility:'published',deletedAt:null});const r=await h.call();assert.equal(r.ok,!broken);assert.equal(h.state.new_cat_reports[0].resolvedCatId,'cat_one');assert.equal(h.state.cats[0].visibility,'published');assert.equal(h.state.cat_timeline[1].visibility,broken?'published':'hidden');}
});
test('封存哈希和公开路径被替换时拒绝；清理仅重试已经提交的精确旧副本',async()=>{
  const bad=harness();bad.state.cat_photos[0].fileHash='0'.repeat(64);assert.equal((await bad.call()).code,'IMAGE_CHANGED');assert.equal(bad.created.length,0);
  const path=harness();path.state.cat_photos[0].publicFileId=oldFile.replace('cat_one','other');assert.equal((await path.call()).code,'INVALID_PUBLIC_REFERENCE');
  const h=harness(),remove=h.runtime.cloud.deleteFile;h.runtime.cloud.deleteFile=async()=>{throw Error('offline');};await h.call();h.runtime.cloud.deleteFile=remove;assert.equal((await h.call('cleanupReassignedPhoto')).data.photoCleanupPending,false);assert.deepEqual(h.deleted,[oldFile]);
});
