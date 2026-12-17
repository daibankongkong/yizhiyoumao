const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');

const input = value => ({ detail: { value } });
const tap = dataset => ({ currentTarget: { dataset } });
const ids = rows => Array.from(rows, row => row._id);

function records() {
  const ago = days => new Date(Date.now() - days * 86400000).toISOString();
  return [
    { _id: 'a', name: '橘子', aliases: ['Mimi'], frequentLocationName: '食堂北门', coatColor: '橘白', latestPhotoApprovedAt: ago(3) },
    { _id: 'b', name: '橘子', aliases: ['Mimi II'], frequentLocationName: '图书馆', coatColor: '橘白', latestPhotoApprovedAt: ago(1) },
    { _id: 'c', name: '芝麻', aliases: ['Mimi III'], frequentLocationName: '食堂南门', coatColor: '奶牛', latestPhotoApprovedAt: ago(9) },
    { _id: 'd', name: '小白', frequentLocationName: '食堂北门', coatColor: '奶牛', latestPhotoApprovedAt: ago(2) }
  ];
}

// 复用真正的页面、筛选、表单保护与日期逻辑，隔离微信和数据服务。
async function loadPage(t, name, { cats = records(), wx = {}, community = {}, catalog = {}, submissions = {}, options = {} } = {}) {
  const filename = require.resolve('../miniprogram/pages/' + name + '/index.js');
  const localRequire = createRequire(filename);
  const urls = [];
  const mocks = {
    ...(name === 'map' && catalog.getCampusMap ? { '../../config/env': { mode: 'cloud' } } : {}),
    '../../services/catalog': { listCats: async () => cats, ...catalog },
    '../../services/cat-community': community,
    '../../services/submissions': submissions,
    '../../utils/navigation': { navigate: url => urls.push(url) }
  };
  let page;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    wx: { showToast() {}, ...wx },
    Page(value) { page = value; },
    require: key => mocks[key] || localRequire(key),
    clearTimeout, setTimeout
  }, { filename });
  page.setData = (patch, done) => { Object.assign(page.data, patch); if (done) done(); };
  t.after(() => page.onUnload());
  await page.onLoad(options);
  if (name !== 'me') assert.equal(page.data.error, '');
  return { page, urls };
}

test('图鉴和投稿核对使用同一组地名、毛色、别名，可交换次序或连写，不跨猫拼接', async t => {
  const { page } = await loadPage(t, 'home');
  const { page: upload } = await loadPage(t, 'upload');
  upload.toggleCatSearch();
  for (const [query, expected] of [
    ['食堂 橘白', ['a']], ['橘白 食堂', ['a']], ['食堂橘白', ['a']], ['橘猫食堂', ['a']],
    ['食堂、黑白猫', ['c','d']], ['  食堂  MiMi 奶牛猫 ', ['c']], ['图书馆 橘白', ['b']],
    ['图书馆 奶牛', []], ['食堂  图书馆', []], ['未知地点橘白', []]
  ]) {
    page.search(input(query));
    upload.searchCats(input(query));
    assert.deepEqual(ids(page.data.visibleCats).sort(), expected, query);
    assert.deepEqual(Array.from(upload.data.catMatches, match => match.id).sort(), expected, query);
  }
  page.clearFilters();
  page.quickPlace(tap({area:'食堂'}));
  page.colorChange(input(page.data.colors.indexOf('橘白')));
  assert.deepEqual(ids(page.data.visibleCats), ['a']);
});

test('地图回图鉴只覆盖一次旧条件，点名字直达档案，收藏入口独立', async t => {
  const { setPendingArea } = require('../miniprogram/utils/campus-area');
  const { page, urls } = await loadPage(t, 'home');
  page.search(input('图书馆'));
  page.toggleRecent();
  page.colorChange(input(page.data.colors.indexOf('奶牛')));
  setPendingArea('食堂');
  await page.onShow();
  assert.equal(page.data.recentOnly, false);
  assert.equal(page.data.keyword, '');
  assert.deepEqual(ids(page.data.visibleCats).sort(), ['a','c','d']);
  page.clearFilters();
  page.search(input('图书馆'));
  await page.onShow();
  assert.deepEqual(ids(page.data.visibleCats), ['b']);
  page.openArchive({ detail: { catId:'stale' } });
  page.openArchive({ detail: { catId:'b' } });
  assert.equal(page.data.expandedCat, null);
  page.openFavorites();
  assert.deepEqual(urls, ['/pages/cat-detail/index?id=b','/pages/my-favorites/index']);
});

