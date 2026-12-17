const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const demo = require('../miniprogram/services/demo-data');
const routes = require('../miniprogram/config/routes');
const { presentCat } = require('../miniprogram/utils/labels');
const { dateLabel } = require('../miniprogram/utils/dates');
const root = path.resolve(__dirname, '..');
function pageHarness(name, deps, app = { globalData: { user: null } }) {
  deps = { '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, ...deps };
  let page;
  const wx = { stopPullDownRefresh() { this.refreshStopped = true; }, setNavigationBarTitle(value) { this.title = value.title; } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/pages', name, 'index.js'), 'utf8'), {
    Page(value) { page = value; },
    require(n) { if (n in require('./helpers/catalog-modules')) return require('./helpers/catalog-modules')[n]; if (n === '../../utils/page-experience') return require('../miniprogram/utils/page-experience'); if (n in deps) return deps[n]; if (n === '../../utils/public-photo') return require('../miniprogram/utils/public-photo'); if (n === '../../utils/public-view') return require('../miniprogram/utils/public-view'); throw new Error('Unexpected ' + n); },
    getApp() { return app; }, setTimeout:()=>1, clearTimeout(){}, wx, Array, Object, Set, Promise, encodeURIComponent
  });
  page.data = { ...page.data };
  page.setData = function(data) { Object.assign(this.data, data); };
  return { page, wx, app };
}
function homeDeps(catalog, navigate = () => {}) {
  const order = require('../miniprogram/utils/cat-order');
  return { '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../config/env': { mode: 'demo' }, '../../config/routes': routes, '../../utils/cat-order': { orderCats: (cats, ids, refresh) => order.orderCats(cats, ids, refresh, () => .999) }, '../../services/catalog': catalog, '../../utils/navigation': { navigate } };
}
test('首页搜索与筛选可组合且不改变原始档案', async () => {
  const h = pageHarness('home', homeDeps({ async listCats() { return demo.cats.map(presentCat); } }));
  await h.page.loadCats();
  assert.equal(h.page.data.visibleCats.length, 2);
  h.page.search({ detail: { value: '橘子' } });
  assert.equal(h.page.data.visibleCats.length, 1);
  h.page.colorChange({ detail: { value: 2 } });
  assert.equal(h.page.data.visibleCats.length, 0);
  h.page.clearFilters();
  assert.equal(h.page.data.visibleCats.length, 2);
  assert.equal(h.page.data.keyword, '');
  assert.equal(h.page.data.locationIndex, 0);
  assert.equal(h.page.data.colorIndex, 0);
  assert.equal(demo.cats.length, 2);
});
test('首页点击卡片打开居中预览，关闭后保留列表并可打开其他卡片，再次点击进入档案', async () => {
  const urls = [];
  const h = pageHarness('home', homeDeps({ async listCats() { return demo.cats; } }, url => urls.push(url)));
  await h.page.loadCats();
  const before = h.page.data.visibleCats.map(cat => cat._id).join(',');
  h.page.photoActions({ detail: { catId: 'demo-orange', photo: { id: 'cover', kind: 'cover', url: 'https://example.test/cat.jpg' } } });
  assert.equal(h.page.data.expandedCatId, 'demo-orange');
  assert.equal(h.page.data.expandedCat._id, 'demo-orange');
  assert.equal(h.page.data.expandedPhoto.url, 'https://example.test/cat.jpg');
  assert.equal(urls.length, 0);
  h.page.closeExpanded();
  assert.equal(h.page.data.expandedCatId, '');
  assert.equal(h.page.data.expandedCat, null);
  assert.equal(h.page.data.expandedPhoto, null);
  assert.equal(h.page.data.visibleCats.map(cat => cat._id).join(','), before);
  h.page.photoActions({ detail: { catId: 'demo-sesame' } });
  assert.equal(h.page.data.expandedCatId, 'demo-sesame');
  assert.equal(h.page.data.expandedCat._id, 'demo-sesame');
  assert.equal(urls.length, 0);
  h.page.photoActions({ detail: { catId: 'demo-sesame' } });
  assert.equal(urls[0], routes.cat_detail + '?id=demo-sesame');
});
test('放大照片保留上传和看相册，便利贴移到档案，旧按钮不再导航', async () => {
  const urls = [];
  const h = pageHarness('home', homeDeps({ async listCats() { return demo.cats; } }, url => urls.push(url)));
  await h.page.loadCats();
  for (const action of ['upload', 'notes', 'album']) {
    h.page.photoActions({ detail: { catId: 'demo-orange' } });
    h.page.quickAction({ detail: { catId: 'demo-orange', action } });
    // 返回首页时再次选择卡片，避免测试依赖页面生命周期。
    h.page.closeExpanded();
  }
  assert.deepEqual(urls, [routes.upload + '?catId=demo-orange', routes.cat_detail + '?id=demo-orange&tab=album']);
  h.page.quickAction({ detail: { catId: 'missing', action: 'upload' } });
  h.page.quickAction({ detail: { catId: 'demo-orange', action: 'invalid' } });
  assert.equal(urls.length, 2);
});
test('点击不存在的猫、关闭弹层后点击旧快捷操作均不会导航', async () => {
  const urls = [];
  const h = pageHarness('home', homeDeps({ async listCats() { return demo.cats; } }, url => urls.push(url)));
  await h.page.loadCats();
  h.page.photoActions({ detail: { catId: 'missing' } });
  assert.equal(h.page.data.expandedCatId, '');
  h.page.photoActions({ detail: { catId: 'demo-orange' } });
  h.page.closeExpanded();
  h.page.quickAction({ detail: { catId: 'demo-orange', action: 'upload' } });
  assert.deepEqual(urls, []);
});
test('首页下拉刷新保留筛选，筛选值消失时安全恢复', async () => {
  let cats = demo.cats;
  const h = pageHarness('home', homeDeps({ async listCats() { return cats; } }));
  await h.page.loadCats();
  h.page.locationChange({ detail: { value: 1 } });
  h.page.search({ detail: { value: '橘' } });
  await h.page.onPullDownRefresh();
  assert.equal(h.page.data.visibleCats[0]._id, 'demo-orange');
  assert.equal(h.page.data.locationIndex, 1);
  assert.equal(h.wx.refreshStopped, true);
  cats = [demo.cats[1]];
  await h.page.loadCats();
  assert.equal(h.page.data.locationIndex, 0);
  assert.equal(h.page.data.keyword, '橘');
});
test('较慢的旧请求不会覆盖新图鉴，下拉失败保留列表并提示重试', async () => {
  const pending = [];
  const h = pageHarness('home', homeDeps({ listCats() { return new Promise((resolve, reject) => pending.push({ resolve, reject })); } }));
  const first = h.page.loadCats();
  const second = h.page.loadCats();
  pending[1].resolve([demo.cats[1]]); await second;
  pending[0].resolve([demo.cats[0]]); await first;
  assert.equal(h.page.data.cats[0]._id, 'demo-sesame');
  h.wx.showToast = options => { h.wx.toast = options; };
  const failed = h.page.onPullDownRefresh();
  pending[2].reject(new Error('network')); await failed;
  assert.equal(h.page.data.loading, false);
  assert.equal(h.page.data.error, '');
  assert.equal(h.page.data.cats[0]._id, 'demo-sesame');
  assert.match(h.wx.toast.title, /稍后再试/);
  assert.equal(h.wx.refreshStopped, true);
});
test('地图比例坐标与标记到档案入口有效', async () => {
  const urls = [];
  const h = pageHarness('map', { '../../config/env': { mode: 'cloud' }, '../../config/campus-map': { draftEnabled: false }, '../../services/catalog': { async getCampusMap() { return { id: 'demo-map', imageUrl: 'https://example.test/map.jpg' }; }, async listLocations() { return demo.locations.map(item => ({ ...item, cat: demo.cats.find(cat => cat._id === item.catId) })); } }, '../../config/routes': routes, '../../utils/submission-draft': require('../miniprogram/utils/submission-draft'), '../../utils/navigation': { navigate(url) { urls.push(url); } } });
  await h.page.onLoad();
  assert.equal(h.page.data.markers.length, 2);
  assert.equal(h.page.data.markers[0].xRatio, .34);
  h.page.selectMarker({ detail: { id: 'demo-location-1' } });
  h.page.openCat();
  assert.equal(urls[0], routes.cat_detail + '?id=demo-orange');
});
test('档案无效 tab 回到资料；网络错误可重试，撤回档案显示未公开', async () => {
  let result = 'fail';
  const h = pageHarness('cat-detail', {
    '../../config/env': { mode: 'demo' }, '../../services/catalog': { async getCat() { if (result === 'fail') throw new Error('network'); return result; } },
    '../../config/routes': routes, '../../utils/navigation': { navigate() {} }, '../../services/images': { previewPublicImage() {} }
  });
  await h.page.onLoad({ id: 'demo-orange', tab: 'arbitrary' });
  assert.equal(h.page.data.activeTab, 'profile');
  assert.ok(h.page.data.error);
  result = presentCat(demo.cats[0]); await h.page.loadCat();
  assert.equal(h.page.data.cat.name, '橘子'); assert.equal(h.page.data.error, '');
  assert.equal(h.wx.title, '橘子 · 猫咪档案');
  result = null; await h.page.loadCat();
  assert.equal(h.page.data.cat, null); assert.equal(h.page.data.loading, false);
});
test('日期按中国标准时间显示，空或无效时间不伪造记录', () => {
  assert.equal(dateLabel('2026-10-08T17:30:00.000Z', true), '2026.10.09 01:30');
  assert.equal(dateLabel(null), '待记录');
  assert.equal(dateLabel('invalid'), '待记录');
  assert.equal(presentCat({ status: 'under_observation' }).statusLabel, '重点观察中');
  assert.deepEqual(presentCat({}).personalityTags, []);
});
test('我的页面刷新云端身份：权限撤销或连接失败后不保留志愿者入口', async () => {
  const app = { globalData: { user: { nickname: '校园观察者', role: 'volunteer' } } };
  let fail = false;
  const h = pageHarness('me', {
    '../../config/env': { mode: 'cloud' }, '../../config/routes': routes,
    '../../services/auth': { async login() { if (fail) throw new Error('suspended'); const user = { nickname: '校园观察者', role: 'user' }; app.globalData.user = user; return user; } },
    '../../utils/navigation': { navigate() { throw new Error('unexpected privileged navigation'); } }
  }, app);
  await h.page.onShow();
  assert.equal(h.page.data.roleLabel, '普通用户'); assert.equal(h.page.data.isVolunteer, false);
  fail = true; await h.page.onShow();
  assert.equal(h.page.data.user, null); assert.equal(app.globalData.user, null);
  assert.equal(h.page.data.isVolunteer, false); assert.ok(h.page.data.authError);
  h.page.volunteerCenter();
});
test('云图片预览先取得临时地址，失败时不打开损坏的地址', async () => {
  const originalWx = global.wx;
  const { previewPublicImage } = require('../miniprogram/services/images');
  let opened = null;
  let notice = '';
  let fail = false;
  global.wx = {
    cloud: { async getTempFileURL(options) { assert.deepEqual(options.fileList, ['cloud://public-cover']); return { fileList: fail ? [{ status: -1 }] : [{ status: 0, tempFileURL: 'https://example.test/approved.jpg' }] }; } },
    previewImage(options) { opened = options; },
    showToast(options) { notice = options.title; }
  };
  try {
    await previewPublicImage('cloud://public-cover');
    assert.equal(opened.current, 'https://example.test/approved.jpg');
    opened = null; fail = true;
    await previewPublicImage('cloud://public-cover');
    assert.equal(opened, null); assert.ok(notice);
  } finally { global.wx = originalWx; }
});

