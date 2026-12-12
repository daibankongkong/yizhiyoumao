// Desktop adapters reuse the same permission checks, transactions and audit records as the mini program.
const base='../../cloudfunctions/yzym_volunteerGateway/lib/';
const v=require(base+'validation');
function createManagement(runtime,auth){
 const community=require('../../cloudfunctions/yzym_participation/lib/cat-community').createCatCommunity(runtime);
 const modules=[['roles','createRoles'],['announcements','createAnnouncements'],['timeline','createTimeline'],['content-withdrawals','createContentWithdrawals'],['storage-maintenance','createStorageMaintenance']].map(([file,factory])=>require(base+file)[factory](runtime,runtime.imageDeps||{}));
 const {normalize,downloadBounded,DEFAULT_CONFIG}=require(base+'private-image');
 const {imagePreview}=require(base+'image-preview');
 const reviews=require(base+'reviews').createReviews(runtime,runtime.imageDeps||{}),site=require(base+'site-information').createSiteInformation(runtime),food=require(base+'food-campaign').createFoodCampaign(runtime);
 const readActions=new Set(['listApplications','getApplication','listVolunteers','listAnnouncementsForMaintenance','getAnnouncementForMaintenance','announcementHistory','listTimelineForMaintenance','listTimelineCats','listPublishedContent','getPublishedContent','storageCleanupPreview','queueCounts']);
 const writeActions=new Set(['reviewApplication','assignPermission','manageVolunteer','publishAnnouncement','editAnnouncement','withdrawAnnouncement','cleanupAnnouncementPhotos','editTimeline','withdrawPublishedContent','cleanupWithdrawnContent','storageCleanupExecute','storageCleanupResult','confirmContentWithdrawal','confirmAnnouncementEdit']);
 async function call(p){
  const a=await auth(),action=p.action;
  if(['getCatInteraction','getFavorites','setCatInteraction'].includes(action)){
   if(action==='setCatInteraction'&&p.safetyConfirmed!==true)throw runtime.fault('CONFIRMATION_REQUIRED','请先确认以当前操作人身份保存互动');
   return community.handle(p,a);
  }
  if(action==='communitySummary'){
   const r=(await runtime.collection('cats').where({_id:v.identifier(p.catId),visibility:'published',deletedAt:null}).limit(1).get()).data[0];
   if(!r)throw runtime.fault('NOT_FOUND','档案已停止公开');
   return require(base+'cat-community-data').publicCommunity(r.communityStats);
  }
  if(action==='announcementUpload')return upload(p,a);
  if(action==='contentImage')return reviews.handle({...p,action:'reviewImage'},a);
  if(action==='announcementImage'){
   runtime.requirePermission(a.user,'announcement.publish');
   const row=(await runtime.collection('announcements').where({_id:v.identifier(p.id),status:'published',deletedAt:null}).limit(1).get()).data[0];
   if(!row||row.publishVersion!==p.expectedVersion)throw runtime.fault('VERSION_CONFLICT','公告已变化，请重新读取');
   const file=require(base+'announcement-images').publicIds(row).find(id=>v.hash(id)===p.key);
   if(!file)throw runtime.fault('NOT_FOUND','照片已变化');
   const bytes=await (runtime.imageDeps?.download||((id,max)=>downloadBounded(runtime.cloud,id,max)))(file,8*1024*1024);
   const current=(await runtime.collection('announcements').where({_id:row._id,status:'published',deletedAt:null}).limit(1).get()).data[0];
   runtime.requirePermission((await auth()).user,'announcement.publish');
   if(!current||current.publishVersion!==row.publishVersion)throw runtime.fault('VERSION_CONFLICT','公告已变化');
   return imagePreview(normalize(bytes,{maxSizeBytes:8*1024*1024,maxPixels:32000000,maxDimension:8192}));
  }
  if(action==='capabilities')return {permissions:runtime.policy.effectivePermissions(a.user),role:a.user.role,volunteerPermissions:runtime.policy.VOLUNTEER};
  if(action==='siteRead'){if(a.user.role!=='super_volunteer')throw runtime.fault('FORBIDDEN','需要超级志愿者权限');const r=await site.read();if(r.content.releaseItems===undefined&&!r.content.releaseNotes)r.content.releaseItems=require('../../miniprogram/config/release-notes').map(row=>({...row,date:row.date.replaceAll('.','-')}));return r;}
  if(action==='siteSave'){
   if(a.user.role!=='super_volunteer')throw runtime.fault('FORBIDDEN','需要超级志愿者权限');
   if(!['team','support'].includes(p.section))throw runtime.fault('INVALID_ARGUMENT','请选择团队或投喂资料区块');
   if(p.safetyConfirmed!==true)throw runtime.fault('CONFIRMATION_REQUIRED','请先核对本次操作');
   const current=await site.read();
   if(current.version===p.expectedVersion+1){const log=(await runtime.collection('review_logs').where({_id:'site_info_'+current.version}).limit(1).get()).data[0];const clean=site.fields({...current.content,...p.content});if(log?.actorUserId===a.user._id&&JSON.stringify(clean)===JSON.stringify(current.content))return current;}
   return site.save(p,a);
  }
  if(action==='foodRead')return food.editor(a);
  if(action==='foodSave')return food.save(p,a);
  if(['feedbackList','feedbackGet','feedbackSave'].includes(action))return reviews.handle({...p,type:'feedback',action:{feedbackList:'listQueue',feedbackGet:'getReview',feedbackSave:'processFeedback'}[action]},a);
  if(!readActions.has(action)&&!writeActions.has(action))throw runtime.fault('INVALID_ACTION','管理操作不存在');
  if(writeActions.has(action)&&p.safetyConfirmed!==true)throw runtime.fault('CONFIRMATION_REQUIRED','请先核对本次操作');
  const module=modules.find(m=>m.supports(action));
  if(!module){if(action==='queueCounts')return reviews.handle(p,a);throw runtime.fault('INVALID_ACTION','管理操作不存在');}
  if(action==='getAnnouncementForMaintenance'){
   runtime.requirePermission(a.user,'announcement.publish');
   if(a.user.role!=='super_volunteer')throw runtime.fault('FORBIDDEN','需要超级志愿者权限');
   const r=(await runtime.collection('announcements').where({_id:v.identifier(p.id),deletedAt:null}).limit(1).get()).data[0];
   if(!r||!['published','withdrawn'].includes(r.status)||!Number.isSafeInteger(r.publishVersion))throw runtime.fault('NOT_FOUND','公告不存在或版本需要核对');
   const ids=r.status==='published'?require(base+'announcement-images').publicIds(r):[];
   runtime.requirePermission((await auth()).user,'announcement.publish');
   return {id:r._id,status:r.status,title:r.title,body:r.body||'',summary:r.summary||'',category:r.category,isPinned:r.isPinned===true,publishVersion:r.publishVersion,imageCount:(r.imageFileIds||[]).length,imagesUnavailable:r.status==='published'&&ids.length!==(r.imageFileIds||[]).length,photos:ids.map(id=>({key:v.hash(id)}))};
  }
  const result=await module.handle(p,a);
  // Do not expose signed cloud URLs; announcement images are proxied separately.
  if(action==='getAnnouncementForMaintenance'&&result)result.photos=(result.photos||[]).map(({key})=>({key}));
  return result;
 }
 async function upload(p,a){
  runtime.requirePermission(a.user,'announcement.publish');
  if(typeof p.data!=='string'||p.data.length>2800000||!/^[A-Za-z0-9+/]+={0,2}$/.test(p.data))throw runtime.fault('INVALID_ARGUMENT','请选择2MB以内的图片');
  const image=normalize(Buffer.from(p.data,'base64'),DEFAULT_CONFIG),key=v.requestKey(p.requestKey),id='us_'+v.hash(a.user._id+':desktop-announcement:'+key),ROOT=require('../../cloud-shared/storage-ledger').ROOT;
  const tc=(tx,name)=>tx.collection(runtime.tableName(name));
  async function get(tx){try{const r=await tc(tx,'upload_sessions').doc(id).get();return Array.isArray(r.data)?r.data[0]:r.data;}catch(e){if(e.errMsg?.includes('does not exist'))return null;throw e;}}
  async function actorTx(tx){const r=await tc(tx,'users').doc(a.user._id).get(),u=Array.isArray(r.data)?r.data[0]:r.data;if(!u||u.deletedAt!==null||u._openid!==a.identity.openid||u.appId!==a.identity.appid)throw runtime.fault('ACCOUNT_UNAVAILABLE','操作人身份已变化');runtime.requirePermission(u,'announcement.publish');await tc(tx,'users').doc(u._id).update({data:{lastAnnouncementActionAt:runtime.db.serverDate()}});}
  const session=await runtime.db.runTransaction(async tx=>{
   await actorTx(tx);
   const old=await get(tx);if(old){if(old.ownerUserId!==a.user._id||old.sourceHash!==image.sourceHash)throw runtime.fault('REQUEST_KEY_REUSED','上传内容已变化');if(old.deletedAt!==null||old.status==='consumed'||!(old.expiresAt instanceof Date)||old.expiresAt<=new Date()||old.storageCleanupStates?.[v.hash(old.sealedFileId)])throw runtime.fault('UPLOAD_EXPIRED','照片已使用或过期，请重新选择');return old;}
   const file=ROOT+'yzym/sealed/'+a.user._id+'/'+id+'/'+require('crypto').randomBytes(16).toString('hex')+'.'+image.extension;
   const row={_id:id,ownerUserId:a.user._id,_openid:a.identity.openid,purpose:'announcement',status:'created',sealedFileId:file,privateFileId:'',cloudPath:file.slice(ROOT.length),contentHash:image.contentHash,sourceHash:image.sourceHash,width:image.width,height:image.height,mimeType:image.mimeType,sizeBytes:image.sizeBytes,maxSizeBytes:DEFAULT_CONFIG.maxSizeBytes,expiresAt:new Date(Date.now()+86400000),consumedByType:null,consumedById:null,deletedAt:null,schemaVersion:1,createdAt:runtime.db.serverDate(),updatedAt:runtime.db.serverDate()};await tc(tx,'upload_sessions').add({data:row});return row;
  });
  if(session.status==='created'){await runtime.storageLedger.track(id,session.sealedFileId);const result=await runtime.cloud.uploadFile({cloudPath:session.cloudPath,fileContent:image.bytes});if(result.fileID!==session.sealedFileId)throw runtime.fault('UPLOAD_NOT_READY','上传未确认，请重试');}
  await runtime.db.runTransaction(async tx=>{await actorTx(tx);const row=await get(tx);if(!row||row.status==='consumed'||row.expiresAt<=new Date()||row.storageCleanupStates?.[v.hash(row.sealedFileId)])throw runtime.fault('UPLOAD_EXPIRED','照片状态已变化');await tc(tx,'upload_sessions').doc(id).update({data:{status:'uploaded',updatedAt:runtime.db.serverDate()}});});
  return {uploadSessionId:id};
 }
 return {call};
}
module.exports={createManagement};
