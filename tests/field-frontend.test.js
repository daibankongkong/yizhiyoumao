const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const review = require('../miniprogram/services/review');
const draft = require('../miniprogram/utils/submission-draft');
const dates = require('../miniprogram/utils/dates');
const root = path.resolve(__dirname, '..');
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function pageHarness(kind) {
  let factory, page; const saved = [], modals = []; let confirm = true;
  const service = { listCats: async () => ({ items: [{ id: 'cat_test', name: '橘子' }], nextCursor: '' }),
    getLocation: async () => ({ id: 'cat_test', name: '橘子', locationVersion: 2, profileVersion: 3, areaName: '食堂', map: null, point: null }),
    listTimeline: async () => ({ catId: 'cat_test', name: '橘子', items: [], nextCursor: '' }),
    editLocation: async payload => { saved.push(structuredClone(payload)); return {}; }, editTimeline: async payload => { saved.push(structuredClone(payload)); return {}; } };
  const caps = { capabilities: async () => ({ permissions: ['location.edit', 'timeline.edit'] }), mutationKey: review.mutationKey };
  const wx = { async showModal(options) { modals.push(options); return { confirm }; } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/utils/field-page.js'), 'utf8'), {
    module: { set exports(value) { factory = value; } }, require(name) { return { '../services/review': caps, '../services/field-maintenance': service, './submission-draft': draft }[name]; }, wx, Object, Array, Number, Promise
  });
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/pages', kind + '-maintain/index.js'), 'utf8'), {
    Page(value) { page = value; }, require(name) { return { '../../utils/field-page': factory, '../../services/field-maintenance': service, '../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft': draft, '../../utils/dates': dates }[name]; }, wx, Object, Array, Number, Promise, Date
  });
  page.data = structuredClone(page.data);
  page.setData = function(patch) { for (const [key, value] of Object.entries(patch)) { const parts = key.split('.'); let target = this.data; for (const k of parts.slice(0, -1)) target = target[k]; target[parts.at(-1)] = value; } };
  page.onLoad();
  return { page, service, caps, saved, modals, cancel() { confirm = false; } };
}
async function open(h) { await h.page.onShow(); await h.page.open({ currentTarget: { dataset: { id: 'cat_test' } } }); }
function field(h, name, value) { h.page.field({ detail: { field: name, value } }); }
test('区域/时间线权限独立，缺少对应权限不读取列表', async () => {
  for (const kind of ['location', 'timeline']) { const h = pageHarness(kind); let reads = 0; h.service.listCats = async () => { reads++; return { items: [] }; }; h.caps.capabilities = async () => ({ permissions: [kind === 'location' ? 'timeline.edit' : 'location.edit'] }); await h.page.onShow(); assert.equal(h.page.data.allowed, false); assert.equal(reads, 0); }
});
test('无底图只提交地点文字，保存前明确确认；取消不写入', async () => {
  const h = pageHarness('location'); await open(h); field(h, 'areaName', '图书馆'); field(h, 'reason', '观察确认');
  h.cancel(); await h.page.save(); assert.equal(h.saved.length, 0); assert.match(h.modals[0].content, /仅更新档案地点文字/);
  const yes = pageHarness('location'); await open(yes); field(yes, 'reason', '观察确认'); await yes.page.save(); assert.equal(yes.saved[0].mapId, null); assert.equal(yes.saved[0].xRatio, null); assert.equal(yes.saved[0].expectedVersion, 2); assert.equal(yes.saved[0].expectedProfileVersion, 3);
});
test('区域保存只接受当前底图选点，底图错误阻止保存并保留草稿', async () => {
  const h = pageHarness('location'); h.service.getLocation = async () => ({ id: 'cat_test', name: '橘子', locationVersion: 0, profileVersion: 0, areaName: '食堂', map: { id: 'map_current' }, point: null });
  await open(h); h.page.point({ detail: { mapId: 'map_old', xRatio: .2, yRatio: .3 } }); assert.equal(h.page.data.point.xRatio, undefined);
  h.page.point({ detail: { mapId: 'map_current', xRatio: 0, yRatio: 1 } }); assert.equal(h.page.data.point.xRatio, 0);
  field(h, 'reason', '更新区域'); h.page.mapError({ detail: { message: '地图无法显示' } }); await h.page.save(); assert.equal(h.saved.length, 0); assert.equal(h.page.data.form.reason, '更新区域');
});
test('区域网络失败沿用请求编号；版本变化保留草稿，阻止覆盖', async () => {
  const h = pageHarness('location'), attempts = []; h.service.editLocation = async payload => { attempts.push(structuredClone(payload)); throw new Error('network'); };
  await open(h); field(h, 'reason', '更新区域'); await h.page.save(); await h.page.save(); assert.equal(attempts[0].requestKey, attempts[1].requestKey);
  h.service.editLocation = async () => { throw Object.assign(new Error('变化'), { code: 'VERSION_CONFLICT' }); }; await h.page.save(); assert.equal(h.page.data.conflict, true); assert.equal(h.page.data.form.reason, '更新区域');
});
test('时间线自动事件没有编辑入口；修改文字保留原事件秒数，主动改时间再转换', async () => {
  const h = pageHarness('timeline'); h.service.listTimeline = async () => ({ catId: 'cat_test', name: '橘子', nextCursor: '', items: [
    { id: 'auto', eventType: 'new_photo', eventAt: '2026-10-09T01:30:27.123Z', editable: false },
    { id: 'manual', eventType: 'health_observation', eventAt: '2026-10-09T01:30:27.123Z', editable: true, eventVersion: 4, title: '记录', description: '休息' }] });
  await open(h); h.page.editEntry({ currentTarget: { dataset: { id: 'auto' } } }); assert.equal(h.page.data.editing, false);
  h.page.editEntry({ currentTarget: { dataset: { id: 'manual' } } }); field(h, 'reason', '核对描述'); await h.page.save();
  assert.equal(h.saved[0].eventAt, '2026-10-09T01:30:27.123Z'); assert.equal(h.saved[0].expectedVersion, 4); assert.equal(h.saved[0].operation, 'update');
});
test('时间线创建需要标题、事实和说明，后端撤权会清除资料与草稿', async () => {
  const h = pageHarness('timeline'); await open(h); h.page.newEntry(); await h.page.save(); assert.equal(h.saved.length, 0);
  field(h, 'title', '健康观察'); field(h, 'description', '安静休息'); field(h, 'reason', '现场观察');
  h.service.editTimeline = async () => { throw Object.assign(new Error('撤权'), { code: 'FORBIDDEN' }); }; await h.page.save(); assert.equal(h.page.data.allowed, false); assert.equal(h.page.data.selected, null); assert.equal(Object.keys(h.page.data.form).length, 0);
});
test('离开或返回列表后，迟到详情不能覆盖当前页面；后台返回保留草稿', async () => {
  const h = pageHarness('location'), pending = deferred(); h.service.getLocation = async () => pending.promise;
  await h.page.onShow(); const loading = h.page.open({ currentTarget: { dataset: { id: 'cat_test' } } }); h.page.close(); pending.resolve({ id: 'cat_test', areaName: '食堂' }); await loading; assert.equal(h.page.data.selected, null);
  const other = pageHarness('timeline'); await open(other); other.page.newEntry(); field(other, 'title', '草稿'); await other.page.onShow(); assert.equal(other.page.data.form.title, '草稿');
});
test('区域和时间线照片列表共用编号事件，返回列表保留搜索条件', async () => {
  for (const kind of ['location', 'timeline']) {
    const h = pageHarness(kind); await h.page.onShow(); h.page.searchCats({ detail: { value: '橘' } });
    await h.page.open({ detail: { id: 'not_in_list' } }); assert.equal(h.page.data.selected, null);
    await h.page.open({ detail: { id: 'cat_test' } }); assert.equal(h.page.data.selected.id, 'cat_test');
    await h.page.close(); assert.equal(h.page.data.selected, null); assert.equal(h.page.data.catQuery, '橘');
  }
});
function boardHarness() {
  let component; const emitted = []; const rect = { left: 100, top: 50, width: 600, height: 900 };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/components/campus-map-board/index.js'), 'utf8'), { require: () => require('../miniprogram/utils/campus-map-tiles'), Component(value) { component = value; }, Number, Math, Object, Array });
  const board = { ...component.methods, data: { ...component.data, map: { id: 'map', widthPx: 800, heightPx: 1200 }, picker: true, disabled: false }, _alive: true,
    setData(patch) { Object.assign(this.data, patch); }, triggerEvent(name, detail) { emitted.push({ name, detail }); },
    createSelectorQuery() { let callback; return { select() { return this; }, boundingClientRect(fn) { callback = fn; return this; }, exec() { callback(rect); } }; } };
  return { board, emitted, rect, component };
}
test('地图选点根据缩放后边界换算比例，支持边缘点，拒绝越界与保存中的操作', () => {
  const h = boardHarness(); h.board.place({ changedTouches: [{ clientX: 400, clientY: 275 }] }); assert.equal(h.emitted[0].detail.xRatio, .5); assert.equal(h.emitted[0].detail.yRatio, .25);
  h.board.place({ changedTouches: [{ clientX: 100, clientY: 50 }] }); assert.equal(h.emitted[1].detail.xRatio, 0);
  h.board.place({ changedTouches: [{ clientX: 99, clientY: 50 }] }); assert.equal(h.emitted.length, 2);
  h.board.data.disabled = true; h.board.place({ changedTouches: [{ clientX: 400, clientY: 275 }] }); assert.equal(h.emitted.length, 2);
});
test('底图尺寸保持比例，浏览模式点击标记只选猫，不改变位置', () => {
  const h = boardHarness(); h.board.measure(); assert.equal(h.board.data.boardHeight, 900); assert.equal(h.board.data.frameHeight, 420);
  h.board.data.picker = false; h.board.marker({ currentTarget: { dataset: { id: 'cat_marker' } } }); assert.equal(h.emitted[0].name, 'select'); assert.equal(h.emitted[0].detail.id, 'cat_marker');
  h.board.place({ changedTouches: [{ clientX: 400, clientY: 275 }] }); assert.equal(h.emitted.length, 1);
});
