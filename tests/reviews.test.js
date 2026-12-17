const { Command, matchesQuery: matchesCloudQuery } = require('./helpers/cloud-query');
const { QuerySerializer } = require('../cloudfunctions/yzym_submissions/node_modules/@cloudbase/database/dist/commonjs/serializer/query');
function matchesQuery(record, filter) {
  if (filter.ownerUserId && filter.ownerUserId.operator === 'neq') {
    const { ownerUserId, ...rest } = filter;
    return record.ownerUserId !== QuerySerializer.encode({ownerUserId}).ownerUserId.$ne && matchesCloudQuery(record, rest);
  }
  return matchesCloudQuery(record, filter);
}
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const policy = require('../cloud-shared/policy');
const collections = require('../cloud-shared/collections');
const { createReviews } = require('../cloudfunctions/yzym_volunteerGateway/lib/reviews');
const { normalize, DEFAULT_CONFIG: config } = require('../cloudfunctions/yzym_volunteerGateway/lib/private-image');
const { PNG } = require('../cloudfunctions/yzym_submissions/node_modules/pngjs');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);
const user = (openid, role = 'user', permissions = []) => ({ _id: 'u_' + hash(collections.EXPECTED_APP_ID + ':' + openid),
  _openid: openid, appId: collections.EXPECTED_APP_ID, role, permissions, status: 'active', deletedAt: null });
const reviewer = user('reviewer-openid', 'super_volunteer'), owner = user('uploader-openid'), owner2 = user('second-uploader-openid');
const authFor = actor => ({ identity: { appid: actor.appId, openid: actor._openid, userId: actor._id }, user: clone(actor) });
const reviewerAuth = authFor(reviewer);
const imageBytes = () => normalize(PNG.sync.write({ width: 2, height: 2, data: Buffer.from(Array(4).fill([200, 90, 30, 255]).flat()) }), config).bytes;
const cloudId = path => 'cloud://' + config.environmentId + '.' + config.storageBucket + '/' + path;
const sealed = (who, suffix = 'a') => cloudId(config.sealedPrefix + who._id + '/us_' + hash('session-' + suffix) + '/' + suffix.repeat(32) + '.png');
function photo(id = 'photo-one', who = owner, overrides = {}) {
  return { _id: id, schemaVersion: 1, deletedAt: null, ownerUserId: who._id, catId: 'public-cat', newCatReportId: null,
    privateFileId: sealed(who, overrides.nonce || 'a'), publicFileId: '', thumbnailFileId: '', fileHash: hash(imageBytes()),
    mimeType: 'image/png', width: 2, height: 2, sizeBytes: imageBytes().length, status: 'pending', reviewVersion: 0,
    safetyStatus: 'manual_required', discoveredAt: new Date('2026-10-08T09:00:00Z'), discoveredLocation: '图书馆旁',
    description: '在台阶休息', submittedAt: new Date('2026-10-08T10:00:00Z'), ...overrides };
}
function newCatRecords(who = owner) {
  const p = photo('report-photo', who, { catId: null, newCatReportId: 'new-report' });
  return { cat_photos: [p], new_cat_reports: [{ _id: 'new-report', deletedAt: null, ownerUserId: who._id,
    initialPhotoId: p._id, privatePhotoFileIds: [p.privateFileId], discoveredAt: p.discoveredAt, discoveredLocation: '第二食堂附近',
    coatColor: '橘白', estimatedSex: 'unknown', description: '第一次见到，待志愿者核对', status: 'pending', reviewVersion: 0,
    submittedAt: new Date('2026-10-08T10:00:00Z'), resolvedCatId: null, resolutionType: null }] };
}
function harness(options = {}) {
  const state = { users: [clone(reviewer), clone(owner), clone(owner2)], cats: [{ _id: 'public-cat', name: '橘子', deletedAt: null,
    visibility: 'published', lastSeenAt: new Date('2026-10-08T11:00:00Z') }], cat_photos: [photo()], review_logs: [], contribution_events: [], cat_timeline: [], ...clone(options.records || {}) };
  const objects = new Map(), calls = [], uploaded = [];
  for (const p of state.cat_photos) objects.set(p.privateFileId, imageBytes());
  for (const o of state.observations || []) for (const id of o.privatePhotoFileIds || []) objects.set(id, imageBytes());
  let txTail = Promise.resolve(), failCommit = false;
  function collection(physicalName, store) {
    assert.ok(physicalName.startsWith(collections.PREFIX));
    const name = physicalName.slice(collections.PREFIX.length);
    if (!store[name]) store[name] = [];
    function query(filter = {}, ordering = [], skip = 0, limit = 100) { return {
      where: f => query(f, ordering, skip, limit), orderBy: (key, direction) => query(filter, ordering.concat([[key, direction]]), skip, limit),
      skip: n => query(filter, ordering, n, limit), limit: n => query(filter, ordering, skip, n),
      async count() { if (options.failCount === name) throw Error('offline'); return { total: store[name].filter(record => matchesQuery(record, filter)).length }; },
      async get() { let data = store[name].filter(record => matchesQuery(record, filter));
        for (const [key, direction] of ordering.slice().reverse()) data = data.slice().sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (direction === 'desc' ? -1 : 1));
        return { data: clone(data.slice(skip, skip + limit)) }; }
    }; }
    return Object.assign(query(), { async add({ data }) {
      if (store[name].some(record => record._id === data._id)) throw new Error('duplicate id');
      if (name === options.failAddTable) throw new Error('simulated write failure');
      store[name].push(clone(data)); return { _id: data._id };
    }, doc(id) { return { async get() {
      const found = store[name].find(record => record._id === id);
      if (!found && options.missingDocThrows) throw { errMsg: 'document.get:fail document with _id ' + id + ' does not exist' };
      return { data: found ? clone(found) : null };
    }, async update({ data }) { const found = store[name].find(record => record._id === id); assert.ok(found); Object.assign(found, clone(data)); return { stats: { updated: 1 } }; } }; } });
  }
  const db = { command: Command, serverDate: () => new Date(), collection: name => collection(name, state),
    async runTransaction(callback) { const result = txTail.then(async () => {
      const staged = clone(state), answer = await callback({ collection: name => collection(name, staged) });
      if (failCommit) { failCommit = false; throw new Error('simulated commit failure'); }
      for (const key of Object.keys(state)) delete state[key]; Object.assign(state, staged);
      if (options.loseCommitReceipt && staged.review_logs.length) throw new Error('simulated commit receipt lost');
      return answer;
    }); txTail = result.catch(() => {}); return result; } };
  const runtime = { db, tableName: collections.tableName, collection: name => db.collection(collections.tableName(name)), policy,
    fault: (code, message) => Object.assign(new Error(message), { businessCode: code }), asIso: value => value instanceof Date ? value.toISOString() : null };
  runtime.requirePermission = (actor, permission) => { if (!policy.can(actor, permission)) throw runtime.fault('FORBIDDEN', 'forbidden'); };
  runtime.cloud = { async uploadFile({ cloudPath, fileContent }) {
    const id = cloudId(cloudPath); objects.set(id, Buffer.from(fileContent)); uploaded.push(id); calls.push(['upload', id]);
    if (options.uploadHook) await options.uploadHook(state);
    return { fileID: options.wrongUploadId || id };
  }, async deleteFile({ fileList }) { calls.push(['delete', clone(fileList)]); for (const id of fileList) objects.delete(id); return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) }; } };
  const download = async (fileId, maximum) => {
    calls.push(['download', fileId]); if (options.downloadHook) await options.downloadHook(state);
    if (options.downloadFails) throw new Error('storage unavailable');
    const bytes = objects.get(fileId); if (!bytes) throw new Error('missing object');
    if (bytes.length > maximum) throw runtime.fault('INVALID_IMAGE', 'too large'); return Buffer.from(bytes);
  };
  const gateway = createReviews(runtime, { download, image: options.image, onPerformance: options.onPerformance });
  return { state, objects, calls, uploaded, runtime, failCommit() { failCommit = true; }, async call(event, actor = reviewerAuth) {
    try { return { ok: true, data: await gateway.handle(event, actor) }; }
    catch (error) { return { ok: false, code: error.businessCode || 'INTERNAL_ERROR', message: error.message }; }
  } };
}
const reviewPhoto = (extra = {}) => ({ action: 'reviewPhoto', id: 'photo-one', expectedVersion: 0, requestKey: 'review_request_001', decision: 'approved', reason: '', safetyConfirmed: true, isValidContribution: true, ...extra });
const reviewNew = (extra = {}) => ({ action: 'reviewNewCat', id: 'new-report', expectedVersion: 0, requestKey: 'newcat_review_001', decision: 'approved', reason: '', safetyConfirmed: true, isValidContribution: true,
  resolution: 'created', cat: { name: '小橘', sex: 'unknown', coatColor: '橘白', ageEstimate: '待观察', breed: '未知', bodySize: 'unknown', neuterStatus: 'unknown', personalityTags: ['安静'], intro: '先记录，再慢慢认识' }, ...extra });

