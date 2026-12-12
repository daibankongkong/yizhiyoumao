const runtime = require('./lib/runtime');
const announcementImages = require('./lib/announcement-images');
const { db, collection, fault, wxIdentity, asIso, endpoint } = runtime;
const records = require('./lib/records').createRecords(runtime);
const submissionSettings = require('./lib/submission-settings').createSubmissionSettings(runtime);
const maps = require('./lib/campus-map');
function catDto(row) {
  return { _id: row._id, name: row.name, sex: row.sex, ageEstimate: row.ageEstimate,
    coatColor: row.coatColor, breed: row.breed, bodySize: row.bodySize,
    neuterStatus: row.neuterStatus, personalityTags: row.personalityTags || [],
    frequentLocationName: row.frequentLocationName, intro: row.intro,
    coverFileId: row.coverFileId || '', firstRecordedAt: asIso(row.firstRecordedAt),
    lastSeenAt: asIso(row.lastSeenAt), status: row.status,
    aliases: Array.isArray(row.aliases) ? row.aliases.filter(s => typeof s === 'string').slice(0, 8) : [],
    birthMonth: typeof row.birthMonth === 'string' ? row.birthMonth : '',
    interactionGuide: typeof row.interactionGuide === 'string' ? row.interactionGuide.slice(0, 500) : '',
    adoptionStatus: require('./lib/cat-community-data').ADOPTION.some(a => a.value === row.adoptionStatus) ? row.adoptionStatus : 'unknown',
    community: require('./lib/cat-community-data').publicCommunity(row.communityStats),
    latestPhotoApprovedAt: asIso(row.latestPhotoApprovedAt) };
}
function validId(value) { return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value); }
async function catalogTotals() {
  const totals = { photos: 0, notes: 0, cats: 0 };
  const published = { visibility: 'published', deletedAt: null };
  const nonblank = db.RegExp({ regexp: '[^\\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]' });
  let cursor;
  while (true) {
    const filter = cursor ? { ...published, _id: db.command.gt(cursor) } : published;
    const { data } = await collection('cats').where(filter).field({ _id: true }).orderBy('_id', 'asc').limit(20).get();
    if (!data.length) break;
    const approved = { catId: db.command.in(data.map(cat => cat._id)), status: 'approved', deletedAt: null };
    const [photos, observations, captions] = await Promise.all([
      collection('cat_photos').where(approved).count(),
      collection('observations').where(approved).count(),
      collection('cat_photos').where({ ...approved, description: nonblank }).count()
    ]);
    totals.cats += data.length;
    totals.photos += photos.total;
    totals.notes += observations.total + captions.total;
    if (data.length < 20) break;
    cursor = data[data.length - 1]._id;
  }
  return totals;
}
exports.main = endpoint('publicData', async event => {
  wxIdentity(); // 浏览不要求建立 users 档案，但调用必须来自微信小程序。
  switch (event.action) {
    case 'catalogTotals': return catalogTotals();
    case 'foodCampaign': return require('./lib/food-campaign').createFoodCampaign(runtime).read();
    case 'siteInformation': return require('./lib/site-information').createSiteInformation(runtime).readPublic(event.section);
    case 'submissionAvailability': return { enabled: (await submissionSettings.read()).enabled };
    case 'campusMap': return maps.mapDto(runtime, await maps.currentMap(runtime));
    case 'cats': {
      const filter = { visibility: 'published', deletedAt: null };
      if (event.paged !== true) {
        const result = await collection('cats').where(filter).orderBy('updatedAt', 'desc').limit(30).get();
        return (await records.covers(result.data)).map(catDto);
      }
      if (event.cursor != null) {
        if (!validId(event.cursor)) throw fault('INVALID_ARGUMENT', '图鉴分页编号无效');
        filter._id = db.command.gt(event.cursor);
      }
      // 按不可变编号向前读取，避免档案更新后改变分页边界。
      const limit = 30;
      const result = await collection('cats').where(filter).orderBy('_id', 'asc').limit(limit + 1).get();
      const page = result.data.slice(0, limit);
      const items = (await records.covers(page)).map(row => ({ ...catDto(row), catalogUpdatedAt: asIso(row.updatedAt) }));
      return { items, nextCursor: result.data.length > limit ? page[page.length - 1]._id : null };
    }
    case 'catsByIds': {
      if (!Array.isArray(event.catIds) || !event.catIds.length || event.catIds.length > 20 || !event.catIds.every(validId) || new Set(event.catIds).size !== event.catIds.length) throw fault('INVALID_ARGUMENT', '收藏档案编号无效');
      if (event.photoUpdates !== undefined && typeof event.photoUpdates !== 'boolean') throw fault('INVALID_ARGUMENT', '照片更新选项无效');
      const result = await collection('cats').where({ _id: db.command.in(event.catIds), visibility: 'published', deletedAt: null }).limit(20).get();
      const cats = await records.covers(result.data);
      if (event.photoUpdates !== true) return cats.map(catDto);
      const summaries = await require('./lib/photo-updates').withPhotoUpdates(runtime, cats);
      return summaries.map(cat => Object.assign(catDto(cat), { photoUpdates: cat.photoUpdates }));
    }
    case 'cat': {
      if (!validId(event.catId)) throw fault('INVALID_ARGUMENT', '猫咪编号不正确');
      const result = await collection('cats').where({ _id: event.catId, visibility: 'published', deletedAt: null }).limit(1).get();
      return result.data[0] ? catDto((await records.covers(result.data))[0]) : null;
    }
    case 'locations': {
      if (!validId(event.campusId)) throw fault('INVALID_ARGUMENT', '校区编号不正确');
      if (event.mapId !== undefined && !validId(event.mapId)) throw fault('INVALID_ARGUMENT', '底图编号不正确');
      const current = await maps.currentMap(runtime);
      if (!current || current.campusId !== event.campusId || (event.mapId !== undefined && current._id !== event.mapId)) return [];
      const result = await collection('cat_locations').where({ campusId: event.campusId, mapId: current._id, isCurrent: true, visibility: 'published', deletedAt: null }).limit(50).get();
      // 同时核对猫咪可见性，不能凭单独的地图位置记录泄露未公开猫咪。
      const visible = await records.publishedCats(result.data.map(row => row.catId));
      const locations = result.data.filter(row => {
        const cat = visible.get(row.catId);
        return cat && cat.currentLocationId === row._id && row.mapId === current._id
          && Number.isFinite(row.xRatio) && Number.isFinite(row.yRatio) && row.xRatio >= 0 && row.xRatio <= 1 && row.yRatio >= 0 && row.yRatio <= 1;
      });
      const cats = new Map((await records.covers(locations.map(row => visible.get(row.catId)))).map(row => [row._id, catDto(row)]));
      return locations.map(row => ({ _id: row._id, catId: row.catId, campusId: row.campusId, mapId: row.mapId, areaName: row.areaName, xRatio: row.xRatio, yRatio: row.yRatio, isCurrent: true, cat: cats.get(row.catId) }));
    }
    case 'announcements': {
      const result = await collection('announcements').where({ status: 'published', deletedAt: null }).orderBy('isPinned', 'desc').orderBy('publishedAt', 'desc').limit(30).get();
      return result.data.map(row => ({ _id: row._id, title: row.title, summary: row.summary || '', category: row.category, isPinned: row.isPinned === true, imageCount: announcementImages.publicIds(row).length, publishedAt: asIso(row.publishedAt) }));
    }
    case 'noteWall': return records.noteWall(event);
    case 'stickyNotes': case 'photoNotes': case 'observationNotes': case 'album': case 'timeline': case 'observations': return records.read(event);
    case 'recordPreview': return records.preview(event);
    default: throw fault('INVALID_ACTION', '不支持此读取操作');
  }
});
