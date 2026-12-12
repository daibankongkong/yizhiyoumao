const crypto = require('node:crypto');
const v = require('../../cloudfunctions/yzym_volunteerGateway/lib/validation');
const { createReviews } = require('../../cloudfunctions/yzym_volunteerGateway/lib/reviews');
const { createPhotoReassignment } = require('../../cloudfunctions/yzym_volunteerGateway/lib/photo-reassignment');
const { createImages, normalize, DEFAULT_CONFIG, downloadBounded } = require('../../cloudfunctions/yzym_volunteerGateway/lib/private-image');
const { validFile } = require('../../cloudfunctions/yzym_volunteerGateway/lib/photo-files');
const { createStorageLedger, ROOT } = require('../../cloud-shared/storage-ledger');
const { imagePreview } = require('../../cloudfunctions/yzym_volunteerGateway/lib/image-preview');
const { approvedNickname } = require('../../cloudfunctions/yzym_publicData/lib/nickname-safety');
const { EXPECTED_APP_ID } = require('../../cloud-shared/collections');
const FIELDS = ['name','sex','coatColor','ageEstimate','breed','bodySize','neuterStatus','personalityTags','intro','frequentLocationName','status','aliases','birthMonth','interactionGuide','adoptionStatus'];
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function validate(cat) {
  const result = v.cat(cat);
  result.frequentLocationName = v.text(cat.frequentLocationName, '常出没地点', 1, 100);
  result.status = v.choice(cat.status, ['active','under_observation','rescued','adopted','missing','deceased','archived'], '档案状态');
  for (const [key, max, length] of [['aliases',8,20]]) if (own(cat,key)) {
    if (!Array.isArray(cat[key]) || cat[key].length > max) throw v.invalid('别名最多 8 个');
    result[key] = cat[key].map(x=>v.text(x,'别名',1,length));
    if (new Set(result[key]).size !== result[key].length) throw v.invalid('别名不能重复');
  }
  if (own(cat,'interactionGuide')) result.interactionGuide = v.text(cat.interactionGuide,'相处指南',0,500);
  if (own(cat,'birthMonth')) {
    result.birthMonth = v.text(cat.birthMonth,'出生月份',0,7);
    if (result.birthMonth && (!/^(199\d|20\d\d)-(0[1-9]|1[0-2])$/.test(result.birthMonth) || result.birthMonth > new Date(Date.now()+28800000).toISOString().slice(0,7))) throw v.invalid('出生月份格式应为 YYYY-MM，且不能晚于本月');
  }
  if (own(cat,'adoptionStatus')) result.adoptionStatus = v.choice(cat.adoptionStatus,['unknown','not_adopted','open','fostered','adopted'],'领养状态');
  return result;
}
function createArchiveTools(runtime, auth, save) {
  const { db, collection, tableName, fault } = runtime;
  if (!runtime.storageLedger) runtime.storageLedger = createStorageLedger(runtime);
  // 保留订阅消息任务，由已有云端消息任务处理器投递；本机不持有微信发送凭据。
  if (!runtime.notifications) { runtime.notifications = require('../../cloud-shared/notification-queue').createNotifications(runtime); runtime.notifications.safeFlush = async () => {}; }
  const deps = runtime.imageDeps || {};
  const reviews = createReviews(runtime, deps), images = createImages(runtime, deps), moves = createPhotoReassignment(runtime, deps);
  const doc = async (name,id) => (await collection(name).where({_id:id}).limit(1).get()).data[0] || null;
  const tc = (tx,name) => tx.collection(tableName(name));
  async function txDoc(tx,name,id) { try { const r=await tc(tx,name).doc(id).get(); return Array.isArray(r.data)?r.data[0]||null:r.data; } catch(e) { if(e.errMsg?.includes('document with _id '+id+' does not exist'))return null;throw e; } }
  async function actor(tx, a, permission) {
    const u=await txDoc(tx,'users',a.user._id);
    if (!runtime.policy.validUser(u) || u.deletedAt!==null || u._openid!==a.identity.openid || u.appId!==a.identity.appid) throw fault('ACCOUNT_UNAVAILABLE','管理员身份已变化，请重新连接');
    runtime.requirePermission(u,permission);
    await tc(tx,'users').doc(u._id).update({data:{lastReviewActionAt:db.serverDate()}}); return u;
  }
  async function cat(id) {
    const row=await doc('cats',v.identifier(id));
    if(!row || row.deletedAt!==null || row.visibility!=='published')throw fault('NOT_FOUND','档案不存在或已停止公开');return row;
  }
  async function prepare(payload) {
    await auth();
    if (!Array.isArray(payload.items) || payload.items.length<1 || payload.items.length>200)throw v.invalid('每次导入或预览 1–200 份档案');
    const seen=new Set(), rows=[];
    for (const input of payload.items) {
      try {
        if(!input || typeof input!=='object')throw v.invalid('档案行格式无效');
        const id=v.identifier(input.id);
        if(seen.has(id))throw v.invalid('同一档案在表格中重复出现');seen.add(id);
        const original=await cat(id), version=original.profileVersion||0;
        if(v.version(input.expectedVersion)!==version)throw fault('VERSION_CONFLICT','档案版本已更新，请重新导出或读取后核对');
        const patch=input.patch;
        if(!patch || typeof patch!=='object' || Array.isArray(patch) || Object.keys(patch).some(k=>!FIELDS.includes(k)))throw v.invalid('含有不支持的档案字段');
        const fields=Object.fromEntries(FIELDS.filter(k=>own(original,k)).map(k=>[k,original[k]]));
        const merged=validate({...fields,...patch});
        const changes=Object.keys(patch).filter(k=>!same(original[k],merged[k])).map(field=>({field,before:original[field]??null,after:merged[field]}));
        rows.push({id,name:original.name,ok:true,changes,payload:changes.length?{id,expectedVersion:version,cat:merged,reason:v.text(payload.reason,'修改原因',1,500),requestKey:crypto.randomUUID()}:null});
      } catch(e) { rows.push({id:input?.id||'',ok:false,message:e.businessCode?e.message:'读取失败，请重试',code:e.businessCode||'INTERNAL_ERROR'}); }
    }
    // 重复 ID 的两行均禁止保存，不允许第一行悄悄生效。
    const ids=payload.items.map(x=>x?.id); for(const r of rows) if(ids.filter(id=>id===r.id).length>1){r.ok=false;r.message='同一档案在表格中重复出现';delete r.payload;}
    return {items:rows};
  }
  async function history(id,cursor) {
    await auth(); if(id)await cat(id);
    const filter={ownerUserId:null,targetType:'cat',action:'edit_cat',deletedAt:null}; if(id)filter.targetId=id;
    const skip=v.offset(cursor), r=await collection('review_logs').where(filter).orderBy('operatedAt','desc').skip(skip).limit(51).get();
    return {items:r.data.slice(0,50).map(l=>({id:l._id,catId:l.targetId,reason:l.reason,fields:l.changedFields||[],version:l.version,date:runtime.asIso(l.operatedAt),before:l.before||{},after:l.after||{}})),nextCursor:r.data.length>50?'offset_'+(skip+50):null};
  }
  async function restorePreview(payload) {
    await auth();const log=await doc('review_logs',v.identifier(payload.logId));
    if(!log || log.deletedAt!==null || log.targetType!=='cat' || log.action!=='edit_cat')throw v.invalid('这条记录不能恢复档案');
    const original=await cat(log.targetId), patch={};
    for(const k of log.changedFields||[])if(FIELDS.includes(k))patch[k]=log.before[k]??(['aliases','personalityTags'].includes(k)?[]:k==='adoptionStatus'?'unknown':'');
    const fields=validate({...Object.fromEntries(FIELDS.filter(k=>own(original,k)).map(k=>[k,original[k]])),...patch});
    const changes=Object.keys(patch).filter(k=>!same(original[k],fields[k])).map(field=>({field,before:original[field]??null,after:fields[field]}));
    const request={id:original._id,expectedVersion:original.profileVersion||0,cat:fields,reason:v.text(payload.reason,'恢复原因',1,500),requestKey:crypto.randomUUID()};
    if((log.changedFields||[]).includes('coverPhotoId')) {
      const old=log.before.coverPhotoId||'';
      if(old){const photo=await doc('cat_photos',old);if(!photo || photo.catId!==original._id || photo.status!=='approved' || photo.deletedAt!==null)throw v.invalid('原封面已撤回或更改归属，不能恢复；请在照片管理中重新选择');}
      if((original.coverPhotoId||'')!==old){request.coverPhotoId=old;changes.push({field:'coverPhotoId',before:original.coverPhotoId||null,after:old||null});}
    }
    return {id:original._id,name:original.name,version:request.expectedVersion,changes,payload:changes.length?request:null};
  }
  async function photos(id,cursor) {
    await auth();const c=await cat(id), skip=v.offset(cursor);
    const r=await collection('cat_photos').where({catId:c._id,deletedAt:null}).orderBy('submittedAt','desc').skip(skip).limit(51).get();
    const rows=r.data.slice(0,50),ids=[...new Set(rows.map(p=>p.ownerUserId).filter(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id)))],names=new Map();
    for(let i=0;i<ids.length;i+=20) {
      const users=await collection('users').where({_id:db.command.in(ids.slice(i,i+20)),appId:EXPECTED_APP_ID,status:'active',deletedAt:null}).limit(20).get();
      for(const user of users.data)if(approvedNickname(user) && user.nickname.trim())names.set(user._id,user.nickname.trim());
    }
    await auth();return {catId:c._id,coverPhotoId:c.coverPhotoId||null,profileVersion:c.profileVersion||0,items:rows.map(p=>({id:p._id,catId:p.catId,status:p.status,description:p.description||'',date:runtime.asIso(p.discoveredAt),location:p.discoveredLocation||'',authorName:names.get(p.ownerUserId)||'校园观察者',reviewVersion:p.reviewVersion||0,newCatReportId:p.newCatReportId||null})),nextCursor:r.data.length>50?'offset_'+(skip+50):null};
  }
  async function photoImage(id, full = false) {
    const a=await auth();runtime.requirePermission(a.user,'photo.review');
    const preview=await publicPhotoImage(id,full);
    runtime.requirePermission((await auth()).user,'photo.review');
    return preview;
  }
  async function publicPhotoImage(id, full = false, expectedCatId) {
    const p=await doc('cat_photos',v.identifier(id));
    if(!p || p.deletedAt!==null || p.status!=='approved' || !validFile(p.publicFileId,p))throw fault('IMAGE_NOT_AVAILABLE','照片尚未公开或已停止展示');
    if(expectedCatId && p.catId!==expectedCatId)throw fault('IMAGE_CHANGED','参考照片归属已变化，请重新读取');
    await cat(p.catId);
    const bytes=await (deps.download||((id,max)=>downloadBounded(runtime.cloud,id,max)))(p.publicFileId,DEFAULT_CONFIG.maxSizeBytes);
    const verified=normalize(bytes,DEFAULT_CONFIG);
    const preview=full ? {imageBase64:verified.bytes.toString('base64'),mimeType:verified.mimeType,width:verified.width,height:verified.height,compressed:false} : imagePreview(verified);
    const latest=await doc('cat_photos',p._id);await auth();
    if(!latest || latest.deletedAt!==null || latest.status!=='approved' || latest.publicFileId!==p.publicFileId || latest.catId!==p.catId)throw fault('IMAGE_CHANGED','照片已变化，请刷新');
    await cat(p.catId);
    return preview;
  }
  async function coverPreview(payload) {
    await auth();const c=await cat(payload.id),photo=await doc('cat_photos',v.identifier(payload.photoId));
    if(!photo || photo.catId!==c._id || photo.status!=='approved' || photo.deletedAt!==null || !validFile(photo.publicFileId,photo))throw v.invalid('只能选择本档案已公开的照片');
    return {id:c._id,name:c.name,changes:[{field:'coverPhotoId',before:c.coverPhotoId||null,after:photo._id}],payload:{id:c._id,expectedVersion:c.profileVersion||0,requestKey:crypto.randomUUID(),reason:v.text(payload.reason,'修改原因',1,500),cat:validate(Object.fromEntries(FIELDS.filter(k=>own(c,k)).map(k=>[k,c[k]]))),coverPhotoId:photo._id}};
  }
  async function cover(payload) {
    await auth();const c=await cat(payload.id);
    // 完整保存快照在客户端预览时固定；服务端仍复用原事务复核版本及照片归属。
    if(v.version(payload.expectedVersion)!==(c.profileVersion||0)) {
      // 重试已提交请求必须交由维护模块先检查幂等回执。
      if(!payload.cat)throw fault('VERSION_CONFLICT','档案已更新，请刷新相册');
    }
    if(!payload.cat)throw v.invalid('请先预览封面变更');
    return save(payload);
  }
  async function upload(payload) {
    const a=await auth();runtime.requirePermission(a.user,'photo.submit');
    const key=v.requestKey(payload.requestKey), id='p_'+v.hash(a.user._id+':desktop:'+key), sessionId='us_'+v.hash(a.user._id+':desktop:'+key);
    const catId=v.identifier(payload.catId), place=v.text(payload.location,'拍摄地点',1,80), description=v.text(payload.description,'照片说明',0,300);
    const when=new Date(payload.discoveredAt);
    if(!Number.isFinite(when.getTime()) || when>new Date() || when.getUTCFullYear()<2000)throw v.invalid('拍摄时间应为 2000 年后且不晚于现在');
    if(payload.confirmed!==true)throw v.invalid('请确认照片对应所选猫咪，且有权上传');
    if(typeof payload.data!=='string' || payload.data.length>2800000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.data))throw v.invalid('图片格式无效或超过 2MB');
    const image=normalize(Buffer.from(payload.data,'base64'),DEFAULT_CONFIG);
    const fingerprint=v.fingerprint({catId,place,description,when,hash:image.sourceHash});
    const previous=await doc('cat_photos',id);
    if(previous){if(previous.ownerUserId!==a.user._id || previous.requestFingerprint!==fingerprint)throw fault('REQUEST_KEY_REUSED','上传内容已变化，请重新选择');return {id,status:previous.status};}
    // 会话先登记后上传；网络故障留下的文件可由既有存储账本回收。
    const session=await db.runTransaction(async tx=>{
      await actor(tx,a,'photo.submit');const c=await txDoc(tx,'cats',catId);
      if(!c || c.deletedAt!==null || c.visibility!=='published')throw fault('CAT_NOT_AVAILABLE','猫咪档案已停止公开');
      const existing=await txDoc(tx,'upload_sessions',sessionId);
      if(existing){if(existing.deletedAt!==null || !(existing.expiresAt instanceof Date) || existing.expiresAt<=new Date() || existing.storageCleanupStates?.[v.hash(existing.sealedFileId)])throw fault('UPLOAD_EXPIRED','上传会话已过期或正在清理，请重新选择照片');if(existing.ownerUserId!==a.user._id || existing.desktopFingerprint!==fingerprint)throw fault('REQUEST_KEY_REUSED','上传内容已变化，请重新选择');return existing;}
      const file=ROOT+'yzym/sealed/'+a.user._id+'/'+sessionId+'/'+crypto.randomBytes(16).toString('hex')+'.'+image.extension;
      const s={_id:sessionId,ownerUserId:a.user._id,_openid:a.identity.openid,purpose:'cat_photo',cloudPath:file.slice(ROOT.length),sealedFileId:file,privateFileId:'',status:'created',maxSizeBytes:DEFAULT_CONFIG.maxSizeBytes,contentHash:image.contentHash,sourceHash:image.sourceHash,width:image.width,height:image.height,mimeType:image.mimeType,sizeBytes:image.sizeBytes,expiresAt:new Date(Date.now()+86400000),consumedByType:null,consumedById:null,requestKey:key,desktopFingerprint:fingerprint,createdAt:db.serverDate(),updatedAt:db.serverDate(),deletedAt:null,schemaVersion:1};
      await tc(tx,'upload_sessions').add({data:s});return s;
    });
    if(session.status==='created'){
      // track 的随机文件路径固定在该会话中，重复上传不会新增副本。
      const latest=await doc('upload_sessions',sessionId);
      if(!(latest.generatedFiles||[]).some(e=>e.fileId===session.sealedFileId))await runtime.storageLedger.track(sessionId,session.sealedFileId);
      const result=await runtime.cloud.uploadFile({cloudPath:session.cloudPath,fileContent:image.bytes});
      if(result.fileID!==session.sealedFileId)throw fault('UPLOAD_NOT_READY','封存副本未确认，请按原照片重试');
    }
    return db.runTransaction(async tx=>{
      await actor(tx,a,'photo.submit');const old=await txDoc(tx,'cat_photos',id);
      if(old){if(old.requestFingerprint!==fingerprint)throw fault('REQUEST_KEY_REUSED','上传内容已变化');return {id,status:old.status};}
      const c=await txDoc(tx,'cats',catId);if(!c || c.visibility!=='published' || c.deletedAt!==null)throw fault('CAT_NOT_AVAILABLE','猫咪档案已停止公开');
      const s=await txDoc(tx,'upload_sessions',sessionId);
      if(!s || s.desktopFingerprint!==fingerprint || s.deletedAt!==null || s.status!=='created' || !(s.expiresAt instanceof Date) || s.expiresAt<=new Date() || s.storageCleanupStates?.[v.hash(s.sealedFileId)])throw fault('UPLOAD_NOT_READY','上传会话已变化，请刷新');
      const record={_id:id,schemaVersion:1,createdAt:db.serverDate(),updatedAt:db.serverDate(),deletedAt:null,ownerUserId:a.user._id,catId,newCatReportId:null,uploadSessionId:sessionId,privateFileId:s.sealedFileId,publicFileId:'',thumbnailFileId:'',fileHash:image.contentHash,mimeType:image.mimeType,sizeBytes:image.sizeBytes,width:image.width,height:image.height,discoveredAt:when,discoveredLocation:place,discoveredPoint:null,description,aiResultId:null,confirmedByUser:true,submittedAt:db.serverDate(),approvedAt:null,isValidContribution:false,duplicateOfPhotoId:null,requestKey:key,requestFingerprint:fingerprint,status:'pending',reviewVersion:0,reviewerUserId:null,reviewedAt:null,reviewReason:'',safetyStatus:'manual_required'};
      await tc(tx,'cat_photos').add({data:record});
      await tc(tx,'upload_sessions').doc(sessionId).update({data:{status:'consumed',consumedByType:'photo',consumedById:id,generatedFiles:(s.generatedFiles||[]).map(e=>({...e,committed:e.fileId===s.sealedFileId||e.committed})),updatedAt:db.serverDate()}});
      if(runtime.notifications)await runtime.notifications.enqueueSubmission(tx,'photos',record);
      return {id,status:'pending'};
    });
  }
  async function review(action,payload) {
    const type=v.choice(payload.type,['photos','newCats','observations'],'审核类型'), a=await auth();
    const mapped={list:'listQueue',get:'getReview',image:'reviewImage',checkImage:'checkReviewImage',decide:{photos:'reviewPhoto',newCats:'reviewNewCat',observations:'reviewObservation'}[type]}[action];
    if(!mapped)throw v.invalid('审核操作无效');
    if(action==='decide') { const receipt=await doc('review_logs',v.id('rv',a.user._id,v.requestKey(payload.requestKey))); if(receipt) return reviews.handle({...payload,type,action:mapped},a); }
    if(action==='decide' && payload.decision==='approved'){
      const dto=await reviews.handle({...payload,type,action:'getReview'},a);
      if(!Array.isArray(payload.previewTokens) || payload.previewTokens.length!==dto.imageCount)throw fault('SAFETY_CONFIRMATION_REQUIRED','请先逐张查看全部照片');
      for(let i=0;i<dto.imageCount;i++)await reviews.handle({...payload,type,action:'checkReviewImage',imageIndex:i,previewToken:payload.previewTokens[i]},a);
    }
    const result=await reviews.handle({...payload,type,action:mapped},a);
    if(['list','get'].includes(action) && ['photos','observations'].includes(type)) {
      const rows=action==='list'?result.items:[result];
      const enriched=await reviewCatNames(rows);
      runtime.requirePermission((await auth()).user,type==='photos'?'photo.review':'observation.review');
      return action==='list'?{...result,items:enriched}:enriched[0];
    }
    return result;
  }
  async function reviewCatNames(rows) {
    const ids=[...new Set(rows.map(row=>row.catId).filter(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id)))];
    const names=new Map();let failed=false;
    try {
      for(let i=0;i<ids.length;i+=20) {
        const result=await collection('cats').where({_id:db.command.in(ids.slice(i,i+20)),visibility:'published',deletedAt:null}).limit(20).get();
        for(const row of result.data)if(typeof row.name==='string' && row.name.trim())names.set(row._id,row.name.trim().slice(0,30));
      }
    }catch {failed=true;names.clear();}
    return rows.map(row=>({...row,catName:names.get(row.catId)||'',catLookupFailed:failed}));
  }
  // 参考图只从本条审核关联的公开封面读取，不接受外部照片编号，不签发投稿核验凭据。
  async function reviewReference(payload) {
    const type=v.choice(payload.type,['photos','observations'],'审核类型');
    const read=async()=>reviews.handle({type,id:payload.id,action:'getReview'},await auth());
    const authorized=async result=>{runtime.requirePermission((await auth()).user,type==='photos'?'photo.review':'observation.review');return result;};
    const record=await read();
    if(!record.catId)return authorized({imageAvailable:false,catAvailable:false});
    const c=await doc('cats',v.identifier(record.catId));
    if(!c || c.deletedAt!==null || c.visibility!=='published')return authorized({imageAvailable:false,catAvailable:false});
    if(!c.coverPhotoId)return authorized({imageAvailable:false,catAvailable:true,catId:c._id,catName:c.name});
    const image=await publicPhotoImage(c.coverPhotoId,false,c._id);
    const latest=await read(),current=await cat(c._id);
    if(latest.catId!==c._id || current.coverPhotoId!==c.coverPhotoId)throw fault('IMAGE_CHANGED','关联猫咪或封面已变化，请重新读取投稿');
    return authorized({...image,imageAvailable:true,catAvailable:true,catId:c._id,catName:current.name});
  }
  async function move(payload){const a=await auth();return moves.handle({...payload,action:'reassignPhoto'},a);}
  return {prepare,history,restorePreview,photos,photoImage,coverPreview,cover,upload,review,reviewReference,move};
}
module.exports={createArchiveTools,validate,FIELDS};
