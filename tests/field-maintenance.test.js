const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('./helpers/transaction-store');
const { createLocations } = require('../cloudfunctions/yzym_volunteerGateway/lib/locations');
const { createTimeline } = require('../cloudfunctions/yzym_volunteerGateway/lib/timeline');
const maps = require('../cloud-shared/campus-map');
const identity = { userId: 'u_field', openid: 'test-openid', appid: 'test-app' };
const actor = { _id: identity.userId, _openid: identity.openid, appId: identity.appid, role: 'volunteer', status: 'active', deletedAt: null, permissions: ['location.edit', 'timeline.edit'] };
const when = '2026-10-09T01:30:00.000Z';
const cat = { _id: 'cat_test', name: '橘子', visibility: 'published', deletedAt: null, frequentLocationName: '食堂', currentLocationId: null,
  firstRecordedAt: new Date('2026-10-01T00:00:00Z'), lastSeenAt: new Date('2026-10-09T00:00:00Z'), neuterStatus: 'unknown', status: 'active' };
const campusMap = { _id: 'map_test', campusId: 'main-campus', version: 1, widthPx: 800, heightPx: 1200, name: '已确认底图', isCurrent: true, visibility: 'published', deletedAt: null,
  fileId: 'cloud://example-env.example-bucket/yzym/public/maps/map_test/v1.jpg' };
