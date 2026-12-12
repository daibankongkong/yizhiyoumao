const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createStore } = require('./helpers/transaction-store');
const { EXPECTED_APP_ID } = require('../cloud-shared/collections');
const { createNotifications, submissionId, resultId, slotKey } = require('../cloud-shared/notification-queue');
const { createSubscriptions } = require('../cloud-shared/notification-subscriptions');
const { validTemplate, content, page: messagePage } = require('../cloud-shared/notification-data');
// 仅为单元测试的假模板，不会调用微信、读取凭据或给真实用户发消息。
const config = {
  enabled: true, miniprogramState: 'formal',
  reviewResult: { templateId: 'test_result_template_abcdefghijk', fields: { thing1: 'recordType', phrase2: 'result', time3: 'eventTime', thing4: 'summary' } },
  reviewQueue: { templateId: 'test_queue_template_abcdefghijk', fields: { thing1: 'recordType', phrase2: 'result', time3: 'eventTime' } }
};
const user = (id, role = 'user', permissions = []) => ({ _id: id, _openid: 'openid_' + id, appId: EXPECTED_APP_ID, role, permissions, status: 'active', deletedAt: null });
const context = (recordId = 'photo1', recordType = 'photos') => ({ channel: 'reviewResult', recordId, recordType });
function harness(options = {}) {
  const h = createStore({ users: [user('owner'), user('reviewer', 'volunteer', ['photo.review']), user('super', 'super_volunteer')],
    cat_photos: [{ _id: 'photo1', ownerUserId: 'owner', status: 'pending', deletedAt: null, submittedAt: new Date('2026-10-18T01:02:00Z'), description: 'PRIVATE DESCRIPTION', privateFileId: 'PRIVATE PHOTO' }],
    new_cat_reports: [], observations: [], notification_jobs: [], review_logs: [], ...options.seed }, { userId: 'owner', openid: 'openid_owner', appid: EXPECTED_APP_ID });
  h.sent = [];
  h.runtime.cloud = { openapi: { subscribeMessage: { async send(payload) { h.sent.push(payload); return options.send ? options.send(payload, h) : { errCode: 0 }; } } } };
  h.queue = createNotifications(h.runtime, options.config || structuredClone(config));
  h.subscriptions = createSubscriptions(h.runtime, h.queue);
  h.actor = id => { const value = h.state.users.find(u => u._id === id); return { user: structuredClone(value), identity: { userId: id, openid: value._openid, appid: value.appId } }; };
  h.grant = (id, p = context(), key = 'subscribe_12345') => h.subscriptions.grant({ ...p, accepted: true, templateId: config[p.channel].templateId, requestKey: key }, h.actor(id));
  h.enqueue = () => h.runtime.db.runTransaction(tx => h.queue.enqueueSubmission(tx, 'photos', h.state.cat_photos[0]));
  h.review = (status = 'approved') => h.runtime.db.runTransaction(async tx => {
    const changes = { status, reviewVersion: 1, reviewedAt: new Date('2026-10-18T03:04:00Z') };
    const source = structuredClone(h.state.cat_photos[0]);
    await h.queue.tc(tx, 'cat_photos').doc(source._id).update({ data: changes });
    await h.queue.tc(tx, 'review_logs').add({ data: { _id: 'review1', targetType: 'photo', targetId: source._id, ownerUserId: source.ownerUserId, toStatus: status, version: 1, deletedAt: null } });
    return h.queue.enqueueResult(tx, 'photos', source, changes, 'review1');
  });
  return h;
}
test('关闭时不读写通知集合、不发送消息，缺少真实模板不会被视为就绪', async () => {
  const h = harness({ config: { ...require('../cloud-shared/notification-config'), enabled: false } });
  assert.equal(await h.enqueue(), null);
  assert.equal(await h.review(), null);
  assert.deepEqual(await h.queue.drain(), { enabled: false, processed: 0 });
  assert.equal(h.state.notification_jobs.length, 0);
  assert.equal(h.sent.length, 0);
  const capability = await h.subscriptions.capabilities(context(), h.actor('owner'));
  assert.equal(capability.enabled, false); assert.equal(capability.templateId, '');
  await assert.rejects(h.grant('owner'), e => e.businessCode === 'NOTIFICATIONS_NOT_READY');
  for (const value of [{ templateId: '' }, { templateId: config.reviewResult.templateId, fields: { thing1: 'privateFileId', phrase2: 'result' } }, { templateId: config.reviewResult.templateId, fields: { thing1: 'summary' } }]) assert.equal(validTemplate(value), false);
});
test('授权登记只能关联本人投稿；伪造接收人、OPENID、角色均不改变云端接收人', async () => {
  const h = harness();
  await assert.rejects(h.grant('reviewer'), e => e.businessCode === 'NOT_FOUND');
  await assert.rejects(h.grant('owner', { channel: 'reviewQueue' }), e => e.businessCode === 'FORBIDDEN');
  await assert.rejects(h.subscriptions.grant({ ...context(), accepted: false, templateId: config.reviewResult.templateId, requestKey: 'subscribe_false' }, h.actor('owner')), e => e.businessCode === 'INVALID_ARGUMENT');
  await assert.rejects(h.subscriptions.grant({ ...context(), accepted: true, templateId: config.reviewResult.templateId, requestKey: ['subscribe_array'] }, h.actor('owner')), e => e.businessCode === 'INVALID_ARGUMENT');
  await h.subscriptions.grant({ ...context(), accepted: true, templateId: config.reviewResult.templateId, requestKey: 'subscribe_own_01', recipientUserId: 'reviewer', openid: 'attacker', role: 'super_volunteer' }, h.actor('owner'));
  const id = await h.review(); await h.queue.safeFlush(id);
  assert.equal(h.sent.length, 1); assert.equal(h.sent[0].touser, 'openid_owner');
  assert.equal(h.sent[0].page, 'pages/my-uploads/index?type=photos&id=photo1');
  assert.ok(!JSON.stringify(h.sent[0]).includes('PRIVATE'));
});
test('审核通知按记录类型直达私有详情，格式有误时打开相应的记录列表', () => {
  for (const recordType of ['photos', 'newCats']) {
    assert.equal(messagePage({ channel:'reviewResult', recordType, recordId:'record-1' }), `pages/my-uploads/index?type=${recordType}&id=record-1`);
  }
  assert.equal(messagePage({ channel:'reviewResult', recordType:'observations', recordId:'record-1' }), 'pages/my-observations/index?id=record-1');
  assert.equal(messagePage({ channel:'reviewResult', recordType:'observations', recordId:'invalid&query=1' }), 'pages/my-observations/index');
  assert.equal(messagePage({ channel:'reviewResult', recordType:'constructor', recordId:'record-1' }), 'pages/my-uploads/index');
  assert.equal(messagePage({ channel:'reviewQueue', recordType:'photos', recordId:'record-1' }), 'pages/volunteer-center/index');
});
test('授权回执幂等，同一个请求号不能转移到另一条记录', async () => {
  const h = harness();
  await h.grant('reviewer', { channel: 'reviewQueue' }); await h.grant('reviewer', { channel: 'reviewQueue' });
  assert.equal(h.state.users[1].notificationSubscriptions.reviewQueue.remaining, 1);
  assert.equal(h.state.notification_jobs.filter(j => j.kind === 'grant').length, 1);
  h.state.cat_photos.push({ ...h.state.cat_photos[0], _id: 'photo2' });
  await h.grant('owner');
  await assert.rejects(h.grant('owner', context('photo2')), e => e.businessCode === 'REQUEST_KEY_REUSED');
});
test('未订阅的审核结果等待授权；审核完成后订阅能恢复同一任务并只发一次', async () => {
  const h = harness(), id = await h.review('rejected');
  await h.queue.safeFlush(id); assert.equal(h.sent.length, 0);
  assert.equal(h.state.notification_jobs.find(j => j._id === id).state, 'waiting');
  await h.grant('owner'); await h.grant('owner'); await h.queue.safeFlush(id);
  assert.equal(h.sent.length, 1); assert.equal(h.sent[0].data.phrase2.value, '审核未通过');
  assert.equal(h.sent[0].data.time3.value, '2026-10-18 11:04');
  const capability = await h.subscriptions.capabilities(context(), h.actor('owner'));
  assert.equal(capability.subscribed, true); assert.equal(capability.deliveryState, 'sent');
});
test('授权和审核结果按具体投稿隔离；未经审核的记录不能发出审核结果', async () => {
  const h = harness(); h.state.cat_photos.push({ ...h.state.cat_photos[0], _id: 'photo2' });
  await h.grant('owner', context('photo2'));
  const id = await h.review(); await h.queue.safeFlush(id);
  assert.equal(h.sent.length, 0);
  assert.equal(h.state.users[0].notificationSubscriptions[slotKey('reviewResult', 'photos', 'photo2')].remaining, 1);
  await h.grant('owner', context(), 'subscribe_second'); assert.equal(h.sent.length, 1);
});
test('待审核提醒仅发给已订阅且具有对应审核权限的其他志愿者', async () => {
  const h = harness();
  h.state.users.push(user('noPermission', 'volunteer', ['location.edit']), user('noConsent', 'volunteer', ['photo.review']), user('suspended', 'volunteer', ['photo.review']));
  h.state.users[0].role = 'super_volunteer';
  for (const who of ['owner', 'reviewer', 'super', 'suspended']) await h.grant(who, { channel: 'reviewQueue' }, 'subscribe_' + who);
  h.state.users.find(u => u._id === 'suspended').status = 'suspended';
  h.state.users.find(u => u._id === 'noPermission').notificationSubscriptions = { reviewQueue: { templateId: config.reviewQueue.templateId, remaining: 1 } };
  const id = await h.enqueue(); await h.enqueue(); await h.queue.safeFlush(id); await h.queue.safeFlush(id); await h.queue.drain();
  assert.deepEqual(h.sent.map(m => m.touser).sort(), ['openid_reviewer', 'openid_super']);
  assert.ok(h.sent.every(m => m.page === 'pages/volunteer-center/index' && m.data.phrase2.value === '待审核'));
  assert.equal(h.state.notification_jobs.filter(j => j.kind === 'broadcast').length, 1);
});
test('发送前重新核对账号和审核日志，权限撤回或审核依据失配会停止发送', async () => {
  const h = harness(); await h.grant('owner'); const id = await h.review();
  h.state.review_logs[0].version = 2; await h.queue.safeFlush(id);
  assert.equal(h.sent.length, 0); assert.equal(h.state.notification_jobs.find(j => j._id === id).state, 'skipped');
  const revoked = harness(); await revoked.grant('reviewer', { channel: 'reviewQueue' });
  const root = await revoked.enqueue();
  revoked.state.users[1].permissions = [];
  await revoked.queue.safeFlush(root); assert.equal(revoked.sent.length, 0);
});
test('投递并发只消费一次授权；投稿与审核事务回滚不会留下待发任务', async () => {
  const h = harness(); await h.grant('owner'); const id = await h.review();
  await Promise.all([h.queue.safeFlush(id), h.queue.safeFlush(id), h.queue.drain()]);
  assert.equal(h.sent.length, 1);
  assert.equal(h.state.users[0].notificationSubscriptions[slotKey('reviewResult', 'photos', 'photo1')].remaining, 0);
  const rollback = harness(); rollback.failNextCommit(); await assert.rejects(rollback.enqueue());
  assert.equal(rollback.state.notification_jobs.length, 0);
  rollback.failNextCommit(); await assert.rejects(rollback.review());
  assert.equal(rollback.state.cat_photos[0].status, 'pending'); assert.equal(rollback.state.review_logs.length, 0); assert.equal(rollback.state.notification_jobs.length, 0);
});
test('微信拒绝授权时清空登记次数，网络结果不明时保留不明状态并避免重复消息', async () => {
  for (const [failure, state] of [[{ errCode: 43101 }, 'blocked'], [new Error('network timeout'), 'uncertain'], [{ errCode: 47003 }, 'failed']]) {
    const h = harness({ send: async () => { throw failure; } });
    await h.grant('owner'); const id = await h.review();
    await h.queue.safeFlush(id); await h.queue.safeFlush(id); await h.queue.drain();
    assert.equal(h.sent.length, 1);
    assert.equal(h.state.notification_jobs.find(j => j._id === id).state, state);
    assert.equal(h.state.cat_photos[0].status, 'approved');
    if (state === 'uncertain') assert.equal(h.state.users[0].notificationSubscriptions[slotKey('reviewResult', 'photos', 'photo1')].remaining, 0);
  }
});
test('租约中断记为结果不明；明确的短暂微信故障可在次数上限内重试', async () => {
  const h = harness({ send: async () => ({ errCode: -1 }) }); await h.grant('owner'); const id = await h.review(); await h.queue.safeFlush(id);
  const row = h.state.notification_jobs.find(j => j._id === id); row.updatedAt = new Date(0);
  await h.queue.drain(); assert.equal(h.sent.length, 2);
  const current = h.state.notification_jobs.find(j => j._id === id);
  current.state = 'sending'; current.leaseUntil = new Date(0); current.attemptToken = 'interrupted';
  await h.queue.drain(); assert.equal(h.state.notification_jobs.find(j => j._id === id).state, 'uncertain');
  assert.equal(h.sent.length, 2);
});
test('新猫和观察记录使用相同审核提醒结构，推送只包含固定摘要', () => {
  for (const type of ['newCats', 'observations']) {
    const data = content(config, { channel: 'reviewResult', recordType: type, decision: 'approved' }, { reviewedAt: new Date(), description: 'PRIVATE', contact: 'PRIVATE' });
    assert.equal(data.phrase2.value, '审核通过'); assert.ok(!JSON.stringify(data).includes('PRIVATE'));
    assert.ok(Object.values(data).every(item => Array.from(item.value).length <= 20));
  }
  assert.notEqual(submissionId('photos', 'a'), submissionId('newCats', 'a'));
  assert.notEqual(resultId('photos', 'a', 1), resultId('photos', 'a', 2));
});
test('客户端伪造 Timer 参数不会运行定时发送，普通用户不能调用 drain', async () => {
  let wxContext = { OPENID: 'real-user' }, drainCalls = 0;
  const runtime = { cloud: { getWXContext: () => wxContext }, currentUser: async () => ({ user: user('owner') }),
    fault: (code, message) => Object.assign(new Error(message), { businessCode: code }), policy: { can: () => false }, endpoint: (_name, handler) => handler };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../cloudfunctions/yzym_notifications/index.js'), 'utf8'), { module, exports: module.exports,
    require(name) { return { './lib/runtime': runtime, './lib/notification-queue': { createNotifications: () => ({ drain: async () => { drainCalls++; return {}; } }) }, './lib/notification-subscriptions': { createSubscriptions: () => ({}) } }[name]; } });
  await assert.rejects(module.exports.main({ Type: 'Timer', TriggerName: 'notification-retry' }), e => e.businessCode === 'INVALID_ACTION');
  await assert.rejects(module.exports.main({ action: 'drain' }), e => e.businessCode === 'FORBIDDEN');
  assert.equal(drainCalls, 0);
  wxContext = {}; await module.exports.main({ Type: 'Timer', TriggerName: 'notification-retry' }); assert.equal(drainCalls, 1);
});