test('补发旧照只按公开时间显示更新，回到普通图鉴保留实际出现时间', async t => {
  const cat = { ...records()[0], lastSeenAt:'2025-09-10T08:00:00Z', latestPhotoApprovedAt:new Date().toISOString() };
  const { page } = await loadPage(t, 'home', {cats:[cat]});
  page.toggleRecent();
  const { photoUpdateLabel } = require('../miniprogram/utils/favorite-updates');
  assert.equal(page.data.visibleCats[0].photoUpdateLabel, photoUpdateLabel(cat.latestPhotoApprovedAt));
  page.showAll();
  assert.equal(page.data.visibleCats[0].photoUpdateLabel, undefined);
  assert.equal(page.data.visibleCats[0].lastSeenAt, '2025-09-10T08:00:00Z');
});

test('复核记录区分计榜决定与照片审核结果', () => {
  const { presentRecord } = require('../miniprogram/services/submissions');
  for (const [status, label] of [['approved', '已计榜'], ['rejected','未计榜']]) {
    const row = presentRecord({ targetType:'contribution', status }, 'reviews');
    assert.equal(row.title, '计榜复核');
    assert.equal(row.statusLabel, label);
    assert.equal(row.canRetry, false);
    assert.equal(row.nextStep, '');
    assert.notEqual(presentRecord({ targetType:'photo', status }, 'reviews').statusLabel, label);
  }
});

test('大图与照片动画分别记住偏好，切换版式保留当前搜索结果', async t => {
  const storage = new Map();
  const wx = { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value) };
  const { page } = await loadPage(t, 'home', { wx });
  assert.equal(page.data.largePhotos, false);
  assert.equal(page.data.photoMotionEnabled, true);
  page.search(input('芝麻'));
  page.toggleLayout();
  const {page: me} = await loadPage(t, 'me', {wx});
  me.togglePhotoMotion();
  assert.equal(me.data.photoMotionEnabled, false);
  page.onShow();
  assert.equal(page.data.photoMotionEnabled, false);
  assert.deepEqual(ids(page.data.visibleCats), ['c']);
  assert.deepEqual([...storage.values()].sort(), [false, true]);
  const { page: reopened } = await loadPage(t, 'home', { wx });
  assert.equal(reopened.data.largePhotos, true);
  assert.equal(reopened.data.photoMotionEnabled, false);
  reopened.toggleLayout();
  const { page: grid } = await loadPage(t, 'home', { wx });
  assert.equal(grid.data.largePhotos, false);
  assert.equal(grid.data.photoMotionEnabled, false);
});

test('本机存储不可用时仍能浏览并临时切换照片偏好', async t => {
  const fail = () => { throw Error('storage unavailable'); };
  const { page } = await loadPage(t, 'home', { wx: { getStorageSync: fail, setStorageSync: fail } });
  page.toggleLayout();
  assert.equal(page.data.largePhotos, true);
  assert.equal(page.data.photoMotionEnabled, true);
  assert.equal(page.data.visibleCats.length, 4);
});

test('别名、最近更新、快捷地点与毛色取交集，清除筛选保留关键词和时间范围', async t => {
  const { page } = await loadPage(t, 'home');
  page.search(input('mimi'));
  page.toggleRecent();
  assert.deepEqual(ids(page.data.visibleCats), ['b', 'a']);
  page.toggleFilters();
  page.quickPlace(tap({ area: '食堂' }));
  assert.deepEqual(ids(page.data.visibleCats), ['a']);
  page.colorChange(input(page.data.colors.indexOf('奶牛')));
  assert.deepEqual(ids(page.data.visibleCats), []);
  page.toggleFilters();
  page.clearFacets();
  assert.equal(page.data.keyword, 'mimi');
  assert.equal(page.data.recentOnly, true);
  assert.deepEqual(ids(page.data.visibleCats), ['b', 'a']);
  page.showAll();
  assert.deepEqual(ids(page.data.visibleCats).sort(), ['a', 'b', 'c']);
  page.clearSearch();
  assert.equal(page.data.visibleCats.length, 4);
});