function harness() {
  const h = createStore({ users: [actor], cats: [cat], campus_maps: [], cat_locations: [], cat_timeline: [], review_logs: [], contribution_events: [{ _id: 'keep' }] }, identity);
  h.runtime.cloud = { async getTempFileURL({ fileList }) { return { fileList: fileList.map(f => ({ fileID: f.fileID, status: 0, tempFileURL: 'https://example.test/map.jpg' })) }; } };
  const location = createLocations(h.runtime), timeline = createTimeline(h.runtime);
  h.call = async (event, auth) => { try { const api = location.supports(event.action) ? location : timeline; return { ok: true, data: await api.handle(event, auth || h.auth()) }; } catch (error) { return { ok: false, code: error.businessCode || 'INTERNAL_ERROR' }; } };
  return h;
}
const location = patch => ({ action: 'editLocation', id: cat._id, expectedVersion: 0, expectedProfileVersion: 0, areaName: '图书馆东侧', reason: '近期多次观察', eventAt: when, mapId: null, ...patch });
const event = patch => ({ action: 'editTimeline', operation: 'create', catId: cat._id, requestKey: 'timeline_create_001', eventType: 'health_observation', eventAt: when, title: '状态观察', description: '看到它安静休息', reason: '补充观察依据', ...patch });
const saveLocation = patch => location({ requestKey: 'location_save_001', ...patch });
test('无底图可维护区域文字，事务同步档案、区域、自动事件和审计，不创建公开坐标', async () => {
  const h = harness(), result = await h.call(saveLocation()); assert.equal(result.ok, true);
  const saved = h.state.cats[0], loc = h.state.cat_locations[0]; assert.equal(saved.frequentLocationName, '图书馆东侧'); assert.equal(saved.locationVersion, 1); assert.equal(saved.profileVersion, 1);
  assert.equal(saved.currentLocationId, loc._id); assert.equal(loc.positionState, 'area_only'); assert.equal(loc.mapId, null); assert.equal(loc.xRatio, null); assert.equal(loc.visibility, 'draft');
  assert.equal(h.state.cat_timeline[0].eventType, 'area_changed'); assert.equal(h.state.cat_timeline[0].sourceId, loc._id); assert.equal(h.state.review_logs.length, 1);
  assert.deepEqual(saved.firstRecordedAt, cat.firstRecordedAt); assert.deepEqual(saved.lastSeenAt, cat.lastSeenAt); assert.equal(h.state.contribution_events.length, 1);
});
test('确认底图后换区域只保留一条当前位置，原位置留作历史且重试不重复', async () => {
  const h = harness(); await h.call(saveLocation()); h.state.campus_maps.push(structuredClone(campusMap));
  const next = saveLocation({ expectedVersion: 1, expectedProfileVersion: 1, mapId: campusMap._id, xRatio: 0, yRatio: 1, requestKey: 'location_save_002' });
  const result = await h.call(next); assert.equal(result.ok, true); assert.deepEqual((await h.call(next)).data, result.data);
  assert.equal(h.state.cat_locations.length, 2); assert.equal(h.state.cat_locations.filter(r => r.isCurrent).length, 1);
  assert.equal(h.state.cat_locations[0].isCurrent, false); assert.equal(h.state.cat_locations[1].visibility, 'published'); assert.equal(h.state.cat_locations[1].xRatio, 0);
  assert.equal(h.state.cat_timeline.length, 2); assert.equal(h.state.review_logs.length, 2); assert.ok(h.state.campus_maps[0].lastPlacementAt);
});
test('旧区域或档案版本不能覆盖新地点，并发保存只提交一份', async () => {
  const h = harness(); const results = await Promise.all([h.call(saveLocation()), h.call(saveLocation({ requestKey: 'location_save_002', areaName: '另一处' }))]);
  assert.equal(results.filter(r => r.ok).length, 1); assert.equal(results.find(r => !r.ok).code, 'VERSION_CONFLICT'); assert.equal(h.state.cat_locations.length, 1);
  const changed = harness(); changed.beforeNextTransaction(s => { s.cats[0].profileVersion = 1; s.cats[0].frequentLocationName = '他人更新'; });
  assert.equal((await changed.call(saveLocation())).code, 'VERSION_CONFLICT'); assert.equal(changed.state.cats[0].frequentLocationName, '他人更新');
});
test('底图缺失、换版、重复当前图、不安全文件和错误坐标均拒绝', async () => {
  assert.equal((await harness().call(saveLocation({ mapId: campusMap._id, xRatio: .2, yRatio: .3 }))).code, 'MAP_CHANGED');
  for (const patch of [{ xRatio: -1 }, { yRatio: 1.01 }, { xRatio: '0.3' }, { xRatio: null }]) {
    const h = harness(); h.state.campus_maps.push(campusMap); assert.equal((await h.call(saveLocation({ mapId: campusMap._id, xRatio: .2, yRatio: .3, ...patch }))).code, 'INVALID_ARGUMENT');
  }
  const h = harness(); h.state.campus_maps.push({ ...campusMap, fileId: 'cloud://private/original.jpg' }); assert.equal((await h.call(saveLocation({ mapId: campusMap._id, xRatio: .2, yRatio: .3 }))).code, 'MAP_CONFIGURATION_INVALID');
  const twice = harness(); twice.state.campus_maps.push(campusMap, { ...campusMap, _id: 'another' }); await assert.rejects(maps.currentMap(twice.runtime), e => e.businessCode === 'MAP_CONFIGURATION_INVALID');
  assert.equal((await harness().call(saveLocation({ xRatio: .2 }))).code, 'INVALID_ARGUMENT');
});
test('区域事务失败全部回滚；指针异常或重复当前区域不默默修复', async () => {
  const h = harness(); h.failNextCommit(); assert.equal((await h.call(saveLocation())).code, 'INTERNAL_ERROR');
  assert.deepEqual(h.state.cats[0], cat); assert.equal(h.state.cat_locations.length, 0); assert.equal(h.state.cat_timeline.length, 0); assert.equal(h.state.review_logs.length, 0);
  const bad = harness(); bad.state.cats[0].currentLocationId = 'missing'; assert.equal((await bad.call(saveLocation())).code, 'INVALID_STATE');
  const dup = harness(); dup.state.cat_locations.push({ _id: 'a', catId: cat._id, isCurrent: true }, { _id: 'b', catId: cat._id, isCurrent: true }); assert.equal((await dup.call(saveLocation())).code, 'INVALID_STATE');
});
test('手动事件创建和修改保持幂等审计，不修改绝育字段、最近出现或计贡献', async () => {
  const h = harness(), created = await h.call(event({ eventType: 'neutered', visibility: 'draft', sourceType: 'photo', photoIds: ['private'], createdBy: 'fake' })); assert.equal(created.ok, true);
  assert.deepEqual((await h.call(event({ eventType: 'neutered' }))).data, created.data); assert.equal(h.state.cat_timeline.length, 1);
  const row = h.state.cat_timeline[0]; assert.equal(row.sourceType, 'manual'); assert.equal(row.visibility, 'published'); assert.deepEqual(row.photoIds, []); assert.equal(row.createdBy, actor._id);
  const update = event({ operation: 'update', id: row._id, expectedVersion: 1, title: '修正标题', requestKey: 'timeline_update_001' });
  const result = await h.call(update); assert.equal(result.ok, true); assert.equal(result.data.eventVersion, 2); assert.deepEqual((await h.call(update)).data, result.data);
  assert.equal(h.state.cat_timeline.length, 1); assert.equal(h.state.review_logs.length, 2); assert.equal(h.state.cats[0].neuterStatus, 'unknown'); assert.deepEqual(h.state.cats[0].lastSeenAt, cat.lastSeenAt);
});
test('自动来源事件、他猫事件、未公开或删除事件不可修改', async () => {
  for (const patch of [{ sourceType: 'photo' }, { sourceType: 'location' }, { catId: 'other' }, { visibility: 'draft' }, { deletedAt: new Date() }]) {
    const h = harness(); h.state.cat_timeline.push({ _id: 'entry', catId: cat._id, sourceType: 'manual', eventType: 'health_observation', visibility: 'published', deletedAt: null, ...patch });
    assert.equal((await h.call(event({ operation: 'update', id: 'entry', expectedVersion: 0 }))).ok, false); assert.equal(h.state.review_logs.length, 0);
  }
});
test('手动事件版本竞争只成功一次，重复请求换内容拒绝', async () => {
  const h = harness(), created = await h.call(event()); const row = h.state.cat_timeline[0];
  assert.equal((await h.call(event({ title: '另一标题' }))).code, 'REQUEST_KEY_REUSED');
  const update = event({ operation: 'update', id: created.data.id, expectedVersion: 1, title: '修订', requestKey: 'timeline_update_001' });
  const results = await Promise.all([h.call(update), h.call({ ...update, requestKey: 'timeline_update_002', title: '别的修订' })]);
  assert.equal(results.filter(r => r.ok).length, 1); assert.equal(results.find(r => !r.ok).code, 'VERSION_CONFLICT'); assert.equal(row.eventVersion, 1); assert.equal(h.state.cat_timeline[0].eventVersion, 2);
});
test('事件事务失败与发布状态变化不会留下半份记录', async () => {
  const h = harness(); h.failNextCommit(); assert.equal((await h.call(event())).code, 'INTERNAL_ERROR'); assert.equal(h.state.cat_timeline.length, 0); assert.equal(h.state.review_logs.length, 0);
  h.beforeNextTransaction(s => { s.cats[0].visibility = 'draft'; }); assert.equal((await h.call(event())).code, 'NOT_FOUND'); assert.equal(h.state.cat_timeline.length, 0);
});
test('读取和保存分别需要真实对应权限，撤权快照、停用身份与重试不能绕过', async () => {
  for (const action of ['listLocationCats', 'listTimelineCats']) { const h = harness(); h.state.users[0].role = 'user'; h.state.users[0].permissions = []; assert.equal((await h.call({ action })).code, 'FORBIDDEN'); }
  const h = harness(), auth = h.auth(); h.beforeNextTransaction(s => { s.users[0].permissions = ['timeline.edit']; }); assert.equal((await h.call(saveLocation(), auth)).code, 'FORBIDDEN');
  h.state.users[0].permissions = ['timeline.edit']; await h.call(event()); h.state.users[0].permissions = []; assert.equal((await h.call(event(), auth)).code, 'FORBIDDEN');
  h.state.users[0].permissions = ['timeline.edit']; h.state.users[0]._openid = 'changed'; assert.equal((await h.call(event(), auth)).code, 'IDENTITY_MISMATCH');
  h.state.users[0]._openid = identity.openid; h.state.users[0].status = 'suspended'; assert.equal((await h.call(event())).code, 'ACCOUNT_UNAVAILABLE');
});
test('时间线查询只返回公开未删白名单，自动事件不可编辑，分页可用', async () => {
  const h = harness(); for (let i = 0; i < 23; i++) h.state.cat_timeline.push({ _id: 'entry_' + i, catId: cat._id, sourceType: i ? 'manual' : 'photo', eventType: 'health_observation', eventAt: new Date(when), visibility: 'published', deletedAt: null, createdBy: 'private-user', internalNotes: 'secret' });
  h.state.cat_timeline.push({ _id: 'draft', catId: cat._id, visibility: 'draft', deletedAt: null });
  const first = (await h.call({ action: 'listTimelineForMaintenance', catId: cat._id })).data;
  assert.equal(first.items.length, 20); assert.equal(first.nextCursor, 'offset_20'); assert.equal(first.items[0].editable, false); assert.ok(!JSON.stringify(first).includes('private-user')); assert.ok(!JSON.stringify(first).includes('secret'));
  assert.equal((await h.call({ action: 'listTimelineForMaintenance', catId: cat._id, cursor: first.nextCursor })).data.items.length, 3);
  const detail = (await h.call({ action: 'getLocationForMaintenance', id: cat._id })).data; assert.equal(detail.map, null); assert.equal(detail.locationVersion, 0); assert.equal(detail.profileVersion, 0);
});
test('错误时间、注入对象、未知分类、空描述和版本类型在保存前拒绝', async () => {
  for (const patch of [{ eventAt: '2026-02-30T00:00:00.000Z' }, { eventAt: '2999-01-01T00:00:00.000Z' }, { eventAt: '1999-01-01T00:00:00.000Z' }, { eventAt: {} }, { eventType: 'diagnosis' }, { operation: 'withdraw' }, { catId: { $ne: null } }, { description: '' }, { reason: '' }, { operation: 'update', id: 'entry', expectedVersion: '1' }]) {
    const h = harness(); assert.equal((await h.call(event(patch))).code, 'INVALID_ARGUMENT'); assert.equal(h.state.review_logs.length, 0);
  }
});
test('地图白名单拒绝私有地址、跨环境、路径逃逸、无效尺寸；签发失败不返回原图', async () => {
  for (const patch of [{ fileId: campusMap.fileId.replace('/public/', '/sealed/') }, { fileId: campusMap.fileId.replace('example-env', 'other') }, { fileId: campusMap.fileId.replace('v1.jpg', '../secret.jpg') }, { widthPx: 0 }, { widthPx: 8193 }, { visibility: 'draft' }]) assert.equal(maps.validMap({ ...campusMap, ...patch }), false);
  const h = harness(); assert.equal(maps.validMap(campusMap), true); const dto = await maps.mapDto(h.runtime, campusMap); assert.equal(dto.id, campusMap._id); assert.ok(!('fileId' in dto));
  h.runtime.cloud.getTempFileURL = async () => ({ fileList: [{ fileID: campusMap.fileId, status: 0, tempFileURL: 'http://example.test/unsafe' }] }); await assert.rejects(maps.mapDto(h.runtime, campusMap), e => e.businessCode === 'MAP_IMAGE_UNAVAILABLE');
});
