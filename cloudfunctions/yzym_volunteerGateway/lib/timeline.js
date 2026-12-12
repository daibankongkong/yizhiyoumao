const v = require('./validation');
const PERMISSION = 'timeline.edit';
const TYPES = ['neutered', 'health_observation', 'rescue_status'];
const ACTIONS = ['listTimelineCats', 'listTimelineForMaintenance', 'editTimeline'];
function createTimeline(runtime) {
  const { db, collection, fault, asIso } = runtime, a = require('./field-access').createAccess(runtime);
  function dto(row) { return { id: row._id, catId: row.catId, eventType: row.eventType, eventAt: asIso(row.eventAt), title: row.title || '', description: row.description || '',
    sourceType: row.sourceType, eventVersion: a.version(row.eventVersion), editable: row.sourceType === 'manual' && TYPES.includes(row.eventType) }; }
  async function listCats(event, auth) {
    await a.reader(auth, PERMISSION); const skip = v.offset(event.cursor);
    const r = await collection('cats').where({ visibility: 'published', deletedAt: null }).orderBy('updatedAt', 'desc').skip(skip).limit(21).get();
    return { items: r.data.slice(0, 20).map(c => ({ id: c._id, name: c.name || '待补充名字' })), nextCursor: r.data.length > 20 ? 'offset_' + (skip + 20) : null };
  }
  async function list(event, auth) {
    await a.reader(auth, PERMISSION); const catId = v.identifier(event.catId), skip = v.offset(event.cursor);
    const cat = await collection('cats').where({ _id: catId, visibility: 'published', deletedAt: null }).limit(1).get(); a.published(cat.data[0]);
    const r = await collection('cat_timeline').where({ catId, visibility: 'published', deletedAt: null }).orderBy('eventAt', 'desc').skip(skip).limit(21).get();
    return { catId, name: cat.data[0].name, items: r.data.slice(0, 20).map(dto), nextCursor: r.data.length > 20 ? 'offset_' + (skip + 20) : null };
  }
  async function edit(event, auth) {
    const operation = v.choice(event.operation, ['create', 'update'], '维护操作'), catId = v.identifier(event.catId), reason = v.text(event.reason, '维护说明', 1, 500);
    const entry = { eventType: v.choice(event.eventType, TYPES, '事件分类'), eventAt: a.time(event.eventAt).toISOString(), title: v.text(event.title, '标题', 1, 60), description: v.text(event.description, '事实描述', 1, 500) };
    const id = operation === 'update' ? v.identifier(event.id, '事件编号') : null, expectedVersion = operation === 'update' ? v.version(event.expectedVersion) : null;
    const payload = { catId, operation, id, expectedVersion, reason, entry };
    return a.mutate(event, auth, PERMISSION, payload, async (tx, cat, actor, logId) => {
      const targetId = id || v.id('manual_event', catId, logId), before = operation === 'update' ? await a.doc(tx, 'cat_timeline', targetId) : null;
      if (operation === 'update') {
        if (!before || before.catId !== catId || before.deletedAt !== null || before.visibility !== 'published') throw fault('NOT_FOUND', '事件不存在或不可访问');
        if (before.sourceType !== 'manual' || !TYPES.includes(before.eventType)) throw fault('AUTOMATIC_EVENT_READ_ONLY', '自动生成的事件需从来源记录维护');
        if (a.version(before.eventVersion) !== expectedVersion) throw fault('VERSION_CONFLICT', '事件已更新，请重新读取');
        if (before.eventType === entry.eventType && asIso(before.eventAt) === entry.eventAt && before.title === entry.title && before.description === entry.description) throw fault('NO_CHANGE', '事件没有变化，请修改后再保存');
      }
      const version = before ? expectedVersion + 1 : 1, fields = Object.assign({}, entry, { eventAt: new Date(entry.eventAt), eventVersion: version, updatedBy: actor._id, updatedAt: db.serverDate() });
      if (before) await a.tc(tx, 'cat_timeline').doc(targetId).update({ data: fields });
      else await a.tc(tx, 'cat_timeline').add({ data: Object.assign(a.base(), fields, { _id: targetId, catId, photoIds: [], sourceType: 'manual', sourceId: null, visibility: 'published', createdBy: actor._id }) });
      return { targetType: 'timeline', targetId, action: before ? 'edit_timeline' : 'create_timeline', version,
        changedFields: ['eventType', 'eventAt', 'title', 'description'], before: before ? { eventType: before.eventType, eventAt: asIso(before.eventAt), title: before.title, description: before.description } : {},
        after: entry, result: { id: targetId, catId, eventVersion: version } };
    });
  }
  return { supports: action => ACTIONS.includes(action), async handle(event, auth) {
    if (event.action === 'listTimelineCats') return listCats(event, auth);
    if (event.action === 'listTimelineForMaintenance') return list(event, auth);
    if (event.action === 'editTimeline') return edit(event, auth);
    throw fault('INVALID_ACTION', '不支持此时间线维护操作');
  } };
}
module.exports = { createTimeline, TYPES, PERMISSION };