test('审核详情可核对用户选点，照片及新猫通过不会自动生成公开地图位置', async () => {
  const point = { mapId: 'example-campus-map', mapVersion: 3, xRatio: .2, yRatio: .4 };
  for (const type of ['photos','newCats']) {
    const h = harness({records:type === 'newCats' ? newCatRecords() : {}});
    const row = type === 'photos' ? h.state.cat_photos[0] : h.state.new_cat_reports[0];row.discoveredPoint = {...point,secret:'omitted'};
    const result = await h.call({action:'getReview',type,id:row._id});assert.equal(result.ok,true);assert.deepEqual(result.data.discoveredPoint,point);
    const oldLocation = h.state.cats[0].currentLocationId;
    const reviewed = await h.call(type === 'photos' ? reviewPhoto() : reviewNew());assert.equal(reviewed.ok,true);
    assert.equal(h.state.cat_locations,undefined);assert.equal(h.state.cats[0].currentLocationId,oldLocation);
    if(type === 'newCats')assert.equal(h.state.cats[1].currentLocationId,null);
  }
});

test('审核权限来自新读取的可信用户，伪造角色/身份与普通用户不能读审核内容', async () => {
  const h = harness(); const fake = { ...authFor(owner), user: { ...owner, role: 'super_volunteer' } };
  assert.equal((await h.call({ action: 'listQueue', type: 'photos' }, fake)).code, 'FORBIDDEN');
  assert.equal((await h.call(reviewPhoto(), fake)).code, 'FORBIDDEN');
  assert.equal((await h.call(reviewPhoto(), { user: reviewer, identity: authFor(owner).identity })).code, 'IDENTITY_MISMATCH');
  h.state.users[0].status = 'disabled'; assert.equal((await h.call({ action: 'getReview', type: 'photos', id: 'photo-one' })).code, 'ACCOUNT_UNAVAILABLE');
  assert.equal(h.calls.length, 0);
});
test('队列分页与详情白名单不泄露 OPENID、私有 fileID 或链接，反馈包含待处理及处理中', async () => {
  const records = Array.from({ length: 23 }, (_, i) => photo('photo-' + i, owner, { submittedAt: new Date(1700000000000 + i), _openid: 'private-openid', tempUrl: 'secret' }));
  const h = harness({ records: { cat_photos: records, feedback: [{ _id: 'f1', ownerUserId: owner._id, deletedAt: null, status: 'pending', submittedAt: new Date(), description: '问题' },
    { _id: 'f2', ownerUserId: owner._id, deletedAt: null, status: 'processing', submittedAt: new Date(), description: '正在处理' }, { _id: 'f3', deletedAt: null, status: 'closed', submittedAt: new Date() }] } });
  const first = await h.call({ action: 'listQueue', type: 'photos' }); assert.equal(first.data.items.length, 20); assert.equal(first.data.nextCursor, 'offset_20');
  const next = await h.call({ action: 'listQueue', type: 'photos', cursor: first.data.nextCursor }); assert.equal(next.data.items.length, 3); assert.equal(next.data.nextCursor, null);
  const detail = await h.call({ action: 'getReview', type: 'photos', id: 'photo-0' }); assert.equal(detail.data.imageCount, 1); assert.equal(detail.data.reviewVersion, 0);
  assert.ok(!JSON.stringify([first.data, detail.data]).includes('cloud://')); assert.ok(!JSON.stringify(detail.data).includes('private-openid'));
  assert.equal((await h.call({ action: 'listQueue', type: 'feedback' })).data.items.length, 2);
  assert.equal((await h.call({ action: 'listQueue', type: 'photos', cursor: { $gt: 0 } })).code, 'INVALID_ARGUMENT');
});
test('审核图片仅返回限量重编码字节，拒绝异环境、他人路径、路径穿越及内容变化', async () => {
  const h = harness(); const result = await h.call({ action: 'reviewImage', type: 'photos', id: 'photo-one' });
  assert.equal(result.ok, true); assert.equal(result.data.mimeType, 'image/png'); assert.equal(result.data.sizeBytes, Buffer.from(result.data.imageBase64, 'base64').length);
  assert.ok(!JSON.stringify(result.data).includes('cloud://'));
  for (const bad of [sealed(owner2), sealed(owner).replace(config.environmentId, 'other-env'), sealed(owner) + '?query=1', sealed(owner).replace('/us_', '/../us_')]) {
    h.state.cat_photos[0].privateFileId = bad; assert.equal((await h.call({ action: 'reviewImage', type: 'photos', id: 'photo-one' })).code, 'IMAGE_NOT_AVAILABLE');
  }
  h.state.cat_photos[0].privateFileId = sealed(owner); h.objects.set(sealed(owner), Buffer.from('tampered image'));
  assert.equal((await h.call({ action: 'reviewImage', type: 'photos', id: 'photo-one' })).code, 'IMAGE_CHANGED');
  assert.equal((await h.call({ action: 'reviewImage', type: 'photos', id: 'photo-one', imageIndex: 3 })).code, 'INVALID_ARGUMENT');
});
test('照片批准原子生成独立公开副本、时间线、审核日志和一次有效贡献；原图保留', async () => {
  const h = harness({ missingDocThrows: true }); const result = await h.call(reviewPhoto()); assert.equal(result.ok, true, result.message);
  const p = h.state.cat_photos[0]; assert.equal(p.status, 'approved'); assert.equal(p.reviewVersion, 1); assert.equal(p.safetyStatus, 'passed');
  assert.match(p.publicFileId, /\/yzym\/public\/cats\/public-cat\/photo-one\/[a-f0-9]{32}\.png$/); assert.notEqual(p.publicFileId, p.privateFileId);
  assert.ok(h.objects.has(p.privateFileId)); assert.ok(h.objects.has(p.publicFileId));
  assert.equal(h.state.contribution_events.length, 1); assert.equal(h.state.contribution_events[0]._id, 'hash_' + hash(p.fileHash));
  assert.equal(h.state.contribution_events[0].ownerUserId, owner._id); assert.equal(h.state.contribution_events[0].eligible, true);
  assert.equal(h.state.cat_timeline.length, 1); assert.equal(h.state.cat_timeline[0].eventType, 'new_photo'); assert.equal(h.state.review_logs.length, 1);
  assert.equal(h.state.cats[0].lastSeenAt.toISOString(), '2026-10-08T11:00:00.000Z');
  assert.ok(!JSON.stringify(result.data).includes('cloud://'));
});
test('重复请求和并发重试不重复贡献或事件，重用操作编号修改内容则拒绝', async () => {
  const h = harness(); const event = reviewPhoto(); const results = await Promise.all([h.call(event), h.call(event), h.call(event)]);
  assert.ok(results.every(result => result.ok)); assert.equal(h.state.review_logs.length, 1); assert.equal(h.state.contribution_events.length, 1); assert.equal(h.state.cat_timeline.length, 1);
  assert.equal(new Set(results.map(result => JSON.stringify(result.data))).size, 1);
  assert.equal(h.uploaded.filter(id => h.objects.has(id)).length, 1);
  const uploadsBefore = h.uploaded.length; assert.equal((await h.call(event)).ok, true); assert.equal(h.uploaded.length, uploadsBefore);
  assert.equal((await h.call({ ...event, reason: 'changed' })).code, 'REQUEST_KEY_REUSED');
  assert.equal((await h.call({ ...event, id: 'different-target' })).code, 'REQUEST_KEY_REUSED');
});
test('审核必须版本匹配、人工核验并明确有效贡献，拒绝理由必填', async () => {
  const h = harness(); assert.equal((await h.call(reviewPhoto({ expectedVersion: 9 }))).code, 'REVIEW_CONFLICT');
  assert.equal((await h.call(reviewPhoto({ expectedVersion: undefined }))).code, 'INVALID_ARGUMENT');
  assert.equal((await h.call(reviewPhoto({ safetyConfirmed: false }))).code, 'SAFETY_CONFIRMATION_REQUIRED');
  assert.equal((await h.call(reviewPhoto({ isValidContribution: undefined }))).code, 'INVALID_ARGUMENT');
  assert.equal((await h.call(reviewPhoto({ decision: 'rejected', reason: '', isValidContribution: false }))).code, 'INVALID_ARGUMENT');
  assert.equal(h.calls.length, 0);
});
test('有对应权限的普通志愿者可审核本人照片和新猫报告，保留审核记录及贡献归属', async () => {
  const volunteer = user('self-review-volunteer', 'volunteer', ['photo.review', 'newCat.review']);
  for (const kind of ['photo', 'newCat']) {
    const records = kind === 'photo' ? { cat_photos: [photo('photo-one', volunteer)] } : newCatRecords(volunteer);
    records.users = [reviewer, owner, owner2, volunteer];
    const h = harness({ records });
    const event = kind === 'photo' ? reviewPhoto() : reviewNew();
    const result = await h.call(event, authFor(volunteer));
    assert.equal(result.ok, true, result.message);
    assert.equal(h.state.cat_photos[0].status, 'approved');
    if (kind === 'newCat') assert.equal(h.state.new_cat_reports[0].status, 'approved');
    assert.equal(h.state.review_logs.length, 1);
    assert.equal(h.state.review_logs[0].operatorUserId, volunteer._id);
    assert.equal(h.state.review_logs[0].ownerUserId, volunteer._id);
    assert.equal(h.state.contribution_events[0].ownerUserId, volunteer._id);
    assert.equal((await h.call(event, authFor(volunteer))).ok, true);
    assert.equal(h.state.review_logs.length, 1);
  }
});
test('审核自己的内容仍须具备对应权限，且不能处理自己的反馈', async () => {
  const volunteer = user('unprivileged-self-review', 'volunteer', []);
  const records = { ...newCatRecords(volunteer), users: [reviewer, owner, owner2, volunteer],
    observations: [{ ...observation('obs-one', '2026-10-08T08:00:00Z'), ownerUserId: volunteer._id }],
    feedback: [{ _id: 'feedback-one', ownerUserId: volunteer._id, deletedAt: null, status: 'pending', description: '问题', submittedAt: new Date() }] };
  records.cat_photos.push(photo('photo-one', volunteer));
  const h = harness({ records }), actor = authFor(volunteer);
  const observationEvent = { action: 'reviewObservation', id: 'obs-one', expectedVersion: 0, requestKey: 'self_observation_001', decision: 'approved', safetyConfirmed: true, reason: '' };
  for (const event of [reviewPhoto(), reviewNew(), observationEvent]) assert.equal((await h.call(event, actor)).code, 'FORBIDDEN');
  assert.equal(h.state.review_logs.length, 0);
  h.state.users.find(u => u._id === volunteer._id).permissions = ['feedback.process'];
  const feedback = { action: 'processFeedback', id: 'feedback-one', expectedVersion: 0, requestKey: 'self_feedback_001', status: 'processing', reason: '正在处理', safetyConfirmed: true };
  assert.equal((await h.call(feedback, actor)).code, 'SELF_REVIEW_FORBIDDEN');
  assert.equal(h.state.feedback[0].status, 'pending');
});
test('公开副本创建后权限被撤销时最终事务拒绝并只清理本次副本', async () => {
  const h = harness({ uploadHook: state => { state.users[0].role = 'user'; state.users[0].permissions = []; } });
  assert.equal((await h.call(reviewPhoto())).code, 'FORBIDDEN'); assert.equal(h.state.cat_photos[0].status, 'pending');
  assert.equal(h.state.review_logs.length, 0); assert.equal(h.state.contribution_events.length, 0); assert.equal(h.state.cat_timeline.length, 0);
  assert.equal(h.uploaded.length, 1); assert.ok(!h.objects.has(h.uploaded[0])); assert.ok(h.objects.has(sealed(owner)));
  assert.deepEqual(h.calls.find(call => call[0] === 'delete')[1], h.uploaded);
});
test('读取图片下载期间撤销权限后不返回字节，未公开/已删除猫咪不能通过照片', async () => {
  const h = harness({ downloadHook: state => { state.users[0].role = 'user'; } });
  assert.equal((await h.call({ action: 'reviewImage', type: 'photos', id: 'photo-one' })).code, 'FORBIDDEN');
  for (const changes of [{ visibility: 'draft' }, { deletedAt: new Date() }]) {
    const other = harness(); Object.assign(other.state.cats[0], changes); assert.equal((await other.call(reviewPhoto())).code, 'CAT_NOT_AVAILABLE'); assert.equal(other.calls.length, 0);
  }
});
test('任一事务写入失败全部回滚，公开副本清理而私有原图保留', async () => {
  for (const failAddTable of ['contribution_events', 'cat_timeline', 'review_logs']) {
    const h = harness({ failAddTable }); const result = await h.call(reviewPhoto()); assert.equal(result.ok, false);
    assert.equal(h.state.cat_photos[0].status, 'pending'); assert.equal(h.state.review_logs.length, 0); assert.equal(h.state.contribution_events.length, 0); assert.equal(h.state.cat_timeline.length, 0);
    assert.ok(h.objects.has(sealed(owner))); assert.ok(h.uploaded.every(id => !h.objects.has(id)));
  }
});
test('两名志愿者不同操作竞争同一记录，只允许一次成功且另一请求清理无引用副本', async () => {
  const other = user('other-reviewer', 'super_volunteer'); const h = harness({ records: { users: [reviewer, owner, owner2, other] } });
  const results = await Promise.all([h.call(reviewPhoto()), h.call(reviewPhoto({ requestKey: 'other_review_001' }), authFor(other))]);
  assert.equal(results.filter(result => result.ok).length, 1); assert.equal(results.find(result => !result.ok).code, 'REVIEW_CONFLICT');
  assert.equal(h.state.review_logs.length, 1); assert.equal(h.state.contribution_events.length, 1); assert.equal(h.uploaded.filter(id => h.objects.has(id)).length, 1);
});
test('重复图像跨上传者仅计一次；首次不计贡献的通过也不能被后续重复照片刷榜', async () => {
  for (const eligible of [true, false]) {
    const h = harness({ records: { cat_photos: [photo(), photo('photo-two', owner2, { nonce: 'b' })] } });
    const results = await Promise.all([h.call(reviewPhoto({ isValidContribution: eligible })), h.call(reviewPhoto({ id: 'photo-two', requestKey: 'second_photo_001' }))]);
    assert.ok(results.every(result => result.ok)); assert.equal(h.state.contribution_events.length, 1);
    assert.equal(h.state.cat_photos.filter(p => p.isValidContribution).length, eligible ? 1 : 0);
    assert.equal(h.state.cat_photos[1].duplicateOfPhotoId, 'photo-one'); assert.equal(h.state.cat_photos[1].isValidContribution, false);
    assert.equal(h.state.contribution_events[0].ownerUserId, owner._id);
  }
});
test('新猫通过原子建立公开档案、关联封面照片、首次发现及新照片事件和贡献', async () => {
  const h = harness({ records: newCatRecords() }); const result = await h.call(reviewNew()); assert.equal(result.ok, true, result.message);
  const report = h.state.new_cat_reports[0], cat = h.state.cats.find(c => c._id === result.data.catId), p = h.state.cat_photos[0];
  assert.equal(report.status, 'approved'); assert.equal(report.resolutionType, 'created'); assert.equal(report.reviewVersion, 1);
  assert.equal(cat.visibility, 'published'); assert.equal(cat.coverPhotoId, p._id); assert.equal(cat.coverFileId, p.publicFileId); assert.equal(cat.sourceReportId, report._id);
  assert.equal(cat.currentLocationId, null); assert.equal(cat.frequentLocationName, report.discoveredLocation); assert.equal(p.catId, cat._id);
  assert.equal(p.status, 'approved'); assert.equal(p.reviewVersion, 1); assert.deepEqual(h.state.cat_timeline.map(t => t.eventType).sort(), ['first_found', 'new_photo']);
  assert.equal(h.state.contribution_events.length, 1); assert.equal(h.state.review_logs.length, 1);
  assert.equal((await h.call(reviewNew())).ok, true); assert.equal(h.state.cats.length, 2); assert.equal(h.state.cat_timeline.length, 2);
});
test('关联新猫照片禁止独立审核；新猫拒绝同时拒绝关联照片且无公开副本', async () => {
  const h = harness({ records: newCatRecords() });
  assert.equal((await h.call(reviewPhoto({ id: 'report-photo' }))).code, 'USE_NEW_CAT_REVIEW');
  const result = await h.call(reviewNew({ decision: 'rejected', reason: '需要补充清晰猫咪照片', isValidContribution: false })); assert.equal(result.ok, true);
  assert.equal(h.state.new_cat_reports[0].status, 'rejected'); assert.equal(h.state.new_cat_reports[0].resolutionType, 'rejected');
  assert.equal(h.state.cat_photos[0].status, 'rejected'); assert.equal(h.state.cat_photos[0].reviewVersion, 1); assert.equal(h.state.cat_photos[0].reviewReason, '需要补充清晰猫咪照片');
  assert.equal(h.uploaded.length, 0); assert.equal(h.state.contribution_events.length, 0); assert.equal(h.state.cat_timeline.length, 0);
});
test('新猫关联破损/另一人照片/已审核照片不可通过，档案写入失败报告和照片一同回滚', async () => {
  for (const changed of [{ ownerUserId: reviewer._id }, { status: 'approved' }, { newCatReportId: 'another-report' }]) {
    const h = harness({ records: newCatRecords() }); Object.assign(h.state.cat_photos[0], changed);
    assert.equal((await h.call(reviewNew())).ok, false); assert.equal(h.uploaded.length, 0); assert.equal(h.state.new_cat_reports[0].status, 'pending');
  }
  const h = harness({ records: newCatRecords(), failAddTable: 'cats' }); assert.equal((await h.call(reviewNew())).ok, false);
  assert.equal(h.state.new_cat_reports[0].status, 'pending'); assert.equal(h.state.cat_photos[0].status, 'pending'); assert.equal(h.state.cats.length, 1);
  assert.equal(h.state.contribution_events.length, 0); assert.equal(h.state.cat_timeline.length, 0); assert.ok(h.uploaded.every(id => !h.objects.has(id)));
});
test('新猫合并只接受公开猫咪，不重复建档或产生首次发现事件', async () => {
  const h = harness({ records: newCatRecords() }); const result = await h.call(reviewNew({ resolution: 'merged', catId: 'public-cat' }));
  assert.equal(result.ok, true); assert.equal(h.state.cats.length, 1); assert.equal(h.state.new_cat_reports[0].resolutionType, 'merged'); assert.equal(h.state.cat_photos[0].catId, 'public-cat');
  assert.deepEqual(h.state.cat_timeline.map(t => t.eventType), ['new_photo']);
  const bad = harness({ records: newCatRecords() }); bad.state.cats[0].visibility = 'draft';
  assert.equal((await bad.call(reviewNew({ resolution: 'merged', catId: 'public-cat' }))).code, 'CAT_NOT_AVAILABLE');
});
function observation(id, when, ids = []) { return { _id: id, ownerUserId: owner._id, deletedAt: null, catId: 'public-cat', observedAt: new Date(when), locationName: '图书馆旁', catState: 'resting', description: '在休息，状态正常',
  privatePhotoFileIds: ids, publicPhotoFileIds: [], status: 'pending', reviewVersion: 0, submittedAt: new Date() }; }
