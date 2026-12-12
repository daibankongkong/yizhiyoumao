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
test('手机竖屏等比放大 1.4 倍，全览、横屏和选点保持完整画面', () => {
  const board = component(), map = campus.draft, portrait = { width: 390, height: 680 };
  board.data.portraitDetail = true;
  const detail = board.layout(portrait, map);
  assert.equal(detail.boardWidth, 546);
  assert.equal(detail.boardHeight, 546);
  assert.equal(detail.startX, -78);
  assert.equal(board.layout({ width: 700, height: 390 }, map).boardWidth, 390);
  board.data.picker = true;
  assert.equal(board.layout(portrait, map).boardWidth, 390);
  board.data.picker = false; board.data.portraitDetail = false;
  assert.equal(board.layout(portrait, map).boardWidth, 390);
});
test('地点选择与猫咪卡片互斥，刷新同一底图保留选择，换底图不会套用旧标签', () => {
  let page,resets=0;
  const deps={'../../config/env':{mode:'cloud'},'../../utils/public-photo':require('../miniprogram/utils/public-photo'),'../../config/campus-map':campus,'../../services/catalog':{},'../../utils/public-view':{},'../../config/routes':{},'../../utils/navigation':{},'../../utils/submission-draft':{}};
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
