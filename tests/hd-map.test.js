const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const tiles = require('../miniprogram/utils/campus-map-tiles');
const manifest = require('../miniprogram/config/campus-map-tiles.js');
const map = { id: manifest.mapId, version: 3, widthPx: 1254, heightPx: 1254 };

test('切片按地图身份和版本隔离，按屏幕像素选层，只保留可见区域', () => {
  const frame = {left:0,top:0,width:375,height:600};
  assert.equal(tiles.visibleTiles({...map,version:4}, frame, frame, 3).length, 0);
  assert.equal(tiles.visibleTiles({...map,id:'other'}, frame, frame, 3).length, 0);
  const overview = tiles.visibleTiles(map, frame, {left:0,top:100,width:375,height:375}, 3);
  assert.equal(overview.length, 9); assert.ok(overview.every(tile => tile.id.startsWith('2508-')));
  const zoomed = tiles.visibleTiles(map, frame, {left:-800,top:-800,width:1875,height:1875}, 3);
  assert.ok(zoomed.length > 0 && zoomed.length < 16);
  assert.ok(zoomed.every(tile => tile.id.startsWith('5016-')));
  assert.equal(tiles.visibleTiles(map, frame, {left:9000,top:9000,width:1875,height:1875}, 3).length, 0);
  for (const level of manifest.levels) {
    assert.ok(level.tiles.every(tile => tile.x >= 0 && tile.y >= 0 && tile.x+tile.width <= 1 && tile.y+tile.height <= 1));
    assert.equal(new Set(level.tiles.map(tile=>tile.fileId)).size,level.tiles.length);
    assert.ok(level.tiles.every(tile=>tile.fileId.includes('/example-tiles-v1/')));
  }
});

function harness(cloud) {
  let definition;
  vm.runInNewContext(fs.readFileSync('miniprogram/components/campus-map-board/index.js','utf8'), {
    require: () => tiles, Component: d => { definition=d; }, wx: {cloud}, setTimeout, clearTimeout
  });
  const board = {...definition.methods, data:{...definition.data,map,fullscreen:true,markers:[],places:[]}, _alive:true,
    _overlayRects:{frame:{left:0,top:0,width:375,height:600},board:{left:0,top:100,width:375,height:375}},
    setData(patch){Object.assign(this.data,patch);}};
  return board;
}
test('切片只使用地图接口签发的HTTPS链接，失败保留底图', () => {
  const board=harness();
  board.renderTiles();assert.equal(board.data.visibleTiles.length,0);
  const urls=Object.fromEntries(manifest.levels[0].tiles.map(tile=>[tile.id,'https://assets.test/'+tile.id]));
  board.data.map={...map,tileUrls:urls};board.renderTiles();assert.equal(board.data.visibleTiles.length,9);
  const firstSource=board.data.visibleTiles[0].src;
  board.data.map={...map,tileUrls:Object.fromEntries(Object.entries(urls).map(([id,url])=>[id,url+'?renewed=1']))};
  board.renderTiles();assert.equal(board.data.visibleTiles[0].src,firstSource,'公开数据刷新不重复下载已显示切片');
  board.tileError({currentTarget:{dataset:{id:manifest.levels[0].tiles[0].id}}});assert.equal(board.data.visibleTiles.length,8);assert.equal(board.data.boardVisible,true);
  board.data.map={...map,id:'other',tileUrls:urls};board.renderTiles();assert.equal(board.data.visibleTiles.length,0);
});
test('服务端仅为指定地图与版本签发切片，失败不阻断普通底图，拒绝非法URL', async () => {
  const maps=require('../cloud-shared/campus-map');
  const row={_id:map.id,version:3,widthPx:1254,heightPx:1254,fileId:'base-map'};
  const calls=[];
  const runtime={cloud:{async getTempFileURL({fileList}) {calls.push(fileList);return {fileList:fileList.map(item=>({fileID:item.fileID,status:0,tempFileURL:'https://assets.test/'+encodeURIComponent(item.fileID)}))};}}};
  const result=await maps.mapDto(runtime,row);assert.equal(Object.keys(result.tileUrls).length,45);assert.equal(calls.length,2);assert.equal(calls[1].length,45);
  assert.ok(!JSON.stringify(result).includes('cloud://'));
  calls.length=0;const other=await maps.mapDto(runtime,{...row,version:4});assert.equal(other.tileUrls,undefined);assert.equal(calls.length,1);
  runtime.cloud.getTempFileURL=async({fileList})=>{if(fileList.length>1)throw new Error('offline');return {fileList:[{fileID:row.fileId,status:0,tempFileURL:'https://assets.test/base'}]};};
  assert.equal((await maps.mapDto(runtime,row)).imageUrl,'https://assets.test/base');
});
test('拖动、双指、取消不触发地点，下一次轻点恢复，tap detail 坐标可用', () => {
  const board=harness();let hits=0;board.tapOverlay=()=>hits++;
  const touch=(x,y)=>({clientX:x,clientY:y});
  board.gestureStart({touches:[touch(10,10)]});board.gestureMove({touches:[touch(30,10)]});board.place({detail:{x:30,y:10}});assert.equal(hits,0);
  board.gestureStart({touches:[touch(10,10),touch(20,20)]});board.place({detail:{x:10,y:10}});assert.equal(hits,0);
  board.gestureStart({touches:[touch(10,10)]});board.gestureCancel();board.place({detail:{x:10,y:10}});assert.equal(hits,0);
  board.gestureStart({touches:[touch(10,10)]});board.place({detail:{x:10,y:10}});assert.equal(hits,1);
});