test('有观察审核权限的志愿者可审核自己的观察记录和便利贴', async () => {
  const volunteer = user('self-observation-volunteer', 'volunteer', ['observation.review']);
  for (const entryKind of ['observation', 'sticky_note']) {
    const record = { ...observation('obs-one', '2026-10-08T12:00:00Z'), ownerUserId: volunteer._id, entryKind };
    const h = harness({ records: { users: [reviewer, owner, owner2, volunteer], observations: [record] } });
    const event = { action: 'reviewObservation', id: 'obs-one', expectedVersion: 0, requestKey: 'self_observation_001', decision: 'approved', safetyConfirmed: true, reason: '' };
    const result = await h.call(event, authFor(volunteer));
    assert.equal(result.ok, true, result.message);
    assert.equal(h.state.observations[0].status, 'approved');
    assert.equal(h.state.review_logs[0].operatorUserId, volunteer._id);
    assert.equal(h.state.review_logs[0].ownerUserId, volunteer._id);
    assert.equal(h.state.cat_timeline.length, entryKind === 'sticky_note' ? 0 : 1);
  }
});
test('观察批准更新最近发现仅向前，生成事实观察时间线，可选照片独立公开且不计照片贡献', async () => {
  const h = harness({ records: { observations: [observation('obs-one', '2026-10-08T08:00:00Z', [sealed(owner)]), observation('obs-two', '2026-10-08T12:00:00Z')] } });
  const event = { action: 'reviewObservation', id: 'obs-one', expectedVersion: 0, requestKey: 'observation_review_001', decision: 'approved', safetyConfirmed: true, reason: '' };
  assert.equal((await h.call(event)).ok, true); assert.equal(h.state.cats[0].lastSeenAt.toISOString(), '2026-10-08T11:00:00.000Z');
  assert.match(h.state.observations[0].publicPhotoFileIds[0], /\/yzym\/public\/cats\/public-cat\/obs-one\//);
  assert.equal((await h.call({ ...event, id: 'obs-two', requestKey: 'observation_review_002' })).ok, true);
  assert.equal(h.state.cats[0].lastSeenAt.toISOString(), '2026-10-08T12:00:00.000Z'); assert.equal(h.state.cat_timeline.length, 2);
  assert.ok(h.state.cat_timeline.every(t => t.eventType === 'health_observation' && t.visibility === 'published')); assert.equal(h.state.contribution_events.length, 0);
});
test('照片拒绝不下载或公开，观察拒绝不改变档案和时间线', async () => {
  const h = harness({ records: { observations: [observation('obs-one', '2026-10-08T08:00:00Z')] } });
  assert.equal((await h.call(reviewPhoto({ decision: 'rejected', reason: '照片没有猫咪', isValidContribution: false }))).ok, true);
  assert.equal((await h.call({ action: 'reviewObservation', id: 'obs-one', expectedVersion: 0, requestKey: 'observe_reject_001', decision: 'rejected', reason: '请补充准确地点', safetyConfirmed: true })).ok, true);
  assert.equal(h.calls.length, 0); assert.equal(h.state.cat_timeline.length, 0); assert.equal(h.state.contribution_events.length, 0); assert.equal(h.state.observations[0].safetyStatus, 'blocked');
});
test('旧反馈版本按0处理，待处理到处理中及已解决，只有本人可见的处理说明入库且幂等', async () => {
  const h = harness({ records: { feedback: [{ _id: 'feedback-one', ownerUserId: owner._id, deletedAt: null, status: 'pending', category: 'bug', description: '图片没有显示', contact: '私人联系', submittedAt: new Date() }] } });
  const event = { action: 'processFeedback', id: 'feedback-one', expectedVersion: 0, requestKey: 'feedback_process_001', status: 'processing', reason: '已记录，正在核查', safetyConfirmed: true };
  const first = await h.call(event); assert.equal(first.ok, true); assert.equal(h.state.feedback[0].reviewVersion, 1); assert.equal(h.state.feedback[0].handlerUserId, reviewer._id);
  assert.equal(h.state.feedback[0].resultSummary, event.reason); assert.equal((await h.call(event)).ok, true); assert.equal(h.state.review_logs.length, 1);
  assert.equal((await h.call({ ...event, status: 'resolved', expectedVersion: 1, requestKey: 'feedback_resolve_001', resultSummary: '已经修正图片路径' })).ok, true);
  assert.equal(h.state.feedback[0].status, 'resolved'); assert.equal(h.state.feedback[0].reviewVersion, 2); assert.equal(h.state.feedback[0].resultSummary, '已经修正图片路径');
  assert.equal((await h.call({ ...event, status: 'closed', expectedVersion: 2, requestKey: 'feedback_close_001' })).code, 'ALREADY_REVIEWED');
  assert.equal(h.calls.length, 0);
});
test('文件上传返回意外目标时只删除本次随机路径，不删除攻击者提供的既有对象', async () => {
  const otherId = sealed(owner2); const h = harness({ wrongUploadId: otherId }); h.objects.set(otherId, imageBytes());
  assert.equal((await h.call(reviewPhoto())).code, 'PUBLIC_COPY_FAILED'); assert.ok(h.objects.has(otherId)); assert.ok(h.objects.has(sealed(owner)));
  assert.ok(h.uploaded.every(id => !h.objects.has(id))); assert.equal(h.state.cat_photos[0].status, 'pending');
});
test('事务实际提交但回执丢失时查证日志恢复结果，不删除已被档案引用的公开副本', async () => {
  for (const type of ['photos', 'newCats']) {
    const h = harness({ loseCommitReceipt: true, records: type === 'newCats' ? newCatRecords() : {} });
    const result = await h.call(type === 'photos' ? reviewPhoto() : reviewNew()); assert.equal(result.ok, true, result.message);
    assert.equal(h.state.cat_photos[0].status, 'approved'); assert.ok(h.objects.has(h.state.cat_photos[0].publicFileId));
    assert.equal(h.state.review_logs.length, 1); assert.equal(h.state.contribution_events.length, 1);
    assert.ok(h.calls.filter(call => call[0] === 'delete').every(call => !call[1].includes(h.state.cat_photos[0].publicFileId)));
  }
});
test('下载公开副本期间原记录文字、地点或日期变化时不批准未经重新核验的内容', async () => {
  for (const changes of [{ description: '已经变更的描述' }, { discoveredLocation: '另一处地点' }, { discoveredAt: new Date('2026-10-08T12:30:00Z') }]) {
    const h = harness({ uploadHook: state => Object.assign(state.cat_photos[0], changes) });
    assert.equal((await h.call(reviewPhoto())).code, 'REVIEW_CONFLICT'); assert.equal(h.state.cat_photos[0].status, 'pending');
    assert.equal(h.state.review_logs.length, 0); assert.ok(h.uploaded.every(id => !h.objects.has(id)));
  }
  const h = harness({ records: newCatRecords(), uploadHook: state => { state.new_cat_reports[0].description = '变更了报告内容'; } });
  assert.equal((await h.call(reviewNew())).code, 'REVIEW_CONFLICT'); assert.equal(h.state.new_cat_reports[0].status, 'pending'); assert.equal(h.state.cats.length, 1);
});

test('新猫建议名字供审核参考，正式名字以志愿者提交并核对的资料为准', async () => {
  const records = newCatRecords(); records.new_cat_reports[0].suggestedName = '用户起的小名';
  const h = harness({ records });
  const detail = await h.call({ action: 'getReview', type: 'newCats', id: 'new-report' });
  assert.equal(detail.data.suggestedName, '用户起的小名');
  const result = await h.call(reviewNew()); assert.equal(result.ok, true);
  assert.equal(h.state.cats.find(c => c._id === result.data.catId).name, '小橘');
});
test('审核结果与通知任务原子提交，新猫附图不另外推送一次审核结果', async () => {
  const { createNotifications } = require('../cloud-shared/notification-queue');
  const config = { enabled: true, miniprogramState: 'formal', reviewResult: { templateId: 'test_result_template_abcdefghijk', fields: { thing1: 'recordType', phrase2: 'result' } } };
  for (const [records, event] of [[{}, reviewPhoto({ decision: 'rejected', reason: '不是对应的猫咪', isValidContribution: false })], [newCatRecords(), reviewNew({ decision: 'rejected', reason: '需要更完整的线索', isValidContribution: false })]]) {
    const h = harness({ records }); h.runtime.notifications = createNotifications(h.runtime, config);
    const first = await h.call(event); assert.equal(first.ok, true);
    assert.equal((await h.call(event)).data.reviewLogId, first.data.reviewLogId);
    const jobs = h.state.notification_jobs.filter(j => j.kind === 'delivery'); assert.equal(jobs.length, 1);
    assert.equal(jobs[0].recipientUserId, owner._id); assert.equal(jobs[0].decision, 'rejected');
    assert.equal(jobs[0].reviewLogId, first.data.reviewLogId); assert.equal(jobs[0].state, 'waiting');
  }
});

test('可信封存图不再重复重编码，预览凭据复核不下载图且不返回私有地址',async()=>{
 const timings=[];const h=harness({image:{normalize(){throw new Error('不应重复编码');}},onPerformance:t=>timings.push(t)});
 const image=await h.call({action:'reviewImage',type:'photos',id:'photo-one'});assert.equal(image.ok,true);assert.equal(image.data.imageBase64,imageBytes().toString('base64'));assert.match(image.data.previewToken,/^[a-f0-9]{64}$/);
 assert.equal(timings[0].mode,'hash_verified_sealed');assert.equal(h.calls.length,1);
 const checked=await h.call({action:'checkReviewImage',type:'photos',id:'photo-one',previewToken:image.data.previewToken});assert.deepEqual(checked,{ok:true,data:{valid:true}});assert.equal(h.calls.length,1);
 assert.ok(!JSON.stringify(image.data).includes('cloud://'));
});
test('缓存凭据绑定记录、文字、照片关联和当前权限，变化后不得复用',async()=>{
 for(const mutate of [h=>h.state.cat_photos[0].reviewVersion++,h=>h.state.cat_photos[0].description='变更文字',h=>h.state.cat_photos[0].fileHash='a'.repeat(64),h=>h.state.cat_photos[0].status='rejected']){
  const h=harness(),image=await h.call({action:'reviewImage',type:'photos',id:'photo-one'});mutate(h);
  const result=await h.call({action:'checkReviewImage',type:'photos',id:'photo-one',previewToken:image.data.previewToken});assert.equal(result.code,'IMAGE_CHANGED');assert.equal(h.calls.length,1);
 }
 const h=harness(),image=await h.call({action:'reviewImage',type:'photos',id:'photo-one'});
 h.state.users[0].role='user';assert.equal((await h.call({action:'checkReviewImage',type:'photos',id:'photo-one',previewToken:image.data.previewToken})).code,'FORBIDDEN');assert.equal(h.calls.length,1);
});
test('新猫预览期间关联附图变化拒绝返回旧图，缓存校验也覆盖附图变化',async()=>{
 const h=harness({records:newCatRecords(),downloadHook:state=>{state.cat_photos[0].description='附图已变';}});
 assert.equal((await h.call({action:'reviewImage',type:'newCats',id:'new-report'})).code,'IMAGE_CHANGED');
 const next=harness({records:newCatRecords()}),image=await next.call({action:'reviewImage',type:'newCats',id:'new-report'});assert.equal(image.ok,true);
 next.state.cat_photos[0].reviewVersion++;assert.equal((await next.call({action:'checkReviewImage',type:'newCats',id:'new-report',previewToken:image.data.previewToken})).code,'IMAGE_CHANGED');assert.equal(next.calls.length,1);
});
test('封存内容被替换不能走快速预览，缺少可信哈希的旧记录保持完整处理',async()=>{
 const h=harness();h.objects.set(h.state.cat_photos[0].privateFileId,Buffer.from('tampered'));
 assert.equal((await h.call({action:'reviewImage',type:'photos',id:'photo-one'})).code,'IMAGE_CHANGED');
 let decoded=0;const old=harness({records:{cat_photos:[photo('photo-one',owner,{fileHash:undefined})]},image:{normalize(bytes,limits){decoded++;return normalize(bytes,limits);}}});
 assert.equal((await old.call({action:'reviewImage',type:'photos',id:'photo-one'})).ok,true);assert.equal(decoded,1);
});

test('预览凭据明确绑定主记录编号，即使两条记录的照片与快照完全相同也不能串用',async()=>{
 const first=photo(),second={...first,_id:'photo-two'};const h=harness({records:{cat_photos:[first,second]}});
 const image=await h.call({action:'reviewImage',type:'photos',id:'photo-one'});assert.equal(image.ok,true);
 const other=await h.call({action:'checkReviewImage',type:'photos',id:'photo-two',previewToken:image.data.previewToken});assert.equal(other.code,'IMAGE_CHANGED');
 const same=await h.call({action:'checkReviewImage',type:'photos',id:'photo-one',previewToken:image.data.previewToken});assert.deepEqual(same,{ok:true,data:{valid:true}});assert.equal(h.calls.length,1);
});

test('便利贴复用观察审核，但批准不改变最近发现、不生成健康观察时间线', async () => {
  const h = harness({ records: { observations: [{ ...observation('note-one', '2026-10-08T12:00:00Z'), entryKind: 'sticky_note', noteAuthorName: '校园猫友' }] } });
  const before = structuredClone(h.state.cats[0]);
  const result = await h.call({ action: 'reviewObservation', id: 'note-one', expectedVersion: 0, requestKey: 'sticky_review_001', decision: 'approved', safetyConfirmed: true, reason: '' });
  assert.equal(result.ok, true); assert.equal(h.state.observations[0].status, 'approved');
  assert.deepEqual(h.state.cats[0].lastSeenAt, before.lastSeenAt); assert.equal(h.state.cat_timeline.length, 0); assert.equal(h.state.contribution_events.length, 0);
});
test('审核通过的新照片标记使用当前已批准照片编号，重试不增加额外事件', async () => {
  const h = harness(); const event = reviewPhoto();
  const result = await h.call(event); assert.equal(result.ok, true);
  assert.equal(h.state.cats[0].latestApprovedPhotoId, event.id); assert.ok(h.state.cats[0].latestPhotoApprovedAt instanceof Date);
  const count = h.state.cat_timeline.length; await h.call(event); assert.equal(h.state.cat_timeline.length, count);
});

test('照片待办按投稿来源先筛选再分页，新猫附图不占页数，历史缺省关联字段兼容',async()=>{
 const originals=Array.from({length:25},(_,i)=>photo('old-cat-photo-'+i,owner,{submittedAt:new Date(1700000100000+i)}));
 const legacy=photo('legacy-photo',owner,{submittedAt:new Date(1700000100100)});delete legacy.newCatReportId;
 const empty=photo('empty-report-link',owner,{newCatReportId:'',submittedAt:new Date(1700000100101)});
 const linked=Array.from({length:45},(_,i)=>photo('new-cat-image-'+i,owner,{newCatReportId:'new-report',catId:i%2?'public-cat':null,submittedAt:new Date(1700000000000+i)}));
 const report=newCatRecords();const h=harness({records:{cat_photos:[...linked,...originals,legacy,empty,report.cat_photos[0]],new_cat_reports:report.new_cat_reports}});
 const first=await h.call({action:'listQueue',type:'photos'});assert.equal(first.ok,true);assert.equal(first.data.items.length,20);assert.equal(first.data.nextCursor,'offset_20');assert.deepEqual(first.data.items.map(r=>r.id),[...originals,legacy,empty].reverse().slice(0,20).map(r=>r._id));
 const second=await h.call({action:'listQueue',type:'photos',cursor:first.data.nextCursor});assert.equal(second.data.items.length,7);assert.equal(second.data.nextCursor,null);assert.ok(first.data.items.some(r=>r.id==='legacy-photo'));assert.ok(first.data.items.some(r=>r.id==='empty-report-link'));
 const newCats=await h.call({action:'listQueue',type:'newCats'});assert.equal(newCats.data.items.length,1);assert.equal(newCats.data.items[0].id,'new-report');assert.equal(newCats.data.items[0].imageCount,1);
 assert.equal(h.calls.length,0);
});
test('旧照片入口不能读取或单独审核新猫附图，即使附图已有catId也保留新猫归类',async()=>{
 const records=newCatRecords();records.cat_photos[0].catId='public-cat';const h=harness({records});const before=clone(h.state);
 for(const action of ['getReview','reviewImage','checkReviewImage']){
  const result=await h.call({action,type:'photos',id:'report-photo',previewToken:'a'.repeat(64)});assert.equal(result.code,'USE_NEW_CAT_REVIEW',action);
 }
 for(const decision of ['approved','rejected']){
  const result=await h.call(reviewPhoto({id:'report-photo',decision,reason:decision==='rejected'?'需补充清晰照片':'',isValidContribution:decision==='approved'}));assert.equal(result.code,'USE_NEW_CAT_REVIEW');
 }
 assert.deepEqual(h.state,before);assert.equal(h.calls.length,0);
 const detail=await h.call({action:'getReview',type:'newCats',id:'new-report'});assert.equal(detail.ok,true);assert.equal(detail.data.imageCount,1);
});
test('新猫通过建档或归入已有猫后，附图加入相册但不重新进入照片待办',async()=>{
 for(const resolution of ['created','merged']){
  const h=harness({records:newCatRecords()});const before=await h.call({action:'listQueue',type:'photos'});assert.equal(before.data.items.length,0);
  const result=await h.call(reviewNew(resolution==='merged'?{resolution,catId:'public-cat'}:{}));assert.equal(result.ok,true,result.message);
  assert.equal(h.state.cat_photos[0].newCatReportId,'new-report');assert.equal(h.state.cat_photos[0].status,'approved');assert.ok(h.state.cat_photos[0].publicFileId);assert.equal(h.state.cat_photos[0].catId,result.data.catId);
  assert.equal((await h.call({action:'listQueue',type:'photos'})).data.items.length,0);assert.equal((await h.call({action:'listQueue',type:'newCats'})).data.items.length,0);
  assert.equal(h.state.contribution_events.filter(e=>e.photoId==='report-photo'&&e.eligible).length,1);
 }
});
test('只有照片审核权限的志愿者不通过照片详情绕过新猫审核权限',async()=>{
 const h=harness({records:newCatRecords()});const volunteer=user('photo-only','volunteer',['photo.review']);h.state.users.push(volunteer);const auth=authFor(volunteer);
 assert.equal((await h.call({action:'listQueue',type:'photos'},auth)).data.items.length,0);
 assert.equal((await h.call({action:'getReview',type:'photos',id:'report-photo'},auth)).code,'USE_NEW_CAT_REVIEW');
 assert.equal((await h.call({action:'listQueue',type:'newCats'},auth)).code,'FORBIDDEN');
});


test('待办统计按真实权限、投稿来源和当前状态统计全量，失败不冒充零',async()=>{
 const h=harness({records:{cat_photos:[...Array.from({length:35},(_,i)=>photo('p'+i)),photo('linked',owner,{newCatReportId:'report'}),photo('done',owner,{status:'approved'})],feedback:[{_id:'a',status:'pending',deletedAt:null},{_id:'b',status:'processing',deletedAt:null},{_id:'c',status:'closed',deletedAt:null}],volunteer_applications:[{_id:'app',status:'pending',isCurrent:true,deletedAt:null},{_id:'old',status:'pending',isCurrent:false,deletedAt:null}]}});
 const result=await h.call({action:'queueCounts'});assert.equal(result.ok,true);assert.equal(result.data.counts.photos,35);assert.equal(result.data.counts.feedback,2);assert.equal(result.data.counts.applications,1);assert.equal(result.data.counts.newCats,0);assert.ok(!('volunteers' in result.data.counts));
 const limited=user('limited','volunteer',['photo.review']);h.state.users.push(limited);
 const own=await h.call({action:'queueCounts'},authFor(limited));assert.deepEqual(Object.keys(own.data.counts),['photos','contributions']);assert.equal(own.data.counts.contributions,0);
 const regular=await h.call({action:'queueCounts'},authFor(owner));assert.equal(regular.ok,false);
 const failure=harness({failCount:'cat_photos'});assert.equal((await failure.call({action:'queueCounts'})).data.counts.photos,null);
});


test('投稿人昵称由账号关联获得，旧投稿无需补写，忽略投稿内伪造昵称',async()=>{
 const records=newCatRecords();records.cat_photos.push(photo('normal',owner,{authorName:'伪造昵称'}));records.observations=[{_id:'observation',ownerUserId:owner._id,status:'pending',deletedAt:null,description:'观察',submittedAt:new Date()}];records.feedback=[{_id:'feedback',ownerUserId:owner._id,status:'pending',deletedAt:null,description:'反馈',submittedAt:new Date()}];
 const h=harness({records});h.state.users.find(u=>u._id===owner._id).nickname='猫咪观察员';
 for(const type of ['photos','newCats','observations','feedback']){
  const list=await h.call({action:'listQueue',type});assert.equal(list.ok,true);assert.ok(list.data.items.length);assert.ok(list.data.items.every(r=>r.authorName==='猫咪观察员'));
  const detail=await h.call({action:'getReview',type,id:list.data.items[0].id});assert.equal(detail.data.authorName,'猫咪观察员');assert.ok(!('nicknameSafety' in detail.data));assert.ok(!('_openid' in detail.data));assert.ok(!('contact' in detail.data));
 }
 h.state.users.find(u=>u._id===owner._id).nickname='新的称呼';assert.equal((await h.call({action:'getReview',type:'photos',id:'normal'})).data.authorName,'新的称呼');
});
test('投稿人未设置昵称、账号注销或不属于本小程序时使用默认称呼，未获权者不读昵称',async()=>{
 const h=harness();assert.equal((await h.call({action:'listQueue',type:'photos'})).data.items[0].authorName,'校园观察者');
 const sender=h.state.users.find(u=>u._id===owner._id);sender.nickname='不可展示';sender.deletedAt=new Date();assert.equal((await h.call({action:'listQueue',type:'photos'})).data.items[0].authorName,'校园观察者');
 sender.deletedAt=null;sender.appId='other-app';assert.equal((await h.call({action:'listQueue',type:'photos'})).data.items[0].authorName,'校园观察者');
 sender.appId=owner.appId;assert.equal((await h.call({action:'listQueue',type:'photos'},authFor(owner))).code,'FORBIDDEN');
});

async function selfApproved(source = 'photos', requested = true) {
  const sender = user('sender', 'volunteer', ['photo.review', 'newCat.review']);
  const photoOnly = user('photo-only', 'volunteer', ['photo.review']);
  const reportOnly = user('report-only', 'volunteer', ['newCat.review']);
  const records = source === 'photos' ? { cat_photos: [photo('photo-one', sender)] } : newCatRecords(sender);
  records.users = [reviewer, sender, photoOnly, reportOnly, owner];
  const h = harness({ records }), submitter = authFor(sender);
  const approve = source === 'photos' ? reviewPhoto : reviewNew;
  const approval = await h.call(approve({ isValidContribution: requested, reviewerUserId: reviewer._id, eligible: true }), submitter);
  assert.equal(approval.ok, true, approval.message);
  const id = h.state.cat_photos[0]._id;
  const authorized = authFor(source === 'photos' ? photoOnly : reportOnly);
  const unauthorized = authFor(source === 'photos' ? reportOnly : photoOnly);
  const read = (action, actor = authorized) => h.call({action, type:'contributions', id}, actor);
  async function decision(actor = authorized) {
    const preview = await read('reviewImage', actor);
    assert.equal(preview.ok, true, preview.message);
    assert.ok(preview.data.previewToken);
    return { action:'reviewContribution', id, expectedVersion:1, decision:'approved', reason:'', safetyConfirmed:true,
      requestKey:'verify-contribution', previewToken:preview.data.previewToken };
  }
  return { ...h, id, submitter, authorized, unauthorized, read, decision, approval:approval.data };
}

test('本人照片与新猫初始照片先公开，复核按来源验权，计榜沿用原时间且不重复公开', async () => {
  for (const source of ['photos', 'newCats']) {
    const h = await selfApproved(source), photo = clone(h.state.cat_photos[0]), claim = clone(h.state.contribution_events[0]);
    assert.equal(h.approval.contributionReviewStatus, 'pending');
    assert.equal(photo.status, 'approved'); assert.ok(photo.publicFileId);
    assert.equal(photo.isValidContribution, false); assert.equal(claim.eligible, false);
    assert.equal(claim.contributionReviewStatus, 'pending');
    const timeline = clone(h.state.cat_timeline), cats = clone(h.state.cats);
    for (const actor of [h.submitter, h.unauthorized, h.authorized]) {
      const count = actor === h.authorized ? 1 : 0;
      assert.equal((await h.read('queueCounts', actor)).data.counts.contributions, count);
      assert.equal((await h.read('listQueue', actor)).data.items.length, count);
    }
    for (const action of ['getReview','reviewImage']) {
      assert.equal((await h.read(action, h.submitter)).code, 'SELF_REVIEW_FORBIDDEN');
      assert.equal((await h.read(action, h.unauthorized)).code, 'FORBIDDEN');
      assert.equal((await h.read(action, authFor(owner))).code, 'FORBIDDEN');
    }
    const detail = (await h.read('getReview')).data;
    assert.equal(detail.hasPhoto, true); assert.equal(detail.id, h.id);
    assert.equal(detail.contributionReviewStatus,'pending');
    assert.ok(!JSON.stringify(detail).includes('cloud://'));
    const event = await h.decision();
    const [first, retry] = await Promise.all([h.call(event,h.authorized), h.call(event,h.authorized)]);
    assert.equal(first.ok, true, first.message); assert.deepEqual(first, retry);
    assert.equal((await h.call({...event, decision:'rejected', reason:'改判'},h.authorized)).code,'REQUEST_KEY_REUSED');
    assert.equal((await h.call({...event, requestKey:'another-request'},h.authorized)).code,'CONTRIBUTION_UNAVAILABLE');
    const after = h.state.cat_photos[0], counted = h.state.contribution_events[0], log = h.state.review_logs[1];
    assert.equal(after.isValidContribution, true); assert.equal(after.status,'approved'); assert.equal(counted.eligible, true);
    assert.equal(after.reviewerUserId,h.submitter.user._id); assert.equal(counted.contributionReviewerUserId,h.authorized.user._id);
    assert.equal(after.contributionReviewLogId,log._id); assert.equal(log.originalReviewLogId,claim.reviewLogId);
    assert.equal(log.action,'confirm_contribution'); assert.equal(log.targetType,'contribution');
    assert.equal(after.publicFileId,photo.publicFileId); assert.deepEqual(after.approvedAt,photo.approvedAt);
    assert.deepEqual(counted.approvedAt,claim.approvedAt); assert.equal(counted._id,claim._id);
    assert.equal(h.state.contribution_events.length,1); assert.equal(h.state.review_logs.length,2);
    assert.deepEqual(h.state.cat_timeline,timeline); assert.deepEqual(h.state.cats,cats); assert.equal(h.uploaded.length,1);
    assert.equal((await h.read('listQueue')).data.items.length,0);
  }
});

test('禁止本人、无权限、盲复核和跨账号复用照片凭据，事务失败保留复核待办', async () => {
  const h = await selfApproved(), event = await h.decision();
  assert.equal((await h.call(event,h.submitter)).code,'SELF_REVIEW_FORBIDDEN');
  assert.equal((await h.call(event,h.unauthorized)).code,'FORBIDDEN');
  assert.equal((await h.call(event)).code,'IMAGE_CHANGED');
  for (const [patch, code] of [[{previewToken:''},'INVALID_ARGUMENT'], [{previewToken:'a'.repeat(64)},'IMAGE_CHANGED'],
    [{safetyConfirmed:false},'SAFETY_CONFIRMATION_REQUIRED'], [{expectedVersion:2},'REVIEW_CONFLICT'], [{decision:'rejected'},'INVALID_ARGUMENT']]) {
    assert.equal((await h.call({...event,...patch},h.authorized)).code,code);
  }
  h.failCommit();
  assert.equal((await h.call(event,h.authorized)).ok,false);
  h.state.users.find(row=>row._id===h.authorized.user._id).permissions=[];
  assert.equal((await h.call(event,h.authorized)).code,'FORBIDDEN');
  assert.equal(h.state.review_logs.length,1); assert.equal(h.state.cat_photos[0].contributionReviewStatus,'pending');
  assert.equal(h.state.contribution_events[0].eligible,false);
  const fresh = await h.decision(reviewerAuth);
  h.state.cat_photos[0].description='已变化';
  assert.equal((await h.call(fresh)).code,'IMAGE_CHANGED');
});

test('不计榜须留理由，首次未选有效照片、重复图、凭据失效或历史记录均无法追加计榜', async () => {
  const h = await selfApproved();
  const decline = { ...await h.decision(), decision:'rejected', reason:'同一场景的重复照片', eligible:true };
  assert.equal((await h.call(decline,h.authorized)).ok,true);
  assert.equal(h.state.cat_photos[0].status,'approved'); assert.ok(h.state.cat_photos[0].publicFileId);
  assert.equal(h.state.contribution_events[0].eligible,false); assert.equal(h.state.review_logs[1].reason,decline.reason);
  assert.equal(h.state.review_logs[1].action,'decline_contribution');
  assert.equal((await h.read('listQueue')).data.items.length,0);
  const excluded = await selfApproved('photos',false);
  assert.equal((await excluded.read('getReview')).code,'CONTRIBUTION_UNAVAILABLE');
  const duplicate = await selfApproved();
  const repeated = photo('photo-two',owner); duplicate.state.cat_photos.push(repeated); duplicate.objects.set(repeated.privateFileId,imageBytes());
  const second = await duplicate.call(reviewPhoto({id:'photo-two',requestKey:'second-photo-key'}));
  assert.equal(second.data.duplicateOfPhotoId,duplicate.id); assert.equal(second.data.isValidContribution,false);
  assert.equal(duplicate.state.contribution_events.length,1); assert.equal(duplicate.state.contribution_events[0].eligible,false);
  assert.equal((await duplicate.call({action:'reviewImage',type:'contributions',id:'photo-two'},duplicate.authorized)).code,'CONTRIBUTION_UNAVAILABLE');
  for (const mutate of [
    state=>{ state.contribution_events[0].revokedAt=new Date(); },
    state=>{ state.contribution_events[0].photoId='other-id'; },
    state=>{ delete state.cat_photos[0].contributionReviewStatus; },
    state=>{ state.cat_photos[0].duplicateOfPhotoId='duplicate'; },
    state=>{ state.review_logs[0].operatorUserId=reviewer._id; },
    state=>{ state.new_cat_reports[0].initialPhotoId='wrong-id'; }
  ]) {
    const unsafe=await selfApproved('newCats'), attempt=await unsafe.decision();
    mutate(unsafe.state);
    assert.equal((await unsafe.call(attempt,unsafe.authorized)).ok,false);
    assert.equal(unsafe.state.contribution_events[0].eligible,false);
    assert.equal(unsafe.state.review_logs.length,1);
  }
});

test('计榜前后撤回均从待办及榜单移除，旧复核请求无法重新计入', async () => {
  const { createContentWithdrawals } = require('../cloudfunctions/yzym_volunteerGateway/lib/content-withdrawals');
  for (const confirmed of [true,false]) {
    const h=await selfApproved(), event=await h.decision();
    if (confirmed) assert.equal((await h.call(event,h.authorized)).ok,true);
    const withdrawals=createContentWithdrawals(h.runtime);
    await withdrawals.handle({action:'withdrawPublishedContent',type:'photos',id:h.id,expectedVersion:h.state.cat_photos[0].reviewVersion,
      requestKey:'withdraw-contribution',safetyConfirmed:true,reason:'撤回照片'},reviewerAuth);
    assert.equal((await h.read('listQueue')).data.items.length,0);
    assert.equal((await h.call({...event,requestKey:'retry-verify'},h.authorized)).code,'CONTRIBUTION_UNAVAILABLE');
    assert.equal(h.state.cat_photos[0].status,'withdrawn');
    assert.equal(h.state.contribution_events[0].eligible,false); assert.ok(h.state.contribution_events[0].revokedAt);
    assert.equal(h.state.contribution_events[0].contributionReviewStatus,'revoked');
  }
});
