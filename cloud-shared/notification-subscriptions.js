const crypto=require('crypto');
const {TYPES,ready}=require('./notification-data');
const {credits}=require('./notification-queue');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function createSubscriptions(runtime,queue) {
  const {db,fault,policy}=runtime,{doc,tc,config,slotKey}=queue;
  const identifier=value=>{if(typeof value!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value))throw fault('INVALID_ARGUMENT','提醒关联记录无效');return value;};
  async function actor(auth,tx){const user=await doc('users',auth.user._id,tx);if(!queue.account(user))throw fault('ACCOUNT_UNAVAILABLE','当前账号暂时无法操作');if(user._openid!==auth.identity.openid || user.appId!==auth.identity.appid)throw fault('IDENTITY_MISMATCH','身份记录需要核对');return user;}
  function context(event){
    if(!['reviewQueue','reviewResult'].includes(event.channel))throw fault('INVALID_ARGUMENT','提醒类型无效');
    if(event.channel==='reviewQueue')return {channel:event.channel};
    if(!TYPES[event.recordType])throw fault('INVALID_ARGUMENT','投稿类型无效');
    return {channel:event.channel,recordType:event.recordType,recordId:identifier(event.recordId)};
  }
  async function sourceFor(p,user,tx){
    if(p.channel==='reviewQueue'){if(!policy.isVolunteer(user) || !Object.values(TYPES).some(type=>policy.can(user,type.permission)))throw fault('FORBIDDEN','需要对应审核方向的志愿者权限');return null;}
    const source=await doc(TYPES[p.recordType].table,p.recordId,tx);if(!source || source.deletedAt!==null || source.ownerUserId!==user._id)throw fault('NOT_FOUND','这条投稿暂不可查看');return source;
  }
  async function capabilities(event,auth){
    const p=context(event),user=await actor(auth),source=await sourceFor(p,user);
    const key=slotKey(p.channel,p.recordType,p.recordId),slot=(user.notificationSubscriptions||{})[key];
    const job=source && source.lastResultNotificationJobId?await doc('notification_jobs',source.lastResultNotificationJobId):null;
    await actor(auth);
    const enabled=ready(config,p.channel),terminal=job && ['sent','sending','uncertain'].includes(job.state);
    return {channel:p.channel,enabled,templateId:enabled?config[p.channel].templateId:'',subscribed:!!terminal || !!(enabled && slot && slot.templateId===config[p.channel].templateId && credits(slot)>0),deliveryState:job?job.state:'',oneTime:true};
  }
  async function grant(event,auth){
    const p=context(event);if(!ready(config,p.channel))throw fault('NOTIFICATIONS_NOT_READY','微信消息提醒暂未开放');
    if(event.accepted!==true || event.templateId!==config[p.channel].templateId || typeof event.requestKey!=='string' || !/^[A-Za-z0-9_-]{8,100}$/.test(event.requestKey))throw fault('INVALID_ARGUMENT','请先在微信中允许这次订阅');
    const id='ng_'+hash(auth.user._id+':'+event.requestKey),fingerprint=hash(JSON.stringify({...p,templateId:event.templateId}));
    const result=await db.runTransaction(async tx=>{
      const user=await actor(auth,tx),source=await sourceFor(p,user,tx),existing=await doc('notification_jobs',id,tx);
      if(existing){if(existing.fingerprint!==fingerprint)throw fault('REQUEST_KEY_REUSED','订阅请求编号已用于其他记录');return existing.result;}
      const bank=Object.assign({},user.notificationSubscriptions||{}),key=slotKey(p.channel,p.recordType,p.recordId);
      for(const name of Object.keys(bank))if(name!==key && name!=='reviewQueue' && !credits(bank[name]))delete bank[name];
      if(!bank[key] && Object.keys(bank).length>=100)throw fault('SUBSCRIPTIONS_FULL','待提醒记录较多，请先处理已有记录');
      const old=bank[key],remaining=old && old.templateId===event.templateId?credits(old):0;
      bank[key]={channel:p.channel,recordType:p.recordType||null,recordId:p.recordId||null,templateId:event.templateId,remaining:p.channel==='reviewResult'?Math.max(remaining,1):Math.min(50,remaining+1),acceptedAt:db.serverDate()};
      await tc(tx,'users').doc(user._id).update({data:{notificationSubscriptions:bank}});
      let jobId='';
      if(source && source.lastResultNotificationJobId){const job=await doc('notification_jobs',source.lastResultNotificationJobId,tx);
        if(job && job.recipientUserId===user._id && job.recordId===p.recordId && job.recordType===p.recordType && ['waiting','blocked','failed'].includes(job.state)){
          jobId=job._id;await tc(tx,'notification_jobs').doc(jobId).update({data:{state:'ready',updatedAt:db.serverDate()}});
        }
      }
      const result={accepted:true,channel:p.channel,jobId};
      await tc(tx,'notification_jobs').add({data:{...queue.base(),_id:id,kind:'grant',ownerUserId:user._id,fingerprint,result}});
      return result;
    });
    if(result.jobId)await queue.safeFlush(result.jobId);
    const fresh=await actor(auth);
    const reply={accepted:true,channel:result.channel};
    if(p.channel==='reviewQueue'){const slot=(fresh.notificationSubscriptions||{}).reviewQueue;reply.subscribed=!!(ready(config,p.channel) && slot && slot.templateId===config.reviewQueue.templateId && credits(slot)>0);}
    return reply;
  }
  async function cancelQueue(event,auth){
    if(event.channel!=='reviewQueue' || typeof event.requestKey!=='string' || !/^[A-Za-z0-9_-]{8,100}$/.test(event.requestKey))throw fault('INVALID_ARGUMENT','关闭提醒请求无效');
    const p={channel:'reviewQueue'},id='nr_'+hash(auth.user._id+':'+event.requestKey);
    await db.runTransaction(async tx=>{
      const user=await actor(auth,tx);await sourceFor(p,user,tx);
      const existing=await doc('notification_jobs',id,tx);if(existing)return;
      const bank=Object.assign({},user.notificationSubscriptions||{});
      // Invalidate the old template binding too: a failed in-flight delivery
      // must not restore its consumed credit after the user has switched off.
      if(bank.reviewQueue)bank.reviewQueue=Object.assign({},bank.reviewQueue,{remaining:0,templateId:'',cancelledAt:db.serverDate()});
      await tc(tx,'users').doc(user._id).update({data:{notificationSubscriptions:bank}});
      await tc(tx,'notification_jobs').add({data:{...queue.base(),_id:id,kind:'subscription_cancel',ownerUserId:user._id,channel:'reviewQueue'}});
    });
    const fresh=await actor(auth);await sourceFor(p,fresh);
    const slot=(fresh.notificationSubscriptions||{}).reviewQueue;
    return {cancelled:true,channel:'reviewQueue',subscribed:!!(ready(config,'reviewQueue') && slot && slot.templateId===config.reviewQueue.templateId && credits(slot)>0)};
  }
  return {capabilities,grant,cancelQueue};
}
module.exports={createSubscriptions};
