const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const { dateLabel } = require('../miniprogram/utils/dates');
const { createPublicView } = require('../miniprogram/utils/public-view');
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function harness(listRecords, previewResult) {
  let definition; const previews = [], checks = [], timers = [];
  let time = 1000, timerId = 0; const expiryTimers = new Map();
  const clock = { now: () => time, schedule(fn, delay) { const id = ++timerId; expiryTimers.set(id, {fn, at:time+delay}); return id; }, cancel(id) { expiryTimers.delete(id); } };
  const advance = ms => { time += ms; for (const [id, timer] of [...expiryTimers]) if (timer.at <= time) { expiryTimers.delete(id); timer.fn(); } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/cat-records/index.js'), 'utf8'), {
    Component(value) { definition = value; },
    require(name) {
      if (name === '../../services/catalog') return { listRecords, async recordPreview(...args) { checks.push(args); return typeof previewResult === 'function' ? previewResult(...args) : previewResult || { available: true, imageUrls: ['https://cloud.example.test/approved.jpg'] }; } };
      if (name === '../../utils/public-view') return { createManualView: require('../miniprogram/utils/public-view').createManualView, createPublicView: fn => createPublicView(fn, clock), MAX_AGE:30000, REFRESH_AFTER:25000 };
      if (name === '../../utils/dates') return { dateLabel };
      if (name === '../../services/images') return { previewPublicImage(url) { previews.push(url); } };
      throw new Error(name);
    }, Date: {now:clock.now,parse:Date.parse}, setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {}, setInterval(fn) { timers.push(fn); return timers.length; }, clearInterval() {}
  });
  const component = Object.assign({ data: { ...definition.data, cat: { _id: 'cat-one' }, active: 'album' }, _alive: true }, definition.methods);
  const changes = [];
  component.setData = function(value) { changes.push(value); Object.assign(this.data, value); };
  return { component, definition, previews, changes, checks, timers, advance };
}
test('公开记录组件切换tab时旧相册请求不能覆盖新的观察记录', async () => {
  const first = deferred(), second = deferred(); let calls = 0;
  const h = harness(() => ++calls === 1 ? first.promise : second.promise);
  const album = h.component.reload(); h.component.data.active = 'observations';
  const observations = h.component.reload();
  second.resolve({ items: [{ _id: 'observation', observedAt: '2026-10-09T12:00:00Z', catState: 'resting' }], nextCursor: null, catAvailable: true }); await observations;
  first.resolve({ items: [{ _id: 'photo' }], catAvailable: true }); await album;
  assert.equal(h.component.data.items[0]._id, 'observation'); assert.equal(h.component.data.items[0].stateLabel, '休息中'); assert.equal(h.component.data.loading, false);
});
test('公开记录分页失败保留已显示内容，重试追加去重且不丢失游标', async () => {
  let calls = 0;
  const h = harness(async () => { calls++; if (calls === 1) return { items: [{ _id: 'one' }], nextCursor: 'offset_20' }; if (calls === 2) throw new Error('暂时断网'); return { items: [{ _id: 'one' }, { _id: 'two' }], nextCursor: null }; });
  await h.component.reload(); await h.component.more();
  assert.equal(h.component.data.items.length, 1); assert.equal(h.component.data.nextCursor, 'offset_20'); assert.match(h.component.data.error, /断网/);
  await h.component.more(); assert.equal(h.component.data.items.length, 2); assert.equal(h.component.data.nextCursor, null); assert.equal(h.component.data.error, '');
});
test('公开记录组件移除后迟到响应不写界面，隐藏档案空状态不伪造记录', async () => {
  const pending = deferred(), h = harness(() => pending.promise);
  const loading = h.component.reload(); h.definition.lifetimes.detached.call(h.component); const length = h.changes.length;
  pending.resolve({ items: [{ _id: 'late' }] }); await loading; assert.equal(h.changes.length, length);
  const empty = harness(async () => ({ items: [], catAvailable: false })); await empty.component.reload(); assert.equal(empty.component.data.catAvailable, false); assert.equal(empty.component.data.items.length, 0);
});
test('公开照片预览只选择当前已加载记录的URL，任意事件URL不会被读取', async () => {
  const h = harness(async () => ({ items: [{ _id: 'approved', imageUrl: 'https://cloud.example.test/approved.jpg' }] })); await h.component.reload();
  h.component.preview({ currentTarget: { dataset: { id: 'other', url: 'https://attacker.test/private' } } }); assert.equal(h.previews.length, 0);
  await h.component.preview({ currentTarget: { dataset: { id: 'approved', url: 'https://attacker.test/private' } } }); assert.deepEqual(h.previews, ['https://cloud.example.test/approved.jpg']);assert.deepEqual(h.checks[0],['cat-one','album','approved']);
});
test('已加载旧图在放大前被撤回时不打开，网络核验失败也不使用缓存图',async()=>{
  for(const preview of [{available:false,imageUrls:[]},()=>{throw new Error('核验断网');}]){const h=harness(async()=>({items:[{_id:'one',imageUrl:'https://cached.test/old'}]}),preview);await h.component.reload();await h.component.preview({currentTarget:{dataset:{id:'one'}}});assert.equal(h.previews.length,0);}
});
test('离开保留记录且迟到预览不执行，时间不会自动清空',async()=>{
  const wait=deferred(),h=harness(async()=>({items:[{_id:'one',imageUrl:'https://cached.test/old'}]}),()=>wait.promise);await h.component.reload();const job=h.component.preview({currentTarget:{dataset:{id:'one'}}});h.definition.pageLifetimes.hide.call(h.component);assert.equal(h.component.data.items.length,1);wait.resolve({available:true,imageUrls:['https://fresh.test/one']});await job;assert.equal(h.previews.length,0);h.definition.pageLifetimes.show.call(h.component);assert.equal(h.timers.length, 0);h.definition.pageLifetimes.hide.call(h.component);h.advance(30001);assert.equal(h.component.data.items.length,1);
});

