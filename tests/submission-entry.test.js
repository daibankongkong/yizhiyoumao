const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const routes = require('../miniprogram/config/routes');

function harness(mode = 'cloud', call) {
  let page, owner = 'user-a', fail = false;
  const urls = [], reads = [], rows = { 'user-a': { upload: { description: '私有草稿' } }, 'user-b': { 'new-cat': {} } };
  const availability = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/utils/submission-availability'), 'utf8'), {
    module: availability, require: name => ({ '../config/env': { mode }, '../services/cloud': { call } })[name]
  });
  const deps = {
    '../../utils/submission-availability': call ? availability.exports : { watchSubmissionAvailability: page => page },
    '../../config/env': { mode }, '../../config/routes': routes,
    '../../utils/navigation': { navigate: url => urls.push(url) },
    '../../utils/local-drafts': { owner: () => owner, createStore(platform, id) { return { read(key) { reads.push([id, key]); if (fail) throw Error('storage failed'); return rows[id] && rows[id][key]; } }; } }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/submission-entry/index.js'), 'utf8'), {
    Page(value) { page = value; }, require: name => deps[name], wx: { getStorageSync() {}, setStorageSync() {} }
  });
  page.data = structuredClone(page.data); page.setData = patch => Object.assign(page.data, patch);
  return { page, urls, reads, user(value) { owner = value; }, fail() { fail = true; } };
}
test('投稿选择和草稿续填分别进入对应表单，不把新猫线索送往照片提交', () => {
  const h = harness(); h.page.openExisting(); h.page.openNewCat(); h.page.resumePhoto(); h.page.resumeNewCat(); h.page.browseCatalog();
  assert.deepEqual(h.urls, [routes.upload, routes.new_cat, routes.upload + '?resumeDraft=1', routes.new_cat + '?resumeDraft=1', routes.home]);
});
test('入口只读取当前账号草稿是否存在，切换账号清除旧提示，草稿正文不进入页面', () => {
  const h = harness(); h.page.onShow();
  assert.equal(h.page.data.photoDraftAvailable, true); assert.equal(h.page.data.newCatDraftAvailable, false);
  assert.equal(JSON.stringify(h.page.data).includes('私有草稿'), false);
  h.user('user-b'); h.page.onShow(); assert.equal(h.page.data.photoDraftAvailable, false); assert.equal(h.page.data.newCatDraftAvailable, true);
  h.user(''); h.page.onShow(); assert.equal(h.page.data.newCatDraftAvailable, false); assert.equal(h.reads.length, 4);
});
test('演示和草稿存储故障不阻断新投稿，也不保留失效的续填提示', () => {
  const demo = harness('demo'); demo.page.onShow(); assert.equal(demo.reads.length, 0);
  const h = harness(); h.page.onShow(); h.fail(); h.page.onShow();
  assert.equal(h.page.data.photoDraftAvailable, false); h.page.openExisting(); assert.deepEqual(h.urls, [routes.upload]);
});

test('投稿入口暂停后不跳到表单，离页的旧响应不覆盖恢复后的状态', async () => {
  let late;
  const h = harness('cloud', async (name, event) => {
    assert.equal(name, 'publicData');
    assert.equal(event.action, 'submissionAvailability');
    return late || { enabled: false };
  });
  await h.page.refreshSubmissionAvailability();
  assert.equal(h.page.data.submissionPaused, true);
  h.page.openExisting();
  h.page.resumePhoto();
  assert.deepEqual(h.urls, []);

  let reply;
  late = new Promise(resolve => { reply = resolve; });
  const stale = h.page.refreshSubmissionAvailability();
  h.page.onHide();
  late = Promise.resolve({ enabled: true });
  await h.page.refreshSubmissionAvailability();
  reply({ enabled: false });
  await stale;
  assert.equal(h.page.data.submissionPaused, false);
  h.page.resumePhoto();
  assert.deepEqual(h.urls, [routes.upload + '?resumeDraft=1']);
});