function signedTiles(suffix = '') {
  return Object.fromEntries(manifest.levels.flatMap(level => level.tiles.map(({ id }) => [id, 'https://assets.test/' + id + suffix])));
}
function portraitBoard() {
  const board = harness();
  board._pixelRatio = 3;
  board.data.boardWidth = 546;
  board.data.map = { ...map, imageUrl: '/assets/maps/campus-confirmed.jpg', tileUrls: signedTiles() };
  board._overlayRects = { frame: { left: 0, top: 0, width: 390, height: 680 }, board: { left: -78, top: 67, width: 546, height: 546 } };
  board.renderTiles();
  return board;
}
function eventFor(tile) { return { currentTarget: { dataset: { id: tile.id, src: tile.src } } }; }
function zoomBoard(board) {
  board._overlayRects.board = { left: -624, top: -479, width: 1638, height: 1638 };
  board.renderTiles();
}
test('竖屏首屏显示 2508 层，不需选择地点或先捏合，签名缺失时仍有本地底图', () => {
  const board = portraitBoard();
  assert.equal(board.data.visibleTiles.length, 9);
  assert.ok(board.data.visibleTiles.every(tile => tile.id.startsWith('2508-')));
  board.data.map = { ...map, imageUrl: '/assets/maps/campus-confirmed.jpg' };
  board.renderTiles();
  assert.equal(board.data.visibleTiles.length, 0);
  assert.equal(board.data.map.imageUrl, '/assets/maps/campus-confirmed.jpg');
  const page = fs.readFileSync('miniprogram/pages/map/index.wxml', 'utf8');
  assert.doesNotMatch(page, /lazy-tiles="\{\{true\}\}"/);
  assert.match(page, /bind:tilerefresh="renewTileLinks"/);
});
test('高密度设备按实际屏幕像素选层，升层保留当前区域，高清到齐后释放垫图', () => {
  const board = portraitBoard();
  const rect = { left: -200, top: 0, width: 700, height: 700 };
  assert.ok(tiles.visibleTiles(map, board._overlayRects.frame, rect, 4)[0].id.startsWith('5016-'));
  zoomBoard(board);
  const high = board.data.visibleTiles.filter(t => t.id.startsWith('5016-'));
  const backing = board.data.visibleTiles.filter(t => t.id.startsWith('2508-'));
  assert.ok(high.length > 0 && high.length < 36);
  assert.equal(backing.length, new Set(high.map(t => tiles.parentTile(t.id).id)).size);
  assert.equal(board.data.visibleTiles[0], backing[0]);
  for (const tile of high) board.tileLoaded(eventFor(tile));
  assert.equal(board.data.visibleTiles.length, high.length);
  assert.ok(board.data.visibleTiles.every(t => t.id.startsWith('5016-')));
});
test('高层单片失败或未签发，仅补对应的下层区域，续签后忽略旧错误', () => {
  const board = portraitBoard();
  zoomBoard(board);
  for (const tile of board.data.visibleTiles.slice()) board.tileLoaded(eventFor(tile));
  const first = board.data.visibleTiles[0];
  const parent = tiles.parentTile(first.id);
  const count = board.data.visibleTiles.length;
  board.tileError(eventFor(first));
  assert.equal(board.data.visibleTiles[0].id, parent.id);
  assert.equal(board.data.visibleTiles.length, count);
  assert.equal(board.data.visibleTiles.filter(t => t.id.startsWith('2508-')).length, 1);
  board.data.map.tileUrls = signedTiles('?renewed');
  board.renderTiles();
  const replacement = board.data.visibleTiles.find(t => t.id === first.id);
  assert.ok(replacement.src.endsWith('?renewed'));
  board.tileLoaded(eventFor(replacement));
  board.tileError(eventFor(first));
  assert.equal(board.data.visibleTiles.length, count);
  assert.ok(board.data.visibleTiles.every(t => t.id.startsWith('5016-')));
  delete board.data.map.tileUrls[first.id];
  board.renderTiles();
  assert.equal(board.data.visibleTiles[0].id, parent.id);
  assert.equal(board.data.visibleTiles.length, count);
});
test('离屏图块不再接收旧回调，重复测量不会重复发送切片', () => {
  const board = portraitBoard();
  const stale = board.data.visibleTiles[0];
  const before = board.data.visibleTiles;
  board.renderTiles();
  assert.equal(board.data.visibleTiles, before);
  zoomBoard(board);
  for (const tile of board.data.visibleTiles.slice()) board.tileLoaded(eventFor(tile));
  const after = board.data.visibleTiles;
  board.tileError(eventFor(stale));
  board.tileLoaded(eventFor(stale));
  assert.equal(board.data.visibleTiles, after);
  assert.equal(board._loadedTiles.has(stale.id), false);
});
