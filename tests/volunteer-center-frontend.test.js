const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const review = require('../miniprogram/services/review');
const routes = require('../miniprogram/config/routes');
const reviewReturn = require('../miniprogram/utils/review-return');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes,no)=>{resolve=yes;reject=no;}); return {promise,resolve,reject}; }
const allPermissions = review.PERMISSION_OPTIONS.map(item=>item.value).concat(['announcement.publish','application.review','volunteer.manage','permission.assign']);
function harness(kind='volunteer-center', overrides={}) {
  reviewReturn.take(); let page, confirm=false; const calls=[],modals=[],positions=[],alerts=[],stack=[];
  const wx={ showModal:async p=>{modals.push(p);return{confirm};},showToast:p=>calls.push({method:'toast',title:p.title}),enableAlertBeforeUnload:()=>alerts.push(true),disableAlertBeforeUnload:()=>alerts.push(false),pageScrollTo:p=>positions.push(p),nextTick:fn=>fn(),stopPullDownRefresh(){}};
  for(const method of ['navigateTo','navigateBack','redirectTo','switchTab'])wx[method]=p=>{calls.push({method,url:p.url,delta:p.delta});if(method==='navigateBack')stack.splice(stack.length-p.delta,p.delta);else{const [route,query]=p.url.split('?'),row={route:route.slice(1),options:Object.fromEntries(new URLSearchParams(query))};if(method==='switchTab')stack.splice(0,stack.length,row);else if(method==='redirectTo')stack.splice(stack.length-1,1,row);else stack.push(row);}p.success({});};
  const navigationModule={exports:{}};vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/utils/navigation'),'utf8'),{module:navigationModule,require:()=>routes,wx,getCurrentPages:()=>stack});
  const api={...review,queueCounts:async()=>({}),capabilities:async()=>({role:'super_volunteer',permissions:allPermissions}),listQueue:async type=>({items:[{id:type+'-1',type,title:'待处理记录'}],nextCursor:''}),getReview:async(type,id)=>review.presentDetail({id,status:'pending',reviewVersion:0,hasPhoto:false},type),reviewPhoto:async p=>({id:p.id,status:p.decision}),...overrides};
  const cloud = { call: async (name, event) => {
    if (event.action === 'getSiteInformation') return { version: 3, content: { supportEnabled: false } };
    if (event.action === 'getSubmissionSettings') return { version: 0, enabled: true };
    return { version: 4, content: event.content };
  } };
  const catalog={listCats:async()=>[{_id:'cat-one',name:'奶牛'}]},preview={cleanup:async()=>{},remove:async()=>{}};
  const deps={'../../services/cloud':cloud,'../../services/review':api,'../../config/routes':routes,'../../utils/navigation':navigationModule.exports,'../../utils/submission-draft':require('../miniprogram/utils/submission-draft'),'../../utils/review-return':reviewReturn,'../../utils/review-detail-page':require('../miniprogram/utils/review-detail-page'),'../../utils/page-experience':require('../miniprogram/utils/page-experience'),'../../services/catalog':catalog,'../../services/private-preview':preview};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages',kind,'index.js'),'utf8'),{Page:p=>page=p,require:n=>{if(!(n in deps))throw new Error(n);return deps[n];},wx,encodeURIComponent});
  page.data=structuredClone(page.data);page.setData=function(patch){for(const[key,value]of Object.entries(patch)){let ref=this.data;const parts=key.split('.');for(const part of parts.slice(0,-1))ref=ref[part];ref[parts.at(-1)]=value;}};
  async function start(options={}){page.route='pages/'+kind+'/index';page.options=options;stack.push({route:routes.me.slice(1),options:{}});if(kind==='review-detail')stack.push({route:routes.volunteer_center.slice(1),options:{}});stack.push(page);await page.onLoad(options);await page.onShow();}
  return{page,wx,api,cloud,catalog,calls,modals,positions,alerts,stack,start,yes(){confirm=true;},no(){confirm=false;}};
}
const category=type=>({detail:{x:10,y:10},currentTarget:{dataset:{type}}});
const decide=decision=>({currentTarget:{dataset:{decision}}});
test('中心默认审核待办，分类完整可点击；维护工具切换不清空当前分类',async()=>{
  const h=harness();await h.start();assert.equal(h.page.data.section,'review');assert.equal(h.page.data.tabs.length,6);assert.equal(h.page.data.toolGroups.length,2);
  await h.page.changeTab(category('newCats'));assert.equal(h.page.data.type,'newCats');const rows=h.page.data.records;
  await h.page.changeSection({detail:{value:'tools'}});await h.page.changeSection({detail:{value:'review'}});assert.equal(h.page.data.type,'newCats');assert.deepEqual(h.page.data.records,rows);
});
test('没有审核权限时直接显示维护工具；普通角色伪造权限也不读取待办',async()=>{
  const onlyTools=harness('volunteer-center',{capabilities:async()=>({role:'volunteer',permissions:['cat.edit']})});await onlyTools.start();assert.equal(onlyTools.page.data.section,'tools');assert.equal(onlyTools.page.data.tabs.length,0);assert.equal(onlyTools.page.data.toolGroups[0].items.length,1);
  let reads=0;const denied=harness('volunteer-center',{capabilities:async()=>({role:'user',permissions:allPermissions}),listQueue:async()=>{reads++;return{items:[]};}});await denied.start();assert.equal(reads,0);assert.equal(denied.page.data.allowed,false);
});
test('点击当前分类不重复读队列，旧分类慢响应不能覆盖新分类',async()=>{
  const pending=deferred();let reads=0;const h=harness('volunteer-center',{listQueue:async type=>{reads++;return type==='photos'?pending.promise:{items:[{id:'new-one',type}],nextCursor:''};}});
  const start=h.start();await tick();await h.page.changeTab(category('newCats'));pending.resolve({items:[{id:'old-one',type:'photos'}]});await start;const before=reads;await h.page.changeTab(category('newCats'));assert.equal(reads,before);assert.equal(h.page.data.records[0].id,'new-one');
});
test('点记录进入独立审核路由，中心不提前读取详情，连点只打开一次',async()=>{
  let details=0;const h=harness('volunteer-center',{getReview:async()=>{details++;return{};}});await h.start();const event={detail:{id:'photos-1'}};await Promise.all([h.page.openReview(event),h.page.openReview(event)]);
  assert.equal(details,0);assert.equal(h.calls.filter(c=>c.method==='navigateTo').length,1);assert.equal(h.stack.at(-1).route,routes.review_detail.slice(1));assert.equal(h.stack.at(-1).options.type,'photos');assert.equal(h.stack.at(-1).options.id,'photos-1');
});
test('从详情返回重新核验权限、恢复已加载页数和滚动位置，处理过的记录消失',async()=>{
  let changed=false;const reads=[];const h=harness('volunteer-center',{listQueue:async(type,cursor)=>{reads.push(cursor);return cursor?{items:[{id:'tail',type}],nextCursor:''}:{items:[{id:changed?'second':'first',type}],nextCursor:'next'};}});await h.start();await h.page.more();h.page.onPageScroll({scrollTop:860});h.page.onHide();h.page.onPageScroll({scrollTop:0});assert.equal(h.page.data.records.length,0);changed=true;reviewReturn.record({type:'photos',id:'first',message:'审核结果已保存。'});await h.page.onShow();
  assert.deepEqual(Array.from(h.page.data.records,row=>row.id),['second','tail']);assert.equal(h.positions.at(-1).scrollTop,860);assert.match(h.page.data.success,/已保存/);assert.equal(reads.length,4);
});
test('从维护页返回保留工具分区；撤权后旧工具不能再打开',async()=>{
  const h=harness();await h.start();await h.page.changeSection({detail:{value:'tools'}});h.page.onPageScroll({scrollTop:210});await h.page.openTool({currentTarget:{dataset:{key:'cats'}}});assert.equal(h.calls.at(-1).url,routes.cat_maintain);h.page.onHide();await h.page.onShow();assert.equal(h.page.data.section,'tools');assert.equal(h.positions.at(-1).scrollTop,210);
  h.api.capabilities=async()=>({role:'volunteer',permissions:['photo.review']});h.page.onHide();await h.page.onShow();const count=h.calls.length;await h.page.openTool({currentTarget:{dataset:{key:'cats'}}});await h.page.openTool({currentTarget:{dataset:{key:'storage'}}});assert.equal(h.calls.length,count);
});
test('分页失败保留已加载记录，隐藏之后迟到的队列不回填',async()=>{
  const h=harness('volunteer-center',{listQueue:async(type,cursor)=>{if(cursor)throw new Error('网络未连通');return{items:[{id:'one',type}],nextCursor:'later'};}});await h.start();await h.page.more();assert.equal(h.page.data.records.length,1);assert.match(h.page.data.queueError,/网络/);
  const late=deferred();h.api.listQueue=()=>late.promise;const refresh=h.page.refresh();await tick();h.page.onHide();late.resolve({items:[{id:'late'}],nextCursor:''});await refresh;assert.equal(h.page.data.records.length,0);
});
test('审核表单返回可取消；确认放弃后只回到志愿者中心',async()=>{
  const h=harness('review-detail');await h.start({type:'photos',id:'photo-one'});h.page.field({detail:{field:'reason',value:'正在核对这张照片'}});await h.page.closeDetail();assert.equal(h.stack.length,3);assert.equal(h.page.data.form.reason,'正在核对这张照片');assert.equal(h.modals.length,1);
  h.yes();await h.page.closeDetail();assert.equal(h.stack.length,2);assert.equal(h.stack.at(-1).route,routes.volunteer_center.slice(1));
});
test('独立入口详情参数错误不读私有详情，应用内返回仍能到待办中心',async()=>{
  let reads=0;const h=harness('review-detail',{getReview:async()=>{reads++;return{};}});await h.start({type:'photos',id:'../bad'});assert.equal(reads,0);assert.equal(h.page.data.allowed,false);
  h.stack.splice(0,h.stack.length,h.page);await h.page.closeDetail();assert.equal(h.stack.at(-1).route,routes.volunteer_center.slice(1));
});
test('修改处理说明、有效贡献或权限后必须重新勾选核对',async()=>{
  const h=harness('review-detail');await h.start({type:'photos',id:'photo-one'});h.page.confirmSafety({detail:{value:['confirmed']}});h.page.field({detail:{field:'reason',value:'核对说明'}});assert.equal(h.page.data.form.safetyConfirmed,false);
  h.page.confirmSafety({detail:{value:['confirmed']}});h.page.contribution({detail:{value:false}});assert.equal(h.page.data.form.safetyConfirmed,false);
  h.page.confirmSafety({detail:{value:['confirmed']}});h.page.changePermissions({detail:{value:['photo.review']}});assert.equal(h.page.data.form.safetyConfirmed,false);
});
test('审核成功后留在结果页，可明确返回或下一条，下一条替换当前页且不自动审核',async()=>{
  let writes=0;const h=harness('review-detail',{reviewPhoto:async p=>{writes++;return{id:p.id,status:p.decision};},listQueue:async()=>({items:[{id:'photo-one'},{id:'photo-two'}]})});await h.start({type:'photos',id:'photo-one'});h.page.confirmSafety({detail:{value:['confirmed']}});await h.page.decide(decide('approved'));assert.equal(writes,1);assert.equal(h.page.data.detail,null);assert.ok(h.page.data.result);assert.equal(h.stack.length,3);await h.page.nextRecord();assert.equal(h.stack.length,3);assert.equal(h.stack.at(-1).options.id,'photo-two');assert.equal(writes,1);assert.equal(h.calls.at(-1).method,'redirectTo');
});
test('下一条不会选回刚处理的反馈，无其他记录时给出空状态',async()=>{
  const h=harness('review-detail',{listQueue:async()=>({items:[{id:'photo-one'}],nextCursor:''})});await h.start({type:'photos',id:'photo-one'});h.page.confirmSafety({detail:{value:['confirmed']}});await h.page.decide(decide('approved'));await h.page.nextRecord();assert.equal(h.page.data.nextEmpty,true);assert.equal(h.calls.length,0);
});
test('关联新猫审核替换详情，不叠加更多详情；放弃编辑前可取消跳转',async()=>{
  const h=harness('review-detail',{getReview:async()=>review.presentDetail({id:'photo-one',newCatReportId:'report-one',status:'pending',reviewVersion:0},'photos')});await h.start({type:'photos',id:'photo-one'});h.page.field({detail:{field:'reason',value:'未保存'}});await h.page.openLinkedReport();assert.equal(h.calls.length,0);h.yes();await h.page.openLinkedReport();assert.equal(h.stack.length,3);assert.equal(h.stack.at(-1).options.id,'report-one');assert.equal(h.stack.at(-1).options.type,'newCats');assert.equal(h.calls.at(-1).method,'redirectTo');
});
test('新猫合并档案有占位项，可取消目标；切换归档方式时旧请求不回填',async()=>{
  const h=harness('review-detail');await h.start({type:'newCats',id:'report-one'});await h.page.changeResolution({detail:{value:'merged'}});assert.equal(h.page.data.catOptions.length,2);h.page.chooseCat({detail:{value:1}});assert.equal(h.page.data.form.catId,'cat-one');h.page.chooseCat({detail:{value:0}});assert.equal(h.page.data.form.catId,'');
  await h.page.changeResolution({detail:{value:'created'}});const late=deferred();h.catalog.listCats=()=>late.promise;const merging=h.page.changeResolution({detail:{value:'merged'}});await h.page.changeResolution({detail:{value:'created'}});late.resolve([{_id:'late-cat',name:'迟到'}]);await merging;assert.equal(h.page.data.form.resolution,'created');assert.equal(h.page.data.catsLoading,false);assert.equal(h.page.data.cats.some(c=>c.id==='late-cat'),false);
});
test('撤销身份必须再次确认，取消时不执行身份变更',async()=>{
  let writes=0;const h=harness('review-detail',{getReview:async()=>({id:'person-one',type:'volunteers',typeLabel:'志愿者权限',role:'volunteer',reviewVersion:0,permissions:[],canAct:true}),revokeVolunteer:async()=>{writes++;return{id:'person-one',role:'user'};}});await h.start({type:'volunteers',id:'person-one'});h.page.field({detail:{field:'reason',value:'参与安排变化'}});h.page.confirmSafety({detail:{value:['confirmed']}});await h.page.decide(decide('revoke'));assert.equal(writes,0);assert.equal(h.page.data.detail.id,'person-one');assert.equal(h.modals.at(-1).title,'撤销志愿者身份');h.yes();await h.page.decide(decide('revoke'));assert.equal(writes,1);
});
test('提交途中切出又返回，等待旧请求结束后只重新读取状态，不重复审核',async()=>{
  const save=deferred();let writes=0,saved=false,reads=0;const h=harness('review-detail',{getReview:async()=>{reads++;return review.presentDetail({id:'photo-one',status:saved?'approved':'pending',reviewVersion:saved?1:0},'photos');},reviewPhoto:async()=>{writes++;await save.promise;saved=true;return{id:'photo-one',status:'approved'};}});await h.start({type:'photos',id:'photo-one'});h.page.confirmSafety({detail:{value:['confirmed']}});const sending=h.page.decide(decide('approved'));h.page.onHide();await h.page.onShow();save.resolve();await sending;assert.equal(writes,1);assert.equal(reads,2);assert.equal(h.page.data.submitting,false);assert.equal(h.page.data.detail.status,'approved');assert.equal(h.page.data.detail.canAct,false);
});

