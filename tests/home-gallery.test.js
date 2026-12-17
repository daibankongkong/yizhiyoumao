const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createPublicView } = require('../miniprogram/utils/public-view');
const root = path.resolve(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; }
function clock() {
  let time=1000,id=0;const tasks=new Map();
  return {now:()=>time,schedule(fn,delay){const key=++id;tasks.set(key,{fn,at:time+delay});return key;},cancel(key){tasks.delete(key);},
    advance(ms){time+=ms;for(const [key,t] of [...tasks])if(t.at<=time){tasks.delete(key);t.fn();}},get tasks(){return tasks.size;}};
}
function setData(patch) {
  this.changes.push(patch);
  for(const [key,value] of Object.entries(patch)) {
    const nested=/^slides\[(\d+)\]\.failed$/.exec(key);
    if(nested)this.data.slides[Number(nested[1])].failed=value;
    else this.data[key]=value;
  }
}
function cardHarness(loader, initialPhoto = null, latestFirst = false) {
  let definition, observe;const c=clock(),reads=[],previews=[],events=[],checks=[];
  const dep={
    '../../utils/public-photo':require('../miniprogram/utils/public-photo'),
    '../../services/public-albums':{async loadPage(id,cursor,needed){if(!needed())return null;reads.push([id,cursor]);return {result:await loader(id,cursor),startedAt:c.now()};}},
    '../../utils/cat-order':require('../miniprogram/utils/cat-order'),'../../services/catalog':{async getCat(){return {coverFileId:'https://img.test/cover?fresh'};},async recordPreview(...args){checks.push(args);return {available:true,imageUrls:['https://img.test/checked']};}},
    '../../services/images':{async previewPublicImage(url){previews.push(url);}},
    '../../utils/public-view':{ createManualView: require('../miniprogram/utils/public-view').createManualView,createPublicView:fn=>createPublicView(fn,c),MAX_AGE:30000,REFRESH_AFTER:25000}
  };
  vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/components/cat-card/index.js'),'utf8'),{
    Component(d){definition=d;},require:n=>dep[n],Date:{now:c.now},setTimeout:c.schedule,clearTimeout:c.cancel,wx:{showToast(){}}
  });
  const card={...definition.methods,data:{...definition.data,initialPhoto,latestFirst,expanded:!!initialPhoto,cat:{_id:'cat-one',coverFileId:'https://img.test/cover?a=1'}},changes:[],setData,
    triggerEvent(name,data){events.push([name,data]);},
    createIntersectionObserver(){return {relativeToViewport(){return this;},observe(selector,fn){observe=fn;},disconnect(){}};}};
  definition.lifetimes.attached.call(card);definition.lifetimes.ready.call(card);
  return {card,definition,c,reads,previews,events,checks,dep,intersect(value){observe({intersectionRatio:value?1:0});}};
}
const newest = { _id: 'new-post', imageUrl: 'https://img.test/latest?a=1', approvedAt: '2026-12-16', discoveredAt: '2026-11-01' };
const oldCover = { _id: 'original', imageUrl: 'https://img.test/cover?a=2', approvedAt: '2026-12-10', discoveredAt: '2026-12-09' };
const slideIds = h => Array.from(h.card.data.slides, row => row.id);
const currentPhoto = h => h.card.data.slides[h.card.data.current];
function setLatest(h, value) {
  const previous = h.card.data.latestFirst;
  h.card.data.latestFirst = value;
  h.definition.properties.latestFirst.observer.call(h.card, value, previous);
}
test('最近更新的列表和放大卡片都使用相册顺序，切回图鉴恢复封面且不重新请求', async () => {
  const page = fs.readFileSync(path.join(root,'miniprogram/pages/home/index.wxml'),'utf8');
  const cards = page.match(/<cat-card\s[^>]+>/g);
  assert.equal(cards.length, 2);
  for (const tag of cards) assert.match(tag, /latest-first="{{recentOnly}}"/);
  const h = cardHarness(async () => ({ items: [newest, oldCover, {...newest, _id:'copy', imageUrl:'https://img.test/latest?a=2'}] }));
  h.intersect(true); await tick();
  assert.deepEqual(slideIds(h), ['cover', 'new-post']);
  const slots = () => Array.from(h.card.data.slides, slide => slide.slot);
  assert.deepEqual(slots(), [0, 1]);
  setLatest(h, true);
  assert.deepEqual(slideIds(h), ['new-post', 'original']);
  assert.deepEqual(slots(), [0, 1]);
  assert.equal(currentPhoto(h).id, newest._id);
  h.card.change({detail:{current:1,source:'touch'}});
  h.c.advance(251); h.card.open();
  const initial = h.events.at(-1)[1].photo;
  assert.equal(initial.id, oldCover._id);
  const expanded = cardHarness(async () => ({items:[newest, oldCover]}), initial, true);
  expanded.intersect(true); await tick();
  assert.equal(currentPhoto(expanded).id, initial.id);
  setLatest(h, false);
  assert.equal(currentPhoto(h).id, 'cover');
  setLatest(h, true);
  assert.equal(currentPhoto(h).id, newest._id);
  assert.equal(h.reads.length, 1);
});
test('同时更新资料和栏目时，资料先到也不能将轮播短暂定位到第二张', async () => {
  const h = cardHarness(async () => ({ items: [newest, oldCover] }), null, true);
  h.intersect(true); await tick();
  assert.equal(currentPhoto(h).id, newest._id);
  h.card.changes.length = 0;
  h.card.data.latestFirst = false;
  h.definition.properties.cat.observer.call(h.card, h.card.data.cat);
  h.definition.properties.latestFirst.observer.call(h.card, false, true);
  assert.equal(currentPhoto(h).id, 'cover');
  assert.ok(!h.card.changes.some(change => change.current > 0));
  assert.equal(h.reads.length, 1);
});
test('相册慢于栏目切换时不锁定旧封面，新审核的封面本身也只出现一次', async () => {
  const wait = deferred();
  const h = cardHarness(() => wait.promise);
  h.intersect(true);
  setLatest(h, true);
  assert.deepEqual(slideIds(h), []);
  wait.resolve({items:[{_id:'missing',imageUrl:''}, newest, oldCover]}); await tick();
  assert.equal(currentPhoto(h).id, newest._id);
  const onlyCover = cardHarness(async () => ({items:[oldCover]}), null, true);
  onlyCover.intersect(true); await tick();
  assert.deepEqual(slideIds(onlyCover), ['original']);
  assert.equal(currentPhoto(onlyCover).kind, 'album');
});
test('最近更新首图随刷新变化，已滑动的卡片继续停留在用户正在看的照片', async () => {
  let items = [newest,oldCover];
  const h = cardHarness(async () => ({items}), null, true);
  h.intersect(true); await tick();
  items = [{_id:'next',imageUrl:'https://img.test/next'},...items];
  await h.card.refresh();
  assert.equal(currentPhoto(h).id, 'next');
  h.card.change({detail:{current:1,source:'touch'}});
  items = [{_id:'last',imageUrl:'https://img.test/last'},...items];
  await h.card.refresh();
  assert.equal(currentPhoto(h).id, newest._id);
  assert.equal(h.card.data.current, 2);
});
test('最近更新点开后续页的照片，放大时从公开相册重新核对并停在原图', async () => {
  const load = async (_, cursor) => cursor
    ? { items: [oldCover], nextCursor: 'offset_40' }
    : { items: [newest], nextCursor: 'offset_20' };
  const h = cardHarness(load, null, true);
  h.intersect(true); await tick(); await h.card.loadAlbum(true);
  h.card.data.current = 1;
  h.card.open();
  const photo = h.events.at(-1)[1].photo;
  const expanded = cardHarness(load, photo, true);
  expanded.intersect(true); await tick();
  assert.equal(currentPhoto(expanded).id, oldCover._id);
  assert.equal(expanded.reads.length, 2);
  assert.equal(expanded.card.data.nextCursor, 'offset_40');
  h.card.data.current = 0;
  h.card.open();
  const front = cardHarness(load, h.events.at(-1)[1].photo, true);
  front.intersect(true); await tick();
  assert.equal(currentPhoto(front).id, newest._id);
  assert.equal(front.reads.length, 1);
});
test('最近更新不会拿旧封面填充空相册、读取失败或已撤回的照片', async () => {
  let result = new Error('offline');
  const h = cardHarness(async () => { if(result instanceof Error) throw result; return result; }, null, true);
  h.intersect(true); await tick();
  assert.match(h.card.data.albumError,/重试/);
  assert.deepEqual(slideIds(h), []);
  result = {items:[]}; h.card.retry(); await tick();
  assert.deepEqual(slideIds(h), []);
  result = {items:[oldCover]}; await h.card.refresh();
  assert.equal(currentPhoto(h).id, oldCover._id);
  h.card.imageError({currentTarget:{dataset:{id:oldCover._id,url:oldCover.imageUrl}}});
  h.dep['../../services/catalog'].recordPreview = async () => ({available:false});
  await h.card.retryImage({currentTarget:{dataset:{id:oldCover._id,kind:'album'}}});
  assert.deepEqual(slideIds(h), []);
  result = {catAvailable:false,items:[newest]}; await h.card.refresh();
  assert.equal(h.card.data.unavailable,true);
  assert.deepEqual(slideIds(h), []);
});
test('放大卡片读取相册后保持点开时的照片，手动滑动后不强制跳回',async()=>{
  const h=cardHarness(async()=>({items:[{_id:'one',imageUrl:'https://img.test/one'},{_id:'two',imageUrl:'https://img.test/two'}]}),{id:'two',kind:'album',url:'https://img.test/two'});
  h.intersect(true);await tick();
  assert.equal(h.card.data.slides[h.card.data.current].id,'two');
  h.card.change({detail:{current:1,source:'touch'}});await h.card.loadAlbum(false);
  assert.equal(h.card.data.slides[h.card.data.current].id,'one');
  h.definition.lifetimes.detached.call(h.card);
});
test('公开快照不落盘，过期时清空；迟到响应不能延长展示时间',()=>{
  const c=clock();let expired=0;const view=createPublicView(()=>expired++,c);
  assert.equal(view.accept(c.now()),true);c.advance(29999);assert.equal(view.fresh(),true);
  c.advance(1);assert.equal(view.fresh(),false);assert.equal(expired,1);
  assert.equal(view.accept(c.now()-30001),false);assert.equal(expired,2);
  view.accept(c.now());view.dispose();c.advance(30001);assert.equal(expired,2);
});
test('卡片进入屏幕才读取相册，封面去重，滑动不触发档案导航，末页自动读取下一页',async()=>{
  const h=cardHarness(async(id,cursor)=>cursor?{items:[{_id:'second',imageUrl:'https://img.test/b'},{_id:'third',imageUrl:'https://img.test/c'}],nextCursor:null}:{items:[{_id:'cover-photo',imageUrl:'https://img.test/cover?a=2'},{_id:'second',imageUrl:'https://img.test/b'}],nextCursor:'offset_20'});
  assert.equal(h.reads.length,0);h.intersect(true);await tick();
  assert.equal(h.card.data.slides.length,2);assert.equal(h.card.data.slides[0].id,'cover');
  h.card.change({detail:{current:1,source:'touch'}});await tick();
  assert.equal(h.reads[1][1],'offset_20');assert.equal(h.card.data.slides.length,3);
  assert.equal(h.card.data.current,1);assert.equal(h.events.length,0);
});
test('快速切换猫咪和离开页面时，旧相册响应不能覆盖新卡片',async()=>{
  const first=deferred(),h=cardHarness(id=>id==='cat-one'?first.promise:Promise.resolve({items:[{_id:'new',imageUrl:'https://img.test/new'}]}));
  h.intersect(true);h.card.data.cat={_id:'cat-two',coverFileId:''};h.definition.properties.cat.observer.call(h.card,h.card.data.cat);await tick();
  first.resolve({items:[{_id:'old',imageUrl:'https://img.test/old'}]});await tick();
  assert.equal(h.card.data.slides[0].id,'new');
  h.definition.pageLifetimes.hide.call(h.card);assert.equal(h.card.data.slides.length,1);assert.equal(h.card.data.inView,false);
  h.definition.lifetimes.detached.call(h.card);assert.equal(h.c.tasks,0);
});
test('核验档案不可见后清空照片并禁用档案/操作入口；空相册和读取失败可重试',async()=>{
  let result={items:[],catAvailable:true};
  const h=cardHarness(async()=>{if(result instanceof Error)throw result;return result;});
  h.intersect(true);await tick();assert.equal(h.card.data.slides.length,1);
  result=new Error('offline');await h.card.loadAlbum(false);assert.match(h.card.data.albumError,/重试/);
  result={items:[{_id:'ok',imageUrl:'https://img.test/ok'}]};await h.card.loadAlbum(false);assert.equal(h.card.data.slides.length,2);
  result={catAvailable:false,items:[]};await h.card.loadAlbum(false);assert.equal(h.card.data.slides.length,0);
  h.card.open();assert.equal(h.events.length,0);
});
test('手动刷新保持当前照片，长时间保留当前相册',async()=>{
 const h=cardHarness(async()=>({items:[{_id:'one',imageUrl:'https://img.test/one'}]}));
 h.intersect(true);await tick();h.card.data.current=1;await h.card.refresh();
 assert.equal(h.card.data.slides[h.card.data.current].id,'one');
 h.card.open();assert.equal(h.events[0][1].photo.id,'one');
 h.definition.pageLifetimes.hide.call(h.card);h.c.advance(600000);assert.equal(h.card.data.slides.length,2);h.definition.lifetimes.detached.call(h.card);
});
test('滑动照片不误开面板；稍后轻点可打开，失败照片不传给面板',async()=>{
  const h=cardHarness(async()=>({items:[{_id:'one',imageUrl:'https://img.test/one'}]}));
  h.intersect(true);await tick();h.card.change({detail:{current:1,source:'touch'}});
  h.card.open();assert.equal(h.events.length,0);h.c.advance(251);h.card.open();assert.equal(h.events.length,1);
  h.card.imageError({currentTarget:{dataset:{id:'one',url:h.card.data.slides[1].url}}});h.card.open();assert.equal(h.events[1][1].photo,null);
  h.definition.pageLifetimes.hide.call(h.card);h.card.open();assert.equal(h.events.length,2);
  h.definition.lifetimes.detached.call(h.card);
});
test('队列限制最多两个并发请求，离屏的排队卡片不会发出读取请求',async()=>{
  const pending=[],calls=[];let exports;
  vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/services/public-albums.js'),'utf8'),{
    module:{get exports(){return exports;},set exports(v){exports=v;}},
    require(){return {listRecords(id){calls.push(id);const d=deferred();pending.push(d);return d.promise;}};},Date,Promise
  });
  let visible=true;const a=exports.loadPage('a',null,()=>true),b=exports.loadPage('b',null,()=>true),skip=exports.loadPage('skip',null,()=>visible),d=exports.loadPage('d',null,()=>true);
  await tick();assert.deepEqual(calls,['a','b']);visible=false;pending[0].resolve({items:[]});await a;await tick();
  assert.deepEqual(calls,['a','b','d']);assert.equal(await skip,null);
  pending[1].resolve({items:[]});pending[2].resolve({items:[]});await Promise.all([b,d]);await tick();
});
test('图片加载失败可重新挂载当前照片，不误触发下一页请求',async()=>{
  const h=cardHarness(async()=>({items:[{_id:'one',imageUrl:'https://img.test/one'}],nextCursor:'offset_20'}));
  h.intersect(true);await tick();h.card.data.current=1;
  h.card.imageError({currentTarget:{dataset:{id:'one',url:h.card.data.slides[1].url}}});assert.equal(h.card.data.slides[1].failed,true);
  await h.card.retryImage({currentTarget:{dataset:{kind:'album',id:'one'}}});assert.equal(h.reads.length,1);assert.deepEqual(h.checks,[['cat-one','album','one']]);assert.equal(h.card.data.slides[1].failed,false);
  assert.equal(h.card.data.current,1);h.definition.lifetimes.detached.call(h.card);
});
test('封面重新读取通知首页更新封面链接', async () => {
  const h = cardHarness(async () => ({ items: [] }));
  h.intersect(true); await tick();
  const cover = h.card.data.slides[0];
  h.card.imageError({ currentTarget: { dataset: { id: cover.id, url: cover.url } } });
  assert.equal(h.card.data.slides[0].failed, true);
  await h.card.retryImage({ currentTarget: { dataset: { kind: 'cover', id: 'cover' } } });
  assert.equal(h.events.at(-1)[0], 'coverretry');
  assert.equal(h.reads.length, 1);
  h.definition.lifetimes.detached.call(h.card);
});
test('已翻到第二页后刷新保留照片，慢分页跨过旧有效期也不清空当前相册',async()=>{
  let pendingPage;
  const h=cardHarness(async(id,cursor)=>{
    if(cursor && pendingPage)return pendingPage.promise;
    return cursor?{items:[{_id:'later',imageUrl:'https://img.test/later'}]}:{items:[{_id:'first',imageUrl:'https://img.test/first'}],nextCursor:'offset_20'};
  });
  h.intersect(true);await tick();await h.card.loadAlbum(true);h.card.data.current=2;
  await h.card.loadAlbum(false);assert.equal(h.card.data.slides[h.card.data.current].id,'later');
  assert.equal(h.reads[3][1],'offset_20');
  // 重新开始，以便单独覆盖“追加过程中旧快照过期”的分支。
  h.card._loadedPages=1;await h.card.loadAlbum(false);pendingPage=deferred();
  const adding=h.card.loadAlbum(true);h.c.advance(30001);
  assert.equal(h.card.data.slides.length,2);
  pendingPage.resolve({items:[{_id:'confirmed-later',imageUrl:'https://img.test/confirmed-later'}]});await adding;await tick();
  assert.ok(h.card.data.slides.some(s=>s.id==='confirmed-later'));assert.equal(h.card.data.albumLoaded,true);
  assert.equal(h.reads[h.reads.length-1][1],'offset_20');h.definition.lifetimes.detached.call(h.card);
});
function homeHarness(loader, orderRandom = Math.random) {
  let page;const c=clock();const routes=require('../miniprogram/config/routes');
  const order = require('../miniprogram/utils/cat-order');
  const deps={
    ...require('./helpers/catalog-modules'),'../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../config/env':{mode:'cloud'},'../../config/routes':routes,'../../utils/cat-order':{orderCats:(cats,ids,refresh)=>order.orderCats(cats,ids,refresh,orderRandom)},'../../services/catalog':{listCats:loader},'../../utils/navigation':{navigate(){}},'../../utils/public-view':{ createManualView: require('../miniprogram/utils/public-view').createManualView,createPublicView:fn=>createPublicView(fn,c),REFRESH_AFTER:25000}};
  vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/pages/home/index.js'),'utf8'),{Page(v){page=v;},require:n=>deps[n],Date:{now:c.now},setInterval(){return 1;},clearInterval(){},setTimeout:c.schedule,clearTimeout:c.cancel,wx:{stopPullDownRefresh(){},setNavigationBarTitle(){}}});
  page.changes=[];page.setData=setData;return {page,c};
}
test('首页返回先显示有效快照，静默更新失败仍保留正在浏览的列表',async()=>{
  const cat={_id:'one',name:'橘子',coatColor:'橘色',frequentLocationName:'食堂'};
  let next=Promise.resolve([cat]);const h=homeHarness(()=>next);await h.page.onLoad();h.page.onShow();
  h.page.onHide();const d=deferred();next=d.promise;await h.page.onShow();const loading=h.page.loadCats();
  assert.equal(h.page.data.loading,false);assert.equal(h.page.data.visibleCats[0]._id,'one');
  d.reject(new Error('offline'));await loading;assert.equal(h.page.data.visibleCats[0]._id,'one');assert.equal(h.page.data.error,'');
  h.page.onUnload();
});
test('首页丢弃迟到响应，返回时保留用户已看到的列表',async()=>{
 const cat={_id:'one',name:'橘子'};let next=Promise.resolve([cat]);const h=homeHarness(()=>next);await h.page.onLoad();h.page.onShow();
 const pending=deferred();next=pending.promise;const job=h.page.loadCats();h.page.onHide();
 pending.resolve([{_id:'late',name:'迟到'}]);await job;h.c.advance(600000);await h.page.onShow();
 assert.equal(h.page.data.cats[0]._id,'one');h.page.onUnload();
});
test('首页下拉刷新、静默更新、搜索和筛选保留首次浏览顺序',async()=>{
  let random=0;
  const cats=['a','b','c','d'].map(_id=>({_id,name:'猫'+_id,coatColor:_id==='d'?'黑色':'橘色',frequentLocationName:'图书馆'}));
  const h=homeHarness(async()=>cats,()=>random);await h.page.onLoad();
  const first=Array.from(h.page.data.cats,c=>c._id);
  random=.99;await h.page.loadCats();assert.deepEqual(Array.from(h.page.data.cats,c=>c._id),first);
  await h.page.onPullDownRefresh();assert.deepEqual(Array.from(h.page.data.cats,c=>c._id),first);
  h.page.colorChange({detail:{value:h.page.data.colors.indexOf('橘色')}});
  assert.deepEqual(Array.from(h.page.data.visibleCats,c=>c._id),first.filter(id=>id!=='d'));
  h.page.search({detail:{value:'猫b'}});assert.deepEqual(Array.from(h.page.data.visibleCats,c=>c._id),['b']);
  assert.deepEqual(cats.map(c=>c._id),['a','b','c','d']);h.page.onUnload();
});
function publicPageHarness(name,catalog) {
  let page;const c=clock();
  const deps={
    ...require('./helpers/catalog-modules'),
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../config/env':{mode:'cloud'},'../../config/campus-map':{draftEnabled:false},'../../config/routes':{},
    '../../utils/public-photo':require('../miniprogram/utils/public-photo'),
    '../../services/images':{previewPublicImage(){}},'../../config/enums':{ANNOUNCEMENT_CATEGORIES:['重要通知']},'../../utils/dates':{dateLabel:()=>''},
    '../../utils/cat-order':require('../miniprogram/utils/cat-order'),'../../services/catalog':catalog,'../../utils/navigation':{navigate(){}},'../../utils/submission-draft':{errorText:e=>e.message},
    '../../utils/public-view':{ createManualView: require('../miniprogram/utils/public-view').createManualView,createPublicView:fn=>createPublicView(fn,c),REFRESH_AFTER:25000}
  };
  vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/pages',name,'index.js'),'utf8'),{
    Page(v){page=v;},require:n=>deps[n],Date:{now:c.now},setInterval(){return 1;},clearInterval(){},setTimeout:c.schedule,clearTimeout:c.cancel,wx:{stopPullDownRefresh(){},setNavigationBarTitle(){}}
  });
  page.changes=[];page.setData=setData;return {page,c};
}
test('公告切页和长时间停留保留分类，手动刷新读取新内容',async()=>{
 let reads=0;const {page,c}=publicPageHarness('announcements',{listAnnouncements:async()=>{reads++;return[{_id:'notice',category:'重要通知'}];}});
 await page.onLoad();page.onShow();page.changeCategory({detail:{value:'重要通知'}});page.onHide();c.advance(600000);await page.onShow();
 assert.equal(reads,1);assert.equal(page.data.category,'重要通知');assert.equal(page.data.items.length,1);
 await page.onPullDownRefresh();assert.equal(reads,2);page.onUnload();
});
test('地图切页保留底图并关闭卡片，手动刷新可更新',async()=>{
 let reads=0;const {page,c}=publicPageHarness('map',{getCampusMap:async()=>{reads++;return{id:'campus'};},listLocations:async()=>[{_id:'spot',mapId:'campus',cat:{name:'猫'}}]});
 await page.onLoad();page.onShow();page.selectMarker({detail:{id:'spot'}});page.onHide();c.advance(600000);await page.onShow();
 assert.equal(reads,1);assert.equal(page.data.map.id,'campus');assert.equal(page.data.selected,null);
 await page.refresh();assert.equal(reads,2);page.onUnload();
});

