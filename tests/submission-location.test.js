const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const campus = require('../miniprogram/config/campus-map');
const point = { mapId: campus.draft.id, mapVersion: campus.draft.version, xRatio: .25, yRatio: .5 };
function harness(load = async () => ({...campus.draft}), properties = {}) {
  let definition;const events=[];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/components/submission-location/index.js'),'utf8'),{
    Component(d){definition=d;}, require(key){return {'../../services/catalog':{getCampusMap:load},'../../config/campus-map':campus,'../../utils/submission-draft':{errorText:e=>e.message}}[key];}
  });
  const component={...definition.methods,data:{...definition.data,value:null,readonly:false,disabled:false,...properties},
    setData(p){Object.assign(this.data,p);},triggerEvent(name,data){events.push({name,data:structuredClone(data)});}};
  definition.lifetimes.attached.call(component);return {component,events,definition};
}
test('默认不打开地图；勾选打开，未点选不确认，确认时才改变投稿字段',async()=>{
  let reads=0;const h=harness(async()=>{reads++;return {...campus.draft};}),c=h.component;
  assert.equal(c.data.enabled,false);assert.equal(c.data.open,false);assert.equal(reads,0);
  await c.toggle({detail:{value:['map']}});assert.equal(c.data.open,true);assert.equal(reads,1);assert.equal(c.data.pendingPoint,null);
  c.confirm();assert.equal(h.events.length,0);
  c.point({detail:point});assert.equal(h.events.length,0);c.confirm();assert.equal(c.data.open,false);assert.deepEqual(h.events[0].data.point,point);
});
test('取消初次标记恢复未勾选；取消重选保留原点；取消勾选清空选点',async()=>{
  const first=harness();await first.component.openMap();first.component.point({detail:point});first.component.cancel();assert.equal(first.component.data.enabled,false);assert.equal(first.events.length,0);
  const old=harness(undefined,{value:point});await old.component.openMap();old.component.point({detail:{...point,xRatio:.8}});old.component.cancel();assert.equal(old.component.data.enabled,true);assert.equal(old.events.length,0);assert.deepEqual(old.component.data.value,point);
  old.component.toggle({detail:{value:[]}});assert.deepEqual(old.events[0].data,{point:null});
});
test('地图故障可取消和重试，取消或卸载后迟到请求不打开地图',async()=>{
  let reads=0;const retry=harness(async()=>{if(!reads++)throw new Error('网络失败');return {...campus.draft};});
  await retry.component.openMap();assert.match(retry.component.data.error,/网络失败/);retry.component.confirm();assert.equal(retry.events.length,0);
  await retry.component.loadMap();assert.equal(retry.component.data.error,'');assert.ok(retry.component.data.map);
  let finish;const late=harness(()=>new Promise(resolve=>{finish=resolve;}));const pending=late.component.openMap();late.component.cancel();finish(campus.draft);await pending;assert.equal(late.component.data.map,null);assert.equal(late.component.data.open,false);
  let resolve;const gone=harness(()=>new Promise(r=>{resolve=r;}));const waiting=gone.component.openMap();gone.definition.lifetimes.detached.call(gone.component);resolve(campus.draft);await waiting;assert.equal(gone.component.data.map,null);
});
test('旧底图选点需要重选；只读查看不允许改点或确认，未知底图不套用旧标记',async()=>{
  const mismatch=harness(async()=>({...campus.draft,version:4}),{value:point});await mismatch.component.openMap();assert.equal(mismatch.component.data.pendingPoint,null);assert.match(mismatch.component.data.notice,/底图已更新/);mismatch.component.confirm();assert.equal(mismatch.events.length,0);
  const view=harness(undefined,{value:point,readonly:true});await view.component.openMap();view.component.point({detail:{...point,xRatio:.9}});view.component.confirm();assert.equal(view.events.length,0);assert.deepEqual({...view.component.data.pendingPoint},point);
  const stale=harness(async()=>({...campus.draft,id:'different-map'}),{value:point,readonly:true});await stale.component.openMap();assert.equal(stale.component.data.map,null);assert.match(stale.component.data.error,/底图已更新/);
});
test('上传中禁用地图操作；错误地图和非法坐标不成为候选点',async()=>{
  const blocked=harness(undefined,{disabled:true});await blocked.component.openMap();assert.equal(blocked.component.data.open,false);
  const h=harness();await h.component.openMap();
  for(const detail of [{...point,mapId:'other'},{...point,xRatio:NaN},{...point,yRatio:-1}])h.component.point({detail});
  assert.equal(h.component.data.pendingPoint,null);h.component.imageError();h.component.point({detail:point});h.component.confirm();assert.equal(h.events.length,0);
});
test('地点标签在选点模式直接标记对应地点，禁用时不触发',()=>{
  let def;vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/components/campus-map-board/index.js'),'utf8'),{require: () => require('../miniprogram/utils/campus-map-tiles'),Component(d){def=d;}});
  const events=[],board={...def.methods,data:{picker:true,disabled:false,map:campus.draft,places:campus.places},triggerEvent:(name,data)=>events.push({name,data})};
  const place=campus.places[0],event={currentTarget:{dataset:{id:place.id}}};board.choosePlace(event);
  assert.equal(events[0].name,'point');assert.deepEqual({...events[0].data},{mapId:campus.draft.id,xRatio:place.xRatio,yRatio:place.yRatio});
  board.data.disabled=true;board.choosePlace(event);assert.equal(events.length,1);
});

test('投稿补充区展开收起不清除描述、时间和地图点，忙碌时不能切换',()=>{
 let definition;
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/components/submission-fields/index.js'),'utf8'),{Component(value){definition=value;},require:()=>require('../miniprogram/utils/form-validation')});
 const c={...definition.methods,data:{...definition.data,compact:true,description:'在台阶休息',date:'2026-10-22',time:'12:30',discoveredPoint:point,disabled:false},setData(value){Object.assign(this.data,value);}};
 assert.equal(c.data.detailsOpen,false);c.toggleDetails();assert.equal(c.data.detailsOpen,true);c.toggleDetails();assert.equal(c.data.detailsOpen,false);
 assert.equal(c.data.description,'在台阶休息');assert.equal(c.data.time,'12:30');assert.deepEqual(c.data.discoveredPoint,point);
 c.data.disabled=true;c.toggleDetails();assert.equal(c.data.detailsOpen,false);
});
