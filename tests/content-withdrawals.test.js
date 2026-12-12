const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createStore}=require('./helpers/transaction-store');
const {createContentWithdrawals}=require('../cloudfunctions/yzym_volunteerGateway/lib/content-withdrawals');
const {DEFAULT_CONFIG}=require('../cloudfunctions/yzym_volunteerGateway/lib/private-image');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const identity={userId:'u_'+'a'.repeat(64),openid:'tester',appid:'test-app'},user={_id:identity.userId,_openid:identity.openid,appId:identity.appid,status:'active',role:'super_volunteer',permissions:[],deletedAt:null};
const prefix='cloud://'+DEFAULT_CONFIG.environmentId+'.'+DEFAULT_CONFIG.storageBucket+'/yzym/public/cats/';
const photoFile=prefix+'cat_one/photo_one/'+'a'.repeat(32)+'.png',observationFile=prefix+'cat_one/observation_one/'+'b'.repeat(32)+'.jpg',fileHash=hash('photo bytes');
const eventId=(type,id,event)=>'tl_'+hash(type+':'+id+':'+event);
function harness(kind='photos'){
  const row={_id:kind==='photos'?'photo_one':'observation_one',catId:'cat_one',ownerUserId:'u_'+'b'.repeat(64),status:'approved',reviewVersion:1,deletedAt:null,description:'记录',submittedAt:new Date(),privateFileId:'sealed private',privatePhotoFileIds:['sealed observation'],fileHash,publicFileId:photoFile,thumbnailFileId:photoFile,publicPhotoFileIds:[observationFile],isValidContribution:true};
  const eventType=kind==='photos'?'new_photo':'health_observation',sourceType=kind==='photos'?'photo':'observation';
  const h=createStore({users:[user],cats:[{_id:'cat_one',deletedAt:null,visibility:'published',profileVersion:3,coverPhotoId:'photo_one',coverFileId:photoFile,firstRecordedAt:new Date(0),lastSeenAt:new Date(1)}],cat_photos:kind==='photos'?[row]:[],observations:kind==='observations'?[row]:[],new_cat_reports:[],
    contribution_events:[{_id:'hash_'+hash(fileHash),photoId:'photo_one',ownerUserId:row.ownerUserId,fileHash,eligible:true,revokedAt:null,deletedAt:null}],cat_timeline:[{_id:eventId(sourceType,row._id,eventType),catId:row.catId,sourceType,sourceId:row._id,eventType,visibility:'published',deletedAt:null}],review_logs:[]},identity);
  const collect=h.runtime.collection;
  function wrap(q,name){const result={...q};for(const op of ['where','orderBy','limit','skip'])if(q[op])result[op]=(...args)=>wrap(q[op](...args),name);if(q.get)result.get=async()=>{const r=await q.get();if(h.readHook)await h.readHook(name);return r;};return result;}
  h.runtime.collection=name=>wrap(collect(name),name);const deleted=[];
  h.runtime.cloud={async deleteFile({fileList}){deleted.push(...fileList);return{fileList:fileList.map(fileID=>({fileID,status:0}))};}};
  const api=createContentWithdrawals(h.runtime),p={type:kind,id:row._id,expectedVersion:1,reason:'核对后撤回',safetyConfirmed:true,requestKey:'withdraw_request_001'};
  return Object.assign(h,{api,p,deleted,async call(action='withdrawPublishedContent',patch={},auth=h.auth()){try{return{ok:true,data:await api.handle({...p,...patch,action},auth)};}catch(e){return{ok:false,code:e.businessCode||'INTERNAL_ERROR'};}}});
}
test('照片撤回同事务隐藏记录/来源时间线、取消贡献和封面，历史事实与私有原图保留',async()=>{
  const h=harness(),old=structuredClone(h.state.cats[0]),r=await h.call();assert.equal(r.ok,true);const p=h.state.cat_photos[0];assert.equal(p.status,'withdrawn');assert.equal(p.reviewVersion,2);assert.equal(p.publicFileId,'');assert.equal(p.privateFileId,'sealed private');assert.equal(p.isValidContribution,false);
  assert.equal(h.state.cat_timeline[0].visibility,'hidden');assert.equal(h.state.contribution_events[0].eligible,false);assert.ok(h.state.contribution_events[0].revokedAt);assert.equal(h.state.cats[0].coverFileId,'');assert.equal(h.state.cats[0].profileVersion,4);assert.deepEqual(h.state.cats[0].firstRecordedAt,old.firstRecordedAt);assert.deepEqual(h.state.cats[0].lastSeenAt,old.lastSeenAt);assert.deepEqual(h.deleted,[photoFile]);assert.equal(h.state.review_logs[0].action,'withdraw_photo');assert.equal(h.state.review_logs[0].version,2);assert.equal(h.state.cat_photos[0].photoCleanupStatus,'complete');
});
test('观察撤回隐藏附图和来源事件，不更改贡献或猫咪封面',async()=>{
  const h=harness('observations'),old=structuredClone(h.state.contribution_events),r=await h.call();assert.equal(r.ok,true);assert.equal(h.state.observations[0].status,'withdrawn');assert.deepEqual(h.state.observations[0].publicPhotoFileIds,[]);assert.equal(h.state.cat_timeline[0].visibility,'hidden');assert.deepEqual(h.state.contribution_events,old);assert.equal(h.state.cats[0].coverFileId,photoFile);assert.deepEqual(h.deleted,[observationFile]);
});
test('真实志愿者只按实际获授方向操作，伪造普通角色权限、身份和事务前撤权均拒绝',async()=>{
  for(const patch of [{role:'user',permissions:['photo.review']},{role:'volunteer',permissions:['observation.review']},{status:'disabled'},{_openid:'other'}]){const h=harness(),auth=h.auth();Object.assign(h.state.users[0],patch);assert.equal((await h.call(undefined,{},auth)).ok,false);assert.equal(h.state.cat_photos[0].status,'approved');assert.equal(h.deleted.length,0);}
  const h=harness(),auth=h.auth();h.beforeNextTransaction(state=>{state.users[0].role='user';});assert.equal((await h.call(undefined,{},auth)).code,'FORBIDDEN');assert.equal(h.state.review_logs.length,0);
  const allowed=harness();allowed.state.users[0].role='volunteer';allowed.state.users[0].permissions=['photo.review'];assert.equal((await allowed.call()).ok,true);
});
test('拒绝待审核/拒绝记录、错误版本、缺原因与缺确认，不能恢复已撤回内容',async()=>{
  for(const [patch,statePatch]of [[{expectedVersion:0},{}],[{reason:''},{}],[{safetyConfirmed:false},{}],[{}, {status:'pending'}],[{}, {status:'rejected'}]]){const h=harness();Object.assign(h.state.cat_photos[0],statePatch);assert.equal((await h.call(undefined,patch)).ok,false);assert.equal(h.state.review_logs.length,0);assert.equal(h.deleted.length,0);}
  const h=harness();await h.call();assert.equal((await h.call(undefined,{expectedVersion:2,requestKey:'another_key_002'})).code,'CONTENT_ALREADY_WITHDRAWN');
});
test('同时重复同请求只提交一次，改变理由重用请求编号拒绝；新请求不能再次撤回',async()=>{
  const h=harness(),r=await Promise.all([h.call(),h.call(),h.call()]);assert.ok(r.every(x=>x.ok));assert.equal(h.state.review_logs.length,1);assert.equal(h.state.cat_photos[0].reviewVersion,2);assert.equal((await h.call(undefined,{reason:'其他理由'})).code,'REQUEST_KEY_REUSED');
  assert.equal((await h.call(undefined,{requestKey:'another_key_003'})).code,'VERSION_CONFLICT');
});
test('事务失败全部回滚且不删除公开对象，提交回应丢失可恢复结果',async()=>{
  const failed=harness();failed.failNextCommit();assert.equal((await failed.call()).ok,false);assert.equal(failed.state.cat_photos[0].status,'approved');assert.equal(failed.state.contribution_events[0].eligible,true);assert.equal(failed.state.cats[0].coverFileId,photoFile);assert.equal(failed.deleted.length,0);
  const lost=harness(),run=lost.runtime.db.runTransaction;let once=true;lost.runtime.db.runTransaction=async fn=>{const r=await run(fn);if(once){once=false;throw new Error('lost ack');}return r;};assert.equal((await lost.call()).ok,true);assert.equal(lost.state.review_logs.length,1);
});
test('清理失败不误报撤回失败，只为本记录精确随机副本重试清理',async()=>{
  const h=harness(),remove=h.runtime.cloud.deleteFile;h.runtime.cloud.deleteFile=async()=>{throw new Error('storage unavailable');};assert.equal((await h.call()).data.photoCleanupPending,true);assert.equal(h.state.cat_photos[0].status,'withdrawn');assert.deepEqual(h.state.cat_photos[0].obsoletePublicFileIds,[photoFile]);
  h.state.cat_photos[0].obsoletePublicFileIds.push(observationFile,'cloud://private/file');h.runtime.cloud.deleteFile=remove;assert.equal((await h.call('cleanupWithdrawnContent')).data.photoCleanupPending,false);assert.deepEqual(h.deleted,[photoFile]);
});
test('部分清理只移除明确成功项，失败项仍在队列',async()=>{
  const h=harness('observations'),second=observationFile.replace('b'.repeat(32),'c'.repeat(32));h.state.observations[0].publicPhotoFileIds.push(second);h.runtime.cloud.deleteFile=async({fileList})=>({fileList:fileList.map((fileID,i)=>({fileID,status:i===0?0:-1}))});assert.equal((await h.call()).data.photoCleanupPending,true);assert.deepEqual(h.state.observations[0].obsoletePublicFileIds,[second]);
});
test('外来公开文件不能撤回或删除，初始新猫照片联动隐藏首次来源事件但保留档案',async()=>{
  const bad=harness();bad.state.cat_photos[0].publicFileId=observationFile;assert.equal((await bad.call()).code,'INVALID_PUBLIC_REFERENCE');assert.equal(bad.deleted.length,0);assert.equal(bad.state.cat_photos[0].status,'approved');
  const h=harness();h.state.cat_photos[0].newCatReportId='report_one';h.state.new_cat_reports.push({_id:'report_one',initialPhotoId:'photo_one',ownerUserId:h.state.cat_photos[0].ownerUserId,resolvedCatId:'cat_one'});h.state.cat_timeline.push({_id:eventId('new_cat_report','report_one','first_found'),catId:'cat_one',sourceType:'new_cat_report',sourceId:'report_one',eventType:'first_found',deletedAt:null,visibility:'published'});assert.equal((await h.call()).ok,true);assert.equal(h.state.cat_timeline[1].visibility,'hidden');assert.equal(h.state.cats[0].visibility,'published');
});
test('哈希凭据仍保留防重复计数，重复照片撤回不取消原照片的贡献',async()=>{
  const h=harness();h.state.contribution_events[0].photoId='original_photo';h.state.cat_photos[0].isValidContribution=false;const old=structuredClone(h.state.contribution_events[0]);await h.call();assert.deepEqual(h.state.contribution_events[0],old);
});
test('撤回核验只读、精确匹配本次请求审计；缺失、换内容或撤权不能返回成功',async()=>{
  const h=harness();assert.equal((await h.call('confirmContentWithdrawal')).code,'SAVE_NOT_CONFIRMED');await h.call();const old=structuredClone(h.state),deleted=h.deleted.length;const r=await h.call('confirmContentWithdrawal');assert.equal(r.ok,true);assert.equal(r.data.verified,true);assert.deepEqual(h.state,old);assert.equal(h.deleted.length,deleted);assert.equal((await h.call('confirmContentWithdrawal',{reason:'不同内容'})).code,'SAVE_RECEIPT_MISMATCH');
  h.state.users[0].role='user';assert.equal((await h.call('confirmContentWithdrawal')).code,'FORBIDDEN');
});
test('清理需要已提交且相符撤回审计；只读列表详情不泄露原图或身份',async()=>{
  const h=harness();assert.equal((await h.call('cleanupWithdrawnContent')).code,'CONTENT_NOT_WITHDRAWN');const r=await h.call('getPublishedContent');for(const value of ['sealed private',h.state.cat_photos[0].ownerUserId,'publicFileId','fileHash'])assert.ok(!JSON.stringify(r.data).includes(value));
  h.runtime.cloud.deleteFile=async()=>{throw new Error('offline');};await h.call();h.state.review_logs[0].toStatus='approved';assert.equal((await h.call('cleanupWithdrawnContent')).data.photoCleanupPending,true);assert.equal(h.deleted.length,0);
});
test('读取列表期间撤权时不返回记录，错误类型和对象编号拒绝',async()=>{
  const h=harness(),auth=h.auth();h.readHook=name=>{if(name==='cat_photos')h.state.users[0].role='user';};assert.equal((await h.call('listPublishedContent',{},auth)).code,'FORBIDDEN');
  const clean=harness();assert.equal((await clean.call('getPublishedContent',{type:'users'})).code,'INVALID_ARGUMENT');assert.equal((await clean.call('getPublishedContent',{id:{$ne:null}})).code,'INVALID_ARGUMENT');
});
