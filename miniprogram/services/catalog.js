const config = require('../config/env');
const cloud = require('./cloud');
const demo = require('./demo-data');
const { presentCat } = require('../utils/labels');
// 只合并同一时刻相同的公开读取，不缓存结果或延长公开内容有效期。
const pending = new Map();
function read(data) {
  const key = JSON.stringify(data);
  if (pending.has(key)) return pending.get(key);
  const request = Promise.resolve().then(() => cloud.call('publicData', data));
  pending.set(key, request);
  const clear = () => { if (pending.get(key) === request) pending.delete(key); };
  request.then(clear, clear);
  return request;
}
async function listCats() {
  if (config.mode === 'demo') return demo.cats.map(presentCat);
  const cats = new Map();
  const seenCursors = new Set();
  let cursor = null;
  do {
    const page = await read({ action: 'cats', paged: true, cursor });
    if (cursor === null && Array.isArray(page)) return page.map(presentCat);
    if (!page || !Array.isArray(page.items)) throw new Error('图鉴分页结果无效');
    for (const cat of page.items) cats.set(cat._id, cat);
    cursor = page.nextCursor;
    if (cursor != null) {
      if (typeof cursor !== 'string' || !cursor || seenCursors.has(cursor)) throw new Error('图鉴分页未推进');
      seenCursors.add(cursor);
    }
  } while (cursor != null);
  return Array.from(cats.values())
    .sort((a, b) => (Date.parse(b.catalogUpdatedAt) || 0) - (Date.parse(a.catalogUpdatedAt) || 0))
    .map(({ catalogUpdatedAt, ...cat }) => presentCat(cat));
}
function getCat(id) {
  const result = config.mode === 'demo' ? Promise.resolve(demo.cats.find(cat => cat._id === id) || null) : read({ action: 'cat', catId: id });
  return result.then(cat => cat ? presentCat(cat) : null);
}
function listLocations(mapId) { return config.mode === 'demo' ? Promise.resolve(demo.locations) : read(Object.assign({ action: 'locations', campusId: config.campusId }, mapId ? { mapId } : {})); }
function getCampusMap() { return config.mode === 'demo' ? Promise.resolve(null) : read({ action: 'campusMap' }); }
function listAnnouncements() { return config.mode === 'demo' ? Promise.resolve([]) : read({ action: 'announcements' }); }
function listRecords(catId, active, cursor, textOnly = false) {
  if (!['album', 'timeline', 'observations'].includes(active)) return Promise.reject(new Error('记录类型无效'));
  if (config.mode === 'demo') return Promise.resolve({ items: [], nextCursor: null, catAvailable: true });
  return read({ action: textOnly && ['album','observations'].includes(active) ? (active === 'album' ? 'photoNotes' : 'observationNotes') : active, catId, cursor: cursor || null });
}
function recordPreview(catId, type, id) { return config.mode === 'demo' ? Promise.resolve({ available: false, imageUrls: [] }) : read({ action: 'recordPreview', catId, type, id }); }
async function listNotes(catId, cursor) {
  if (config.mode === 'demo') return { items: [], nextCursor: null, catAvailable: true };
  if (!cursor || (typeof cursor === 'string' && cursor.indexOf('wall_') === 0)) {
    try {
      return await read({ action: 'noteWall', catId, cursor: cursor || null });
    } catch (error) {
      // 客户端先更新时，旧云函数仍可使用原有分页接口。
      if (cursor || error.code !== 'INVALID_ACTION') throw error;
    }
  }
  return listLegacyNotes(catId, cursor);
}
async function listLegacyNotes(catId, cursor) {
  const position = typeof cursor === 'string' ? { notes: cursor } : cursor || {};
  const empty = { items: [], nextCursor: null, catAvailable: true };
  const streams = await Promise.all([
    position.notesDone ? empty : read({ action: 'stickyNotes', catId, cursor: position.notes || null }),
    position.observationsDone ? empty : listRecords(catId, 'observations', position.observations || null),
    position.photosDone ? empty : listRecords(catId, 'album', position.photos || null, true)
  ]);
  if (streams.some(stream => stream.catAvailable === false)) return { items: [], nextCursor: null, catAvailable: false };
  const [notes, observations, photos] = streams;
  const items = [
    ...notes.items,
    ...observations.items.map(row => Object.assign({}, row, {
      submittedAt: row.observedAt, authorName: row.authorName || '校园观察者'
    })),
    ...photos.items.filter(row => typeof row.description === 'string' && row.description.trim()).map(row => Object.assign({}, row, {
      _id: 'photo:' + row._id, submittedAt: row.discoveredAt || row.approvedAt, locationName: row.discoveredLocation || '',
      authorName: row.authorName || '校园观察者'
    }))
  ];
  const keys = ['notes', 'observations', 'photos'];
  const nextCursor = {};
  streams.forEach((stream, index) => {
    nextCursor[keys[index]] = stream.nextCursor || null;
    nextCursor[keys[index] + 'Done'] = !stream.nextCursor;
  });
  return { items, nextCursor: streams.some(stream => stream.nextCursor) ? nextCursor : null, catAvailable: true };
}
function getCatsByIds(catIds, photoUpdates = false) { return (config.mode === 'demo' ? Promise.resolve(demo.cats.filter(c => catIds.includes(c._id))) : read(Object.assign({ action: 'catsByIds', catIds }, photoUpdates ? { photoUpdates: true } : {}))).then(rows => rows.map(presentCat)); }
module.exports = { listNotes, getCatsByIds, listCats, getCat, listLocations, getCampusMap, listAnnouncements, listRecords, recordPreview };