test('首页地图公告返回不自动请求，手动刷新才读取',async()=>{
 for(const kind of ['home','map','announcements']){
 let reads=0;const catalog={listCats:async()=>{reads++;return[{_id:'cat',name:'猫'}];},getCampusMap:async()=>{reads++;return{id:'campus'};},listLocations:async()=>[],listAnnouncements:async()=>{reads++;return[{_id:'notice'}];}};
 const {page,c}=publicPageHarness(kind,catalog);await page.onLoad();page.onShow();page.onHide();c.advance(600000);await page.onShow();
 assert.equal(reads,1);await page.onPullDownRefresh();assert.equal(reads,2);page.onUnload();
 }
});
test('卡片切页保留当前照片且不重复读取',async()=>{
 const h=cardHarness(async()=>({items:[{_id:'one',imageUrl:'https://img.test/one'},{_id:'two',imageUrl:'https://img.test/two'}]}));
 h.intersect(true);await tick();h.card.change({detail:{current:2,source:'touch'}});h.definition.pageLifetimes.hide.call(h.card);
 h.c.advance(600000);h.definition.pageLifetimes.show.call(h.card);h.intersect(true);await tick();
 assert.equal(h.reads.length,1);assert.equal(h.card.data.slides[h.card.data.current].id,'two');h.definition.lifetimes.detached.call(h.card);
});

