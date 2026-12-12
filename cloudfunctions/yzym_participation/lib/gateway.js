const crypto = require('crypto');
const v = require('./validation');
const { createRanking } = require('./ranking');
const announcementImages = require('./announcement-images');
const { checkNickname } = require('./nickname-safety');
function createGateway(runtime, rankingOverride) {
  const {db,cloud,collection,tableName,policy,fault,requirePermission,asIso} = runtime;
  const ranking = rankingOverride || createRanking(runtime);
  const community = require('./cat-community').createCatCommunity(runtime);
  const tc = (tx,name)=>tx.collection(tableName(name));
  async function doc(tx,name,id) {
    try { const r=await tc(tx,name).doc(id).get();return Array.isArray(r.data)?r.data[0]||null:r.data||null; }
    catch (e) { if (e && typeof e.errMsg==='string' && e.errMsg.includes('document with _id '+id+' does not exist')) return null; throw e; }
  }
  async function userInTransaction(tx,auth,permission) {
    const user=await doc(tx,'users',auth.user._id);
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE','当前账号暂时无法操作');
    if (user._openid!==auth.identity.openid || user.appId!==auth.identity.appid) throw fault('IDENTITY_MISMATCH','身份记录需要核对');
    requirePermission(user,permission);return user;
  }
  const base=()=>({schemaVersion:1,createdAt:db.serverDate(),updatedAt:db.serverDate(),deletedAt:null});
  function own(record,auth) { if (!record || record.ownerUserId!==auth.user._id || record.deletedAt!==null) throw fault('NOT_FOUND','记录不存在或不可访问');return record; }
  function appDto(r) { return r ? {id:r._id,status:r.status,displayName:r.displayName,collegeGrade:r.collegeGrade,availableTime:r.availableTime,
    directions:r.directions,introduction:r.introduction,reason:r.reason,submittedAt:asIso(r.submittedAt),reviewReason:r.reviewReason||'',reviewedAt:asIso(r.reviewedAt)} : null; }
  function feedbackDto(r) { return {id:r._id,status:r.status,category:r.category,description:r.description,submittedAt:asIso(r.submittedAt),resultSummary:r.resultSummary||''}; }
  function retry(existing,auth,fingerprint,normalize) { own(existing,auth);if(existing.requestFingerprint!==fingerprint && (!normalize || v.fingerprint(normalize(existing))!==fingerprint)) throw fault('REQUEST_KEY_REUSED','内容已改变，请重新提交');return existing; }
  async function getParticipation(event,auth) {
    requirePermission(auth.user,'self.read');
    const apps=await collection('volunteer_applications').where({ownerUserId:auth.user._id,isCurrent:true,deletedAt:null}).limit(1).get();
    const feedbacks=await collection('feedback').where({ownerUserId:auth.user._id,deletedAt:null}).orderBy('submittedAt','desc').limit(20).get();
    return {application:appDto(apps.data[0]),feedback:feedbacks.data.map(feedbackDto),role:auth.user.role,
      rankingProfile:{nickname:auth.user.nickname||'校园观察者',consent:auth.user.rankingConsent===true,avatarConsent:auth.user.rankingAvatarConsent===true}};
  }
  async function applyVolunteer(event,auth) {
    requirePermission(auth.user,'application.submit');
    const key=v.requestKey(event.requestKey),payload=v.application(event),fingerprint=v.fingerprint(payload),id=v.id('va',auth.user._id,key);
    const current=await collection('volunteer_applications').where({ownerUserId:auth.user._id,isCurrent:true,deletedAt:null}).limit(1).get();
    const legacyId=current.data[0]&&current.data[0]._id;
    const record=await db.runTransaction(async tx=>{
      const user=await userInTransaction(tx,auth,'application.submit');
      const existing=await doc(tx,'volunteer_applications',id);
      if(existing) return retry(existing,auth,fingerprint,v.application);
      if(user.role!=='user') throw fault('ALREADY_VOLUNTEER','你已经是志愿者，无需重复申请');
      const previousId=user.currentVolunteerApplicationId||legacyId;
      const previous=previousId?await doc(tx,'volunteer_applications',previousId):null;
      if(previous && own(previous,auth).status==='pending') throw fault('APPLICATION_PENDING','已有申请等待审核，请勿重复提交');
      if(previous && previous.isCurrent) await tc(tx,'volunteer_applications').doc(previous._id).update({data:{isCurrent:false,updatedAt:db.serverDate()}});
      const record=Object.assign(base(),payload,{_id:id,ownerUserId:auth.user._id,status:'pending',isCurrent:true,grantedPermissions:[],
        submittedAt:db.serverDate(),requestKey:key,requestFingerprint:fingerprint,reviewerUserId:null,reviewedAt:null,reviewReason:'',reviewVersion:0,safetyStatus:'manual_required'});
      await tc(tx,'volunteer_applications').add({data:record});
      await tc(tx,'users').doc(user._id).update({data:{currentVolunteerApplicationId:id,updatedAt:db.serverDate()}});
      return record;
    });
    return appDto(record);
  }
  async function submitFeedback(event,auth) {
    requirePermission(auth.user,'feedback.submit');
    const key=v.requestKey(event.requestKey),payload={category:v.choice(event.category,['bug','data_error','suggestion','other'],'反馈类型'),description:v.text(event.description,'问题说明',1,1000)};
    const fingerprint=v.fingerprint(payload),id=v.id('fb',auth.user._id,key);
    const record=await db.runTransaction(async tx=>{
      const user=await userInTransaction(tx,auth,'feedback.submit');
      const existing=await doc(tx,'feedback',id);if(existing)return retry(existing,auth,fingerprint,r=>({category:r.category,description:r.description}));
      if(user.lastFeedbackSubmittedAt instanceof Date && Date.now()-user.lastFeedbackSubmittedAt.getTime()<60000) throw fault('TOO_FREQUENT','请等待一分钟后再提交新的反馈');
      const record=Object.assign(base(),payload,{_id:id,ownerUserId:auth.user._id,status:'pending',privateImageFileIds:[],handlerUserId:null,handledAt:null,resultSummary:'',
        submittedAt:db.serverDate(),requestKey:key,requestFingerprint:fingerprint,safetyStatus:'manual_required'});
      await tc(tx,'feedback').add({data:record});
      await tc(tx,'users').doc(user._id).update({data:{lastFeedbackSubmittedAt:db.serverDate(),updatedAt:db.serverDate()}});
      return record;
    });return feedbackDto(record);
  }
  async function setRankingProfile(event,auth) {
    if(typeof event.consent!=='boolean') throw v.invalid('请选择是否展示昵称');
    if(event.avatarConsent !== undefined && typeof event.avatarConsent !== 'boolean') throw v.invalid('请选择是否展示头像');
    const nickname=event.consent?v.text(event.nickname,'榜单昵称',1,30):null;
    if (nickname && /[\r\n\t]/.test(nickname)) throw v.invalid('昵称不能包含换行或制表符');
    const nicknameSafety=event.consent?await checkNickname(runtime,nickname,auth,auth.user):null;
    return db.runTransaction(async tx=>{
      const user=await userInTransaction(tx,auth,'self.read');
      const publicContributorId=/^contributor_[a-f0-9]{32}$/.test(user.publicContributorId||'')?user.publicContributorId:'contributor_'+crypto.randomBytes(16).toString('hex');
      const patch={rankingConsent:event.consent,profileUpdatedAt:db.serverDate(),updatedAt:db.serverDate()};
      if(event.avatarConsent !== undefined) {
        patch.rankingAvatarConsent=event.avatarConsent;
        if(event.avatarConsent && !/^contributor_[a-f0-9]{32}$/.test(user.publicContributorId || '')) patch.publicContributorId=publicContributorId;
      }
      if(event.consent) Object.assign(patch,{nickname,nicknameSafety,publicContributorId,profileVersion:(Number.isSafeInteger(user.profileVersion)&&user.profileVersion>=0?user.profileVersion:0)+1});
      await tc(tx,'users').doc(user._id).update({data:patch});
      return {nickname:event.consent?nickname:user.nickname||'校园观察者',consent:event.consent,avatarConsent:event.avatarConsent === undefined ? user.rankingAvatarConsent===true : event.avatarConsent};
    });
  }
  async function announcement(event) {
    const id=v.identifier(event.id);
    const r=await collection('announcements').where({_id:id,status:'published',deletedAt:null}).limit(1).get();
    const record=r.data[0];if(!record)return null;
    const imageCount=announcementImages.publicIds(record).length;
    let images=[];
    try { images=await announcementImages.displayedImages(cloud,record); } catch (_) { /* 图片失败时仍可阅读正文并重新读取。 */ }
    const latest=await collection('announcements').where({_id:id,status:'published',deletedAt:null}).limit(1).get();
    if(!latest.data[0] || latest.data[0].publishVersion!==record.publishVersion) return null;
    return {id:record._id,title:record.title,body:typeof record.body==='string'?record.body.slice(0,10000):'',category:record.category,isPinned:record.isPinned===true,publishedAt:asIso(record.publishedAt),updatedAt:asIso(record.updatedAt),publishVersion:record.publishVersion,images,imageCount,imagesUnavailable:imageCount-images.length};
  }
  async function handle(event,auth) {
    if (community.supports(event.action)) return community.handle(event,auth);
    if(event.action==='announcement')return announcement(event);
    if(event.action==='ranking')return ranking.load(v.choice(event.period,['week','month'],'榜单周期'),auth.identity);
    const actions={getParticipation,applyVolunteer,submitFeedback,setRankingProfile};
    if(!Object.prototype.hasOwnProperty.call(actions,event.action)) throw fault('INVALID_ACTION','不支持此操作');
    return actions[event.action](event,auth);
  }
  return {handle};
}
module.exports={createGateway};
