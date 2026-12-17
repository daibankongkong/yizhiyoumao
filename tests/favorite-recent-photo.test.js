const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const { presentCat } = require('../miniprogram/utils/labels');
const { recentPhoto, presentFavorite, photoUpdateLabel } = require('../miniprogram/utils/favorite-updates');

const approvedAt = '2026-12-16T03:30:00.000Z', discoveredAt = '2026-11-16T03:30:00.000Z';
const now = Date.parse('2026-12-16T04:00:00.000Z');
const photo = name => 'https://example.tcb.qcloud.la/yzym/public/cats/' + name + '.jpg?ticket=1';
const cat = id => presentCat({
  _id: id, name: '橘子', coverFileId: photo('cover-' + id), lastSeenAt: discoveredAt,
  photoUpdates: { windowDays: 7, recentCount: 2, latestApprovedAt: approvedAt }
});
const album = id => ({
  catAvailable: true, nextCursor: 'offset_20',
  items: [
    { _id: 'latest', catId: id, approvedAt, discoveredAt, imageUrl: photo('new-' + id) },
    { _id: 'cover', catId: id, approvedAt: discoveredAt, imageUrl: photo('cover-' + id) }
  ]
});
const tick = () => new Promise(resolve => setImmediate(resolve));
const tap = (id, src) => ({ currentTarget: { dataset: { id, tab: 'album', src } } });
function pending() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

// 运行真实收藏页、相册排队器和日期逻辑，只替换公开读取、可见区域与时钟。
async function harness(t, cats, read = album) {
  let page, intersection, time = now, disconnected = 0, reads = 0;
  const calls = [], navigations = [];
  class Clock extends Date { static now() { return time; } }
  function run(file, mocks) {
    const filename = require.resolve('../miniprogram/' + file);
    const local = createRequire(filename), module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, require: key => mocks[key] || local(key), Date: Clock, Page: value => { page = value; }
    }, { filename });
    return module.exports;
  }
  const catalog = {
    async getCatsByIds(ids) { reads++; return cats.filter(item => ids.includes(item._id)); },
    async listRecords(id, type, cursor) { calls.push([id, type, cursor]); return read(id); }
  };
  run('pages/my-favorites/index.js', {
    '../../services/cat-community': { favorites: async () => ({ catIds: cats.map(item => item._id) }) },
    '../../services/catalog': catalog,
    '../../services/public-albums': run('services/public-albums.js', { './catalog': catalog }),
    '../../utils/favorite-updates': run('utils/favorite-updates.js', {}),
    '../../utils/navigation': { navigate: url => navigations.push(url) }
  });
  page.createIntersectionObserver = options => {
    assert.equal(options.observeAll, true);
    return {
      relativeToViewport() { return this; },
      observe(selector, callback) { assert.equal(selector, '.favorite-cat'); intersection = callback; },
      disconnect() { disconnected++; }
    };
  };
  page.setData = (patch, done) => {
    for (const [key, value] of Object.entries(patch)) {
      const path = /^cats\[(\d+)\]\.(\w+)$/.exec(key);
      if (path) page.data.cats[Number(path[1])][path[2]] = value;
      else page.data[key] = value;
    }
    if (done) done();
  };
  t.after(() => page.onUnload());
  await page.onLoad();
  page.onShow();
  return {
    page, calls, navigations, get reads() { return reads; }, get disconnected() { return disconnected; },
    enter: (id, inView = true) => intersection({ intersectionRatio: inView ? 1 : 0, dataset: { id } }),
    advance: ms => { time += ms; }
  };
}

