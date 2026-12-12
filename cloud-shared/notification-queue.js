const crypto=require('crypto');
const defaults=require('./notification-config');
const {TYPES,ready,content,page}=require('./notification-data');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const submissionId=(type,id)=>'nb_'+hash(type+':'+id);
const resultId=(type,id,version)=>'nd_'+hash(type+':'+id+':'+version);
const slotKey=(channel,type,id)=>channel==='reviewQueue'?'reviewQueue':'result_'+hash(type+':'+id);
const credits=slot=>slot && Number.isInteger(slot.remaining)?Math.max(0,Math.min(50,slot.remaining)):0;
function createNotifications(runtime,config=defaults) {
  const {db,collection,tableName,policy,cloud}=runtime,tc=(tx,name)=>tx.collection(tableName(name));
  const base=()=>({schemaVersion:1,createdAt:db.serverDate(),updatedAt:db.serverDate(),deletedAt:null});
  async function doc(name,id,tx) {
    if(!tx){const r=await collection(name).where({_id:id}).limit(1).get();return r.data[0]||null;}
    try{const r=await tc(tx,name).doc(id).get();return Array.isArray(r.data)?r.data[0]||null:r.data||null;}
    catch(e){if(e.errMsg && e.errMsg.includes('document with _id '+id+' does not exist'))return null;throw e;}
  }
  async function add(tx,job){if(!await doc('notification_jobs',job._id,tx))await tc(tx,'notification_jobs').add({data:Object.assign(base(),job)});return job._id;}
  async function enqueueSubmission(tx,type,record) {
    if(!ready(config,'reviewQueue') || !TYPES[type])return null;
    return add(tx,{_id:submissionId(type,record._id),kind:'broadcast',channel:'reviewQueue',state:'ready',recordType:type,recordId:record._id,ownerUserId:record.ownerUserId,roleIndex:0,offset:0});
  }
  async function enqueueResult(tx,type,record,changes,logId) {
    if(!ready(config,'reviewResult') || !TYPES[type] || !['approved','rejected'].includes(changes.status))return null;
    const id=await add(tx,{_id:resultId(type,record._id,changes.reviewVersion),kind:'delivery',channel:'reviewResult',state:'ready',recordType:type,recordId:record._id,
      ownerUserId:record.ownerUserId,recipientUserId:record.ownerUserId,reviewVersion:changes.reviewVersion,reviewLogId:logId,decision:changes.status,attempts:0});
    await tc(tx,TYPES[type].table).doc(record._id).update({data:{lastResultNotificationJobId:id}});return id;
  }
  function account(user){return policy.validUser(user) && user.deletedAt===null && user.appId===require('./collections').EXPECTED_APP_ID && typeof user._openid==='string' && !!user._openid;}
  function eligible(user,type,owner){return account(user) && policy.isVolunteer(user) && policy.can(user,TYPES[type].permission) && user._id!==owner;}
  async function expand(id) {
    return db.runTransaction(async tx=>{
      const job=await doc('notification_jobs',id,tx);if(!job || job.deletedAt!==null || job.kind!=='broadcast' || job.state!=='ready')return [];
      const source=await doc(TYPES[job.recordType].table,job.recordId,tx);
      if(!source || source.deletedAt!==null || source.status!=='pending' || source.ownerUserId!==job.ownerUserId){await tc(tx,'notification_jobs').doc(id).update({data:{state:'skipped',updatedAt:db.serverDate()}});return [];}
      const roles=['volunteer','super_volunteer'],role=roles[job.roleIndex];if(!role)return [];
      const result=await tc(tx,'users').where({role}).orderBy('_id','asc').skip(job.offset).limit(20).get(),ids=[];
      for(const user of result.data){
        const slot=(user.notificationSubscriptions||{}).reviewQueue;
        if(!eligible(user,job.recordType,job.ownerUserId) || !slot || slot.templateId!==config.reviewQueue.templateId || !credits(slot))continue;
        const delivery={_id:'nd_'+hash(job._id+':'+user._id),kind:'delivery',channel:'reviewQueue',state:'ready',recordType:job.recordType,recordId:job.recordId,
          ownerUserId:job.ownerUserId,recipientUserId:user._id,attempts:0};ids.push(await add(tx,delivery));
      }
      const nextRole=result.data.length<20?job.roleIndex+1:job.roleIndex,nextOffset=result.data.length<20?0:job.offset+20;
      await tc(tx,'notification_jobs').doc(id).update({data:{state:nextRole>=roles.length?'expanded':'ready',roleIndex:nextRole,offset:nextOffset,updatedAt:db.serverDate()}});
      return ids;
    });
  }
  async function claim(id) {
    return db.runTransaction(async tx=>{
      const job=await doc('notification_jobs',id,tx);if(!job || job.deletedAt!==null || job.kind!=='delivery' || job.state!=='ready' || !ready(config,job.channel))return null;
      const source=await doc(TYPES[job.recordType].table,job.recordId,tx),user=await doc('users',job.recipientUserId,tx);
      let valid=source && source.deletedAt===null && source.ownerUserId===job.ownerUserId && account(user);
      if(job.channel==='reviewQueue')valid=valid && source.status==='pending' && eligible(user,job.recordType,job.ownerUserId);
      else {
        const log=await doc('review_logs',job.reviewLogId,tx);
        valid=valid && source.status===job.decision && user._id===source.ownerUserId && log && log.deletedAt===null && log.targetType===TYPES[job.recordType].target && log.targetId===source._id && log.ownerUserId===user._id && log.toStatus===job.decision && log.version===job.reviewVersion;
      }
      if(!valid){await tc(tx,'notification_jobs').doc(id).update({data:{state:'skipped',updatedAt:db.serverDate()}});return null;}
      const key=slotKey(job.channel,job.recordType,job.recordId),bank=Object.assign({},user.notificationSubscriptions||{}),slot=bank[key];
      if(!slot || slot.templateId!==config[job.channel].templateId || !credits(slot)){await tc(tx,'notification_jobs').doc(id).update({data:{state:'waiting',updatedAt:db.serverDate()}});return null;}
      const token=crypto.randomBytes(16).toString('hex');bank[key]=Object.assign({},slot,{remaining:credits(slot)-1});
      // 同一用户文档与撤权操作冲突重试，并发消费不会超出本地已记录的授权。
      await tc(tx,'users').doc(user._id).update({data:{notificationSubscriptions:bank}});
      await tc(tx,'notification_jobs').doc(id).update({data:{state:'sending',attemptToken:token,attempts:(job.attempts||0)+1,leaseUntil:new Date(Date.now()+120000),templateId:config[job.channel].templateId,updatedAt:db.serverDate()}});
      return {job,user,source,key,token};
    });
  }
  async function finish(claimed,state,errorCode) {
    return db.runTransaction(async tx=>{
      const current=await doc('notification_jobs',claimed.job._id,tx);if(!current || current.state!=='sending' || current.attemptToken!==claimed.token)return;
      // 微信明确拒绝时可退还未发送的授权；网络/超时结果不明时不重复发。
      if(state==='failed' || state==='blocked'){
        const user=await doc('users',claimed.user._id,tx);
        if(user){const bank=Object.assign({},user.notificationSubscriptions||{}),slot=bank[claimed.key];if(slot && slot.templateId===current.templateId){bank[claimed.key]=Object.assign({},slot,{remaining:state==='blocked'?0:Math.min(50,credits(slot)+1)});await tc(tx,'users').doc(user._id).update({data:{notificationSubscriptions:bank}});}}
      }
      await tc(tx,'notification_jobs').doc(current._id).update({data:{state,retryable:state==='failed' && [-1,45011].includes(errorCode) && current.attempts<3,lastErrorCode:errorCode||null,updatedAt:db.serverDate(),sentAt:state==='sent'?db.serverDate():null}});
    });
  }
  async function deliver(id) {
    const selected=await claim(id);if(!selected)return;
    // 下载/排队后再读当前权限；原图、联系方式和用户自填描述均不进入模板。
    const fresh=await doc('users',selected.user._id),source=await doc(TYPES[selected.job.recordType].table,selected.job.recordId);
    if(!account(fresh) || fresh._openid!==selected.user._openid || !source || source.deletedAt!==null || source.ownerUserId!==selected.job.ownerUserId ||
      (selected.job.channel==='reviewQueue'?source.status!=='pending' || !eligible(fresh,selected.job.recordType,selected.job.ownerUserId):source.status!==selected.job.decision))return finish(selected,'failed','PERMISSION_CHANGED');
    let state='uncertain',code;
    try{
      const response=await cloud.openapi.subscribeMessage.send({touser:fresh._openid,templateId:config[selected.job.channel].templateId,
        page:page(selected.job),data:content(config,selected.job,source),miniprogramState:config.miniprogramState,lang:'zh_CN'});
      code=response && (response.errCode===undefined?response.errcode:response.errCode);
      if(code===0)state='sent';else if(Number.isInteger(code))state=code===43101?'blocked':'failed';
    }catch(error){code=error.errCode===undefined?error.errcode:error.errCode;if(Number.isInteger(code))state=code===43101?'blocked':'failed';}
    return finish(selected,state,Number.isInteger(code)?code:'UNKNOWN_RESULT');
  }
  async function flush(id,options={}) {
    if(!config.enabled || !id)return;
    const job=await doc('notification_jobs',id);if(!job || job.deletedAt!==null || !ready(config,job.channel))return;
    if(job.kind==='delivery')return deliver(id);
    // 投稿回执只尝试即时发送 1 条，剩余任务由定时函数接续，避免等待整个志愿者列表。
    const deadline=options.deadline||Date.now()+3000;let delivered=0;
    for(let batch=0;batch<2 && Date.now()<deadline;batch++){
      const ids=await expand(id);
      for(const child of ids){if(delivered>=1 || Date.now()>=deadline)break;await deliver(child);delivered++;}
      const current=await doc('notification_jobs',id);if(!current || current.state!=='ready')break;
    }
  }
  async function safeFlush(id,options){try{await flush(id,options);}catch(_){/* 事务中的待发任务仍保留，通知故障不改投稿与审核的提交结果。 */}}
  async function drain() {
    if(!config.enabled)return {enabled:false,processed:0};
    const deadline=Date.now()+40000;
    const failed=await collection('notification_jobs').where({state:'failed',retryable:true,deletedAt:null}).orderBy('updatedAt','asc').limit(10).get();
    for(const item of failed.data)if([-1,45011].includes(item.lastErrorCode) && item.attempts<3 && item.updatedAt instanceof Date && item.updatedAt.getTime()<Date.now()-60000)await db.runTransaction(async tx=>{
      const current=await doc('notification_jobs',item._id,tx);if(current && current.state==='failed' && current.attemptToken===item.attemptToken)await tc(tx,'notification_jobs').doc(item._id).update({data:{state:'ready',updatedAt:db.serverDate()}});
    });
    const jobs=await collection('notification_jobs').where({state:'ready',deletedAt:null}).orderBy('createdAt','asc').limit(10).get();
    let processed=0;for(const job of jobs.data){if(Date.now()>=deadline)break;await safeFlush(job._id,{deadline});processed++;}
    const sending=await collection('notification_jobs').where({state:'sending',deletedAt:null}).limit(20).get();
    for(const job of sending.data)if(job.leaseUntil instanceof Date && job.leaseUntil.getTime()<Date.now())await db.runTransaction(async tx=>{
      const row=await doc('notification_jobs',job._id,tx);if(row && row.state==='sending' && row.attemptToken===job.attemptToken && row.leaseUntil.getTime()<Date.now())await tc(tx,'notification_jobs').doc(row._id).update({data:{state:'uncertain',lastErrorCode:'EXECUTION_INTERRUPTED',updatedAt:db.serverDate()}});
    });
    return {enabled:true,processed};
  }
  return {enqueueSubmission,enqueueResult,safeFlush,drain,doc,tc,base,account,eligible,config,submissionId,resultId,slotKey};
}
module.exports={createNotifications,submissionId,resultId,slotKey,credits};
