const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const routes = require('../miniprogram/config/routes');
const root = path.resolve(__dirname, '..');

function homeHarness() {
  let page;
  const menus = [], timers = new Set();
  let nextTimer = 0;
  const deps = {
    ...require('./helpers/catalog-modules'),
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../config/env': { mode: 'cloud' },
    '../../config/routes': routes,
    '../../utils/cat-order':require('../miniprogram/utils/cat-order'),'../../services/catalog': { async listCats() { return []; } },
    '../../utils/navigation': { navigate() {} },
    '../../utils/public-view': { REFRESH_AFTER: 25000 }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/pages/home/index.js'), 'utf8'), {
    Page(value) { page = value; },
    require(name) { if (!(name in deps)) throw new Error('Unexpected ' + name); return deps[name]; },
    wx: { showShareMenu(options) { menus.push(options); } },
    setTimeout() { const id = ++nextTimer; timers.add(id); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  page.data = { ...page.data };
  page.setData = function(patch) { Object.assign(this.data, patch); };
  return { page, menus, timers };
}

test('首页未加载或加载失败时仍能分享，接收方入口已登记且不携带私人或调试参数', () => {
  const { page } = homeHarness();
  page.data.keyword = 'private-search';
  page.data.error = 'offline';
  const share = page.onShareAppMessage({ from: 'menu', query: 'demo=1&openid=private-user' });
  assert.ok(share.title.includes('一职有猫'));
  const url = new URL(share.path, 'https://mini.example.test');
  const app = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'));
  assert.equal(url.pathname, '/' + app.pages[0]);
  assert.equal(url.search, '');
  assert.ok(fs.existsSync(path.join(root, 'miniprogram', url.pathname + '.js')));
  assert.equal(JSON.stringify(share).includes('private-'), false);

  const timeline = page.onShareTimeline({ query: 'demo=1&openid=private-user' });
  assert.ok(timeline.title.includes('一职有猫'));
  assert.equal(new URLSearchParams(timeline.query).size, 0);
  assert.equal(JSON.stringify(timeline).includes('private-'), false);
});

test('从其他页返回首页时重新显示两种分享菜单，不会创建自动刷新定时器', async () => {
  const { page, menus, timers } = homeHarness();
  page.onShow();
  assert.equal(timers.size, 0);
  page.onHide();
  assert.equal(timers.size, 0);
  await page.onShow();
  assert.equal(menus.length, 2);
  for (const menu of menus) {
    assert.ok(menu.menus.includes('shareAppMessage'));
    assert.ok(menu.menus.includes('shareTimeline'));
  }
  assert.equal(timers.size, 0);
  page.onUnload();
  assert.equal(timers.size, 0);
});
