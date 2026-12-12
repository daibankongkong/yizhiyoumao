const test = require('node:test');
const assert = require('node:assert/strict');
const { createRecords } = require('../cloudfunctions/yzym_publicData/lib/records');

const BASE = 'cloud://example-env.example-bucket/yzym/';
const PUBLIC = BASE + 'public/cats/';
const PHOTO = PUBLIC + 'cat_one/photo_one/' + 'a'.repeat(32) + '.jpg';
const PRIVATE = BASE + 'sealed/u_' + 'a'.repeat(64) + '/us_' + 'b'.repeat(64) + '/' + 'c'.repeat(32) + '.jpg';
const when = new Date('2026-10-09T12:00:00Z');
const cat = { _id: 'cat_one', visibility: 'published', deletedAt: null, coverPhotoId: 'photo_one', coverFileId: PHOTO };
const approvedPhoto = { _id: 'photo_one', catId: cat._id, status: 'approved', deletedAt: null, publicFileId: PHOTO,
  ownerUserId: 'private-owner', privateFileId: PRIVATE, fileHash: 'private-hash', reviewerUserId: 'private-reviewer', requestKey: 'private-key',
  discoveredAt: when, approvedAt: when, discoveredLocation: '图书馆附近', description: '休息中的猫咪' };

function harness(records = {}, options = {}) {
  const state = { cats: [structuredClone(cat)], cat_photos: [structuredClone(approvedPhoto)], observations: [], cat_timeline: [], ...structuredClone(records) };
  const queries = [], linkCalls = [];
  const comparable = value => value instanceof Date ? value.getTime() : value;
  function matches(row, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (key === '$or') return value.some(clause => matches(row, clause));
      if (value && value.$in) return value.$in.includes(row[key]);
      if (value && Object.hasOwn(value, '$lt')) return comparable(row[key]) < comparable(value.$lt);
      if (value instanceof RegExp) return typeof row[key] === 'string' && value.test(row[key]);
      return comparable(row[key]) === comparable(value);
    });
  }
  function evaluate(expression, row) {
    if (typeof expression === 'string' && expression.startsWith('$')) return row[expression.slice(1)];
    if (expression && expression.$ifNull) return evaluate(expression.$ifNull[0], row) ?? evaluate(expression.$ifNull[1], row);
    if (expression && expression.$eq) return evaluate(expression.$eq[0], row) === evaluate(expression.$eq[1], row);
    if (expression && expression.$cond) {
      const { if: condition, then, else: otherwise } = expression.$cond;
      return evaluate(evaluate(condition, row) ? then : otherwise, row);
    }
    if (expression && expression.$concat) return expression.$concat.map(value => evaluate(value, row)).join('');
    return expression;
  }
  function collection(name) {
    function query(filter = {}, order = [], start = 0, size = 100) {
      return { where: value => query(value, order, start, size), orderBy: (key, direction) => query(filter, [...order, [key, direction]], start, size),
        skip: value => query(filter, order, value, size), limit: value => query(filter, order, start, value), async get() {
          queries.push({ name, filter: structuredClone(filter), order: structuredClone(order), skip: start, limit: size });
          const rows = (state[name] || []).filter(row => matches(row, filter));
          for (const [key, direction] of order.slice().reverse()) rows.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (direction === 'desc' ? -1 : 1));
          return { data: structuredClone(rows.slice(start, start + size)) };
        } };
    }
    function aggregate() {
      let rows = [...(state[name] || [])];
      const pipeline = {
        match(filter) { rows = rows.filter(row => matches(row, filter)); return pipeline; },
        addFields(fields) {
          rows = rows.map(row => ({ ...row, ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, evaluate(value, row)])) }));
          return pipeline;
        },
        sort(fields) {
          for (const [key, direction] of Object.entries(fields).reverse()) rows.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * direction);
          return pipeline;
        },
        limit(value) { rows = rows.slice(0, value); queries.push({ name, aggregate: true, limit: value }); return pipeline; },
        async end() { return { list: structuredClone(rows) }; }
      };
      return pipeline;
    }
    return { ...query(), aggregate };
  }
  const aggregate = Object.fromEntries(['ifNull', 'eq', 'cond', 'concat'].map(op => [op, value => ({ ['$' + op]: value })]));
  const db = { command: { in: values => ({ $in: values }), lt: value => ({ $lt: value }), or: clauses => ({ $or: clauses }), aggregate }, RegExp: ({ regexp }) => new RegExp(regexp) };
  const runtime = { collection, db, fault: (code, message) => Object.assign(new Error(message), { businessCode: code }), asIso: value => value instanceof Date ? value.toISOString() : null,
    cloud: { async getTempFileURL({ fileList }) {
      linkCalls.push(structuredClone(fileList));
      return { fileList: options.responses ? options.responses(fileList) : fileList.map(item => ({ fileID: item.fileID, status: 0, tempFileURL: 'https://cloud.example.test/approved/' + encodeURIComponent(item.fileID.slice(PUBLIC.length)) })) };
    } } };
  const recordsApi = createRecords(runtime);
  return { state, queries, linkCalls, recordsApi, async read(event) { try { return { ok: true, data: await recordsApi.read(event) }; } catch (error) { return { ok: false, code: error.businessCode || 'INTERNAL_ERROR' }; } } };
}
const requestedIds = h => h.linkCalls.flatMap(call => call.map(item => item.fileID));

