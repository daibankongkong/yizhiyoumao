const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const draft = require('../miniprogram/utils/submission-draft');
const root = path.resolve(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));
function serviceHarness(wx, options = {}) {
  const module = { exports: {} }, calls = [], app = { globalData: { user: null } };
  let logins = 0;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/services/notifications.js'), 'utf8'), {
    module, exports: module.exports, wx, getApp: () => app, require(name) { return {
      '../config/env': { mode: options.mode || 'cloud' },
      './cloud': { call: async (...args) => { calls.push(args); return { enabled: true }; } },
      './auth': { login: async () => { logins++; app.globalData.user = { role: 'user' }; } }
    }[name]; }
  });
  return { service: module.exports, calls, get logins() { return logins; } };
}
function componentHarness(options = {}) {
  let definition;
  const api = { capabilities: async () => ({ enabled: true, templateId: 'test_template_abcdefghij', subscribed: false }),
    authorize: async () => true, recordSubscription: async () => ({ accepted: true }), ...options };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/components/subscription-prompt/index.js'), 'utf8'), {
    Component(value) { definition = value; }, require(name) { return { '../../services/notifications': api, '../../utils/submission-draft': draft }[name]; }
  });
  const component = { ...definition.methods, data: { ...structuredClone(definition.data), channel: 'reviewResult', recordType: 'photos', recordId: 'photo1' },
    setData(patch) { Object.assign(this.data, patch); } };
  definition.lifetimes.attached.call(component);
  return { component, definition, api };
}
test('微信授权在点击调用栈同步打开，提前加载模板；登录与云端登记不会抢走用户手势', async () => {
  let requested = 0;
  const h = serviceHarness({ requestSubscribeMessage(options) { requested++; options.success({ [options.tmplIds[0]]: 'accept' }); } });
  await h.service.capabilities({ channel: 'reviewResult', recordType: 'photos', recordId: 'photo1' });
  assert.equal(h.logins, 1); assert.equal(h.calls[0][0], 'notifications');
  const authorization = h.service.authorize('test_template_abcdefghij');
  assert.equal(requested, 1); assert.equal(h.calls.length, 1);
  assert.equal(await authorization, true);
});
test('拒绝订阅、微信不支持或演示模式不会写入授权或影响投稿', async () => {
  const denied = serviceHarness({ requestSubscribeMessage(options) { options.success({ [options.tmplIds[0]]: 'reject' }); } });
  assert.equal(await denied.service.authorize('test_template_abcdefghij'), false); assert.equal(denied.calls.length, 0);
  await assert.rejects(serviceHarness({}).service.authorize('test_template_abcdefghij'), /当前微信版本/);
  const demo = serviceHarness({}, { mode: 'demo' });
  assert.equal((await demo.service.capabilities({ channel: 'reviewQueue' })).enabled, false); assert.equal(demo.calls.length, 0);
  let grants = 0;
  const h = componentHarness({ authorize: async () => false, recordSubscription: async () => { grants++; } }); await tick(); await h.component.subscribe();
  assert.equal(grants, 0); assert.equal(h.component.data.subscribed, false); assert.match(h.component.data.note, /未订阅/);
});
test('微信已接受而云端登记回执丢失时，重试同一请求号，不再弹第二次授权', async () => {
  let requests = 0, grants = 0; const payloads = [];
  const h = componentHarness({ authorize() { requests++; return Promise.resolve(true); }, recordSubscription: async payload => {
    payloads.push(payload); if (++grants === 1) throw new Error('lost response'); return { accepted: true };
  } }); await tick();
  await h.component.subscribe(); assert.equal(h.component.data.retryGrant, true); assert.equal(h.component.data.busy, false);
  await h.component.subscribe(); assert.equal(requests, 1); assert.equal(grants, 2);
  assert.equal(payloads[0].requestKey, payloads[1].requestKey);
  assert.equal(payloads[0].recordId, 'photo1'); assert.equal(h.component.data.subscribed, true);
  await h.component.subscribe(); assert.equal(grants, 2);
});
test('模板未配置或记录不存在时不出现可触发授权的入口；迟到响应不能串到另一条记录', async () => {
  let requests = 0;
  const disabled = componentHarness({ capabilities: async () => ({ enabled: false }), authorize: async () => { requests++; return true; } });
  await tick(); await disabled.component.subscribe(); assert.equal(requests, 0); assert.match(disabled.component.data.note, /暂未开放/);
  let resolve;
  const h = componentHarness({ capabilities: () => new Promise(done => { resolve = done; }) });
  h.component.data.recordId = ''; h.definition.observers['channel,recordType,recordId'].call(h.component);
  resolve({ enabled: true, templateId: 'old' }); await tick();
  assert.equal(h.component.data.enabled, false); assert.equal(h.component.data.loading, false);
  assert.match(h.component.data.note, /我的/);
});
test('离开页面后的授权回调仍可登记原记录，但不更新已卸载组件', async () => {
  let complete, writes = 0;
  const h = componentHarness({ authorize: () => new Promise(resolve => { complete = resolve; }), recordSubscription: async payload => { writes++; assert.equal(payload.recordId, 'photo1'); return { accepted: true }; } });
  await tick(); const working = h.component.subscribe(); h.definition.lifetimes.detached.call(h.component);
  const before = structuredClone(h.component.data); complete(true); await working;
  assert.equal(writes, 1); assert.deepEqual(h.component.data, before);
});