test('返回恢复列表遇到后续页断网时，已经重新读取的首页记录仍可见',async()=>{
  let secondFails=false;const h=harness('volunteer-center',{listQueue:async(type,cursor)=>{if(cursor && secondFails)throw new Error('后续页网络未连通');return cursor?{items:[{id:'second',type}],nextCursor:''}:{items:[{id:'first',type}],nextCursor:'next'};}});await h.start();await h.page.more();h.page.onHide();secondFails=true;await h.page.onShow();assert.equal(h.page.data.records[0].id,'first');assert.match(h.page.data.queueError,/后续页/);assert.equal(h.page.data.loadingQueue,false);
});

test('普通照片审核可跳转新猫待审列表，缺少新猫权限或提交中不能跳转',async()=>{
 const h=harness('review-detail');await h.start({type:'photos',id:'photo-one'});
 await h.page.openNewCatQueue();assert.equal(h.calls.at(-1).url,routes.volunteer_center+'?type=newCats');assert.equal(h.calls.at(-1).method,'redirectTo');
 const denied=harness('review-detail',{capabilities:async()=>({role:'volunteer',permissions:['photo.review']})});await denied.start({type:'photos',id:'photo-one'});await denied.page.openNewCatQueue();assert.equal(denied.calls.length,0);
 const busy=harness('review-detail');await busy.start({type:'photos',id:'photo-one'});busy.page.data.submitting=true;await busy.page.openNewCatQueue();assert.equal(busy.calls.length,0);
});