test('同猫咪的父对象更新不重读相册，手动核验保留已加载的第二页',async()=>{
  const cursors=[];let wait;
  const h=harness(async(id,type,cursor)=>{cursors.push(cursor);if(wait)await wait.promise;return cursor?{items:[{_id:'second'}],nextCursor:null}:{items:[{_id:'first'}],nextCursor:'offset_20'};});
  await h.component.reload();await h.component.more();assert.equal(h.component.data.items.length,2);
  h.component.data.cat={_id:'cat-one',coverFileId:'fresh-url'};h.definition.observers['cat, active'].call(h.component);
  assert.equal(cursors.length,2);
  wait=deferred();const refresh=h.component.reload();
  assert.equal(h.component.data.items.length,2);assert.equal(h.component.data.loading,false);
  wait.resolve();await refresh;
  assert.deepEqual(cursors,[null,'offset_20',null,'offset_20']);assert.equal(h.component.data.items.length,2);
  h.definition.pageLifetimes.hide.call(h.component);h.definition.pageLifetimes.show.call(h.component);
  assert.equal(cursors.length,4);assert.equal(h.component.data.items[1]._id,'second');
});
test('手动复核失败保留可见内容，切页后由用户再次刷新',async()=>{
 let next=Promise.resolve({items:[{_id:'first'}],nextCursor:'offset_20'});
 const h=harness(()=>next);await h.component.reload();
 h.definition.pageLifetimes.hide.call(h.component);h.advance(30001);assert.equal(h.component.data.items.length,1);
 next=Promise.resolve({items:[{_id:'fresh'}],nextCursor:null});await h.definition.pageLifetimes.show.call(h.component);await h.component.reload();
 await new Promise(r=>setImmediate(r));assert.equal(h.component.data.items[0]._id,'fresh');
 next=Promise.reject(new Error('offline'));await h.component.reload();assert.equal(h.component.data.items[0]._id,'fresh');assert.match(h.component.data.error,/offline/);
});