test('只看更新首图按公开时间显示补发的旧照片，全部收藏保留固定封面和真实出现日期', async t => {
  const archive = cat('a');
  const h = await harness(t, [archive]), { page } = h;
  const row = page.data.cats[0];
  assert.match(row.coverThumbnail, /cover-a\.jpg/);
  assert.equal(row.photoUpdateLabel, '最近照片更新：今天 11:30');
  assert.equal(photoUpdateLabel(approvedAt, now), row.photoUpdateLabel);
  assert.equal(archive.lastSeenLabel, '2026.11.16');
  assert.equal(row.community, undefined);
  page.toggleRecent();
  assert.equal(h.calls.length, 0);
  h.enter('a'); h.enter('a'); await tick();
  assert.deepEqual(h.calls, [['a', 'album', null]]);
  assert.match(row.update.src, /new-a\.jpg.*thumbnail\/320x320/);
  assert.equal(row.coverFileId, photo('cover-a'));
  page.openPhoto(tap('a'));
  assert.deepEqual(h.navigations, ['/pages/cat-detail/index?id=a&tab=album']);
  page.toggleRecent();
  assert.equal(h.disconnected, 1);
  assert.equal(row.update, null);
  assert.match(row.coverThumbnail, /cover-a\.jpg/);
  assert.equal(h.reads, 1);
  const wxml = fs.readFileSync(require.resolve('../miniprogram/pages/my-favorites/index.wxml'), 'utf8');
  assert.match(wxml, /<block wx:if="{{recentOnly}}">\s*<image[^>]+src="{{item.update.src}}"/);
  assert.match(wxml, /<image wx:elif="{{item.coverThumbnail[^>]+src="{{item.coverThumbnail}}"/);
});

test('不同猫、未通过、撤回、失效和私有附件不能用作更新缩略图，缺统计或异常时间不冒充近期更新', () => {
  const row = presentFavorite(cat('a'), now);
  for (const patch of [
    { catId: 'b' }, { status: 'pending' }, { deletedAt: approvedAt }, { approvedAt: discoveredAt },
    { imageUrl: '', privateFileId: 'cloud://private/original' }, { imageUrl: 'cloud://private/original' }
  ]) {
    const result = album('a');
    Object.assign(result.items[0], patch);
    const update = recentPhoto(row, result);
    assert.ok(update.error); assert.equal(update.src, undefined);
  }
  assert.equal(recentPhoto(row, { ...album('a'), catAvailable: false }).src, undefined);
  for (const latestApprovedAt of [null, discoveredAt, '2027-01-01T00:00:00Z', 'invalid']) {
    const item = cat('a'); item.photoUpdates.latestApprovedAt = latestApprovedAt;
    const summary = presentFavorite(item, now);
    assert.equal(summary.hasRecentPhotos, false);
    assert.equal(summary.photoStatsKnown, false);
  }
});

test('相册最多两路并发，滚出视口的排队项不再读取，切回全部后不接受迟到照片', async t => {
  const wait = pending();
  const h = await harness(t, ['a','b','c','d'].map(cat), async id => { await wait.promise; return album(id); });
  h.page.toggleRecent();
  for (const id of ['a','b','c','d']) h.enter(id);
  h.enter('c', false);
  await tick();
  assert.equal(h.calls.length, 2);
  h.page.toggleRecent(); wait.resolve(); await tick();
  assert.equal(h.calls.length, 2);
  assert.ok(h.page.data.cats.every(item => !item.update));
  h.page.toggleRecent(); h.enter('c'); await tick();
  assert.match(h.page.data.cats.find(item => item._id === 'c').update.src, /new-c/);
});

test('失效的链接、网络和图片错误可单独重试，失败时没有封面补位', async t => {
  let attempts = 0;
  const wait = pending();
  const h = await harness(t, [cat('a')], async id => {
    if (++attempts === 1) await wait.promise;
    if (attempts === 2) throw Error('offline');
    return album(id);
  });
  h.page.toggleRecent(); h.enter('a'); await tick();
  h.advance(31000); wait.resolve(); await tick();
  const row = h.page.data.cats[0];
  assert.ok(row.update.error); assert.equal(row.update.src, undefined);
  await h.page.openPhoto(tap('a'));
  assert.ok(row.update.error);
  await h.page.openPhoto(tap('a'));
  assert.match(row.update.src, /new-a/);
  h.page.photoFailed(tap('a', 'https://stale.invalid/old'));
  assert.match(row.update.src, /new-a/);
  h.page.photoFailed(tap('a', row.update.src));
  assert.ok(row.update.error); assert.equal(row.update.src, undefined);
  await h.page.openPhoto(tap('a'));
  assert.match(row.update.src, /new-a/);
  h.enter('a', false); h.advance(31000); h.enter('a'); await tick();
  assert.equal(attempts, 5); assert.equal(h.reads, 1);
});

test('档案撤回后移除整行，空相册要求重读摘要，刷新时重新核对公开状态', async t => {
  let empty = true;
  const h = await harness(t, [cat('a'), cat('b')], id => {
    if (id === 'a') return { ...album(id), catAvailable: false };
    if (empty) return { catAvailable: true, items: [] };
    return album(id);
  });
  h.page.toggleRecent(); h.enter('a'); h.enter('b'); await tick();
  assert.equal(h.page.data.recentCount, 1);
  assert.equal(h.page.data.cats[0]._id, 'b');
  assert.equal(h.page.data.cats[0].update.refresh, true);
  h.page.open(tap('a')); assert.equal(h.navigations.length, 0);
  empty = false;
  await h.page.openPhoto(tap('b'));
  assert.equal(h.reads, 2);
  h.enter('b'); await tick();
  assert.match(h.page.data.cats.find(item => item._id === 'b').update.src, /new-b/);
});

test('隐藏后丢弃迟到的相册结果，返回收藏仍在更新分组并重读', async t => {
  const wait = pending();
  const h = await harness(t, [cat('a')], async id => { await wait.promise; return album(id); });
  h.page.toggleRecent(); h.enter('a'); await tick();
  h.page.onHide(); wait.resolve(); await tick();
  assert.equal(h.page.data.cats.length, 0);
  await h.page.onShow();
  assert.equal(h.page.data.recentOnly, true);
  h.enter('a'); await tick();
  assert.equal(h.reads, 2);
  assert.match(h.page.data.cats[0].update.src, /new-a/);
});
