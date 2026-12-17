const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createPublicView } = require('../miniprogram/utils/public-view');
const { orderCats } = require('../miniprogram/utils/cat-order');

const tick = () => new Promise(resolve => setImmediate(resolve));
const records = ['one', 'two', 'three'].map(_id => ({
  _id, name: '猫' + _id, aliases: [], coatColor: '橘色', frequentLocationName: '食堂',
  coverFileId: 'https://image.test/' + _id + '?signature=current'
}));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness(t, loader = () => Promise.resolve(structuredClone(records))) {
  let page, now = 0, timerId = 0, stoppedPullDown = 0;
  const timers = new Map(), calls = [], patches = [], toasts = [];
  function schedule(fn, delay, repeat = 0) {
    const id = ++timerId;
    timers.set(id, { fn, at: now + Math.max(0, delay || 0), repeat });
    return id;
  }
  const clock = { now: () => now, schedule, cancel: id => timers.delete(id) };
  const deps = {
    ...require('./helpers/catalog-modules'),
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../config/env': { mode: 'cloud' },
    '../../config/routes': { cat_detail: '/pages/cat-detail/index' },
    '../../utils/navigation': { navigate() {} },
    '../../services/catalog': { listCats() { calls.push(now); return loader(calls.length); } },
    '../../services/food-campaign': { read: async () => ({ content: { entryVisible: true } }) },
    '../../utils/public-view': { createManualView: require('../miniprogram/utils/public-view').createManualView, createPublicView: fn => createPublicView(fn, clock), REFRESH_AFTER: 25000 },
    '../../utils/cat-order': { orderCats: (cats, ids, shuffle) => orderCats(cats, ids, shuffle, () => 0.37) }
  };
  const source = process.env.HOME_IDLE_SOURCE || require.resolve('../miniprogram/pages/home/index.js');
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
    Page(value) { page = value; }, require: name => deps[name], Date: { now: clock.now },
    setTimeout: schedule, clearTimeout: clock.cancel,
    setInterval: (fn, delay) => schedule(fn, delay, delay), clearInterval: clock.cancel,
    wx: {
      getStorageSync: () => true, setStorageSync() {}, showShareMenu() {},
      showToast(value) { toasts.push(value); }, stopPullDownRefresh() { stoppedPullDown++; }
    }
  });
  page.data = structuredClone(page.data);
  page.setData = patch => { patches.push(structuredClone(patch)); Object.assign(page.data, patch); };
  t.after(() => page.onUnload());
  return {
    page, calls, patches, toasts, timers, stoppedPullDown: () => stoppedPullDown,
    async advance(ms) {
      const end = now + ms;
      let steps = 0;
      while (true) {
        const due = [...timers].filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        assert.ok(++steps < 1000, '定时器不能产生零延迟连读');
        const [id, timer] = due;
        now = timer.at; timers.delete(id);
        if (timer.repeat) timers.set(id, { ...timer, at: now + timer.repeat });
        timer.fn(); await tick();
      }
      now = end; await tick();
    }
  };
}
async function start(h) {
  const loading = h.page.onLoad(); h.page.onShow(); await loading; await tick();
}
const ids = h => Array.from(h.page.data.visibleCats, cat => cat._id);
function openCard(h) {
  const catId = ids(h)[0], photo = { id: 'album-photo', kind: 'album', url: 'https://image.test/selected?signature=current' };
  h.page.photoActions({ detail: { catId, photo } });
  return { catId, photo };
}
function assertStable(patches) {
  assert.equal(patches.some(patch => patch.loading === true), false, '已有列表不应切回骨架屏');
  assert.equal(patches.some(patch => Array.isArray(patch.cats) && !patch.cats.length), false, '静默核验不能先清空列表');
  assert.equal(patches.some(patch => patch.error), false, '暂时断网不能用整页错误替换已有列表');
}

test('慢请求成功后长期停留也不自动读取或清空', async t => {
  const first = deferred(); const h = harness(t, () => first.promise);
  const loading = h.page.onLoad(); h.page.onShow(); await h.advance(35000);
  first.resolve(structuredClone(records)); await loading;
  await h.advance(600000);
  assert.equal(h.calls.length, 1); assert.equal(ids(h).length, 3); assert.equal(h.timers.size, 0);
});
test('隐藏十分钟再返回保留当前图鉴，等手动刷新再更新', async t => {
  const h = harness(t); await start(h); const order = ids(h);
  h.page.onHide(); await h.advance(600000); await h.page.onShow();
  assert.deepEqual(ids(h), order); assert.equal(h.calls.length, 1);
  await h.page.refreshCatalog(); assert.equal(h.calls.length, 2);
});
test('手动刷新失败保留列表与展开照片，后续重试也由用户发起', async t => {
  const h = harness(t, call => call === 2 ? Promise.reject(Error('offline')) : Promise.resolve(structuredClone(records)));
  await start(h); const selected = openCard(h); const order = ids(h);
  await h.page.refreshCatalog();
  assert.deepEqual(ids(h), order); assert.equal(h.page.data.expandedCatId, selected.catId);
  await h.advance(600000); assert.equal(h.calls.length, 2);
  await h.page.refreshCatalog(); assert.equal(h.calls.length, 3); assert.equal(h.page.data.refreshing, false);
});
test('手动刷新途中离开，迟到响应不能覆盖现有内容', async t => {
  const pending = deferred(); const h = harness(t, call => call === 1 ? Promise.resolve(structuredClone(records)) : pending.promise);
  await start(h); const order = ids(h); const loading = h.page.refreshCatalog();
  h.page.onHide(); pending.resolve([{ _id:'late', name:'迟到内容' }]); await loading;
  await h.page.onShow(); assert.deepEqual(ids(h), order); assert.equal(h.calls.length, 2);
});
test('手动刷新确认档案撤回或空列表时立即更新', async t => {
  let removed; const h = harness(t, call => Promise.resolve(call === 1 ? structuredClone(records) : call === 2 ? records.filter(cat => cat._id !== removed) : []));
  await start(h); removed = openCard(h).catId; await h.page.refreshCatalog();
  assert.equal(ids(h).includes(removed), false); assert.equal(h.page.data.expandedCat, null);
  await h.page.refreshCatalog(); assert.equal(ids(h).length, 0);
});
test('下拉刷新主动请求但维持顺序，完成后结束刷新反馈', async t => {
  const h = harness(t); await start(h); const order = ids(h);
  await h.page.onPullDownRefresh();
  assert.equal(h.calls.length, 2); assert.deepEqual(ids(h), order);
  assert.equal(h.stoppedPullDown(), 1); assert.equal(h.page.data.refreshing, false);
});
test('首次失败提供手动重试，不安排后台重试', async t => {
  const h = harness(t, () => Promise.reject(Error('offline'))); await start(h);
  assert.ok(h.page.data.error); await h.advance(600000);
  assert.equal(h.calls.length, 1); assert.equal(ids(h).length, 0);
});