test('快捷地点与精确地点互斥，再点快捷地点取消，输入搜索时收起筛选', async t => {
  const { page } = await loadPage(t, 'home');
  page.toggleFilters();
  const library = tap({ area: '图书馆' });
  page.quickPlace(library);
  page.locationChange(input(page.data.locations.indexOf('食堂北门')));
  assert.deepEqual(ids(page.data.visibleCats).sort(), ['a', 'd']);
  page.quickPlace(library);
  assert.deepEqual(ids(page.data.visibleCats), ['b']);
  page.quickPlace(library);
  assert.equal(page.data.visibleCats.length, 4);
  page.focusSearch();
  assert.equal(page.data.filtersOpen, false);
  assert.equal(page.data.searchFocused, true);
});

test('放大保留选中照片，切换猫咪后拒绝上一张卡片的操作，再点进入当前档案', async t => {
  const { page, urls } = await loadPage(t, 'home');
  const photo = { id: 'photo-2', kind: 'album', url: '/sample.jpg' };
  page.photoActions({ detail: { catId: 'a', photo } });
  assert.equal(page.data.expandedPhoto.id, 'photo-2');
  page.photoActions({ detail: { catId: 'b' } });
  page.quickAction({ detail: { catId: 'a', action: 'album' } });
  assert.equal(page.data.expandedPhoto, null);
  assert.equal(page.data.expandedCat._id, 'b');
  assert.deepEqual(urls, []);
  page.photoActions({ detail: { catId: 'b' } });
  assert.deepEqual(urls, ['/pages/cat-detail/index?id=b']);
  page.onHide();
  assert.equal(page.data.expandedCat, null);
});

test('连续点收藏只保存一次，成功后才改状态，迟到的初始列表不能覆盖新结果', async t => {
  let completeSave, completeRead;
  const writes = [];
  const community = {
    favorites: () => new Promise(resolve => { completeRead = resolve; }),
    mine: async () => ({ available: true, mine: { favorite: false, version: 7 } }),
    save: payload => new Promise(resolve => { writes.push(payload); completeSave = resolve; })
  };
  const { page } = await loadPage(t, 'home', { community });
  const read = page.readFavorites();
  const event = { detail: { catId: 'a' } };
  const save = page.favoriteCat(event);
  await page.favoriteCat(event);
  assert.equal(page.data.favoritePending, 'a');
  assert.ok(!page.data.favorites.a);
  assert.deepEqual(writes.map(w => [w.catId, w.kind, w.value, w.expectedVersion]), [['a', 'favorite', true, 7]]);
  completeSave();
  await save;
  completeRead({ catIds: [] });
  await read;
  assert.equal(page.data.favoritePending, '');
  assert.equal(page.data.favorites.a, true);
});

test('投稿搜别名与地点可分辨同名猫，切换对象后必须重新确认，保留照片和地点', async t => {
  const sent = [];
  const { page } = await loadPage(t, 'upload', {
    options: { catId: 'a' },
    submissions: { async submitPhoto(payload) { sent.push(payload); return { status: 'pending' }; } }
  });
  page.setData({ photoPath: '/sample.jpg', uploadSessionId: 'demo-upload', location: '图书馆东门' });
  page.confirmCat(input(['confirmed']));
  page.toggleCatSearch();
  page.searchCats(input('  mimi II  '));
  assert.deepEqual(Array.from(page.data.catMatches, cat => cat.id), ['b', 'c']);
  page.searchCats(input('图书馆'));
  assert.equal(page.data.catMatches.length, 1);
  const result = page.data.catMatches[0];
  page.chooseSearchResult(tap({ id: result.id, index: 0 }));
  assert.equal(page.data.selectedCatId, 'a');
  page.chooseSearchResult(tap({ id: result.id, index: String(result.index) }));
  assert.equal(page.data.selectedCatId, 'b');
  assert.equal(page.data.searchingCats, false);
  assert.equal(page.data.confirmed, false);
  await page.submit();
  assert.equal(sent.length, 0);
  assert.equal(page.data.invalidField, 'cat');
  page.confirmCat(input(['confirmed']));
  await page.submit();
  assert.deepEqual(sent.map(p => [p.catId, p.uploadSessionId, p.discoveredLocation]), [['b', 'demo-upload', '图书馆东门']]);
});