test('签名期间撤回的相册和观察记录不返回已生成的链接', async () => {
  for (const action of ['album', 'observations']) {
    let h;
    const observation = { _id: 'observation_one', catId: cat._id, status: 'approved', deletedAt: null, publicPhotoFileIds: [PHOTO], reviewVersion: 1 };
    h = harness({ observations: [observation] }, { responses: fileList => {
      h.state[action === 'album' ? 'cat_photos' : 'observations'][0].status = 'withdrawn';
      return fileList.map(item => ({ fileID: item.fileID, status: 0, tempFileURL: 'https://cloud.example.test/old' }));
    } });
    assert.equal((await h.read({ action, catId: cat._id })).data.items.length, 0);
  }
});

test('封面签名期间撤回照片或改变封面，返回空封面', async () => {
  for (const mutate of [h => { h.state.cat_photos[0].status = 'withdrawn'; }, h => { h.state.cats[0].coverPhotoId = null; }, h => { h.state.cats[0].visibility = 'hidden'; }]) {
    let h; h = harness({}, { responses: fileList => { mutate(h); return fileList.map(item => ({ fileID: item.fileID, status: 0, tempFileURL: 'https://cloud.example.test/old' })); } });
    assert.equal((await h.recordsApi.covers([cat]))[0].coverFileId, '');
  }
});

test('公开放大接口只读取当前猫咪审核通过记录，签名后再次检查状态', async () => {
  const h = harness();
  assert.equal((await h.recordsApi.preview({ type: 'album', catId: cat._id, id: approvedPhoto._id })).available, true);
  h.state.cat_photos[0].status = 'withdrawn';
  assert.equal((await h.recordsApi.preview({ type: 'album', catId: cat._id, id: approvedPhoto._id })).available, false);
  let raced; raced = harness({}, { responses: fileList => { raced.state.cats[0].visibility = 'hidden'; return fileList.map(item => ({ fileID: item.fileID, status: 0, tempFileURL: 'https://cloud.example.test/old' })); } });
  assert.equal((await raced.recordsApi.preview({ type: 'album', catId: cat._id, id: approvedPhoto._id })).available, false);
  for (const event of [{ type: 'unknown', catId: cat._id, id: approvedPhoto._id }, { type: 'album', catId: cat._id, id: { $ne: null } }]) await assert.rejects(h.recordsApi.preview(event), error => error.businessCode === 'INVALID_ARGUMENT');
});

