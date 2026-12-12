// 公开读取只签发已批准记录引用的受控公开副本，不接受客户端 fileID。
const PREFIX = require('./storage-config').root + 'yzym/public/cats/';
const { EXPECTED_APP_ID } = require('./collections');
const { approvedNickname } = require('./nickname-safety');
function createRecords(runtime) {
  const { collection, cloud, db, fault, asIso } = runtime;
  async function authorNames(rows) {
    const ids = Array.from(new Set(rows.map(row => row.ownerUserId).filter(validId)));
    const names = new Map();
    if (!ids.length) return names;
    const users = await collection('users').where({ _id: db.command.in(ids), appId: EXPECTED_APP_ID, status: 'active', deletedAt: null }).limit(ids.length).get();
    for (const user of users.data) if (approvedNickname(user) && user.nickname.trim()) names.set(user._id, user.nickname.trim());
    return names;
  }
  function validId(value) { return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value); }
  function publicFile(value) { return typeof value === 'string' && value.startsWith(PREFIX) && /^[a-zA-Z0-9_./-]+\.(jpg|png)$/.test(value.slice(PREFIX.length)) && !value.includes('..'); }
  async function byIds(table, ids, filter) {
    const distinct = Array.from(new Set(ids.filter(validId)));
    const requests = [];
    for (let start = 0; start < distinct.length; start += 20) {
      const batch = distinct.slice(start, start + 20);
      const id = batch.length === 1 ? batch[0] : db.command.in(batch);
      requests.push(collection(table).where({ ...filter, _id: id }).limit(batch.length).get());
    }
    const results = await Promise.all(requests);
    return new Map(results.flatMap(result => result.data.map(row => [row._id, row])));
  }
  function publishedCats(ids) {
    return byIds('cats', ids, { visibility: 'published', deletedAt: null });
  }
  function approvedPhotos(ids) {
    return byIds('cat_photos', ids, { status: 'approved', deletedAt: null });
  }
  async function links(values) {
    const ids = Array.from(new Set(values.filter(publicFile)));
    const requests = [];
    for (let start = 0; start < ids.length; start += 50) {
      const batch = ids.slice(start, start + 50);
      requests.push(cloud.getTempFileURL({ fileList: batch.map(fileID => ({ fileID, maxAge: 60 })) })
        .then(response => ({ batch, files: response.fileList || [] })));
    }
    const urls = {};
    for (const { batch, files } of await Promise.all(requests)) {
      for (const item of files) {
        if (!batch.includes(item.fileID) || item.status !== 0 || typeof item.tempFileURL !== 'string') continue;
        try { const url = new URL(item.tempFileURL); if (url.protocol === 'https:' && !url.username && !url.password) urls[item.fileID] = item.tempFileURL; } catch (_) { /* 缺失照片不泄露私有替代图。 */ }
      }
    }
    return urls;
  }
  async function publishedCat(id) {
    if (!validId(id)) throw fault('INVALID_ARGUMENT', '猫咪编号不正确');
    const result = await collection('cats').where({ _id: id, visibility: 'published', deletedAt: null }).limit(1).get();
    return result.data[0] || null;
  }
  async function covers(rows) {
    const candidates = rows.filter(row => validId(row.coverPhotoId) && publicFile(row.coverFileId));
    const initialPhotos = await approvedPhotos(candidates.map(row => row.coverPhotoId));
    const matchesCover = (row, photo) => photo && photo.catId === row._id && photo.publicFileId === row.coverFileId;
    const checked = candidates.filter(row => matchesCover(row, initialPhotos.get(row.coverPhotoId)));
    const urls = await links(checked.map(row => row.coverFileId));
    const signed = new Set(checked.filter(row => urls[row.coverFileId]));
    const needsCheck = rows.filter(row => signed.has(row) || validId(row.latestApprovedPhotoId));
    // 签发后重新核对照片和档案，排除签发期间撤回或更换的封面。
    const photos = await approvedPhotos(needsCheck.flatMap(row => signed.has(row)
      ? [row.coverPhotoId, row.latestApprovedPhotoId] : [row.latestApprovedPhotoId]));
    const currentCats = await publishedCats(needsCheck.map(row => row._id));
    return rows.map(row => {
      const current = currentCats.get(row._id);
      const coverValid = signed.has(row) && current && current.coverPhotoId === row.coverPhotoId
        && current.coverFileId === row.coverFileId && matchesCover(row, photos.get(row.coverPhotoId));
      const latest = photos.get(row.latestApprovedPhotoId);
      const latestPhotoApprovedAt = current && latest && latest.catId === row._id && asIso(latest.approvedAt) ? latest.approvedAt : null;
      return { ...row, coverFileId: coverValid ? urls[row.coverFileId] : '', latestPhotoApprovedAt };
    });
  }
  function offset(value) {
    if (value === undefined || value === null || value === '') return 0;
    if (typeof value !== 'string' || !/^offset_[0-9]{1,5}$/.test(value) || Number(value.slice(7)) > 10000) throw fault('INVALID_ARGUMENT', '分页编号无效');
    return Number(value.slice(7));
  }
  function stickyNoteDto(row) {
    return {
      _id: row._id, catId: row.catId,
      description: typeof row.description === 'string' ? row.description.slice(0, 300) : '',
      authorName: row.noteNameConsent === true && typeof row.noteAuthorName === 'string' ? row.noteAuthorName.slice(0, 30) : '校园猫友',
      submittedAt: asIso(row.submittedAt)
    };
  }
  function observationFiles(row) {
    return Array.isArray(row.publicPhotoFileIds) ? row.publicPhotoFileIds.slice(0, 3) : [];
  }
  function observationDto(row, urls) {
    return { _id: row._id, catId: row.catId, observedAt: asIso(row.observedAt), locationName: row.locationName || '',
      catState: row.catState, description: row.description || '', images: observationFiles(row).map(id => urls[id]).filter(Boolean) };
  }
  function photoNoteDto(row) {
    return { _id: row._id, catId: row.catId, discoveredAt: asIso(row.discoveredAt), approvedAt: asIso(row.approvedAt),
      discoveredLocation: row.discoveredLocation || '', description: row.description || '' };
  }
  async function read(event) {
    const type = event.action;
    const cat = await publishedCat(event.catId), skip = offset(event.cursor), limit = 20;
    if (!cat) return { items: [], nextCursor: null, catAvailable: false };
    const settings = {
      stickyNotes: { table: 'observations', filter: { status: 'approved' }, time: 'observedAt' },
      photoNotes: { table: 'cat_photos', filter: { status: 'approved' }, time: 'approvedAt' },
      observationNotes: { table: 'observations', filter: { status: 'approved' }, time: 'observedAt' },
      album: { table: 'cat_photos', filter: { status: 'approved' }, time: 'approvedAt' },
      timeline: { table: 'cat_timeline', filter: { visibility: 'published' }, time: 'eventAt' },
      observations: { table: 'observations', filter: { status: 'approved' }, time: 'observedAt' }
    };
    if (!Object.prototype.hasOwnProperty.call(settings, type)) throw fault('INVALID_ACTION', '不支持此公开记录操作');
    const setting = settings[type];
    const result = await collection(setting.table).where(Object.assign({ catId: cat._id, deletedAt: null }, setting.filter)).orderBy(setting.time, 'desc').skip(skip).limit(limit + 1).get();
    let rows = result.data.slice(0, limit);
    if (type === 'stickyNotes') rows = rows.filter(row => row.entryKind === 'sticky_note');
    else if (type === 'observations' || type === 'observationNotes') rows = rows.filter(row => row.entryKind !== 'sticky_note');
    // 历史投稿按真实账号补充当前昵称，只公开通过检查的名字，不返回账号标识。
    const names = ['album', 'photoNotes', 'observations', 'observationNotes'].includes(type) ? await authorNames(rows) : null;
    let items;
    if (type === 'stickyNotes') {
      rows = await currentRows(setting.table, rows, cat._id, setting.filter, () => []);
      items = rows.filter(row => row.entryKind === 'sticky_note').map(stickyNoteDto);
    } else if (type === 'photoNotes' || type === 'observationNotes') {
      rows = await currentRows(setting.table, rows, cat._id, setting.filter, () => []);
      items = type === 'photoNotes' ? rows.map(photoNoteDto) : rows.map(row => ({ _id: row._id, catId: row.catId, observedAt: asIso(row.observedAt), locationName: row.locationName || '', description: row.description || '' }));
    } else if (type === 'album') {
      const urls = await links(rows.map(row => row.publicFileId));
      rows = await currentRows(setting.table, rows, cat._id, setting.filter, row => row.publicFileId);
      items = rows.map(row => ({ _id: row._id, catId: cat._id, imageUrl: urls[row.publicFileId] || '', discoveredAt: asIso(row.discoveredAt), discoveredLocation: row.discoveredLocation || '', description: row.description || '', approvedAt: asIso(row.approvedAt) }));
    } else if (type === 'timeline') {
      items = rows.map(row => ({ _id: row._id, catId: cat._id, eventType: row.eventType, eventAt: asIso(row.eventAt), title: row.title || '', description: row.description || '' }));
    } else {
      const urls = await links(rows.flatMap(observationFiles));
      rows = await currentRows(setting.table, rows, cat._id, setting.filter, row => row.publicPhotoFileIds || []);
      items = rows.map(row => observationDto(row, urls));
    }
    if (names) items = items.map((item, index) => Object.assign(item, { authorName: names.get(rows[index].ownerUserId) || '校园观察者' }));
    if (!await publishedCat(cat._id)) return { items: [], nextCursor: null, catAvailable: false };
    return { items, nextCursor: result.data.length > limit ? 'offset_' + (skip + limit) : null, catAvailable: true };
  }
  async function currentRows(table, rows, catId, filter, fingerprint) {
    // 签发后批量复核当前归属、状态、审核版本和公开附件，并沿用原顺序。
    const current = await byIds(table, rows.map(row => row._id), { catId, deletedAt: null, ...filter });
    return rows.map(row => {
      const fresh = current.get(row._id);
      return fresh && fresh.reviewVersion === row.reviewVersion && JSON.stringify(fingerprint(fresh)) === JSON.stringify(fingerprint(row)) ? fresh : null;
    }).filter(Boolean);
  }
  function wallCursor(value) {
    if (value == null || value === '') return null;
    const match = typeof value === 'string' && /^wall_(-?\d{1,16})\.((?:photo:)?[a-zA-Z0-9_-]{1,100})$/.exec(value);
    const time = match ? new Date(Number(match[1])) : null;
    if (!time || !Number.isFinite(time.getTime())) throw fault('INVALID_ARGUMENT', '分页编号无效');
    return { time, key: match[2] };
  }
  async function noteWall(event) {
    const cursor = wallCursor(event.cursor);
    const cat = await publishedCat(event.catId);
    const unavailable = { items: [], nextCursor: null, catAvailable: false };
    if (!cat) return unavailable;

    const limit = 20;
    const approved = { status: 'approved', deletedAt: null };
    const _ = db.command, $ = _.aggregate;
    const stickyTime = $.cond({ if: $.eq(['$entryKind', 'sticky_note']), then: '$submittedAt', else: '$observedAt' });
    const photoTime = $.ifNull(['$discoveredAt', '$approvedAt']);
    const nonblank = db.RegExp({ regexp: '[^\\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]' });
    function candidates(table, filter, time, key) {
      let query = collection(table).aggregate().match({ catId: cat._id, ...approved, ...filter })
        .addFields({ wallAt: $.ifNull([time, new Date(0)]), wallKey: key });
      if (cursor) query = query.match(_.or([
        { wallAt: _.lt(cursor.time) },
        { wallAt: cursor.time, wallKey: _.lt(cursor.key) }
      ]));
      return query.sort({ wallAt: -1, wallKey: -1 }).limit(limit + 1).end();
    }
    // 两张表按同一时间和编号筛选，取各自的前 21 条足以确定合并后的下一页。
    const [observations, photos] = await Promise.all([
      candidates('observations', {}, stickyTime, '$_id'),
      candidates('cat_photos', { description: nonblank }, photoTime, $.concat(['photo:', '$_id']))
    ]);
    const ordered = observations.list.concat(photos.list).sort((a, b) =>
      b.wallAt - a.wallAt || (a.wallKey < b.wallKey ? 1 : a.wallKey > b.wallKey ? -1 : 0));
    const page = ordered.slice(0, limit);
    const photoRows = page.filter(row => row.wallKey.startsWith('photo:'));
    const observationRows = page.filter(row => !row.wallKey.startsWith('photo:'));
    const isSticky = row => row.entryKind === 'sticky_note';
    const urls = await links(observationRows.filter(row => !isSticky(row)).flatMap(observationFiles));
    const [currentObservations, currentPhotos] = await Promise.all([
      currentRows('observations', observationRows, cat._id, approved, row =>
        [row.entryKind, isSticky(row) ? row.submittedAt : row.observedAt, isSticky(row) ? [] : observationFiles(row)]),
      currentRows('cat_photos', photoRows, cat._id, approved, row => row.discoveredAt || row.approvedAt)
    ]);
    const names = await authorNames(currentObservations.filter(row => !isSticky(row)).concat(currentPhotos));
    const items = new Map();
    for (const row of currentObservations) {
      items.set(row._id, isSticky(row) ? stickyNoteDto(row) : {
        ...observationDto(row, urls), submittedAt: asIso(row.observedAt), authorName: names.get(row.ownerUserId) || '校园观察者'
      });
    }
    for (const row of currentPhotos) {
      if (typeof row.description !== 'string' || !row.description.trim()) continue;
      const id = 'photo:' + row._id;
      items.set(id, { ...photoNoteDto(row), _id: id, submittedAt: asIso(row.discoveredAt) || asIso(row.approvedAt),
        locationName: row.discoveredLocation || '', authorName: names.get(row.ownerUserId) || '校园观察者' });
    }
    if (!await publishedCat(cat._id)) return unavailable;
    // 候选记录即使恰好撤回，也用原分页边界推进游标。
    const last = page[page.length - 1];
    const nextCursor = ordered.length > limit ? 'wall_' + last.wallAt.getTime() + '.' + last.wallKey : null;
    return { items: page.map(row => items.get(row.wallKey)).filter(Boolean), nextCursor, catAvailable: true };
  }
  async function preview(event) {
    const kind = event.type, id = event.id;
    if (!['album', 'observations'].includes(kind) || !validId(id)) throw fault('INVALID_ARGUMENT', '公开照片记录无效');
    const cat = await publishedCat(event.catId); if (!cat) return { available: false, imageUrls: [] };
    const table = kind === 'album' ? 'cat_photos' : 'observations', r = await collection(table).where({ _id: id, catId: cat._id, status: 'approved', deletedAt: null }).limit(1).get(), row = r.data[0];
    if (!row) return { available: false, imageUrls: [] };
    const files = p => kind === 'album' ? [p.publicFileId] : (p.publicPhotoFileIds || []).slice(0, 3), urls = await links(files(row));
    if (!(await currentRows(table, [row], cat._id, { status: 'approved' }, files)).length || !await publishedCat(cat._id)) return { available: false, imageUrls: [] };
    return { available: true, imageUrls: files(row).map(file => urls[file]).filter(Boolean) };
  }
  return { covers, publishedCats, read, noteWall, publicFile, preview };
}
module.exports = { createRecords };
