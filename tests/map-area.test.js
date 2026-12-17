const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const campus = require('../miniprogram/config/campus-map');
const routes = require('../miniprogram/config/routes');
const { areaForPlace, matchesArea, takePendingArea } = require('../miniprogram/utils/campus-area');

function mapPage(navigate) {
  const file = require.resolve('../miniprogram/pages/map/index.js');
  const local = createRequire(file);
  let page;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page(value) { page = value; },
    require(name) {
      if (name === '../../utils/navigation') return { navigate };
      if (name === '../../services/catalog') return {};
      return local(name);
    }
  });
  page.setData = patch => Object.assign(page.data, patch);
  page.applyMap(campus.draft, [], false);
  return page;
}

test('地图的三个已确认区域沿用图鉴常出没地点筛选，未关联的地点不跳转', async () => {
  const calls = [];
  const page = mapPage(url => { calls.push(url); return true; });
  const supported = { 食堂: '食堂', 图书馆: '图书馆', 主操场: '操场' };
  for (const place of campus.places) {
    const expected = supported[place.name] || '';
    page.selectPlace({ detail: { id: place.id } });
    assert.equal(page.data.selectedPlace.area, expected);
    await page.openAreaCats();
    assert.equal(takePendingArea(), expected);
    assert.equal(takePendingArea(), '');
  }
  assert.deepEqual(calls, [routes.home, routes.home, routes.home]);
  const cat = { name: '橘子', coatColor: '橘白', frequentLocationName: '第二食堂附近' };
  assert.equal(matchesArea(cat, areaForPlace(campus.places.find(p => p.name === '食堂'))), true);
  assert.equal(matchesArea(cat, '操场'), false);
  assert.equal(matchesArea({ name: '食堂', discoveredLocation: '食堂', xRatio: 0.51 }, '食堂'), false);
  assert.equal(matchesArea({}, ''), true);
});

test('跳转前写入区域，连点只执行一次，切换失败不影响下次进入首页', async () => {
  let finish, calls = 0;
  const page = mapPage(() => {
    calls++;
    return new Promise(resolve => { finish = resolve; });
  });
  page.pickPlace({ detail: { value: 7 } });
  const opening = page.openAreaCats();
  await page.openAreaCats();
  assert.equal(calls, 1);
  finish(false);
  await opening;
  assert.equal(takePendingArea(), '');
  const retry = page.openAreaCats();
  assert.equal(takePendingArea(), '食堂');
  finish(true);
  await retry;
  assert.equal(takePendingArea(), '');
});

test('切换中断后未取走的区域会过期，无效地点清除上次选择', () => {
  let now = 0;
  const module = { exports: {} };
  const file = require.resolve('../miniprogram/utils/campus-area');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, Date: { now: () => now } });
  const area = module.exports;
  area.setPendingArea('操场');
  now += 60000;
  assert.equal(area.takePendingArea(), '');
  area.setPendingArea('图书馆');
  area.setPendingArea('北门');
  assert.equal(area.takePendingArea(), '');
});

test('地图选猫按北京时间显示最近记录，刷新后无有效记录就隐藏，补发照片不借用审核日期', () => {
  const page = mapPage();
  const cat = { name: '橘子', lastSeenAt: '2026-11-04T16:30:00Z', latestPhotoApprovedAt: '2026-12-16T05:00:00Z' };
  const marker = { _id: 'food', catId: 'cat', areaName: '第二食堂附近', cat };
  page.applyMap(campus.draft, [marker], false);
  page.selectMarker({ detail: { id: marker._id } });
  assert.equal(page.data.selected.cat.lastSeenLabel, '2026.11.05');
  assert.equal(page.data.selected.areaName, marker.areaName);
  for (const lastSeenAt of [null, 'bad-date']) {
    page.applyMap(campus.draft, [{ ...marker, cat: { ...cat, lastSeenAt } }], false);
    assert.equal(page.data.selected.cat.lastSeenLabel, '');
  }
  const template = fs.readFileSync(require.resolve('../miniprogram/pages/map/index.wxml'), 'utf8');
  assert.match(template, /wx:if="{{selected\.cat\.lastSeenLabel}}"[^>]*>最近记录/);
  assert.match(template, /常出没区域 · 非实时位置/);
  assert.match(template, /wx:if="{{selectedPlace\.area}}"[^>]*bindtap="openAreaCats"/);
});