test('超过一页的志愿者逐批扇出，任务接续完整且每人只收到一次', async () => {
  const h = harness();
  for (let i = 0; i < 23; i++) h.state.users.push({ ...user('v' + String(i).padStart(2, '0'), 'volunteer', ['photo.review']), notificationSubscriptions: { reviewQueue: { templateId: config.reviewQueue.templateId, remaining: 1 } } });
  const id = await h.enqueue(); await h.queue.safeFlush(id);
  assert.equal(h.sent.length, 1, '投稿回执不等待逐个通知全部志愿者');
  for (let i = 0; i < 5; i++) await h.queue.drain();
  assert.equal(h.sent.length, 23); assert.equal(new Set(h.sent.map(m => m.touser)).size, 23);
  assert.equal(h.state.notification_jobs.find(j => j._id === id).state, 'expanded');
});

test('永久失败不阻塞临时故障重试，已达次数上限的任务退出自动重试扫描', async () => {
  const h = harness({ send: async () => ({ errCode: -1 }) }); await h.grant('owner'); const id = await h.review(); await h.queue.safeFlush(id);
  for (let i = 0; i < 15; i++) h.state.notification_jobs.unshift({ _id: 'permanent_' + i, kind: 'delivery', state: 'failed', deletedAt: null, lastErrorCode: 47003, retryable: false, updatedAt: new Date(0) });
  for (let i = 0; i < 3; i++) { h.state.notification_jobs.find(j => j._id === id).updatedAt = new Date(0); await h.queue.drain(); }
  assert.equal(h.sent.length, 3); assert.equal(h.state.notification_jobs.find(j => j._id === id).retryable, false);
});

