const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const campus = require('../miniprogram/config/campus-map');
function harness(getCampusMap, enabled = true, getLocations = async () => [{ _id: 'location', mapId: 'confirmed-map', catId: 'cat', cat: { name: '猫咪' } }]) {
  let page, locationReads = 0;
  const draft = { ...campus.draft };
  const deps = { '../../config/env': { mode: 'cloud' }, '../../utils/public-photo':require('../miniprogram/utils/public-photo'),'../../config/campus-map': { ...campus, draftEnabled: enabled, draft },
    '../../utils/campus-area': require('../miniprogram/utils/campus-area'), '../../utils/dates': require('../miniprogram/utils/dates'),
    '../../services/catalog': { getCampusMap, listLocations() { locationReads++; return getLocations(); } },
    '../../config/routes': {}, '../../utils/navigation': { navigate() {} }, '../../utils/public-view': require('../miniprogram/utils/public-view'), '../../utils/submission-draft': { errorText(error) { return error.message; } } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/pages/map/index.js'), 'utf8'), { Page(value) { page = value; }, require(name) { if (!(name in deps)) throw new Error(name); return deps[name]; }, wx: { stopPullDownRefresh() {} }, setTimeout:()=>1, clearTimeout(){}, Object, Array, encodeURIComponent });
  page.setData = patch => Object.assign(page.data, patch);
  return { page, draft, reads: () => locationReads };
}
test('无正式底图时不展示猫咪点位；只展示与正式底图匹配的点位', async () => {
  const h = harness(async () => null); await h.page.onLoad();
  assert.equal(h.page.data.draftMap, true); assert.equal(h.page.data.map.id, campus.draft.id); assert.equal(h.reads(), 1); assert.equal(h.page.data.markers.length, 0);
  h.page.data.markers = [{ _id: 'fake', cat: {} }]; h.page.selectMarker({ detail: { id: 'fake' } }); assert.equal(h.page.data.selected, null);
  const live = harness(async () => ({ id: 'confirmed-map' })); await live.page.onLoad(); assert.equal(live.page.data.draftMap, false); assert.equal(live.page.data.map.id, 'confirmed-map'); assert.equal(live.reads(), 1); assert.equal(live.page.data.markers.length, 1);
  const replaced = harness(async () => ({ id: 'new-map' })); await replaced.page.onLoad(); assert.equal(replaced.page.data.markers.length, 0);
});
test('断网时保留本地底图并显示失败状态；禁用本地底图或首读时离开页面保持空状态', async () => {
  const failed = harness(async () => { throw new Error('network'); }); await failed.page.onLoad(); assert.equal(failed.page.data.map.id, failed.draft.id); assert.equal(failed.page.data.draftMap, true); assert.equal(failed.page.data.error, 'network');
  const disabled = harness(async () => null, false); await disabled.page.onLoad(); assert.equal(disabled.page.data.map, null);
  let resolve; const stale = harness(() => new Promise(r => { resolve = r; })); const loading = stale.page.onLoad(); stale.page.onHide(); resolve(null); await loading; assert.equal(stale.page.data.map, null);
});

test('本地底图在请求完成前可用，底图与点位并行读取，同版正式底图保留本地图片', async () => {
  let resolveMap, resolveLocations;
  const h = harness(() => new Promise(resolve => { resolveMap = resolve; }), true, () => new Promise(resolve => { resolveLocations = resolve; }));
  const loading = h.page.onLoad();
  assert.equal(h.page.data.map, h.draft);
  assert.equal(h.page.data.loading, true);
  assert.equal(h.page.data.markers.length, 0);
  assert.equal(h.reads(), 1);
  resolveMap({ ...h.draft, widthPx: 1254, heightPx: 1254, imageUrl: 'https://map.test/official.jpg', tileUrls: { one: 'https://map.test/tile.jpg' } });
  await new Promise(setImmediate);
  assert.equal(h.page.data.map.imageUrl, h.draft.imageUrl);
  assert.equal(h.page.data.map.widthPx, 1254);
  assert.equal(h.page.data.loading, true);
  assert.equal(h.page.data.markers.length, 0);
  resolveLocations([{ _id: 'local', mapId: h.draft.id, cat: { name: '猫咪' } }]);
  await loading;
  assert.equal(h.page.data.markers.length, 1);
  assert.equal(h.page.data.loading, false);
});
function boardHarness() {
  let component; const callbacks = [], timers = new Map(); let timerId = 0;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/components/campus-map-board/index.js'), 'utf8'), { require: name => require('../miniprogram/utils/campus-map-tiles'), Component(value) { component = value; }, Number, Math, Object, Array, setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); } });
  const board = { ...component.methods, data: { ...component.data, map: { id: 'one', widthPx: 1080, heightPx: 963 }, point: { xRatio: .2, yRatio: .4 }, markers: [{ _id: 'keep' }] }, _alive: true,
    setData(patch, callback) { Object.assign(this.data, patch); if (callback) callbacks.push(callback); }, createSelectorQuery() { let cb; return { select() { return this; }, selectAll() { return this; }, boundingClientRect(fn) { if (fn) cb = fn; return this; }, exec(fn) { callbacks.push(fn || cb); } }; } };
  return { board, callbacks, component, timers, flushTimers() { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } } };
}
test('手势不回写位姿；明确复位分两个渲染周期重建容器，不改变选点和标记', () => {
  const { board, callbacks } = boardHarness();
  const template = fs.readFileSync(path.join(root, 'miniprogram/components/campus-map-board/index.wxml'), 'utf8');
  assert.ok(template.includes('bindchange="change"')); assert.ok(template.includes('scale-max="5"')); assert.ok(!template.includes('scale-value="{{'));
  assert.equal(board.move, undefined); assert.equal(board.zoom, undefined);
  board.resetView(); assert.equal(board.data.boardVisible, false); assert.equal(board.data.resetting, true);
  board.resetView(); assert.equal(callbacks.length, 1);
  callbacks.shift()(); assert.equal(board.data.boardVisible, true); assert.equal(board.data.resetting, false);
  callbacks.shift()(); callbacks.shift()({ width: 300 }); assert.equal(board.data.boardHeight, 300 * 963 / 1080);
  assert.equal(board.data.point.xRatio, .2); assert.equal(board.data.markers[0]._id, 'keep');
});
test('缩放分层显示地点标签且不回写位姿，选点模式不受影响', () => {
  const { board } = boardHarness();
  board.data.fullscreen = true;
  board.data.startX = -120; board.data.startY = -80;
  const patches = []; board.setData = patch => { patches.push(patch); Object.assign(board.data, patch); };
  const scale = value => board.scale({ detail: { scale: value, x: 300, y: 200 } });
  scale(1); scale(1.49); assert.equal(patches.length, 0);
  scale(1.5); assert.equal(board.data.showAllPlaces, true);
  scale(2); scale(1.4); assert.equal(patches.length, 1);
  scale(1.3); assert.equal(board.data.showAllPlaces, false);
  scale(NaN); scale(10); assert.equal(patches.length, 2);
  assert.ok(patches.every(patch => Object.keys(patch).join() === 'showAllPlaces'));
  assert.equal(board.data.startX, -120); assert.equal(board.data.startY, -80);
  assert.equal(board.data.point.xRatio, .2); assert.equal(board.data.markers[0]._id, 'keep');
  board.data.fullscreen = false; scale(2); assert.equal(patches.length, 2);
  board.data.fullscreen = true; board._alive = false; scale(2); assert.equal(patches.length, 2);
});
test('离开组件后迟到复位回调不重建容器；复位期间换图按最新尺寸测量', () => {
  const gone = boardHarness(); gone.board.resetView(); gone.board._alive = false; gone.callbacks.shift()(); assert.equal(gone.board.data.boardVisible, false); assert.equal(gone.callbacks.length, 0);
  const changed = boardHarness(); changed.board.resetView(); changed.board.data.map = { id: 'new', widthPx: 1000, heightPx: 2000 };
  changed.callbacks.shift()(); changed.callbacks.shift()(); changed.callbacks.shift()({ width: 300 }); assert.equal(changed.board.data.boardHeight, 600);
});
test('换底图后迟到尺寸测量不能覆盖新图的显示比例', () => {
  const { board, callbacks } = boardHarness(); board.measure(); board.data.map = { id: 'two', widthPx: 1000, heightPx: 2000 }; board.measure();
  callbacks[1]({ width: 300 }); assert.equal(board.data.boardHeight, 600); callbacks[0]({ width: 300 }); assert.equal(board.data.boardHeight, 600);
});
test('仅刷新底图签名链接不会重置缩放，底图版本或尺寸变化才复位', () => {
  const {board,component}=boardHarness();let resets=0;board.resetView=()=>resets++;
  component.lifetimes.attached.call(board);
  const refreshed={...board.data.map,imageUrl:'https://map.test/image?new-signature'};
  board.data.map=refreshed;component.observers.map.call(board,refreshed);assert.equal(resets,0);
  component.observers.map.call(board,{...refreshed,version:2});assert.equal(resets,1);
  component.observers.map.call(board,{...refreshed,version:2,heightPx:1500});assert.equal(resets,2);
});


