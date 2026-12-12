const runtime=require('./lib/runtime');
const queue=require('./lib/notification-queue').createNotifications(runtime);
const subscriptions=require('./lib/notification-subscriptions').createSubscriptions(runtime,queue);
const endpoint=runtime.endpoint('notifications',async(event,context)=>{
  const wxContext=runtime.cloud.getWXContext();
  // 小程序调用必定有可信 OPENID，不能靠伪造 Timer 参数绕过身份验证。
  if(!wxContext.OPENID && event.Type==='Timer' && event.TriggerName==='notification-retry')return queue.drain();
  const auth=await runtime.currentUser();
  if(event.action==='capabilities')return subscriptions.capabilities(event,auth);
  if(event.action==='recordSubscription')return subscriptions.grant(event,auth);
  if(event.action==='cancelQueueSubscription')return subscriptions.cancelQueue(event,auth);
  if(event.action==='drain'){
    if(auth.user.role!=='super_volunteer' || !runtime.policy.can(auth.user,'permission.assign'))throw runtime.fault('FORBIDDEN','需要超级志愿者权限');
    return queue.drain();
  }
  throw runtime.fault('INVALID_ACTION','不支持此消息提醒操作');
});
exports.main=(event,context)=>endpoint(event||{},context);