test('照片时间线按北京时间月份分组，跨页同月合并且不重复照片',async()=>{
 const calls=[];const h=harness(async(id,type,cursor)=>{calls.push([type,cursor]);return cursor?{items:[{_id:'oct',discoveredAt:'2026-09-30T16:00:00Z'},{_id:'sept',discoveredAt:'2026-09-30T15:59:00Z'}],nextCursor:null}:{items:[{_id:'oct',discoveredAt:'2026-09-30T16:00:00Z'},{_id:'unknown'}],nextCursor:'offset_20'};});
 h.component.data.active='timeline';await h.component.reload();await h.component.more();
 assert.deepEqual(calls,[['album',null],['album','offset_20']]);
 assert.equal(h.component.data.monthGroups.length,3);
 assert.equal(h.component.data.monthGroups[0].label,'2026年10月');assert.equal(h.component.data.monthGroups[0].photos.length,1);
 assert.equal(h.component.data.monthGroups[1].label,'2026年9月');assert.equal(h.component.data.monthGroups[2].label,'时间待记录');
 await h.component.preview({currentTarget:{dataset:{id:'sept'}}});assert.deepEqual(h.checks[0],['cat-one','album','sept']);
 h.definition.pageLifetimes.hide.call(h.component);h.advance(30001);assert.equal(h.component.data.monthGroups.length,3);
});
test('观察合并两路审核公开内容，跳过空白照片描述，独立游标不重复读取已结束流',async()=>{
 const calls=[];const h=harness(async(id,type,cursor)=>{calls.push([type,cursor]);if(type==='observations')return{items:[{_id:'same',description:'趴在树下',authorName:'观察者甲',observedAt:'2026-09-01T00:00:00Z'}],nextCursor:null};return cursor?{items:[{_id:'older',description:'在台阶休息',discoveredAt:'2026-08-01T00:00:00Z'}],nextCursor:null}:{items:[{_id:'same',description:'追落叶\n很精神',authorName:'摄影者乙',discoveredAt:'2026-10-01T00:00:00Z',discoveredLocation:'操场',imageUrl:'https://cloud.example.test/public'},{_id:'blank',description:'  '},{_id:'empty'}],nextCursor:'offset_20'};});
 h.component.data.active='observations';await h.component.reload();
 assert.equal(h.component.data.items.length,2);assert.equal(h.component.data.items[0].description,'追落叶\n很精神');assert.equal(h.component.data.items[0]._id,'photo:same');assert.equal(h.component.data.items[0].authorName,'摄影者乙');assert.equal(h.component.data.items[1].authorName,'观察者甲');
 await h.component.more();assert.equal(h.component.data.items.length,3);assert.equal(h.component.data.nextCursor,null);
 assert.deepEqual(calls,[['observations',null],['album',null],['album','offset_20']]);
 await h.component.preview({currentTarget:{dataset:{id:'photo:same'}}});assert.deepEqual(h.checks[0],['cat-one','album','same']);
 await h.component.preview({currentTarget:{dataset:{id:'same'}}});assert.deepEqual(h.checks[1],['cat-one','observations','same']);
});
test('合并观察临时失败保留完整旧快照，确认撤回则立即清除',async()=>{
 let fail=false;const h=harness(async(id,type)=>{if(fail&&type==='album')throw Error('网络失败');return {items:[{_id:type,description:'日常记录'}],catAvailable:true};});
 h.component.data.active='observations';await h.component.reload();assert.equal(h.component.data.items.length,2);fail=true;await h.component.reload();assert.equal(h.component.data.items.length,2);assert.match(h.component.data.error,/网络失败/);
 const hidden=harness(async(id,type)=>({items:[{_id:type,description:'不能显示'}],catAvailable:type!=='album'}));hidden.component.data.active='observations';await hidden.component.reload();assert.equal(hidden.component.data.items.length,0);assert.equal(hidden.component.data.catAvailable,false);
});
test('照片描述分页为空时仍可继续读取后续描述，刷新保留已加载页数',async()=>{
 const calls=[];const h=harness(async(id,type,cursor)=>{calls.push([type,cursor]);return type==='observations'?{items:[],nextCursor:null}:cursor?{items:[{_id:'note',description:'在睡觉',discoveredAt:'2026-10-20T00:00:00Z'}],nextCursor:null}:{items:[{_id:'empty',description:''}],nextCursor:'offset_20'};});
 h.component.data.active='observations';await h.component.reload();assert.equal(h.component.data.items.length,0);assert.ok(h.component.data.nextCursor);await h.component.more();assert.equal(h.component.data.items.length,1);await h.component.reload();assert.equal(h.component.data.items.length,1);assert.deepEqual(calls,[['observations',null],['album',null],['album','offset_20'],['observations',null],['album',null],['album','offset_20']]);
});