test('待办分类显示完整数量，失败显示待更新，名单不冒充待办',async()=>{
 const h=harness('volunteer-center',{queueCounts:async()=>({photos:38,newCats:0,observations:null,feedback:2,applications:1})});await h.start();await tick();
 const labels=Object.fromEntries(h.page.data.tabs.map(t=>[t.value,t.countLabel]));assert.equal(labels.photos,'38');assert.equal(labels.newCats,'0');assert.equal(labels.observations,'待更新');assert.equal(labels.volunteers,'');
 h.api.queueCounts=async()=>{throw Error('offline');};await h.page.refresh();assert.equal(h.page.data.tabs[0].countLabel,'待更新');assert.equal(h.page.data.allowed,true);
});
test('隐藏后迟到统计不回填，统计时撤权清空整个工作台',async()=>{
 const wait=deferred();const h=harness('volunteer-center',{queueCounts:()=>wait.promise});await h.start();h.page.onHide();wait.resolve({photos:99});await tick();assert.ok(h.page.data.tabs.every(t=>t.countLabel!=='99'));
 const denied=harness('volunteer-center',{queueCounts:async()=>{throw Object.assign(Error('denied'),{code:'FORBIDDEN'});}});await denied.start();await tick();assert.equal(denied.page.data.allowed,false);assert.equal(denied.page.data.tabs.length,0);
});