test('首次进入我的页面自动连接，无需手点按钮，恢复已保存昵称',async()=>{
 const app={globalData:{user:null}};let connections=0;
 const h=pageHarness('me',{
  '../../config/env':{mode:'cloud'},'../../config/routes':routes,
  '../../services/auth':{async login(){connections++;app.globalData.user={userId:'u_test',nickname:'云端已保存昵称',avatarFileId:'',role:'user'};return app.globalData.user;}},
  '../../utils/navigation':{navigate(){}}
 },app);
 await h.page.onShow();assert.equal(connections,1);assert.equal(h.page.data.user.nickname,'云端已保存昵称');assert.equal(h.page.data.loggingIn,false);assert.equal(h.page.data.authError,'');
});

test('档案头图按整屏三分之一显示，不随可用窗口高度缩小', async () => {
  for (const windowHeight of [671, 756]) {
    const h = pageHarness('cat-detail', {
      '../../config/env': { mode: 'demo' }, '../../services/catalog': { async getCat() { return null; } },
      '../../config/routes': routes, '../../utils/navigation': { navigate() {} }, '../../services/images': { previewPublicImage() {} }
    });
    h.wx.getWindowInfo = () => ({ windowWidth: 390, screenHeight: 844, windowHeight });
    await h.page.onLoad({ id: 'cat_test' });
    assert.equal(h.page.data.coverOffset, 281);
    assert.ok(h.page.data.coverHeight > h.page.data.coverOffset, '照片覆盖圆角面板背后的区域');
    h.page.onUnload();
  }
});