function mapBoard() {
 const h=boardHarness();h.board.data.fullscreen=true;h.board.data.picker=false;
 h.board.data.markers=[{_id:'a',xRatio:.4,yRatio:.5,cat:{name:'小白',coverFileId:'https://example.test/cat.jpg'}},{_id:'b',xRatio:.45,yRatio:.5,cat:{name:'小黑'}}];
 h.board.data.places=[{id:'lake',xRatio:.5,yRatio:.5,kind:'area',name:'湖泊'},{id:'food',xRatio:.6,yRatio:.5,kind:'building',number:9,name:'食堂'}];
 h.board.data.selectedId='a';h.board.triggerEvent=(name,detail)=>h.events.push({name,detail});h.events=[];
 return h;
}
function readGeometry(h,rect) { h.flushTimers();h.callbacks.shift()([{left:10,top:100,width:375,height:600},rect]); }
test('标记和地点文字在独立图层绘制，缩放只扩大坐标间距，存储坐标不变',()=>{
 const h=mapBoard(),positions=h.board.data.markers;
 for(const factor of [1,2,5,1]){
  h.board.scale({detail:{scale:factor}});
  readGeometry(h,{left:-100,top:-200,width:600*factor,height:600*factor});
  const [a,b]=h.board.data.overlayMarkers;
  assert.equal(a.left,-110+.4*600*factor);assert.equal(a.top,-300+.5*600*factor);
  assert.equal(b.left-a.left,30*factor);assert.equal(a.cat.name,'小白');
  assert.equal(h.board.data.overlayPlaces.length,factor>=2?2:1);
 }
 assert.equal(h.board.data.markers,positions);assert.equal(positions[0].xRatio,.4);
 const markup=fs.readFileSync(path.join(root,'miniprogram/components/campus-map-board/index.wxml'),'utf8');
 assert.ok(markup.indexOf('class="map-overlay"')>markup.indexOf('</movable-area>'));assert.ok(!markup.includes('markerScale'));assert.ok(!markup.includes('scale({{'));
 const css=fs.readFileSync(path.join(root,'miniprogram/components/campus-map-board/index.wxss'),'utf8');assert.match(css,/map-overlay[^}]*pointer-events:none/);
});
test('连续拖动缩放合并测量，不回写原生位姿；未变的测量不重复渲染',()=>{
 const h=mapBoard(),patches=[];h.board.data.startX=-120;h.board.data.startY=-80;
 h.board.setData=patch=>{patches.push(patch);Object.assign(h.board.data,patch);};
 for(let i=1;i<=30;i++){h.board.scale({detail:{scale:1+i/30}});h.board.change();}
 assert.equal(h.timers.size,1);h.flushTimers();assert.equal(h.callbacks.length,1);
 h.board.change();h.board.change();assert.equal(h.timers.size,0);
 const rects=[{left:0,top:0,width:375,height:600},{left:-100,top:-50,width:1200,height:1200}];
 h.callbacks.shift()(rects);assert.equal(h.timers.size,1);h.flushTimers();const before=patches.length;h.callbacks.shift()(rects);assert.equal(patches.length,before);
 assert.ok(patches.every(p=>Object.keys(p).every(k=>['showAllPlaces','overlayMarkers','overlayPlaces'].includes(k))));
 assert.equal(h.board.data.startX,-120);assert.equal(h.board.data.startY,-80);assert.equal(h.board.data.selectedId,'a');assert.equal(h.board.data.boardVisible,true);
});
test('独立图层点击按实际边界命中猫咪与地点，选中猫优先，空白不触发',()=>{
 const h=mapBoard();const rect=(id,kind)=>({left:100,top:200,width:60,height:70,dataset:{id,kind}});
 const tap=()=>h.board.place({changedTouches:[{clientX:120,clientY:230}]});
 tap();h.callbacks.shift()([rect('lake','place'),rect('a','marker'),rect('b','marker')]);assert.equal(h.events[0].name,'select');assert.equal(h.events[0].detail.id,'a');
 tap();h.callbacks.shift()([rect('lake','place')]);assert.equal(h.events[1].name,'place');
 tap();h.callbacks.shift()([]);assert.equal(h.events.length,2);
 tap();h.board.data.markers=[];h.callbacks.shift()([rect('a','marker')]);assert.equal(h.events.length,2);
 h.board.data.disabled=true;tap();assert.equal(h.callbacks.length,0);
});
test('密集猫咪标记合并，点击返回成员，放大后分开', () => {
  const h = mapBoard();
  h.board.data.clusterPins = true;
  h.board.change();
  readGeometry(h, { left: -20, top: 50, width: 400, height: 400 });
  assert.equal(h.board.data.overlayMarkers.length, 0);
  const [cluster] = h.board.data.overlayClusters;
  assert.equal(cluster.ids.join(','), 'a,b');
  h.board.tapOverlay({ clientX: 150, clientY: 200 });
  h.callbacks.shift()([{ left: 120, top: 170, width: 60, height: 60, dataset: { kind: 'cluster', id: cluster.id } }]);
  assert.equal(h.events[0].name, 'cluster');
  assert.equal(h.events[0].detail.ids.join(','), 'a,b');
  h.board.change();
  readGeometry(h, { left: -430, top: -430, width: 1200, height: 1200 });
  assert.equal(h.board.data.overlayClusters.length, 0);
  assert.equal(h.board.data.overlayMarkers.length, 2);
});
test('换图复位与移除阻止旧测量或点击回写，复位清空旧标记',()=>{
 const h=mapBoard();h.board.change();h.flushTimers();const late=h.callbacks.shift();h.board.resetView();late([{left:0,top:0,width:300,height:500},{left:0,top:0,width:1500,height:1500}]);assert.equal(h.board.data.overlayMarkers.length,0);assert.equal(h.timers.size,0);
 const gone=mapBoard();gone.board.change();gone.flushTimers();const lateGone=gone.callbacks.shift();gone.component.lifetimes.detached.call(gone.board);lateGone([{left:0,top:0,width:300,height:500},{left:0,top:0,width:1500,height:1500}]);assert.equal(gone.board.data.overlayMarkers.length,0);
 const tap=mapBoard();tap.board.place({changedTouches:[{clientX:120,clientY:230}]});tap.component.lifetimes.detached.call(tap.board);tap.callbacks.shift()([{left:100,top:200,width:60,height:70,dataset:{id:'a',kind:'marker'}}]);assert.equal(tap.events.length,0);
});
test('隐藏停止更新，恢复后重新读取；最新标记属性替换旧显示，不因签名续期复位',()=>{
 const h=mapBoard();h.board.change();readGeometry(h,{left:0,top:0,width:600,height:600});
 h.board.data.markers=[h.board.data.markers[1]];h.component.observers['markers, places, selectedId'].call(h.board);assert.equal(h.board.data.overlayMarkers.length,1);assert.equal(h.board.data.overlayMarkers[0]._id,'b');
 h.component.pageLifetimes.hide.call(h.board);assert.equal(h.timers.size,0);h.board.change();assert.equal(h.timers.size,0);
 h.component.pageLifetimes.show.call(h.board);assert.equal(h.timers.size,1);readGeometry(h,{left:-50,top:0,width:1200,height:1200});assert.equal(h.board.data.overlayMarkers[0].left,480);
 for(const factor of [NaN,Infinity,0,6])h.board.scale({detail:{scale:factor}});assert.equal(h.timers.size,0);assert.equal(h.board.data.point.xRatio,.2);
});

