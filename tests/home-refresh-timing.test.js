const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createPublicView } = require('../miniprogram/utils/public-view');
const { orderCats } = require('../miniprogram/utils/cat-order');

const tick = () => new Promise(resolve => setImmediate(resolve));
const records = ['one', 'two', 'three'].map(_id => ({ _id, name: '猫' + _id, aliases: [], coatColor: '橘色', frequentLocationName: '食堂', coverFileId: 'https://image.test/' + _id }));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness(loader) {
  let page, time = 0, nextTimer = 0;
  const timers = new Map(), calls = [], patches = [];
  function schedule(fn, delay, period = 0) {
    const id = ++nextTimer;
    timers.set(id, { fn, at: time + Math.max(0, delay || 0), period });
    return id;
  }
  const clock = { now: () => time, schedule, cancel: id => timers.delete(id) };
  const deps = {
    ...require('./helpers/catalog-modules'),
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../config/env': { mode: 'cloud' }, '../../config/routes': { cat_detail: '/pages/cat-detail/index' },
    '../../utils/navigation': { navigate() {} },
    '../../services/catalog': { listCats() { calls.push({ at: time }); return loader ? loader(calls.length) : Promise.resolve(structuredClone(records)); } },
    '../../services/food-campaign': { read: async () => ({ content: { entryVisible: true } }) },
    '../../utils/public-view': { createManualView: require('../miniprogram/utils/public-view').createManualView, createPublicView: fn => createPublicView(fn, clock), REFRESH_AFTER: 25000 },
    '../../utils/cat-order': { orderCats: (cats, ids, shuffle) => orderCats(cats, ids, shuffle, () => 0.37) }
  };
  const source = process.env.HOME_REFRESH_SOURCE || require.resolve('../miniprogram/pages/home/index.js');
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
    Page(value) { page = value; }, require: name => deps[name], Date: { now: clock.now },
    setTimeout: schedule, clearTimeout: clock.cancel,
    setInterval: (fn, delay) => schedule(fn, delay, delay), clearInterval: clock.cancel,
    wx: { getStorageSync: () => true, setStorageSync() {}, showShareMenu() {}, showToast() {} }
  });
  page.data = structuredClone(page.data);
  page.setData = patch => { patches.push(structuredClone(patch)); Object.assign(page.data, patch); };
  return {
    page, calls, patches, timers,
    async advance(ms) {
      const end = time + ms;
      let iterations = 0;
      while (true) {
        const due = [...timers].filter(([, task]) => task.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        assert.ok(++iterations < 1000, '定时器不应形成零延迟循环');
        const [id, task] = due;
        time = task.at; timers.delete(id);
        if (task.period) timers.set(id, { ...task, at: time + task.period });
        task.fn(); await tick();
      }
      time = end; await tick();
    }
  };
}
async function start(h) { await h.page.onLoad(); h.page.onShow(); await tick(); }
function openCard(h) {
  const id = h.page.data.visibleCats[0]._id;
  const photo = { id: 'album-photo', kind: 'album', url: 'https://image.test/selected?signature=current' };
  h.page.photoActions({ detail: { catId: id, photo } });
  return { id, photo };
}
function assertNoReset(patches) {
  assert.equal(patches.some(patch => patch.loading === true), false, '有效内容的静默核验不应切骨架屏');
  assert.equal(patches.some(patch => Array.isArray(patch.cats) && !patch.cats.length), false, '正常核验不应先清空列表');
}

test('展开照片时长期停留不会自动刷新或跳动', async () => {
  const h = harness(); await start(h); const selected = openCard(h); const order = Array.from(h.page.data.visibleCats, cat => cat._id);
  await h.advance(600000);
  assert.equal(h.calls.length, 1); assert.deepEqual(Array.from(h.page.data.visibleCats, cat => cat._id), order);
  assert.deepEqual(h.page.data.expandedPhoto, selected.photo); assert.equal(h.timers.size, 0);
  h.page.onUnload();
});
test('反复显示和隐藏不会创建刷新定时器', async () => {
  const h = harness(); await start(h);
  for (let i=0;i<3;i++) { h.page.onHide(); await h.advance(60000); await h.page.onShow(); }
  assert.equal(h.calls.length, 1); assert.equal(h.timers.size, 0); h.page.onUnload();
});
test('手动刷新连点只执行一次请求', async () => {
  const pending = deferred(); const h = harness(call => call === 1 ? Promise.resolve(structuredClone(records)) : pending.promise);
  await start(h); const first = h.page.refreshCatalog(); await h.page.refreshCatalog();
  assert.equal(h.calls.length, 2); pending.resolve(structuredClone(records)); await first;
  assert.equal(h.page.data.refreshing, false); h.page.onUnload();
});
test('手动刷新同步更新卡片里的相册', async () => {
  const h = harness(); await start(h); let refreshed=0;
  h.page.selectAllComponents = () => [{ async refresh() { refreshed++; } }];
  await h.page.refreshCatalog(); assert.equal(refreshed, 1); h.page.onUnload();
});