test('用户截图的审核结果和工作待办模板字段：日期含秒，数量仅指本次一条事项',()=>{
 const actualFields=require('../cloud-shared/notification-config');
 const templates={reviewResult:{...actualFields.reviewResult,templateId:'test_result_template_abcdefghijk'},reviewQueue:{...actualFields.reviewQueue,templateId:'test_queue_template_abcdefghijk'}};
 assert.equal(validTemplate(templates.reviewResult),true);assert.equal(validTemplate(templates.reviewQueue),true);
 const at=new Date('2026-10-23T10:20:35Z');
 for(const type of ['photos','newCats','observations']){
  const result=content(templates,{channel:'reviewResult',recordType:type,decision:'approved'},{reviewedAt:at,description:'PRIVATE USER TEXT'});
  assert.equal(result.phrase1.value,'审核通过');assert.equal(result.date3.value,'2026-10-23 18:20:35');assert.ok(result.thing2.value.length);assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  const queue=content(templates,{channel:'reviewQueue',recordType:type},{submittedAt:at,privateFileId:'PRIVATE FILE'});
  assert.equal(queue.number7.value,'1');assert.match(queue.thing14.value,/本次1条/);assert.equal(queue.time3.value,'2026-10-23 18:20');assert.ok(Array.from(queue.thing14.value).length<=20);assert.ok(!JSON.stringify(queue).includes('PRIVATE'));
 }
 assert.equal(validTemplate({templateId:templates.reviewQueue.templateId,fields:{thing14:'taskSummary',number7:'remaining'}}),false);
 assert.equal(validTemplate({templateId:templates.reviewResult.templateId,fields:{phrase1:'result',date3:'description'}}),false);
});

