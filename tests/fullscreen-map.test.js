const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const campus = require('../miniprogram/config/campus-map');
function component() {
  let definition;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/components/campus-map-board/index.js'), 'utf8'), { require: name => require('../miniprogram/utils/campus-map-tiles'), Component(d) { definition = d; } });
  const events = [];
  return { ...definition.methods, data: { ...definition.data, fullscreen: true, places: campus.places, focusId: '', picker: false, disabled: false }, triggerEvent(name, data) { events.push({name, data}); }, events };
}
test('示例地点在底图内并具有独立编号', () => {
  assert.equal(campus.places.length, 16);
  assert.equal(new Set(campus.places.map(place => place.id)).size, 16);
  for (const place of campus.places) {
    assert.ok(place.name && place.xRatio > 0 && place.xRatio < 1 && place.yRatio > 0 && place.yRatio < 1);
  }
  assert.ok(fs.existsSync(path.join(root, 'miniprogram', campus.draft.imageUrl)));
});
test('整页地图初始完整呈现横竖屏且等比，所有地点聚焦后可见，选点表单仍保持原尺寸规则', () => {
  const board = component();const map = campus.draft;
  for (const rect of [{width:375,height:620},{width:900,height:380}]) {
    board.data.focusId='';const initial=board.layout(rect,map);
    assert.ok(initial.boardWidth<=rect.width);assert.ok(initial.boardHeight<=rect.height);assert.ok(initial.startX>=0);assert.ok(initial.startY>=0);
    assert.equal(initial.boardWidth / initial.boardHeight, map.widthPx / map.heightPx);
    for(const place of campus.places) {
      board.data.focusId=place.id;const layout=board.layout(rect,map);
      const x=layout.startX+place.xRatio*layout.boardWidth,y=layout.startY+place.yRatio*layout.boardHeight;
      assert.ok(x>=0 && x<=rect.width,place.name);assert.ok(y>=0 && y<=rect.height,place.name);
      assert.ok(layout.startX<=0 && layout.startY<=0);
    }
  }
  board.data.fullscreen=false;
  const embedded=board.layout({width:300,height:999},{widthPx:800,heightPx:1200});
  assert.equal(embedded.boardHeight,450);assert.equal(embedded.frameHeight,420);assert.equal(embedded.startX,0);
});
test('地点点击只接受现有地点；维护选点模式及禁用时不触发地点卡片', () => {
  const board=component();const event={currentTarget:{dataset:{id:'place_11'}}};
  board.choosePlace(event);assert.equal(board.events.length,1);assert.equal(board.events[0].data.id,'place_11');
  board.choosePlace({currentTarget:{dataset:{id:'missing'}}});assert.equal(board.events.length,1);
  board.data.picker=true;board.choosePlace(event);assert.equal(board.events.length,1);
  board.data.picker=false;board.data.disabled=true;board.choosePlace(event);assert.equal(board.events.length,1);
});
test('手机竖屏默认取景同时保留底图两侧的示例地点，全览、横屏和选点保持完整画面', () => {
  const board = component(), map = campus.draft, portrait = { width: 390, height: 680 };
  board.data.portraitDetail = true;
  const detail = board.layout(portrait, map);
  assert.ok(detail.boardWidth > portrait.width);
  assert.equal(detail.boardHeight, detail.boardWidth);
  assert.equal(detail.startX, (portrait.width - detail.boardWidth) / 2);
  assert.ok(detail.startX + detail.boardWidth * 38 / 900 > 0);
  assert.ok(detail.startX + detail.boardWidth * campus.places[13].xRatio < portrait.width);
  assert.equal(board.layout({ width: 700, height: 390 }, map).boardWidth, 390);
  board.data.picker = true;
  assert.equal(board.layout(portrait, map).boardWidth, 390);
  board.data.picker = false; board.data.portraitDetail = false;
  assert.equal(board.layout(portrait, map).boardWidth, 390);
});
function renderBoard(frame, focusId = '', markers = []) {
  const board = component();
  Object.assign(board.data, { clusterPins: true, portraitDetail: true, focusId, markers });
  board._alive = true;
  board.setData = patch => Object.assign(board.data, patch);
  const view = board.layout(frame, campus.draft);
  board._overlayRects = {
    frame: { ...frame, left: 0, top: 0 },
    board: { left: view.startX, top: view.startY, width: view.boardWidth, height: view.boardHeight }
  };
  board.renderOverlay();
  return board;
}
test('窄屏校门位于浮层之间，首屏地名互不相压，各地点可聚焦', () => {
  for (const frame of [{ width: 320, height: 425 }, { width: 390, height: 645 }, { width: 430, height: 710 }]) {
    const { overlayPlaces } = renderBoard(frame).data;
    const gates = overlayPlaces.filter(p => p.kind === 'entrance');
    assert.equal(gates.length, 2);
    for (const gate of gates) {
      assert.ok(gate.left >= 19 && gate.left <= frame.width - 19, gate.name);
      assert.ok(gate.top >= 66 && gate.top <= frame.height - 72, gate.name);
    }
    assert.ok(overlayPlaces.some(p => p.name === '实训楼'));
    const width = p => p.name.length * 12 + (p.kind === 'entrance' ? 14 : 8);
    for (const [i, a] of overlayPlaces.entries()) {
      for (const b of overlayPlaces.slice(i + 1)) {
        assert.ok(Math.abs(a.left - b.left) >= (width(a) + width(b)) / 2 ||
          Math.abs(a.top - b.top) >= 24, a.name + ' / ' + b.name);
      }
    }
    for (const place of campus.places) {
      const focused = renderBoard(frame, place.id).data.overlayPlaces;
      assert.ok(focused.some(p => p.id === place.id), place.name);
    }
  }
});
test('猫咪与地点同位置时保留准确头像坐标，地名避让单个头像和聚合点', () => {
  const frame = { width: 375, height: 550 };
  const east = campus.places[14], food = campus.places[7];
  const markers = [{ ...east, _id: 'a' }, { ...east, _id: 'b' }, { ...food, _id: 'c' }];
  const before = JSON.stringify(markers);
  const map = renderBoard(frame, '', markers);
  const { overlayMarkers, overlayClusters, overlayPlaces } = map.data;
  assert.equal(overlayMarkers.length, 1);
  assert.equal(overlayClusters.length, 1);
  const { board } = map._overlayRects;
  const marker = overlayMarkers[0];
  assert.ok(Math.abs(marker.left - (board.left + board.width * food.xRatio)) <= .25);
  assert.ok(Math.abs(marker.top - (board.top + board.height * food.yRatio)) <= .25);
  assert.ok(!overlayPlaces.some(p => p.id === food.id));
  const gate = overlayPlaces.find(p => p.id === east.id);
  assert.ok(gate && Math.abs(gate.top - overlayClusters[0].top) >= 34);
  const focused = renderBoard(frame, food.id, markers).data;
  const label = focused.overlayPlaces.find(p => p.id === food.id);
  const foodPin = focused.overlayMarkers.find(p => p._id === 'c');
  // 头像直径 36，名称排在下方，58 高的完整标记中心低于头像 11px。
  assert.ok(label && Math.abs(label.top - (foodPin.top + 11)) >= 41);
  assert.equal(JSON.stringify(markers), before);
});
test('地点选择与猫咪卡片互斥，刷新同一底图保留选择，换底图不会套用旧标签', () => {
  let page,resets=0;
  const deps={
    '../../utils/campus-area': require('../miniprogram/utils/campus-area'), '../../utils/dates': require('../miniprogram/utils/dates'),
    '../../config/env':{mode:'cloud'},'../../utils/public-photo':require('../miniprogram/utils/public-photo'),'../../config/campus-map':campus,
    '../../services/catalog':{},'../../utils/public-view':{},'../../config/routes':{},'../../utils/navigation':{},'../../utils/submission-draft':{}
  };
  vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/pages/map/index.js'),'utf8'),{Page(d){page=d;},require:key=>deps[key]});
  page.setData=patch=>Object.assign(page.data,patch);page.selectComponent=()=>({resetView(){resets++;}});
  page.applyMap(campus.draft,[],true);page.data.loading=false;
  page.pickPlace({detail:{value:10}});assert.equal(page.data.selectedPlace.name,'主操场');assert.equal(page.data.focusId,'place_11');
  page.applyMap({...campus.draft},[],true);assert.equal(page.data.selectedPlace.name,'主操场');
  page.pickPlace({detail:{value:10}});assert.equal(resets,1);
  page.toggleGuide();assert.equal(page.data.selectedPlace,null);assert.equal(page.data.guideOpen,true);
  page.resetMap();assert.equal(page.data.focusId,'');assert.equal(page.data.guideOpen,false);
  page.applyMap({id:'another-map'},[{_id:'spot',catId:'cat',cat:{name:'橘子'}}],false);assert.equal(page.data.places.length,0);
  page.selectPlace({detail:{id:'place_11'}});assert.equal(page.data.selectedPlace,null);
  page.selectMarker({detail:{id:'spot'}});assert.equal(page.data.selected.catId,'cat');
});