test('档案切页保留分类，手动请求的迟到响应不能覆盖旧资料',async()=>{
 let reads=0,next=Promise.resolve({_id:'cat',name:'猫'});
 const {page,c}=publicPageHarness('cat-detail',{getCat:()=>{reads++;return next;}});await page.onLoad({id:'cat',tab:'album'});page.onShow();page.onHide();c.advance(600000);await page.onShow();
 assert.equal(reads,1);assert.equal(page.data.activeTab,'album');
 const late=deferred();next=late.promise;const job=page.loadCat(true);page.onHide();late.resolve({_id:'late'});await job;
 assert.equal(page.data.cat._id,'cat');page.onUnload();
});

test('点击首页保持顺序不增加请求，筛选保持，详情返回与静默核验不再换序',async()=>{
 let reads=0;const cats=['a','b','c','d'].map(_id=>({_id,name:_id,coatColor:'橘色',frequentLocationName:'食堂'}));
 const h=homeHarness(async()=>{reads++;return cats;},()=>.999);await h.page.onLoad();h.page.onShow();
 h.page.search({detail:{value:'a'}});const first=Array.from(h.page.data.cats,c=>c._id);
 h.page.onTabItemTap?.();const shuffled=Array.from(h.page.data.cats,c=>c._id);
 assert.deepEqual(shuffled,first);assert.equal(reads,1);assert.equal(h.page.data.keyword,'a');assert.equal(h.page.data.visibleCats[0]._id,'a');
 h.page.onHide();h.page.onShow();assert.deepEqual(Array.from(h.page.data.cats,c=>c._id),shuffled);
 await h.page.loadCats();assert.deepEqual(Array.from(h.page.data.cats,c=>c._id),shuffled);h.page.onUnload();
});
test('再次点击首页保持当前顺序，不触发网络读取',async()=>{
 let reads=0;const cats=['a','b'].map(_id=>({_id,name:_id}));const h=homeHarness(async()=>{reads++;return cats;},()=>.999);
 await h.page.onLoad();h.page.onShow();h.page.onHide();h.c.advance(600000);await h.page.onShow();h.page.onTabItemTap?.();
 assert.equal(reads,1);assert.deepEqual(Array.from(h.page.data.cats,c=>c._id),['a','b']);h.page.onUnload();
});