test('关闭新投稿提醒只修改本人队列授权，重复关闭不重复写入，后续新授权仍可订阅',async()=>{
 const h=harness();await h.grant('reviewer',{channel:'reviewQueue'},'grant_queue_before');await h.grant('owner',context(),'grant_result_keep');
 const event={channel:'reviewQueue',requestKey:'cancel_queue_once',userId:'owner'};
 const result=await h.subscriptions.cancelQueue(event,h.actor('reviewer'));assert.equal(result.cancelled,true);assert.equal(result.subscribed,false);assert.equal((await h.subscriptions.capabilities({channel:'reviewQueue'},h.actor('reviewer'))).subscribed,false);
 assert.equal(h.state.users[0].notificationSubscriptions[slotKey('reviewResult','photos','photo1')].remaining,1);
 await h.subscriptions.cancelQueue(event,h.actor('reviewer'));assert.equal(h.state.notification_jobs.filter(j=>j.kind==='subscription_cancel').length,1);
 const id=await h.enqueue();await h.queue.safeFlush(id);assert.equal(h.sent.length,0);
 await h.grant('reviewer',{channel:'reviewQueue'},'grant_queue_after');assert.equal((await h.subscriptions.capabilities({channel:'reviewQueue'},h.actor('reviewer'))).subscribed,true);
 const retry=await h.subscriptions.cancelQueue(event,h.actor('reviewer'));assert.equal(retry.subscribed,true);assert.equal(h.state.users[1].notificationSubscriptions.reviewQueue.remaining,1);
});
test('关闭队列订阅重新检查身份与审核权限，不允许用此操作关闭审核结果提醒',async()=>{
 const h=harness();await assert.rejects(h.subscriptions.cancelQueue({channel:'reviewQueue',requestKey:'cancel_no_permission'},h.actor('owner')));
 await assert.rejects(h.subscriptions.cancelQueue({channel:'reviewResult',requestKey:'cancel_wrong_channel'},h.actor('reviewer')));
 await h.grant('reviewer',{channel:'reviewQueue'},'grant_revoked');const auth=h.actor('reviewer');h.state.users[1].permissions=[];
 await assert.rejects(h.subscriptions.cancelQueue({channel:'reviewQueue',requestKey:'cancel_after_revoke'},auth));assert.equal(h.state.users[1].notificationSubscriptions.reviewQueue.remaining,1);
});
test('已关闭提醒后，失败的在途投递不会退回旧授权，重试旧授权登记不会重新开启',async()=>{
 let finishSend;const h=harness({send:()=>new Promise(resolve=>{finishSend=resolve;})});await h.grant('reviewer',{channel:'reviewQueue'},'grant_inflight_once');
 const id=await h.enqueue();const sending=h.queue.safeFlush(id);await new Promise(setImmediate);assert.equal(typeof finishSend,'function');
 await h.subscriptions.cancelQueue({channel:'reviewQueue',requestKey:'cancel_inflight_once'},h.actor('reviewer'));finishSend({errCode:-1});await sending;
 assert.equal(h.state.users[1].notificationSubscriptions.reviewQueue.remaining,0);
 const original=await h.grant('reviewer',{channel:'reviewQueue'},'grant_inflight_once');assert.equal(original.accepted,true);assert.equal(original.subscribed,false);assert.equal(h.state.users[1].notificationSubscriptions.reviewQueue.remaining,0);
});
