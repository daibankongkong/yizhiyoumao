const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function harness() {
  let page;
  const deps = {
    ...require('./helpers/catalog-modules'),
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../config/env': { mode: 'cloud' }, '../../config/routes': {},
    '../../services/catalog': {}, '../../utils/navigation': {},
    '../../utils/public-view': { REFRESH_AFTER: 25000 },
    '../../utils/cat-order': require('../miniprogram/utils/cat-order')
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/home/index.js'), 'utf8'), {
    Page(value) { page = value; }, require(name) { return deps[name]; },
    wx: { getStorageSync(key) { return key !== 'yzym-album-motion'; } },
    setTimeout() { return 1; }, clearTimeout() {}
  });
  page.data = { ...page.data };
  page.setData = patch => Object.assign(page.data, patch);
  return { page };
}
test('首页筛选联动标题，组合筛选保持结果准确且不改变原有猫咪顺序', () => {
  const { page } = harness();
  const cats = [{ name: '橘子', coatColor: '橘色', frequentLocationName: '食堂' }, { name: '奶牛', coatColor: '黑白', frequentLocationName: '宿舍' }];
  Object.assign(page.data, { cats, locations: ['全部地点', '食堂', '宿舍'], colors: ['全部毛色', '橘色', '黑白'] });
  page.locationChange({ detail: { value: 1 } });
  assert.equal(page.data.catalogTitle, '食堂的猫咪');
  assert.equal(page.data.visibleCats[0], cats[0]);
  page.colorChange({ detail: { value: 2 } });
  assert.equal(page.data.visibleCats.length, 0);
  page.search({ detail: { value: '橘子' } });
  assert.equal(page.data.catalogTitle, '搜索结果');
  page.clearFilters();
  assert.equal(page.data.catalogTitle, '校园猫咪图鉴');
  assert.equal(page.data.visibleCats.length, 2);
  assert.equal(page.data.visibleCats[0], cats[0]);
});
test('首页隐藏时暂停照片占位动画，同时清除搜索焦点并保留动画偏好', () => {
  const { page } = harness();
  page.onShow();
  page.focusSearch();
  assert.equal(page.data.searchFocused, true);
  assert.equal(page.data.photoMotionEnabled, false);
  page.onHide();
  assert.equal(page.data.searchFocused, false);
  assert.equal(page.data.pageVisible, false);
  page.onShow();
  assert.equal(page.data.pageVisible, true);
  assert.equal(page.data.photoMotionEnabled, false);
});
test('清除搜索保留地点和毛色条件，全部猫咪才清除组合筛选', () => {
  const { page } = harness();
  const cats = [{ name: '橘子', coatColor: '橘色', frequentLocationName: '食堂' }, { name: '小橘', coatColor: '橘色', frequentLocationName: '宿舍' }];
  Object.assign(page.data, { cats, locations: ['全部地点', '食堂', '宿舍'], colors: ['全部毛色', '橘色'], locationIndex: 1, colorIndex: 1 });
  page.search({ detail: { value: '不存在' } });
  assert.equal(page.data.visibleCats.length, 0);
  page.clearSearch();
  assert.equal(page.data.locationIndex, 1);
  assert.equal(page.data.colorIndex, 1);
  assert.equal(page.data.visibleCats.length, 1);
  assert.equal(page.data.visibleCats[0], cats[0]);
  page.clearFilters();
  assert.equal(page.data.visibleCats.length, 2);
});