test('面板进入其他页面再返回保留已挂载照片，长时间不会清空', async () => {
  const h = cardHarness(async () => ({ items: [{ _id: 'album-one', imageUrl: 'https://img.test/one' }] }));
  h.intersect(true); await tick();
  h.card.data.current = 1; const slides = h.card.data.slides, reads = h.reads.length;
  h.card.open();
  h.definition.pageLifetimes.hide.call(h.card);
  assert.equal(h.card.data.inView, false);
  assert.equal(h.card.data.retainPhotos, true);
  assert.equal(h.card.data.slides, slides);
  h.definition.pageLifetimes.show.call(h.card); h.intersect(true); await tick();
  assert.equal(h.card.data.inView, true);
  assert.equal(h.card.data.retainPhotos, false);
  assert.equal(h.card.data.slides, slides);
  assert.equal(h.card.data.current, 1);
  assert.equal(h.reads.length, reads);
  h.intersect(false); assert.equal(h.card.data.retainPhotos, false);
  h.definition.pageLifetimes.hide.call(h.card); h.c.advance(30001);
  assert.equal(h.card.data.slides.length, 2);
  h.definition.lifetimes.detached.call(h.card); assert.equal(h.c.tasks, 0);
});

test('点猫名直接打开档案，既有评分不在图鉴或放大页展示',()=>{
  const h=cardHarness(async()=>({items:[]}));
  h.card.data.cat={_id:'cat-one',community:{overall:3.7,ratingCount:2}};
  h.definition.properties.cat.observer.call(h.card,h.card.data.cat);
  assert.equal(h.card.data.cat.community.overall,3.7);
  assert.equal(h.card.data.ratingStars,undefined);
  const template=fs.readFileSync(path.join(root,'miniprogram/components/cat-card/index.wxml'),'utf8');
  assert.doesNotMatch(template,/ratingStars|card-stars|ratingLabel/);
  assert.match(template,/class="ui-pressable identity" catchtap="openArchive"/);
  h.card.openArchive();
  assert.equal(h.events[0][0],'archive');
  assert.equal(h.events[0][1].catId,'cat-one');
  h.card.setData({unavailable:true});h.card.openArchive();
  assert.equal(h.events.length,1);
  h.definition.lifetimes.detached.call(h.card);
});
test('快捷操作仅在卡片展开且猫咪可用时触发，携带对应猫咪与操作',()=>{
  const h=cardHarness(async()=>({items:[]}));
  const tap=action=>h.card.quickAction({currentTarget:{dataset:{action}}});
  tap('upload');assert.equal(h.events.length,0);
  h.card.setData({expanded:true});
  tap('upload');tap('notes');tap('album');
  assert.deepEqual(h.events.map(e=>[e[0],e[1].catId,e[1].action]),[
    ['quickaction','cat-one','upload'],['quickaction','cat-one','album']
  ]);
  tap('unexpected');h.card.setData({unavailable:true});tap('upload');
  assert.equal(h.events.length,2);
  h.definition.lifetimes.detached.call(h.card);
});