test('投喂开关限超级志愿者，保存后采用云端状态，关闭时仍能管理资料', async () => {
  const h = harness();
  await h.start(); await tick();
  assert.equal(h.page.data.canManageSupport, true);
  assert.equal(h.page.data.supportReady, true);
  assert.equal(h.page.data.supportEnabled, false);
  const calls = [];
  h.cloud.call = async (name, event) => { calls.push(event); return { version: 4, content: event.content }; };
  await h.page.toggleSupport({ detail: { value: true } });
  assert.equal(h.page.data.supportEnabled, true);
  assert.equal(calls[0].expectedVersion, 3);
  assert.equal(calls[0].section, 'supportSettings');
  await h.page.editSupport();
  assert.equal(h.calls.at(-1).url, routes.community_info + '?type=support');
  const denied = harness('volunteer-center', { capabilities: async () => ({role:'volunteer',permissions:['cat.edit']}) });
  await denied.start();
  assert.equal(denied.page.data.canManageSupport, false);
  await denied.page.toggleSupport({ detail: { value: true } });
  assert.equal(denied.page.data.supportEnabled, false);
});

test('投喂开关保存失败可重新核对真实结果，重复操作和离开后的响应不回填', async () => {
  const h = harness(); await h.start(); await tick();
  const waiting = deferred(); let writes = 0;
  h.cloud.call = () => { writes++; return waiting.promise; };
  const saving = h.page.toggleSupport({detail:{value:true}});
  await h.page.toggleSupport({detail:{value:true}});
  assert.equal(writes, 1);
  waiting.reject(Error('网络中断'));
  await saving;
  assert.equal(h.page.data.supportEnabled, false);
  assert.equal(h.page.data.supportReady, false);
  assert.match(h.page.data.supportError, /重新读取/);
  h.cloud.call = async () => ({version:4,content:{supportEnabled:true}});
  await h.page.retrySupport();
  assert.equal(h.page.data.supportEnabled, true);
  const late = deferred(); h.cloud.call = () => late.promise;
  const closing = h.page.toggleSupport({detail:{value:false}});
  h.page.onHide(); late.resolve({version:5,content:{supportEnabled:false}}); await closing;
  assert.equal(h.page.data.supportEnabled, true);
});

