const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { presentFavorite, sortFavorites } = require('../miniprogram/utils/favorite-updates');
const { createPublicView } = require('../miniprogram/utils/public-view');
const now = Date.parse('2026-11-11T16:01:00Z');
const summary = (id, latestApprovedAt, recentCount) => ({ _id: id, photoUpdates: { latestApprovedAt, recentCount, windowDays: 7 } });
test('收藏更新时间按北京时间显示今天/昨天，跨年保留年份，缺统计不冒充零更新', () => {
  assert.equal(presentFavorite(summary('a', '2026-11-11T16:00:00Z', 3), now).photoUpdateLabel, '最近照片更新：今天 00:00');
  assert.equal(presentFavorite(summary('a', '2026-11-11T15:59:00Z', 3), now).photoUpdateLabel, '最近照片更新：昨天 23:59');
  assert.equal(presentFavorite(summary('a', '2025-11-01T09:30:00Z', 0), now).photoUpdateLabel, '最近照片更新：2025.11.01 17:30');
  assert.equal(presentFavorite(summary('a', null, 0), now).photoUpdateLabel, '暂无照片更新');
  assert.equal(presentFavorite(summary('a', null, 0), now).photoCountLabel, '近7天暂无新照片');
  assert.equal(presentFavorite({ _id: 'a' }, now).photoCountLabel, '照片更新统计待同步');
});
test('近期有更新的收藏优先，再按最新照片时间排序，其余保留收藏顺序', () => {
  const rows = [summary('old', '2026-10-01T00:00:00Z', 0), summary('early', '2026-11-10T00:00:00Z', 9), summary('late', '2026-11-11T00:00:00Z', 1), summary('none', null, 0)];
  assert.deepEqual(sortFavorites(rows, ['old', 'early', 'late', 'none'], now).map(c => c._id), ['late', 'early', 'none', 'old']);
  assert.equal(rows[0].photoCountLabel, undefined);
});
function harness(favorites, getCatsByIds) {
  let page; const navigations = [], calls = [];
  const deps = { '../../services/cat-community': { favorites: async () => ({ catIds: favorites }) }, '../../services/catalog': { getCatsByIds: async (...args) => { calls.push(args); return getCatsByIds(...args); } }, '../../utils/public-view': { createManualView: require('../miniprogram/utils/public-view').createManualView, createPublicView, REFRESH_AFTER: 25000 }, '../../utils/submission-draft': { errorText: e => e.message }, '../../utils/navigation': { navigate: url => navigations.push(url) }, '../../utils/favorite-updates': { sortFavorites } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/my-favorites/index.js'), 'utf8'), { Page: value => { page = value; }, require: name => deps[name], Date, setInterval, clearInterval });
  page.data = structuredClone(page.data); page.setData = patch => Object.assign(page.data, patch);
  return { page, calls, navigations };
}
test('收藏按20只批量请求更新摘要，只允许打开当前可见收藏，隐藏时清理', async () => {
  const ids = Array.from({ length: 23 }, (_, i) => 'cat-' + i);
  const h = harness(ids, async batch => batch.map(_id => summary(_id, null, 0)));
  try {
    await h.page.onLoad(); assert.equal(h.page.data.cats.length, 23);
    assert.deepEqual(h.calls.map(c => [c[0].length, c[1]]), [[20, true], [3, true]]);
    h.page.open({ currentTarget: { dataset: { id: 'cat-1' } } });
    h.page.open({ currentTarget: { dataset: { id: 'unlisted' } } });
    assert.deepEqual(h.navigations, ['/pages/cat-detail/index?id=cat-1']);
    h.page.onHide(); assert.equal(h.page.data.cats.length, 0);
  } finally { h.page.onUnload(); }
});
test('收藏读取失败保留重试入口，离开后的迟到响应不写回', async () => {
  const h = harness(['one'], async () => { throw Error('offline'); });
  try { await h.page.onLoad(); assert.equal(h.page.data.error, 'offline'); assert.equal(h.page.data.cats.length, 0); } finally { h.page.onUnload(); }
  let resolve; const wait = new Promise(r => { resolve = r; }); const slow = harness(['one'], () => wait);
  try { const job = slow.page.onLoad(); await Promise.resolve(); slow.page.onHide(); resolve([summary('one', null, 0)]); await job; assert.equal(slow.page.data.cats.length, 0); } finally { slow.page.onUnload(); }
});
