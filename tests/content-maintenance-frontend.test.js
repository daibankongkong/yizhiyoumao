const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const review = require('../miniprogram/services/review');
const PRIVATE_ERRORS = ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH'];
const event = { currentTarget: { dataset: { id: 'photo_one', index: 0 } } };
const fault = code => Object.assign(new Error(code), { code });
function harness() {
  let page, confirm = true; const writes = [], source = { id: 'photo_one', type: 'photos', status: 'approved', reviewVersion: 1, imageCount: 1 };
  const cap = { capabilities: async () => ({ role: 'volunteer', permissions: ['photo.review', 'observation.review'] }), mutationKey: review.mutationKey };
  const receipt = { id: source.id, type: source.type, status: 'withdrawn', reviewVersion: 2, reviewLogId: 'cw_' + 'a'.repeat(64), verified: true };
  const service = { PRIVATE_ERRORS, list: async () => ({ items: [structuredClone(source)], nextCursor: null }), get: async () => structuredClone(source), withdraw: async p => { writes.push(structuredClone(p)); return receipt; }, confirm: async () => receipt, cleanup: async () => ({ photoCleanupPending: false }) };
  const wx = { showModal: async () => ({ confirm }), stopPullDownRefresh() {} };
  const modules = { '../../services/catalog': {listCats:async()=>[{_id:'cat_two',name:'橘子'}]}, '../../services/review': cap, '../../services/content-maintenance': service, '../../services/private-preview': { cleanup() {} }, '../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft': require('../miniprogram/utils/submission-draft'), '../../utils/dates': require('../miniprogram/utils/dates') };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/content-maintain/index.js'), 'utf8'), { Page: p => page = p, require: p => modules[p], wx });
  page.data = structuredClone(page.data); page.setData = function(patch) { for (const [key, value] of Object.entries(patch)) { const keys = key.split('.'); let target = this.data; for (const k of keys.slice(0, -1)) target = target[k]; target[keys.at(-1)] = value; } }; page.onLoad();
  return { page, cap, service, writes, receipt, wx, cancel() { confirm = false; } };
}
async function prepared() { const h = harness(); await h.page.onShow(); await h.page.open(event); h.page.reasonChanged({ detail: { value: '信息需更正' } }); h.page.confirmSafety({ detail: { value: ['withdraw'] } }); return h; }
test('维护入口依实际审核权限决定分类，普通用户不读取私有列表', async () => {
  const h = harness(); let reads = 0; h.service.list = async () => { reads++; return { items: [] }; }; h.cap.capabilities = async () => ({ role: 'user', permissions: ['photo.review'] }); await h.page.onShow(); assert.equal(reads, 0); assert.equal(h.page.data.allowed, false);
  h.cap.capabilities = async () => ({ role: 'volunteer', permissions: ['observation.review'] }); await h.page.onShow(); assert.equal(h.page.data.type, 'observations'); assert.equal(h.page.data.tabs.length, 1);
});
test('原因、勾选和二次确认必需，取消不写入，双击仅提交一次', async () => {
  const h = await prepared(); h.page.setData({ confirmed: false }); await h.page.withdraw(); assert.equal(h.writes.length, 0); h.page.setData({ confirmed: true }); h.cancel(); await h.page.withdraw(); assert.equal(h.writes.length, 0); assert.equal(h.page.data.detail.id, 'photo_one');
  const yes = await prepared(); await Promise.all([yes.page.withdraw(), yes.page.withdraw()]); assert.equal(yes.writes.length, 1); assert.equal(yes.page.data.result.verified, true);
});
test('结果未确认锁住修改，只读重试沿用原请求并在核验后显示成功', async () => {
  const h = await prepared(); h.service.withdraw = async p => { h.writes.push(structuredClone(p)); throw fault('SAVE_VERIFICATION_PENDING'); }; await h.page.withdraw(); const key = h.writes[0].requestKey;
  assert.equal(h.page.data.pending, true); assert.equal(h.page.data.result, null); h.page.reasonChanged({ detail: { value: '新原因' } }); await h.page.withdraw(); assert.equal(h.writes.length, 1); assert.equal(h.page.data.reason, '信息需更正');
  let reads = 0; h.service.confirm = async p => { reads++; assert.equal(p.requestKey, key); return h.receipt; }; await Promise.all([h.page.verify(), h.page.verify()]); assert.equal(reads, 1); assert.equal(h.page.data.pending, false); assert.equal(h.page.data.result.verified, true);
});
test('无审计记录才解锁，撤权清除待核验载荷和私有内容', async () => {
  const h = await prepared(); h.service.withdraw = async () => { throw fault('SAVE_VERIFICATION_PENDING'); }; await h.page.withdraw(); h.service.confirm = async () => { throw fault('SAVE_NOT_CONFIRMED'); }; await h.page.verify(); assert.equal(h.page.data.pending, false); assert.equal(h.page._pendingPayload, null);
  await h.page.withdraw(); h.service.confirm = async () => { throw fault('FORBIDDEN'); }; await h.page.verify(); assert.equal(h.page.data.allowed, false); assert.equal(h.page.data.detail, null); assert.equal(h.page.data.items.length, 0); assert.equal(h.page._pendingPayload, null);
});
test('页面隐藏清空私有详情并忽略迟到图片，版本冲突要求重读', async () => {
  const h = await prepared(); let resolve; h.cap.reviewImage = () => new Promise(r => resolve = r); const job = h.page.preview(event); h.page.onHide(); resolve('/tmp/private.jpg'); await job; assert.equal(h.page.data.privatePreviewPath, ''); assert.equal(h.page.data.items.length, 0);
  const conflict = await prepared(); conflict.service.withdraw = async () => { throw fault('VERSION_CONFLICT'); }; await conflict.page.withdraw(); assert.equal(conflict.page.data.detail, null); assert.equal(conflict.page.data.pending, false);
});
function serviceHarness(call) { let api; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/services/content-maintenance.js'), 'utf8'), { module: { get exports() { return api; }, set exports(value) { api = value; } }, require: p => p === './cloud' ? { call } : { ensureProfile: async () => {} } }); return api; }
const payload = { id: 'photo_one', type: 'photos', expectedVersion: 1 };
const result = { ...payload, status: 'withdrawn', reviewVersion: 2, reviewLogId: 'cw_' + 'a'.repeat(64), verified: true };
test('服务写入后必须再核验，缺失或错误回执不报告成功', async () => {
  const actions = []; const api = serviceHarness(async (_, p) => { actions.push(p.action); return result; }); assert.equal((await api.withdraw(payload)).verified, true); assert.deepEqual(actions, ['withdrawPublishedContent', 'confirmContentWithdrawal']);
  for (const bad of [null, { ...result, reviewVersion: 8 }, { ...result, reviewLogId: 'fake' }]) await assert.rejects(serviceHarness(async () => bad).withdraw(payload), e => e.code === 'SAVE_VERIFICATION_PENDING');
  await assert.rejects(serviceHarness(async (_, p) => p.action.startsWith('confirm') ? { ...result, verified: false } : result).withdraw(payload), e => e.code === 'SAVE_VERIFICATION_PENDING');
});
test('服务明确拒绝与网络未知结果分别处理，只读核验不会重写', async () => {
  for (const code of ['FORBIDDEN', 'VERSION_CONFLICT', 'INVALID_PUBLIC_REFERENCE']) await assert.rejects(serviceHarness(async () => { throw fault(code); }).withdraw(payload), e => e.code === code);
  await assert.rejects(serviceHarness(async () => { throw new Error('timeout'); }).withdraw(payload), e => e.code === 'SAVE_VERIFICATION_PENDING');
  const actions = []; await serviceHarness(async (_, p) => { actions.push(p.action); return result; }).confirm(payload); assert.deepEqual(actions, ['confirmContentWithdrawal']);
});

test('照片移动必须选目标且确认，未知结果只读核验移动审计并保持已通过状态', async()=>{
 const h=await prepared();h.service.reassign=async p=>{h.writes.push(structuredClone(p));throw fault('SAVE_VERIFICATION_PENDING');};
 await h.page.changeOperation({currentTarget:{dataset:{operation:'move'}}});await h.page.move();assert.equal(h.writes.length,0);
 h.page.chooseTarget({detail:{value:1}});h.page.confirmSafety({detail:{value:['withdraw']}});await h.page.move();assert.equal(h.writes.length,1);assert.equal(h.writes[0].targetCatId,'cat_two');assert.equal(h.page.data.pending,true);
 h.service.confirmReassignment=async p=>({...p,status:'approved',type:'photos',catId:p.targetCatId,reviewVersion:2,reviewLogId:'pm_'+'a'.repeat(64),verified:true});
 h.service.confirm=async()=>{throw Error('不得核对成撤回');};await h.page.verify();assert.equal(h.page.data.status,'approved');assert.match(h.page.data.success,/移动已核验/);assert.equal(h.page.data.pending,false);
});
test('移动服务校验目标、版本和独立审计，缺失回执保留核验状态',async()=>{
 const p={...payload,targetCatId:'cat_two'},r={...result,status:'approved',catId:'cat_two',reviewLogId:'pm_'+'b'.repeat(64)};
 const actions=[];const api=serviceHarness(async(_,event)=>{actions.push(event.action);return r;});assert.equal((await api.reassign(p)).verified,true);assert.deepEqual(actions,['reassignPhoto','confirmPhotoReassignment']);
 for(const bad of [{...r,catId:'other'},{...r,reviewLogId:'cw_'+'b'.repeat(64)},null])await assert.rejects(serviceHarness(async()=>bad).reassign(p),e=>e.code==='SAVE_VERIFICATION_PENDING');
});
test('移动核验确认已有后续版本时解除等待，要求重读而不重复写入',async()=>{
 const h=await prepared();h.service.reassign=async p=>{h.writes.push(structuredClone(p));throw fault('SAVE_VERIFICATION_PENDING');};
 await h.page.changeOperation({currentTarget:{dataset:{operation:'move'}}});h.page.chooseTarget({detail:{value:1}});h.page.confirmSafety({detail:{value:['withdraw']}});await h.page.move();
 h.service.confirmReassignment=async()=>{throw fault('SAVE_RECEIPT_MISMATCH');};await h.page.verify();assert.equal(h.writes.length,1);assert.equal(h.page.data.pending,false);assert.equal(h.page.data.detail,null);assert.equal(h.page._pendingPayload,null);assert.match(h.page.data.error,/后续调整/);
 const p={...payload,targetCatId:'cat_two'};await assert.rejects(serviceHarness(async()=>{throw fault('SAVE_RECEIPT_MISMATCH');}).confirmReassignment(p),e=>e.code==='SAVE_RECEIPT_MISMATCH');
});

test('维护卡片按实际投稿来源标注，新猫附图使用新猫预览入口，切回前台恢复详情',async()=>{
 const h=harness();const source={id:'photo_one',type:'photos',status:'approved',reviewVersion:1,imageCount:1,newCatReportId:'report_one'};h.service.list=async()=>({items:[source]});h.service.get=async()=>source;
 await h.page.onShow();assert.match(h.page.data.items[0].originLabel,/新猫审核/);await h.page.open(event);let args;h.cap.reviewImage=async(...a)=>{args=a;return '/tmp/test.jpg';};await h.page.preview(event);assert.equal(args[0],'newCats');assert.equal(args[1],'report_one');h.page.onHide();await h.page.onShow();assert.equal(h.page.data.detail.id,'photo_one');
});
test('维护列表打开独立详情页面，系统返回保留父列表；详情返回不退出整个维护模块',async()=>{
 const h=harness();await h.page.onShow();let url;h.wx.navigateTo=p=>{url=p.url;};await h.page.open(event);assert.match(url,/content-maintain\/index\?id=photo_one/);assert.equal(h.page.data.detail,null);assert.equal(h.page.data.items.length,1);
 h.page._detailRoute=true;let delta;h.wx.navigateBack=p=>{delta=p.delta;};await h.page.open(event);await h.page.close();assert.equal(delta,1);
});

test('独立维护详情直接核验权限与目标记录，不读取列表，失败可重试',async()=>{
 const h=harness();const calls=[];let fail=true;
 h.page.onLoad({id:'photo_one',type:'photos',status:'approved'});
 h.cap.capabilities=async()=>{calls.push('permission');return {role:'volunteer',permissions:['photo.review']};};
 h.service.list=async()=>{calls.push('list');throw Error('不应读取列表');};
 h.service.get=async()=>{calls.push('detail');if(fail)throw Error('offline');return{id:'photo_one',type:'photos',status:'approved'};};
 await h.page.onShow();assert.equal(h.page.data.loading,false);assert.ok(h.page.data.error);assert.deepEqual(calls,['permission','detail']);
 fail=false;await h.page.refresh();assert.equal(h.page.data.detail.id,'photo_one');assert.deepEqual(calls,['permission','detail','permission','detail']);
});
test('独立维护详情原分类权限撤销，不能降级到其他分类读同编号',async()=>{
 const h=harness();let reads=0;h.page.onLoad({id:'photo_one',type:'photos'});
 h.cap.capabilities=async()=>({role:'volunteer',permissions:['observation.review']});
 h.service.get=h.service.list=async()=>{reads++;};await h.page.onShow();assert.equal(reads,0);assert.equal(h.page.data.allowed,false);assert.equal(h.page.data.detail,null);
});
test('返回维护列表逐页显示，后续页失败保留已核验首页与重试游标',async()=>{
 const h=harness();let rejectLater;const later=new Promise((_,reject)=>{rejectLater=reject;});
 h.page._loadedPages=3;let calls=0;
 h.service.list=async p=>{calls++;return p.cursor?later:{items:[{id:'first',type:'photos'}],nextCursor:'second'};};
 const restoring=h.page.onShow();await new Promise(r=>setImmediate(r));
 assert.equal(h.page.data.loading,false);assert.equal(h.page.data.items[0].id,'first');assert.equal(h.page.data.restoring,true);
 await h.page.more();assert.equal(calls,2);
 rejectLater(Error('later page offline'));await restoring;
 assert.equal(h.page.data.items[0].id,'first');assert.equal(h.page.data.cursor,'second');assert.equal(h.page.data.restoring,false);assert.equal(h.page._loadedPages,1);
 h.service.list=async p=>{assert.equal(p.cursor,'second');return {items:[{id:'second',type:'photos'}],nextCursor:null};};
 await h.page.more();assert.equal(h.page.data.items.length,2);assert.equal(h.page._loadedPages,2);assert.equal(h.page.data.error,'');
});
test('恢复后续页遇到撤权清空全部私有内容，隐藏后迟到页不能继续恢复',async()=>{
 const h=harness();h.page._loadedPages=2;
 h.service.list=async p=>{if(p.cursor)throw fault('FORBIDDEN');return{items:[{id:'first',type:'photos'}],nextCursor:'second'};};
 await h.page.onShow();assert.equal(h.page.data.allowed,false);assert.equal(h.page.data.items.length,0);assert.equal(h.page.data.restoring,false);
 const next=harness();next.page._loadedPages=3;let resolve;const pending=new Promise(r=>{resolve=r;});let calls=0;
 next.service.list=async p=>{calls++;return p.cursor?pending:{items:[{id:'first',type:'photos'}],nextCursor:'second'};};
 const loading=next.page.onShow();await new Promise(r=>setImmediate(r));next.page.onHide();
 resolve({items:[{id:'second',type:'photos'}],nextCursor:'third'});await loading;
 assert.equal(next.page.data.items.length,0);assert.equal(calls,2);assert.equal(next.page.data.restoring,false);
});
test('列表恢复期间切换分类，旧页不能覆盖新列表且分类切换回顶部',async()=>{
 const h=harness();h.page._loadedPages=2;h.page._listScroll=900;
 let resolve;const pending=new Promise(r=>{resolve=r;});
 h.service.list=async p=>p.type==='observations'?{items:[{id:'observation',type:'observations'}],nextCursor:null}:p.cursor?pending:{items:[{id:'photo',type:'photos'}],nextCursor:'next'};
 const loading=h.page.onShow();await new Promise(r=>setImmediate(r));
 await h.page.changeType({detail:{value:'observations'}});resolve({items:[{id:'late',type:'photos'}],nextCursor:null});await loading;
 assert.equal(h.page.data.type,'observations');assert.equal(h.page.data.items[0].id,'observation');assert.equal(h.page.data.restoring,false);assert.equal(h.page._listScroll,0);
});


test('列表恢复时临时空布局的滚动事件不覆盖原浏览位置，旧渲染回调不影响新分类',async()=>{
 const h=harness();h.page._listScroll=900;const callbacks=[],positions=[];
 h.wx.nextTick=fn=>callbacks.push(fn);h.wx.pageScrollTo=p=>positions.push(p.scrollTop);
 let resolve;h.service.list=()=>new Promise(r=>{resolve=r;});
 const loading=h.page.onShow();await new Promise(r=>setImmediate(r));h.page.onPageScroll({scrollTop:0});
 resolve({items:[{id:'first',type:'photos'}],nextCursor:null});await loading;
 h.page.onPageScroll({scrollTop:0});assert.equal(h.page._listScroll,900);callbacks.shift()();assert.deepEqual(positions,[900]);
 h.page.onPageScroll({scrollTop:450});assert.equal(h.page._listScroll,450);
 h.service.list=async()=>({items:[],nextCursor:null});await h.page.refresh();
 await h.page.changeType({detail:{value:'observations'}});callbacks.shift()();assert.deepEqual(positions,[900]);callbacks.shift()();assert.deepEqual(positions,[900,0]);
});
