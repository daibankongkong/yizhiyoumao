const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPublicView } = require('../miniprogram/utils/public-view');
const { dateLabel } = require('../miniprogram/utils/dates');
const { homeHarness } = require('./helpers/home-performance');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b;});return {promise,resolve,reject}; }
const cat = {_id:'cat-one',name:'测试猫'};
function harness(t, kind, catalog) {
  let definition, now=0, serial=0;
  const timers=new Map(), patches=[];
  function schedule(fn, delay, repeat=0) { const id=++serial;timers.set(id,{fn,at:now+delay,repeat});return id; }
  const clock={now:()=>now,schedule,cancel:id=>timers.delete(id)};
  const deps={
    ...require('./helpers/catalog-modules'),
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page },
    '../../config/env':{mode:'cloud'},'../../config/routes':{},'../../config/campus-map':{},
    '../../services/catalog':catalog,'../../utils/navigation':{},'../../services/images':{previewPublicImage(){}},
    '../../utils/dates':{dateLabel},'../../utils/submission-draft':{errorText:e=>e.message},
    '../../utils/public-photo':require('../miniprogram/utils/public-photo'),
    '../../utils/public-view':{ createManualView: require('../miniprogram/utils/public-view').createManualView,createPublicView:fn=>createPublicView(fn,clock),REFRESH_AFTER:25000,MAX_AGE:30000}
  };
  const component=kind==='cat-records';
  const source=path.join(process.env.FLOW_SOURCE_ROOT || path.join(__dirname,'..'),'miniprogram',component?'components':'pages',kind,'index.js');
  vm.runInNewContext(fs.readFileSync(source,'utf8'),{
    Page:value=>{definition=value;},Component:value=>{definition=value;},require:name=>deps[name],Date:{now:clock.now,parse:Date.parse},
    setTimeout:schedule,clearTimeout:clock.cancel,setInterval:(fn,delay)=>schedule(fn,delay,delay),clearInterval:clock.cancel,
    wx:{setNavigationBarTitle(){},stopPullDownRefresh(){},showToast(){}}
  });
  const page=component?Object.assign({_alive:true,_visible:true},definition.methods):definition;
  page.data=structuredClone({...definition.data,...(component?{cat,active:'album'}:{})});
  page.setData=patch=>{patches.push({at:now,patch:structuredClone(patch)});Object.assign(page.data,patch);};
  const hide=()=>component?definition.pageLifetimes.hide.call(page):page.onHide();
  const show=()=>component?definition.pageLifetimes.show.call(page):page.onShow();
  t.after(()=>component?definition.lifetimes.detached.call(page):page.onUnload());
  return {page,patches,hide,show,now:()=>now,async start(){const job=component?page.reload():page.onLoad({id:cat._id});if(!component)show();await job;await tick();},async advance(ms){
    const end=now+ms;let steps=0;
    while(true){const due=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at || a[0]-b[0])[0];if(!due)break;
      assert.ok(++steps<500,'不能产生零间隔重试');const [id,timer]=due;now=timer.at;timers.delete(id);
      if(timer.repeat)timers.set(id,{...timer,at:now+timer.repeat});timer.fn();await tick();
    }now=end;await tick();
  }};
}
for (const duration of [22000, 35000]) test('档案慢请求 '+duration+' 毫秒返回后等待手动刷新', async t => {
  const pending=deferred(); let reads=0;
  const h=harness(t,'cat-detail',{getCat:()=>{reads++;return pending.promise;}});
  const job=h.start(); await h.advance(duration); pending.resolve(cat); await job;
  await h.advance(600000); assert.equal(reads,1); assert.equal(h.page.data.cat._id,cat._id);
});
test('档案手动刷新失败可重试，确认撤回后清空',async t=>{
  let reads=0; const h=harness(t,'cat-detail',{getCat:async()=>{reads++;if(reads===2)throw Error('offline');return reads===3?null:cat;}});
  await h.start(); h.page.data.activeTab='timeline';
  await h.page.refreshArchive(); assert.equal(h.page.data.cat._id,cat._id); assert.equal(h.page.data.activeTab,'timeline');
  await h.advance(600000); assert.equal(reads,2);
  await h.page.refreshArchive(); assert.equal(h.page.data.cat,null);
});
test('档案刷新迟到响应不能回填已离开的页面',async t=>{
  const pending=deferred();let reads=0;const h=harness(t,'cat-detail',{getCat:()=>++reads===1?Promise.resolve(cat):pending.promise});
  await h.start();const job=h.page.refreshArchive();h.hide();pending.resolve({_id:'late'});await job;
  assert.equal(h.page.data.cat._id,cat._id);await h.advance(600000);assert.equal(reads,2);
});
test('地图保留选择直到手动刷新，移除标记后收起卡片',async t=>{
  let rows=[{_id:'spot',mapId:'map',catId:cat._id,cat}],reads=0;
  const h=harness(t,'map',{getCampusMap:async()=>{reads++;return{id:'map'};},listLocations:async()=>rows});
  await h.start();h.page.selectMarker({detail:{id:'spot'}});await h.advance(600000);
  assert.equal(reads,1);assert.equal(h.page.data.selected._id,'spot');
  rows=[];await h.page.refresh();assert.equal(reads,2);assert.equal(h.page.data.selected,null);
});
test('相册分页后长期保留，主动刷新重新核验全部已加载页',async t=>{
  const calls=[];const h=harness(t,'cat-records',{listRecords:async(_id,_type,cursor)=>{calls.push(cursor);return cursor?{items:[{_id:'second'}],nextCursor:null}:{items:[{_id:'first'}],nextCursor:'next'};}});
  await h.start();await h.page.more();await h.advance(600000);assert.deepEqual(calls,[null,'next']);
  await h.page.reload();assert.deepEqual(calls,[null,'next',null,'next']);assert.equal(h.page.data.items.length,2);
});
test('相册慢分页及切页保留已读照片，迟到分页不回填',async t=>{
  const pending=deferred();const h=harness(t,'cat-records',{listRecords:async(_id,_type,cursor)=>cursor?pending.promise:{items:[{_id:'first'}],nextCursor:'next'}});
  await h.start();const job=h.page.more();await h.advance(60000);h.hide();pending.resolve({items:[{_id:'late'}],nextCursor:null});await job;
  assert.equal(h.page.data.items.length,1);assert.equal(h.page.data.items[0]._id,'first');
});
test('相册手动刷新失败保留内容，下一次主动刷新可识别撤回',async t=>{
  let count=0;const h=harness(t,'cat-records',{listRecords:async()=>{count++;if(count===2)throw Error('offline');return count===3?{items:[],catAvailable:false}:{items:[{_id:'one'}],nextCursor:null};}});
  await h.start();await h.page.reload();assert.equal(h.page.data.items.length,1);await h.advance(600000);assert.equal(count,2);
  await h.page.reload();assert.equal(h.page.data.items.length,0);assert.equal(h.page.data.catAvailable,false);
});
for(const filter of ['location','color'])test(`首页请求中修改${filter}筛选，响应不会覆盖新选择`,async t=>{
  const source=process.env.FLOW_SOURCE_ROOT?path.join(process.env.FLOW_SOURCE_ROOT,'miniprogram/pages/home/index.js'):undefined;
  const rows=[{_id:'a',name:'A',frequentLocationName:'食堂',coatColor:'橘白'},{_id:'b',name:'B',frequentLocationName:'宿舍',coatColor:'黑白'}];
  const h=homeHarness(rows,source);t.after(()=>h.page.onUnload());await h.page.onLoad();
  const job=h.page.loadCats();h.page[filter+'Change']({detail:{value:2}});await job;
  assert.equal(h.page.data[filter+'Index'],2);assert.deepEqual(Array.from(h.page.data.visibleCats,c=>c._id),['b']);
  rows.splice(1,1);await h.page.loadCats();assert.equal(h.page.data[filter+'Index'],0);
});