test('超级志愿者可以关闭并重开投稿，采用云端版本和实际状态', async () => {
  const h = harness();
  await h.start();
  await tick();
  assert.equal(h.page.data.submissionEnabled, true);
  const writes = [];
  h.cloud.call = async (name, event) => {
    assert.equal(name, 'volunteerGateway');
    writes.push({ ...event });
    return { version: event.expectedVersion + 1, enabled: event.enabled };
  };
  await h.page.toggleSubmission({ detail: { value: false } });
  assert.equal(h.page.data.submissionEnabled, false);
  await h.page.toggleSubmission({ detail: { value: true } });
  assert.equal(h.page.data.submissionEnabled, true);
  assert.deepEqual(writes, [
    { action: 'saveSubmissionSettings', enabled: false, expectedVersion: 0 },
    { action: 'saveSubmissionSettings', enabled: true, expectedVersion: 1 }
  ]);
  assert.equal(h.page.data.supportEnabled, false);
});

test('首次进入空分类时定位有待办的授权分类，指定分类则留在原处', async () => {
  const api = {
    queueCounts: async () => ({ photos: 0, observations: 2 }),
    listQueue: async type => ({ items: type === 'observations' ? [{ id: 'note-1' }] : [] })
  };
  const center = harness('volunteer-center', api);
  await center.start();
  await tick();
  assert.equal(center.page.data.type, 'observations');
  assert.equal(center.page.data.records[0].id, 'note-1');
  const linked = harness('volunteer-center', api);
  await linked.start({ type: 'photos' });
  await tick();
  assert.equal(linked.page.data.type, 'photos');
});