test('封面只签发同一只猫的已通过且未删除照片，照片文件必须完全对应', async () => {
  const h = harness(); const result = await h.recordsApi.covers([cat]);
  assert.match(result[0].coverFileId, /^https:\/\//); assert.deepEqual(requestedIds(h), [PHOTO]);
  assert.deepEqual(h.queries[0].filter, { _id: approvedPhoto._id, status: 'approved', deletedAt: null });
  assert.equal(h.linkCalls[0][0].maxAge, 60);
  for (const patch of [{ status: 'pending' }, { status: 'rejected' }, { catId: 'another_cat' }, { deletedAt: when }, { publicFileId: PUBLIC + 'cat_one/photo_other/other.png' }]) {
    const invalid = harness({ cat_photos: [{ ...approvedPhoto, ...patch }] });
    assert.equal((await invalid.recordsApi.covers([cat]))[0].coverFileId, ''); assert.equal(invalid.linkCalls.length, 0);
  }
});

test('25 份档案分批复核封面及最近照片，错误归属不能使用同批签名链接', async () => {
  const cats = Array.from({ length:25 }, (_, index) => ({ ...cat, _id:`cat_${index}`, coverPhotoId:`photo_${index}`,
    latestApprovedPhotoId:`photo_${index}`, coverFileId:PUBLIC + `cat_${index}/photo_${index}/cover.jpg` }));
  const photos = cats.map(row => ({ ...approvedPhoto, _id:row.coverPhotoId, catId:row._id, publicFileId:row.coverFileId }));
  const mismatched = { ...cats[0], _id:'wrong_cat' };
  const h = harness({ cats:[...cats, mismatched], cat_photos:photos });
  const result = await h.recordsApi.covers([...cats, mismatched]);
  assert.equal(h.queries.length, 6);
  assert.equal(h.linkCalls.length, 1);
  assert.equal(h.linkCalls[0].length, 25);
  assert.ok(result.slice(0, 25).every(row => row.coverFileId && row.latestPhotoApprovedAt));
  assert.equal(result[25].coverFileId, '');
  assert.equal(result[25].latestPhotoApprovedAt, null);
});

test('拒绝封存、其他云环境、目录穿越和伪造云地址，不向签名接口传私有文件', async () => {
  const invalidIds = [PRIVATE, PHOTO.replace('example-env.', 'other-env.'), PHOTO.replace('example-bucket/', 'other-bucket/'),
    PUBLIC + '../sealed/private.jpg', PUBLIC + 'cat_one/../../sealed/private.jpg', PUBLIC + 'cat_one/%2e%2e/private.jpg', PUBLIC + 'cat_one/..%2Fprivate.jpg',
    PUBLIC + 'cat_one\\private.jpg', PHOTO + '?private=1', PHOTO + '#private', 'https://attacker.test/private.jpg', { fileID: PHOTO }, null, 123];
  const h = harness();
  for (const id of invalidIds) {
    assert.equal(h.recordsApi.publicFile(id), false);
    assert.equal((await h.recordsApi.covers([{ ...cat, coverFileId: id }]))[0].coverFileId, '');
  }
  assert.equal(h.queries.length, 0); assert.equal(h.linkCalls.length, 0);
  assert.equal(h.recordsApi.publicFile(PHOTO), true); assert.equal(h.recordsApi.publicFile(PUBLIC + 'cat_one/photo_two/picture.png'), true);
});

test('封面标识不可为查询对象，也不能用公开文件字段替代对应审核照片', async () => {
  const h = harness();
  for (const coverPhotoId of [null, { $ne: null }, '../photo', '', 123]) assert.equal((await h.recordsApi.covers([{ ...cat, coverPhotoId }]))[0].coverFileId, '');
  assert.equal(h.queries.length, 0); assert.equal(h.linkCalls.length, 0);
  const noPhoto = harness({ cat_photos: [] }); assert.equal((await noPhoto.recordsApi.covers([cat]))[0].coverFileId, ''); assert.equal(noPhoto.linkCalls.length, 0);
});

test('猫咪档案未公开或已删除时只查询猫咪，不读子记录或签发任何图片', async () => {
  for (const cats of [[], [{ ...cat, visibility: 'draft' }], [{ ...cat, visibility: 'hidden' }], [{ ...cat, deletedAt: when }]]) {
    for (const action of ['album', 'observations', 'timeline']) {
      const h = harness({ cats }); const result = await h.read({ action, catId: cat._id });
      assert.deepEqual(result.data, { items: [], nextCursor: null, catAvailable: false });
      assert.deepEqual(h.queries.map(q => q.name), ['cats']); assert.equal(h.linkCalls.length, 0);
    }
  }
});

test('公开相册只返回当前猫咪已通过照片，私有字段均不进入DTO或图片签名请求', async () => {
  const h = harness({ cat_photos: [approvedPhoto, { ...approvedPhoto, _id: 'pending', status: 'pending' }, { ...approvedPhoto, _id: 'rejected', status: 'rejected' },
    { ...approvedPhoto, _id: 'deleted', deletedAt: when }, { ...approvedPhoto, _id: 'other-cat', catId: 'cat_other' }, { ...approvedPhoto, _id: 'bad-public-file', publicFileId: PRIVATE }] });
  const result = (await h.read({ action: 'album', catId: cat._id })).data;
  assert.equal(result.catAvailable, true); assert.equal(result.items.length, 2); assert.equal(result.items.find(row => row._id === 'bad-public-file').imageUrl, '');
  const visible = result.items.find(row => row._id === approvedPhoto._id);
  assert.deepEqual(Object.keys(visible).sort(), ['_id', 'approvedAt', 'catId', 'description', 'discoveredAt', 'discoveredLocation', 'imageUrl', 'authorName'].sort());
  assert.equal(visible.discoveredAt, when.toISOString()); assert.deepEqual(requestedIds(h), [PHOTO]);
  for (const secret of ['private-owner', 'private-hash', 'private-reviewer', 'private-key', 'sealed/', 'privateFileId', 'ownerUserId', 'reviewerUserId']) assert.ok(!JSON.stringify(result).includes(secret));
  assert.deepEqual(h.queries[1].filter, { catId: cat._id, deletedAt: null, status: 'approved' });
});

test('签名接口返回的陌生文件、失败状态、不安全URL和URL凭据均被丢弃', async () => {
  for (const response of [{ fileID: PRIVATE, status: 0, tempFileURL: 'https://cloud.example.test/private' }, { fileID: PHOTO, status: 1, tempFileURL: 'https://cloud.example.test/fail' },
    { fileID: PHOTO, status: '0', tempFileURL: 'https://cloud.example.test/string-status' }, { fileID: PHOTO, status: 0, tempFileURL: 'http://cloud.example.test/insecure' },
    { fileID: PHOTO, status: 0, tempFileURL: 'https://user:password@cloud.example.test/private' }, { fileID: PHOTO, status: 0, tempFileURL: 'not-a-url' }]) {
    const h = harness({}, { responses: () => [response] });
    const result = (await h.read({ action: 'album', catId: cat._id })).data;
    assert.equal(result.items[0].imageUrl, ''); assert.deepEqual(requestedIds(h), [PHOTO]);
  }
});

test('观察记录只返回已通过的公开字段，每条最多三个公开图片且不签发私有照片', async () => {
  const second = PUBLIC + 'cat_one/observation_one/second.png', third = PUBLIC + 'cat_one/observation_one/third.jpg', fourth = PUBLIC + 'cat_one/observation_one/fourth.jpg';
  const observation = { _id: 'observation_one', catId: cat._id, status: 'approved', deletedAt: null, observedAt: when, locationName: '第二食堂附近', catState: 'normal',
    description: '在台阶旁休息', publicPhotoFileIds: [PRIVATE, second, third, fourth], privatePhotoFileIds: [PRIVATE], ownerUserId: 'private-owner', reviewerUserId: 'private-reviewer', requestKey: 'private-key' };
  const h = harness({ observations: [observation, { ...observation, _id: 'pending-observation', status: 'pending' }, { ...observation, _id: 'other-observation', catId: 'cat_other' }, { ...observation, _id: 'deleted-observation', deletedAt: when }] });
  const result = (await h.read({ action: 'observations', catId: cat._id })).data;
  assert.equal(result.items.length, 1); assert.equal(result.items[0].images.length, 2); assert.ok(result.items[0].images.every(url => url.startsWith('https://')));
  assert.deepEqual(requestedIds(h), [second, third]); assert.ok(!requestedIds(h).includes(fourth));
  assert.deepEqual(Object.keys(result.items[0]).sort(), ['_id', 'catId', 'observedAt', 'locationName', 'catState', 'description', 'images', 'authorName'].sort());
  for (const secret of ['private-owner', 'private-reviewer', 'private-key', 'privatePhotoFileIds', 'publicPhotoFileIds', 'sealed/']) assert.ok(!JSON.stringify(result).includes(secret));
  const full = harness({ observations: [{ ...observation, publicPhotoFileIds: [PHOTO, second, third, fourth] }] });
  assert.equal((await full.read({ action: 'observations', catId: cat._id })).data.items[0].images.length, 3); assert.equal(requestedIds(full).length, 3);
});

test('时间线只读取公开事件，过滤来源、操作者及图片字段且不签发图片', async () => {
  const timeline = { _id: 'timeline_one', catId: cat._id, visibility: 'published', deletedAt: null, eventType: 'first_found', eventAt: when, title: '首次记录', description: '在校园记录到猫咪',
    sourceType: 'new_cat_report', sourceId: 'private-source', createdBy: 'private-operator', updatedBy: 'private-operator', photoIds: ['private-photo'], privateFileId: PRIVATE };
  const h = harness({ cat_timeline: [timeline, { ...timeline, _id: 'draft', visibility: 'draft' }, { ...timeline, _id: 'hidden', visibility: 'hidden' }, { ...timeline, _id: 'deleted', deletedAt: when }, { ...timeline, _id: 'another-cat', catId: 'cat_other' }] });
  const result = (await h.read({ action: 'timeline', catId: cat._id })).data;
  assert.equal(result.items.length, 1); assert.deepEqual(Object.keys(result.items[0]).sort(), ['_id', 'catId', 'eventType', 'eventAt', 'title', 'description'].sort());
  assert.equal(result.items[0].eventAt, when.toISOString()); assert.equal(h.linkCalls.length, 0);
  for (const secret of ['private-source', 'private-operator', 'private-photo', 'sourceId', 'photoIds', 'sealed/']) assert.ok(!JSON.stringify(result).includes(secret));
});

test('公开记录分页只为当前页签名，每页二十项并返回准确下一页游标', async () => {
  const photos = Array.from({ length: 21 }, (_, index) => ({ ...approvedPhoto, ownerUserId: null, _id: 'photo_page_' + index, approvedAt: new Date(when.getTime() + index), publicFileId: PUBLIC + 'cat_one/photo_page_' + index + '/picture.jpg' }));
  const h = harness({ cat_photos: photos }); const first = (await h.read({ action: 'album', catId: cat._id })).data;
  assert.equal(first.items.length, 20); assert.equal(first.nextCursor, 'offset_20'); assert.equal(requestedIds(h).length, 20);
  assert.equal(first.items[0]._id, 'photo_page_20'); assert.equal(h.queries[1].limit, 21); assert.deepEqual(h.queries[1].order, [['approvedAt', 'desc']]);
  assert.deepEqual(h.queries.map(q => q.name), ['cats', 'cat_photos', 'cat_photos', 'cats']);
  assert.deepEqual(h.queries[2].filter, { catId: cat._id, deletedAt: null, status: 'approved', _id: { $in: first.items.map(row => row._id) } });
  const second = (await h.read({ action: 'album', catId: cat._id, cursor: first.nextCursor })).data;
  assert.equal(second.items.length, 1); assert.equal(second.items[0]._id, 'photo_page_0'); assert.equal(second.nextCursor, null); assert.equal(requestedIds(h).length, 21);
});

test('查询对象、错误猫咪编号和不合法分页类型均被拒绝', async () => {
  for (const catId of [{ $ne: null }, [], 123, null, '../cat', '', 'x'.repeat(101)]) {
    const h = harness(); assert.equal((await h.read({ action: 'album', catId })).code, 'INVALID_ARGUMENT'); assert.equal(h.queries.length, 0); assert.equal(h.linkCalls.length, 0);
  }
  for (const cursor of [{ $gt: 0 }, [], true, false, 20, 'offset_-1', 'offset_10001', 'offset_123456', 'offset_1.5', 'offset_20junk']) {
    const h = harness(); assert.equal((await h.read({ action: 'album', catId: cat._id, cursor })).code, 'INVALID_ARGUMENT'); assert.deepEqual(h.queries.map(query => query.name), ['cats']); assert.equal(h.linkCalls.length, 0);
  }
  assert.equal((await harness().read({ action: 'unknown', catId: cat._id })).code, 'INVALID_ACTION');
});

test('纯文字观察接口不请求任何图片链接且不返回图片字段，仍隔离待审/撤回/其他猫咪',async()=>{
 const observation={_id:'note',catId:cat._id,status:'approved',deletedAt:null,observedAt:when,description:'在休息',publicPhotoFileIds:[PHOTO],privateFileId:PRIVATE};
 const h=harness({observations:[observation,{...observation,_id:'pending',status:'pending'},{...observation,_id:'withdrawn',status:'withdrawn'}],cat_photos:[approvedPhoto,{...approvedPhoto,_id:'other',catId:'cat_other'},{...approvedPhoto,_id:'pending',status:'pending'}]});
 for(const action of ['photoNotes','observationNotes']){const r=(await h.read({action,catId:cat._id})).data;assert.equal(r.items.length,1);assert.equal(r.items[0].imageUrl,undefined);assert.equal(r.items[0].images,undefined);assert.equal(r.items[0].privateFileId,undefined);assert.ok(r.items[0].description);}
 assert.equal(h.linkCalls.length,0);
 h.state.cats[0].visibility='hidden';for(const action of ['photoNotes','observationNotes'])assert.equal((await h.read({action,catId:cat._id})).data.catAvailable,false);
});
test('纯文字读取在返回前仍复核当前审核状态，分页边界不变',async()=>{
 const rows=Array.from({length:22},(_,i)=>({...approvedPhoto,_id:'text_'+i}));const h=harness({cat_photos:rows});const one=(await h.read({action:'photoNotes',catId:cat._id})).data;assert.equal(one.items.length,20);assert.equal(one.nextCursor,'offset_20');const two=(await h.read({action:'photoNotes',catId:cat._id,cursor:one.nextCursor})).data;assert.equal(two.items.length,2);assert.equal(two.nextCursor,null);assert.equal(h.linkCalls.length,0);
});

test('便利贴墙只返回该猫已审核文字，默认匿名且不泄露身份、私有附件或审核字段', async () => {
  const base = { catId: cat._id, status: 'approved', deletedAt: null, observedAt: when, submittedAt: when, reviewVersion: 1, description: '今天也遇到你了', ownerUserId: 'private-owner', privatePhotoFileIds: [PRIVATE] };
  const h = harness({ observations: [{ ...base, _id:'note', entryKind:'sticky_note', noteNameConsent:false, noteAuthorName:'不应显示' }, { ...base, _id:'named', entryKind:'sticky_note', noteNameConsent:true, noteAuthorName:'已核对昵称' }, { ...base, _id:'normal' }, { ...base, _id:'pending', entryKind:'sticky_note', status:'pending' }, { ...base, _id:'othercat', entryKind:'sticky_note', catId:'other' }] });
  const r = await h.read({ action:'stickyNotes', catId:cat._id }); assert.equal(r.ok,true); assert.equal(r.data.items.length,2);
  assert.equal(r.data.items.find(r=>r._id==='note').authorName,'校园猫友'); assert.equal(r.data.items.find(r=>r._id==='named').authorName,'已核对昵称');
  assert.equal(h.linkCalls.length,0); assert.ok(!JSON.stringify(r).includes('private-owner')); assert.ok(!JSON.stringify(r).includes('sealed/'));
  assert.equal((await h.read({action:'observationNotes',catId:cat._id})).data.items.length,1);
  h.state.observations[0].status='withdrawn'; assert.equal((await h.read({action:'stickyNotes',catId:cat._id})).data.items.length,1);
  h.state.cats[0].visibility='draft'; assert.equal((await h.read({action:'stickyNotes',catId:cat._id})).data.catAvailable,false);
});

test('便利贴墙混合三种记录全局分页，同一时间跨页时顺序固定且不会重复', async () => {
  const later = new Date(when.getTime() + 1000), earlier = new Date(when.getTime() - 1000);
  const observation = { catId: cat._id, status: 'approved', deletedAt: null, description: '观察记录' };
  const newest = Array.from({ length: 18 }, (_, i) => ({ ...observation, _id: 'new_' + String(i).padStart(2, '0'), entryKind: 'sticky_note', submittedAt: later, observedAt: earlier }));
  const older = Array.from({ length: 20 }, (_, i) => ({ ...observation, _id: 'old_' + String(i).padStart(2, '0'), observedAt: earlier, submittedAt: later }));
  const h = harness({
    observations: [...older, ...newest,
      { ...observation, _id: 'z_observation', observedAt: when, publicPhotoFileIds: [PHOTO, PRIVATE] },
      { ...observation, _id: 'a_note', entryKind: 'sticky_note', submittedAt: when, observedAt: earlier, noteNameConsent: true, noteAuthorName: '同学', publicPhotoFileIds: [PRIVATE] },
      { ...observation, _id: 'undated' }],
    cat_photos: [
      { ...approvedPhoto, _id: 'z', discoveredAt: when, approvedAt: later },
      { ...approvedPhoto, _id: 'a', discoveredAt: null, approvedAt: when },
      { ...approvedPhoto, _id: 'old', discoveredAt: earlier, approvedAt: later },
      { ...approvedPhoto, _id: 'blank', discoveredAt: later, description: ' \n\u3000\u00a0' },
      { ...approvedPhoto, _id: 'withdrawn', discoveredAt: later, status: 'withdrawn' },
      { ...approvedPhoto, _id: 'other', catId: 'cat_other' }]
  });
  const action = { catId: cat._id };
  const first = await h.recordsApi.noteWall(action);
  assert.deepEqual(first.items.map(row => row._id), [...newest.map(row => row._id).reverse(), 'z_observation', 'photo:z']);
  assert.ok(first.nextCursor.startsWith('wall_'));
  assert.deepEqual(h.queries.filter(q => q.aggregate).map(q => [q.name, q.limit]), [['observations', 21], ['cat_photos', 21]]);
  assert.deepEqual(requestedIds(h), [PHOTO]);
  assert.equal(first.items[0].authorName, '校园猫友');
  assert.equal(first.items[18].images.length, 1);
  assert.equal(first.items[19].images, undefined);

  // 新增一条更靠前的留言不会挤动已读页的边界。
  h.state.observations.push({ ...newest[0], _id: 'new_in_between' });
  const second = await h.recordsApi.noteWall({ ...action, cursor: first.nextCursor });
  const third = await h.recordsApi.noteWall({ ...action, cursor: second.nextCursor });
  assert.equal(second.items.length, 20);
  assert.equal(second.items[0].submittedAt, when.toISOString());
  assert.equal(second.items[1].authorName, '同学');
  assert.deepEqual([...second.items, ...third.items].map(row => row._id), ['photo:a', 'a_note', 'photo:old', ...older.map(row => row._id).reverse(), 'undated']);
  assert.equal(third.items.at(-1).submittedAt, null);
  assert.equal(third.nextCursor, null);
  assert.deepEqual(requestedIds(h), [PHOTO]);
  assert.doesNotMatch(JSON.stringify([first, second, third]), /sealed\/|ownerUserId|publicPhotoFileIds|privateFileId/);
});

test('便利贴墙单页多于 50 张附图时分批取得链接', async () => {
  const observations = Array.from({ length: 20 }, (_, i) => ({ _id: 'obs_' + i, catId: cat._id,
    status: 'approved', deletedAt: null, observedAt: when,
    publicPhotoFileIds: [1, 2, 3].map(number => PUBLIC + `cat_one/obs_${i}/${number}.jpg`) }));
  const h = harness({ observations, cat_photos: [] });
  const page = await h.recordsApi.noteWall({ catId: cat._id });
  assert.deepEqual(h.linkCalls.map(batch => batch.length), [50, 10]);
  assert.equal(page.items.length, 20);
  assert.ok(page.items.every(row => row.images.length === 3));
});

test('便利贴墙签发期间变更的记录会被过滤，下一页继续按原边界推进', async () => {
  const observations = Array.from({ length: 21 }, (_, i) => ({ _id: 'obs_' + String(i).padStart(2, '0'), catId: cat._id,
    status: 'approved', deletedAt: null, observedAt: when, reviewVersion: 1, publicPhotoFileIds: [PHOTO] }));
  let h;
  let signed = false;
  h = harness({ observations, cat_photos: [] }, { responses: fileList => {
    if (!signed) {
      h.state.observations[1].status = 'withdrawn';
      h.state.observations[2].publicPhotoFileIds = [PRIVATE];
      h.state.observations[3].reviewVersion++;
      signed = true;
    }
    return fileList.map(item => ({ fileID: item.fileID, status: 0, tempFileURL: 'https://cloud.example.test/old' }));
  } });
  const first = await h.recordsApi.noteWall({ catId: cat._id });
  assert.equal(first.items.length, 17);
  assert.ok(!first.items.some(row => ['obs_01', 'obs_02', 'obs_03'].includes(row._id)));
  assert.ok(first.nextCursor);
  const next = await h.recordsApi.noteWall({ catId: cat._id, cursor: first.nextCursor });
  assert.deepEqual(next.items.map(row => row._id), ['obs_00']);
  assert.equal(next.nextCursor, null);

  h.state.cats[0].visibility = 'hidden';
  assert.deepEqual(await h.recordsApi.noteWall({ catId: cat._id }), { items: [], nextCursor: null, catAvailable: false });
  for (const cursor of [{ $gt: 0 }, 'offset_20', 'wall_1000.abc/def', 'wall_9999999999999999.foo']) {
    await assert.rejects(h.recordsApi.noteWall({ catId: cat._id, cursor }), error => error.businessCode === 'INVALID_ARGUMENT');
  }
});

test('新照片提示核对当前审核状态，撤回或其他猫的照片不作为新照片', async () => {
  const h = harness(); const row = { ...cat, latestApprovedPhotoId:approvedPhoto._id, latestPhotoApprovedAt:when };
  assert.equal((await h.recordsApi.covers([row]))[0].latestPhotoApprovedAt.toISOString(),when.toISOString());
  h.state.cat_photos[0].status='withdrawn'; assert.equal((await h.recordsApi.covers([row]))[0].latestPhotoApprovedAt,null);
  h.state.cat_photos[0].status='approved'; h.state.cat_photos[0].catId='other'; assert.equal((await h.recordsApi.covers([row]))[0].latestPhotoApprovedAt,null);
});

test('相册和两种观察来源按真实账号批量补充安全昵称，历史投稿无需回填且私有身份不外泄', async () => {
  const crypto = require('crypto');
  const user = { _id: approvedPhoto.ownerUserId, appId: 'wx0000000000000000', status: 'active', deletedAt: null, nickname: '示例观察者', _openid: 'secret-openid', contact: 'secret-contact', rankingConsent: false };
  const approve = nickname => ({ status: 'approved', provider: 'wechat_msg_sec_check_v2', contentHash: crypto.createHash('sha256').update(nickname).digest('hex'), traceId: 'secret-trace' });
  user.nicknameSafety = approve(user.nickname);
  const observation = { ...approvedPhoto, _id: 'observation_one', observedAt: when, authorName: '伪造投稿人' };
  const h = harness({ users: [user], observations: [observation], cat_photos: [{ ...approvedPhoto, authorName: '伪造投稿人' }, { ...approvedPhoto, _id: 'second' }] });
  for (const action of ['album', 'photoNotes', 'observations', 'observationNotes']) {
    const start = h.queries.length, result = (await h.read({ action, catId: cat._id })).data;
    assert.ok(result.items.every(row => row.authorName === '示例观察者'));
    assert.equal(h.queries.slice(start).filter(query => query.name === 'users').length, 1);
    for (const secret of ['private-owner', 'secret-openid', 'secret-contact', 'secret-trace', 'nicknameSafety', 'ownerUserId', '伪造投稿人']) assert.ok(!JSON.stringify(result).includes(secret));
  }
  h.state.users[0].nickname = '新昵称'; h.state.users[0].nicknameSafety = approve('新昵称');
  assert.equal((await h.read({ action: 'album', catId: cat._id })).data.items[0].authorName, '新昵称');
  for (const patch of [{ nickname: '' }, { nicknameSafety: null }, { nickname: '未经检查的新名字' }, { status: 'disabled' }, { deletedAt: when }, { appId: 'other-app' }]) {
    h.state.users[0] = { ...user, ...patch };
    assert.equal((await h.read({ action: 'observationNotes', catId: cat._id })).data.items[0].authorName, '校园观察者');
  }
  h.state.users = [];
  assert.equal((await h.read({ action: 'album', catId: cat._id })).data.items[0].authorName, '校园观察者');
  const noOwner = harness({ cat_photos: [{ ...approvedPhoto, ownerUserId: { $ne: null } }] });
  assert.equal((await noOwner.read({ action: 'album', catId: cat._id })).data.items[0].authorName, '校园观察者');
  assert.equal(noOwner.queries.filter(query => query.name === 'users').length, 0);
});
