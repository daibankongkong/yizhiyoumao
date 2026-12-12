const test = require('node:test');
const assert = require('node:assert/strict');
const { homeHarness } = require('./helpers/home-performance');

function cats() { return Array.from({ length: 16 }, (_, i) => ({ _id: 'cat-' + i, name: '猫咪' + i, aliases: ['别名' + i], coatColor: i % 2 ? '黑白' : '橘色', frequentLocationName: '食堂', coverFileId: 'https://image.test/' + i + '?signature=one' })); }

test('首页手动刷新相同公开内容仍读取网络，视图层不重发卡片；真实字段或签名变化立即同步', async () => {
  const h = homeHarness(cats());
  await h.page.onLoad(); h.changes.length = 0;
  h.advance(25000); await new Promise(setImmediate);
  assert.equal(h.reads(), 1);
  await h.page.loadCats();
  assert.equal(h.reads(), 2);
  assert.equal(h.changes.length, 0);
  h.records[0].coverFileId = 'https://image.test/0?signature=two';
  h.records[0].name = '更新后的猫咪';
  await h.page.loadCats();
  assert.equal(h.page.data.cats.find(cat => cat._id === 'cat-0').name, '更新后的猫咪');
  assert.match(h.page.data.visibleCats.find(cat => cat._id === 'cat-0').coverFileId, /signature=two/);
  assert.equal(h.changes.length, 1);
  h.page.onUnload();
});

test('首页一次搜索只同步一次，仍立即处理关键词、别名和组合筛选', async () => {
  const h = homeHarness(cats()); await h.page.onLoad(); h.changes.length = 0;
  h.page.search({ detail: { value: '别名12' } });
  assert.equal(h.changes.length, 1);
  assert.equal(h.page.data.keyword, '别名12');
  assert.equal(h.page.data.catalogTitle, '搜索结果');
  assert.deepEqual(Array.from(h.page.data.visibleCats, cat => cat._id), ['cat-12']);
  h.page.colorChange({ detail: { value: h.page.data.colors.indexOf('黑白') } });
  assert.equal(h.page.data.visibleCats.length, 0);
  h.page.clearSearch(); assert.equal(h.page.data.visibleCats.length, 8);
  h.page.clearFilters(); assert.equal(h.page.data.visibleCats.length, 16);
  h.page.onUnload();
});

test('重试失效封面会重新读取签名并保留首页卡片顺序', async () => {
  const h = homeHarness(cats());
  await h.page.onLoad();
  const order = h.page.data.visibleCats.map(cat => cat._id);
  h.records[0].coverFileId = 'https://image.test/0?signature=renewed';
  await h.page.retryCover({ detail: { catId: 'cat-0' } });
  assert.equal(h.reads(), 1);
  assert.equal(h.detailReads(), 1);
  assert.deepEqual(h.page.data.visibleCats.map(cat => cat._id), order);
  assert.match(h.page.data.visibleCats.find(cat => cat._id === 'cat-0').coverFileId, /signature=renewed$/);
  h.page.onUnload();
});

test('首页最近更新按七天内的审核时间排序，切回全部保留原顺序', async () => {
  const h = homeHarness(cats());
  h.advance(14 * 86400000);
  h.records[0].latestPhotoApprovedAt = new Date(13 * 86400000).toISOString();
  h.records[1].latestPhotoApprovedAt = new Date(14 * 86400000).toISOString();
  h.records[2].latestPhotoApprovedAt = new Date(3 * 86400000).toISOString();
  h.records[3].latestPhotoApprovedAt = new Date(17 * 86400000).toISOString();
  await h.page.onLoad();
  const order = h.page.data.visibleCats.map(cat => cat._id);
  h.page.toggleRecent();
  assert.equal(h.page.data.recentOnly, true);
  assert.equal(h.page.data.visibleCats.map(cat => cat._id).join(','), 'cat-1,cat-0');
  h.page.search({ detail: { value: '别名0' } });
  assert.equal(h.page.data.visibleCats.map(cat => cat._id).join(','), 'cat-0');
  h.page.clearFilters();
  assert.deepEqual(h.page.data.visibleCats.map(cat => cat._id), order);
  h.page.onUnload();
});

test('同一浏览会话保留图鉴，隐藏和时间流逝不会触发刷新或清空', async () => {
  const h = homeHarness(cats()); await h.page.onLoad(); await h.page.loadCats();
  h.page.onHide(); h.changes.length = 0; h.advance(30000);
  assert.equal(h.page.data.visibleCats.length, 16);
  assert.equal(h.page.data.cats.length, 16);
  assert.equal(h.changes.length, 0);
  h.page.onUnload();
});