test('连续审核只在本条确认并保存成功后打开下一条', async () => {
  let writes = 0;
  const h = harness('review-detail', {
    reviewPhoto: async payload => { writes++; return { id: payload.id }; },
    listQueue: async () => ({ items: [{ id: 'second' }] })
  });
  await h.start({ type: 'photos', id: 'first' });
  h.page.toggleContinuous({ detail: { value: true } });
  await h.page.decide(decide('approved'));
  assert.equal(writes, 0);
  assert.equal(h.calls.length, 0);
  h.page.confirmSafety({ detail: { value: ['confirmed'] } });
  await h.page.decide(decide('approved'));
  assert.equal(writes, 1);
  assert.equal(h.stack.at(-1).options.id, 'second');
  assert.equal(h.stack.at(-1).options.continuous, '1');
});

test('滑到底部只读一次下一页，失败停在原列表，手动重试从同一页继续', async () => {
  const cursors = [];
  const second = deferred();
  const h = harness('volunteer-center', {listQueue: async (type, cursor) => {
    cursors.push(cursor);
    if (!cursor) return {items:[{id:'first'}],nextCursor:'p2'};
    if (cursors.length === 2) return second.promise;
    return {items:[{id:'second'}],nextCursor:''};
  }});
  await h.start();
  const pending = h.page.onReachBottom();
  await h.page.onReachBottom();
  second.reject(new Error('断网'));
  await pending;
  await h.page.onReachBottom();
  assert.deepEqual(cursors, [null,'p2']);
  assert.equal(h.page.data.records[0].id,'first');
  await h.page.retryQueue();
  assert.deepEqual(cursors,[null,'p2','p2']);
  assert.equal(h.page.data.records[1].id,'second');
});

test('列表刷新恢复当前滚动位置且不重复加载整个工作台', async () => {
  let checks = 0;
  const h = harness('volunteer-center', {capabilities: async () => {
    checks++;
    return {role:'volunteer',permissions:['photo.review']};
  }});
  await h.start();
  h.page.onPageScroll({scrollTop:220});
  await h.page.refreshQueue();
  assert.equal(checks,1);
  assert.equal(h.positions.at(-1).scrollTop,220);
});
