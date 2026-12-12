const v = require('./validation');
const maps = require('./campus-map');
const PERMISSION = 'location.edit';
const ACTIONS = ['listLocationCats', 'getLocationForMaintenance', 'editLocation'];
function createLocations(runtime) {
  const { db, collection, fault } = runtime, a = require('./field-access').createAccess(runtime);
  async function list(event, auth) {
    await a.reader(auth, PERMISSION); const skip = v.offset(event.cursor);
    const r = await collection('cats').where({ visibility: 'published', deletedAt: null }).orderBy('updatedAt', 'desc').skip(skip).limit(21).get();
    return { items: r.data.slice(0, 20).map(c => ({ id: c._id, name: c.name || '待补充名字' })), nextCursor: r.data.length > 20 ? 'offset_' + (skip + 20) : null };
  }
  async function get(event, auth) {
    await a.reader(auth, PERMISSION);
    const r = await collection('cats').where({ _id: v.identifier(event.id), visibility: 'published', deletedAt: null }).limit(1).get();
    if (!r.data[0]) return null;
    const cat = r.data[0], map = await maps.currentMap(runtime);
    const locations = await collection('cat_locations').where({ catId: cat._id, isCurrent: true }).limit(2).get();
    if (locations.data.length > 1) throw fault('INVALID_STATE', '当前区域记录需要核对');
    const location = locations.data[0];
    if ((location && (location.deletedAt !== null || cat.currentLocationId !== location._id)) || (!location && cat.currentLocationId)) throw fault('INVALID_STATE', '区域记录与档案指针需要核对');
    return { id: cat._id, name: cat.name, locationVersion: a.version(cat.locationVersion), profileVersion: a.version(cat.profileVersion), areaName: cat.frequentLocationName || '', map: await maps.mapDto(runtime, map),
      point: location && map && location.mapId === map._id && Number.isFinite(location.xRatio) && Number.isFinite(location.yRatio) ? { xRatio: location.xRatio, yRatio: location.yRatio } : null };
  }
  async function edit(event, auth) {
    const catId = v.identifier(event.id), expectedVersion = v.version(event.expectedVersion), expectedProfileVersion = v.version(event.expectedProfileVersion), reason = v.text(event.reason, '变更说明', 1, 500);
    const areaName = v.text(event.areaName, '常出没区域', 1, 80), eventAt = a.time(event.eventAt).toISOString();
    const mapId = event.mapId === undefined || event.mapId === null ? null : v.identifier(event.mapId, '地图编号');
    const xRatio = mapId === null ? null : event.xRatio, yRatio = mapId === null ? null : event.yRatio;
    if (mapId === null && (event.xRatio != null || event.yRatio != null)) throw fault('INVALID_ARGUMENT', '未选底图时不能保存坐标');
    if (mapId !== null && (![xRatio, yRatio].every(n => Number.isFinite(n) && n >= 0 && n <= 1))) throw fault('INVALID_ARGUMENT', '请在校园底图范围内选点');
    const payload = { catId, expectedVersion, expectedProfileVersion, reason, areaName, eventAt, mapId, xRatio, yRatio };
    return a.mutate(event, auth, PERMISSION, payload, async (tx, cat, actor, logId) => {
      if (a.version(cat.locationVersion) !== expectedVersion || a.version(cat.profileVersion) !== expectedProfileVersion) throw fault('VERSION_CONFLICT', '区域或档案已更新，请重新读取');
      const active = await a.tc(tx, 'cat_locations').where({ catId, isCurrent: true }).limit(2).get();
      if (active.data.length > 1 || (active.data[0] && (active.data[0].deletedAt !== null || cat.currentLocationId !== active.data[0]._id)) || (!active.data.length && cat.currentLocationId)) throw fault('INVALID_STATE', '当前区域记录需要核对');
      if (mapId !== null) {
        const current = await maps.currentMap({ collection: name => a.tc(tx, name), fault });
        if (!current || current._id !== mapId) throw fault('MAP_CHANGED', '底图未就绪或已更新，请重新读取后选点');
        // 和底图下线/换版争用同一文档，防止在旧版本提交新点。
        await a.tc(tx, 'campus_maps').doc(mapId).update({ data: { lastPlacementAt: db.serverDate() } });
      }
      const old = active.data[0];
      if (old && old.areaName === areaName && old.mapId === mapId && old.xRatio === xRatio && old.yRatio === yRatio && cat.frequentLocationName === areaName) throw fault('NO_CHANGE', '区域没有变化，请修改后再保存');
      if (old) await a.tc(tx, 'cat_locations').doc(old._id).update({ data: { isCurrent: false, endedAt: db.serverDate(), updatedAt: db.serverDate() } });
      const id = v.id('location', catId, logId), version = expectedVersion + 1;
      const location = Object.assign(a.base(), { _id: id, catId, campusId: maps.CAMPUS_ID, mapId, areaName, xRatio, yRatio,
        areaRadiusRatio: 0.04, positionState: mapId ? 'mapped' : 'area_only', isCurrent: true, visibility: mapId ? 'published' : 'draft',
        effectiveAt: new Date(eventAt), sourceObservationId: null, note: '', updatedBy: actor._id, locationVersion: version });
      await a.tc(tx, 'cat_locations').add({ data: location });
      const profileVersion = a.version(cat.profileVersion) + 1;
      await a.tc(tx, 'cats').doc(catId).update({ data: { currentLocationId: id, locationVersion: version, frequentLocationName: areaName, profileVersion, updatedAt: db.serverDate(), updatedBy: actor._id } });
      await a.tc(tx, 'cat_timeline').add({ data: Object.assign(a.base(), { _id: v.id('area_event', catId, logId), catId, eventType: 'area_changed', eventAt: new Date(eventAt),
        title: '常出没区域更新', description: '观察确认的常出没区域：' + areaName, photoIds: [], sourceType: 'location', sourceId: id, visibility: 'published', createdBy: actor._id, updatedBy: actor._id }) });
      return { targetType: 'location', targetId: id, action: 'edit_location', version, changedFields: ['currentLocationId', 'frequentLocationName', 'mapId', 'xRatio', 'yRatio'],
        before: { id: old ? old._id : null, areaName: cat.frequentLocationName || '', mapId: old ? old.mapId : null },
        after: { id, areaName, mapId, xRatio, yRatio }, result: { id: catId, locationId: id, locationVersion: version, profileVersion, positionState: location.positionState } };
    });
  }
  return { supports: action => ACTIONS.includes(action), async handle(event, auth) {
    if (event.action === 'listLocationCats') return list(event, auth);
    if (event.action === 'getLocationForMaintenance') return get(event, auth);
    if (event.action === 'editLocation') return edit(event, auth);
    throw fault('INVALID_ACTION', '不支持此区域维护操作');
  } };
}
module.exports = { createLocations, PERMISSION };