test('队列开关立即请求微信授权，拒绝或登记失败不点亮，重试复用授权',async()=>{
 let requests=0,grants=0;const h=componentHarness({authorize:()=>{requests++;return Promise.resolve(false);}});await tick();h.component.data.channel='reviewQueue';await h.component.load();
 h.component.syncSwitch({detail:{value:true}});assert.equal(h.component.data.switchChecked,false);const denied=h.component.toggleSubscription();assert.equal(requests,1);await denied;assert.equal(h.component.data.switchChecked,false);
 h.api.authorize=()=>{requests++;return Promise.resolve(true);};h.api.recordSubscription=async()=>{if(++grants===1)throw new Error('network');return{accepted:true,subscribed:true};};
 await h.component.toggleSubscription();assert.equal(h.component.data.switchChecked,false);assert.equal(h.component.data.retryGrant,true);await h.component.toggleSubscription();assert.equal(requests,2);assert.equal(grants,2);assert.equal(h.component.data.switchChecked,true);
});
test('关闭开关等待服务端确认，结果不明保留状态并沿用原关闭请求，失败恢复真实状态',async()=>{
 const payloads=[];let fail=true;const h=componentHarness({capabilities:async()=>({enabled:true,templateId:'test_template_abcdefghij',subscribed:true}),cancelQueueSubscription:async p=>{payloads.push(p);if(fail)throw new Error('timeout');return{cancelled:true,subscribed:false};}});h.component.data.channel='reviewQueue';await h.component.load();
 h.component.syncSwitch({detail:{value:false}});assert.equal(h.component.data.switchChecked,true);await h.component.toggleSubscription();assert.equal(h.component.data.subscribed,true);assert.equal(h.component.data.switchChecked,true);assert.match(h.component.data.error,/尚未确认/);
 fail=false;await h.component.toggleSubscription();assert.equal(payloads[0].requestKey,payloads[1].requestKey);assert.equal(h.component.data.switchChecked,false);assert.equal(h.component.data.subscribed,false);
});
test('授权回执显示真实订阅余额，授权已被使用时不虚假点亮开关',async()=>{
 const h=componentHarness({recordSubscription:async()=>({accepted:true,subscribed:false})});await tick();await h.component.subscribe();assert.equal(h.component.data.subscribed,false);assert.equal(h.component.data.switchChecked,false);assert.match(h.component.data.note,/没有未使用/);
});