test('同场浏览地图切片过期后合并换签，不改变取景、选点或本地底图', async () => {
  const map = { ...campus.draft, widthPx: 1254, heightPx: 1254, imageUrl: 'https://map.test/a.jpg', tileUrls: { a: 'https://map.test/old' } };
  let calls = 0, finish;
  const { page } = harness(() => ++calls === 1 ? Promise.resolve(map) : new Promise(resolve => { finish = resolve; }));
  await page.onLoad();
  await page.renewTileLinks();
  assert.equal(calls, 1);
  const selected = { _id: 'selected' };
  Object.assign(page.data, { selected, focusId: 'lake' });
  page._tileRefreshAfter = Date.now() - 1;
  const first = page.renewTileLinks();
  const second = page.renewTileLinks();
  assert.equal(calls, 2);
  finish({ ...map, tileUrls: { a: 'https://map.test/new' } });
  await Promise.all([first, second]);
  assert.equal(page.data.map.tileUrls.a, 'https://map.test/new');
  assert.equal(page.data.map.imageUrl, '/assets/maps/campus-confirmed.jpg');
  assert.equal(page.data.selected, selected);
  assert.equal(page.data.focusId, 'lake');
  assert.equal(page.data.loading, false);
  await page.renewTileLinks();
  assert.equal(calls, 2);
});

test('地图换签拒绝不同版本与尺寸，页面离开后不接收迟到的新链接', async () => {
  const map = { ...campus.draft, widthPx: 1254, heightPx: 1254, tileUrls: { a: 'old' } };
  for (const patch of [{ version: 4 }, { widthPx: 1300 }, { id: 'new-map' }, null]) {
    let finish, calls = 0;
    const { page } = harness(() => ++calls === 1 ? Promise.resolve(map) : new Promise(resolve => { finish = resolve; }));
    await page.onLoad();
    page._tileRefreshAfter = 0;
    const request = page.renewTileLinks();
    if (!patch) page.onHide();
    finish({ ...map, ...patch, tileUrls: { a: 'new' } });
    await request;
    assert.equal(page.data.map.tileUrls.a, 'old');
  }
});
