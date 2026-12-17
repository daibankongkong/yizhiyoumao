const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const campus = require('../miniprogram/config/campus-map');
const tiles = require('../miniprogram/utils/campus-map-tiles');
const manifest = require('../miniprogram/config/campus-map-tiles');
const { matchesAtlas } = require('../admin/lib/map-service');
const tileUrls = Object.fromEntries(manifest.levels.flatMap(level =>
  level.tiles.map(t => [t.id, 'https://assets.test/' + t.id])));
const current = { ...campus.draft, widthPx: 1254, heightPx: 1254, tileUrls };
function setup(map, picker = false) {
  let component;
  vm.runInNewContext(fs.readFileSync('miniprogram/components/campus-map-board/index.js', 'utf8'), {
    Component(def) { component = def; }, require: () => tiles, setTimeout, clearTimeout
  });
  const frame = { top: 0, left: 0, width: 390, height: 671 };
  const board = {
    ...component.methods,
    data: { ...component.data, map, fullscreen: !picker, picker, point: { xRatio: .725, yRatio: .6227 } },
    _overlayRects: { frame, board: { ...frame, height: 390 } },
    setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback(); },
    scheduleOverlay() {}, triggerEvent(name) { this.event = name; },
    refresh(next) { this.data.map = next; component.observers.map.call(this, next); }
  };
  component.lifetimes.attached.call(board);
  return board;
}

test('小程序和电脑后台共用无文字矢量图，16 个原始地点由界面叠加', () => {
  const svg = fs.readFileSync('miniprogram' + campus.atlasSrc, 'utf8');
  assert.equal(fs.readFileSync('admin/public/campus-atlas.svg', 'utf8'), svg);
  assert.match(svg, /viewBox="0 0 900 900"/);
  assert.doesNotMatch(svg, /<(?:text|image|script|foreignObject)\b|href="[^#]/i);
  assert.equal(campus.places.length, 16);
  for (const ref of svg.matchAll(/xlink:href="#([^"]+)"/g)) assert.ok(svg.includes('id="' + ref[1] + '"'));
});

test('两档底图和选点视图都优先显示矢量图，不在放大或刷新时叠加 45 张旧切片', () => {
  for (const map of [campus.draft, current]) for (const picker of [true, false]) {
    const board = setup(map, picker);
    assert.equal(board.data.atlasSrc, campus.atlasSrc);
    board.renderTiles();
    board._overlayRects.board = { top: -800, left: -400, width: 1950, height: 1950 };
    board.refresh(current);
    assert.equal(board.data.atlasSrc, campus.atlasSrc);
    assert.equal(board.data.visibleTiles.length, 0);
    assert.equal(board.data.resetting, false);
  }
});

test('矢量图失败时整套回到原图，原坐标保持，更新签名不反复尝试失败的 SVG', () => {
  const board = setup(current);
  const point = board.data.point;
  const fail = src => board.imageError({currentTarget: {dataset: {src}}});
  fail(campus.atlasSrc);
  assert.equal(board.data.atlasSrc, '');
  assert.equal(board.event, undefined);
  board.refresh({ ...current, tileUrls: { ...tileUrls } });
  assert.equal(board.data.atlasSrc, '');
  assert.equal(board.data.visibleTiles.length, 9);
  assert.equal(board.data.point, point);
  fail(campus.atlasSrc);
  assert.equal(board.event, undefined);
  fail(current.imageUrl);
  assert.equal(board.event, 'imageerror');
});

test('地图换版、换校区、登记尺寸异常时禁止混用校园图与旧切片', () => {
  for (const patch of [{id:'other'}, {campusId:'other'}, {version:4}, {widthPx:810,heightPx:810}, {heightPx:900}]) {
    const next = { ...current, ...patch };
    assert.equal(matchesAtlas(next), false);
    const board = setup(current);
    board.measure = () => {};
    board.refresh(next);
    assert.equal(board.data.atlasSrc,'');
    assert.equal(board.data.visibleTiles.length,0);
    assert.equal(tiles.matches(next),false);
  }
});
