const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { maintenanceCats } = require('../miniprogram/utils/maintenance-cats');
const cat = (id, name = id) => ({ id, name, status: 'active' });
const publicCat = id => ({ _id: id, name: '公开名字', status: 'archived', coverFileId: 'cloud://approved/' + id, sexLabel: '公猫', coatColor: '橘色', locationName: '图书馆' });
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function harness(cats = [cat('cat_a')], api = {}) {
  let definition; const events = [], pending = [], timers = new Map(); let timerId = 0;
  const catalog = { listCats: async () => cats.map(row => publicCat(row.id)), getCat: async id => publicCat(id), ...api };
  const publicView = {
    REFRESH_AFTER: 25000,
    createPublicView(expire) { let fresh = false; return { accept() { fresh = true; return true; }, fresh() { return fresh; }, clear() { fresh = false; }, expire() { fresh = false; expire(); } }; }
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../miniprogram/components/maintenance-cat-list/index.js'), 'utf8'), {
    Component(value) { definition = value; },
    require(name) { return { '../../services/catalog': catalog, '../../utils/maintenance-cats': { maintenanceCats }, '../../utils/public-view': publicView }[name]; },
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); }, Date
  });
  const component = { ...definition.methods, data: { ...structuredClone(definition.data), cats, query: '', disabled: false, loadingMore: false, hasMore: false },
    setData(patch) { Object.assign(this.data, patch); }, triggerEvent(name, detail) { events.push({ name, detail }); } };
  const load = component.loadPhotos;
  component.loadPhotos = function(...args) { const result = load.apply(this, args); pending.push(result); return result; };
  definition.lifetimes.attached.call(component);
  return { component, catalog, definition, events, timers, ready: () => Promise.all(pending), hide: () => definition.pageLifetimes.hide.call(component), show: () => definition.pageLifetimes.show.call(component), detach: () => definition.lifetimes.detached.call(component) };
}

test('维护行只展示已验权猫咪，名字与状态不被公开封面资料替换', () => {
  const rows = maintenanceCats([cat('a', '奶牛')], { a: publicCat('a'), other: publicCat('other') }, '奶');
  assert.equal(rows.length, 1); assert.equal(rows[0].name, '奶牛'); assert.equal(rows[0].statusLabel, '校园观察中'); assert.equal(rows[0].cover, 'cloud://approved/a');
  assert.equal(maintenanceCats([cat('a', '奶牛')], { other: publicCat('other') }, '公开名字').length, 0);
  assert.equal(maintenanceCats([{ id: 'a', name: '奶牛' }], { a: publicCat('a') }, '')[0].statusLabel, '档案已归档');
});
test('首批照片批量读取，公共列表中额外猫咪不会获得维护入口', async () => {
  let reads = 0;
  const h = harness([cat('a')], { listCats: async () => { reads++; return [publicCat('a'), publicCat('outsider')]; }, getCat: async () => { throw new Error('不应单独读取'); } });
  await h.ready(); assert.equal(reads, 1); assert.equal(h.component.data.rows.length, 1); assert.equal(h.component.data.rows[0].cover, 'cloud://approved/a');
  h.component.open({ currentTarget: { dataset: { id: 'outsider' } } }); assert.equal(h.events.length, 0); h.detach();
});
test('较早分页逐只补充封面，最多三个并行请求，不受公开首批上限限制', async () => {
  let active = 0, maxActive = 0; const ids = ['a', 'b', 'c', 'd', 'e'];
  const h = harness(ids.map(id => cat(id)), { listCats: async () => [], getCat: async id => { active++; maxActive = Math.max(maxActive, active); await new Promise(resolve => setImmediate(resolve)); active--; return publicCat(id); } });
  await h.ready(); assert.equal(maxActive, 3); assert.equal(h.component.data.rows.filter(row => row.cover).length, 5); h.detach();
});
test('搜索与清空只筛选当前授权名字，更多及刷新保留原生事件', async () => {
  const h = harness([cat('a', '奶牛'), cat('b', '大宝')]); await h.ready();
  h.component.search({ detail: { value: ' 奶牛 ' } }); assert.equal(h.component.data.rows[0].id, 'a'); assert.equal(h.component.data.rows.length, 1);
  h.component.clearSearch(); assert.equal(h.component.data.rows.length, 2); assert.equal(h.events.at(-1).detail.value, '');
  h.component.data.hasMore = true; h.component.more(); assert.equal(h.events.at(-1).name, 'more');
  h.component.data.loadingMore = true; const count = h.events.length; h.component.more(); h.component.refresh(); assert.equal(h.events.length, count); h.detach();
});
test('照片失败仍可进入资料维护，图片错误有降级，重试不更换猫咪身份', async () => {
  const h = harness([cat('a')], { listCats: async () => { throw new Error('断网'); } }); await h.ready();
  assert.equal(h.component.data.rows[0].cover, ''); assert.match(h.component.data.photoError, /仍可进入维护/);
  h.component.open({ currentTarget: { dataset: { id: 'a' } } }); assert.equal(h.events[0].detail.id, 'a');
  h.catalog.listCats = async () => [publicCat('a')]; await h.component.loadPhotos();
  h.component.failedImage({ currentTarget: { dataset: { id: 'a' } } }); assert.equal(h.component.data.rows[0].cover, ''); assert.equal(h.component.data.rows[0].photoNote, '照片加载失败');
  await h.component.loadPhotos(); assert.equal(h.component.data.rows[0].cover, 'cloud://approved/a'); h.detach();
});
test('公开档案已不可用则清除照片并阻止打开，其他猫咪资料不能顶替', async () => {
  const h = harness([cat('a'), cat('b')], { listCats: async () => [], getCat: async id => id === 'a' ? null : publicCat('wrong') }); await h.ready();
  const rows = h.component.data.rows; assert.equal(rows[0].unavailable, true); assert.equal(rows[0].cover, ''); assert.equal(rows[1].cover, '');
  h.component.open({ currentTarget: { dataset: { id: 'a' } } }); assert.equal(h.events.length, 0); h.detach();
});
test('隐藏、失效和卸载清除照片，迟到响应不能重新显示旧封面', async () => {
  const pending = deferred(), h = harness([cat('a')], { listCats: async () => pending.promise });
  h.hide(); pending.resolve([publicCat('a')]); await h.ready(); assert.equal(h.component.data.rows[0].cover, ''); assert.equal(h.timers.size, 0);
  h.catalog.listCats = async () => [publicCat('a')]; h.show(); await h.ready(); assert.equal(h.component.data.rows[0].cover, 'cloud://approved/a');
  h.component._view.expire(); assert.equal(h.component.data.rows[0].cover, ''); h.detach(); assert.equal(h.timers.size, 0);
});
test('切换授权列表时旧照片请求不会回填，已移除的猫咪不能打开', async () => {
  const wait = deferred(), h = harness([cat('a')], { listCats: async () => wait.promise });
  h.catalog.listCats = async () => [publicCat('b')]; h.component.data.cats = [cat('b')]; h.definition.properties.cats.observer.call(h.component);
  wait.resolve([publicCat('a')]); await h.ready(); assert.equal(h.component.data.rows.length, 1); assert.equal(h.component.data.rows[0].id, 'b'); assert.equal(h.component.data.rows[0].cover, 'cloud://approved/b');
  h.component.open({ currentTarget: { dataset: { id: 'a' } } }); assert.equal(h.events.length, 0); h.detach();
});