test('收藏只看更新按猫咪计数，隐藏项无法跳转，点击封面直达相册', async t => {
  const cats = records();
  cats[0].photoUpdates = { windowDays: 7, recentCount: 3, latestApprovedAt: cats[0].latestPhotoApprovedAt };
  cats[1].photoUpdates = { windowDays: 7, recentCount: 0, latestApprovedAt: null };
  const { page, urls } = await loadPage(t, 'my-favorites', {
    community: { favorites: async () => ({ catIds: ids(cats) }) },
    catalog: { getCatsByIds: async () => cats }
  });
  assert.equal(page.data.recentCount, 1);
  page.toggleRecent();
  for (const id of ['a', 'b', 'c']) page.open(tap({ id, tab: 'album' }));
  assert.deepEqual(urls, ['/pages/cat-detail/index?id=a&tab=album']);
  page.toggleRecent();
  page.open(tap({ id: 'b' }));
  assert.equal(urls[1], '/pages/cat-detail/index?id=b');
  page.onHide();
  assert.equal(page.data.recentCount, 0);
  assert.equal(page.data.cats.length, 0);
});

test('投稿开关未读到或暂停时，首页和展开卡片都不能进入投稿流程', async t => {
  const { page, urls } = await loadPage(t, 'home');
  page.photoActions({ detail: { catId: 'a' } });
  function trySubmit() {
    page.openPhoto();
    page.quickAction({ detail: { catId: 'a', action: 'upload' } });
  }
  page.setData({ demo: false, submissionStatusReady: false, submissionPaused: false });
  trySubmit();
  page.setData({ submissionStatusReady: true, submissionPaused: true });
  trySubmit();
  assert.deepEqual(urls, []);
  page.setData({ submissionPaused: false });
  trySubmit();
  assert.deepEqual(urls, ['/pages/upload/index', '/pages/upload/index?catId=a']);
});

test('校园点位列表随刷新移除失效点，单个点仍可选择并进入对应档案', async t => {
  const cats = records();
  const map = { id: 'campus', version: 1 };
  let locations = cats.map((cat, i) => ({
    _id: 'marker-' + cat._id, catId: cat._id, cat, mapId: map.id, xRatio: (i+1)/6, yRatio: .42
  }));
  const { page, urls } = await loadPage(t, 'map', {
    catalog: { getCampusMap: async () => map, listLocations: async () => locations }
  });
  page.listMarkers();
  assert.deepEqual(ids(page.data.cluster), ids(locations));
  locations = locations.slice(0,1);
  await page.refresh();
  assert.equal(page.data.listOpen, true);
  assert.deepEqual(ids(page.data.cluster), ['marker-a']);
  page.selectClusterCat(tap({id:'marker-b'}));
  page.openCat();
  assert.deepEqual(urls, []);
  page.selectClusterCat(tap({id:'marker-a'}));
  assert.equal(page.data.listOpen, false);
  page.openCat();
  assert.deepEqual(urls, ['/pages/cat-detail/index?id=a']);
  page.closeCard();
  page.listMarkers();
  page.resetMap();
  assert.equal(page.data.listOpen, false);
  assert.equal(page.data.cluster.length, 0);
});

test('演示地图直接显示示例底图和地点，无需云服务', async t => {
  const { page } = await loadPage(t, 'map');
  assert.equal(page.data.map.id, 'example-campus-map');
  assert.equal(page.data.places.length, 16);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.error, '');
});
