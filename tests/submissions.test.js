const { Command, matchesQuery } = require('./helpers/cloud-query');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const policy = require('../cloud-shared/policy');
const collections = require('../cloud-shared/collections');
const functionRoot = path.resolve(__dirname, '../cloudfunctions/yzym_submissions');
const { createGateway } = require(path.join(functionRoot, 'lib/gateway'));
const validation = require(path.join(functionRoot, 'lib/validation'));
const image = require(path.join(functionRoot, 'lib/image'));
const { fetchBounded, downloadBounded } = require(path.join(functionRoot, 'lib/download'));
const config = require(path.join(functionRoot, 'lib/upload-config'));
const { PNG } = require(path.join(functionRoot, 'node_modules/pngjs'));
const jpeg = require(path.join(functionRoot, 'node_modules/jpeg-js'));
const identity = { appid: collections.EXPECTED_APP_ID, openid: 'test-owner-openid' };
identity.userId = 'u_' + validation.hash(identity.appid + ':' + identity.openid);
const activeUser = { _id: identity.userId, _openid: identity.openid, appId: identity.appid, role: 'user', permissions: [], status: 'active', deletedAt: null };
const auth = { identity, user: activeUser };
const fileId = cloudPath => 'cloud://' + config.environmentId + '.' + config.storageBucket + '/' + cloudPath;
const tinyPng = () => PNG.sync.write({ width: 2, height: 2, data: Buffer.from([255, 120, 50, 255, 255, 120, 50, 255, 255, 120, 50, 255, 255, 120, 50, 255]) });
function profileEvent(sessionId = '', overrides = {}) {
  return { action: 'saveProfile', nickname: '校园小猫观察者', avatarUploadSessionId: sessionId, removeAvatar: false, expectedVersion: 0, requestKey: 'profile_save_001', ...overrides };
}
test('个人资料只能修改本人昵称和头像，忽略身份权限伪造且重试不重复消费', async () => {
  const h = harness(); h.runtime.storageLedger = require('../cloud-shared/storage-ledger').createStorageLedger(h.runtime);
  assert.equal((await h.call({ action: 'capabilities' })).data.profileEditingEnabled, true);
  assert.equal((await h.call({ action: 'getProfile', userId: 'other' })).data.userId, activeUser._id);
  const session = await upload(h, 'avatar', 'avatar_upload_001', jpegWithPrivateMetadata());
  const event = profileEvent(session.id, { role: 'super_volunteer', permissions: ['permission.assign'], ownerUserId: 'other', avatarFileId: 'cloud://forged/file' });
  const results = await Promise.all([h.call(event), h.call(event)]);
  assert.ok(results.every(r => r.ok)); assert.equal(h.state.users[0].profileVersion, 1);
  assert.equal(h.state.users[0].role, 'user'); assert.deepEqual(h.state.users[0].permissions, []);
  assert.equal(h.state.upload_sessions[0].consumedByType, 'user_profile');
  assert.equal(h.state.users[0].avatarFileId, h.state.upload_sessions[0].sealedFileId);
  assert.equal(h.state.cat_photos?.length || 0, 0); assert.equal(h.state.contribution_events?.length || 0, 0);
  const own = await h.call({ action: 'profileAvatar', expectedFileId: h.state.users[0].avatarFileId, userId: 'other' });
  assert.equal(own.ok, true); assert.ok(!Buffer.from(own.data.imageBase64, 'base64').includes(Buffer.from('PRIVATE_GPS_MARKER')));
  assert.ok(!('tempFileURL' in own.data)); assert.equal(h.calls.filter(c => c[0] === 'url').length, 0);
  assert.equal((await h.call({ ...event, nickname: '不同昵称' })).code, 'REQUEST_KEY_REUSED');
  assert.equal((await h.call(profileEvent('', { requestKey: 'profile_save_002' }))).code, 'PROFILE_CHANGED');
  h.objects.set(h.state.users[0].avatarFileId, tinyPng());
  assert.equal((await h.call({ action: 'profileAvatar' })).code, 'IMAGE_NOT_AVAILABLE');
});
test('头像仅接受本人未消费且未过期的头像会话，失败不会修改资料', async () => {
  for (const scenario of ['purpose', 'owner', 'expired', 'consumed', 'binding']) {
    const h = harness(); const session = await upload(h, scenario === 'purpose' ? 'cat_photo' : 'avatar');
    const row = h.state.upload_sessions[0];
    if (scenario === 'owner') row.ownerUserId = 'someone_else';
    if (scenario === 'expired') row.expiresAt = new Date(0);
    if (scenario === 'consumed') row.status = 'consumed';
    if (scenario === 'binding') row.sealedFileId = fileId('yzym/sealed/other/avatar.png');
    assert.equal((await h.call(profileEvent(session.id))).ok, false, scenario);
    assert.equal(h.state.users[0].nickname, undefined); assert.equal(h.state.users[0].profileVersion, undefined);
  }
});
test('资料事务失败可原键重试，恢复默认头像不会公开或删除云端文件', async () => {
  const h = harness(), session = await upload(h, 'avatar'); h.failNextCommit();
  const event = profileEvent(session.id);
  assert.equal((await h.call(event)).ok, false); assert.equal(h.state.upload_sessions[0].status, 'uploaded');
  assert.equal(h.state.users[0].avatarFileId, undefined); assert.equal((await h.call(event)).ok, true);
  const sealed = h.state.users[0].avatarFileId;
  assert.equal((await h.call(profileEvent('', { expectedVersion: 1, requestKey: 'profile_reset_001', removeAvatar: true }))).ok, true);
  assert.equal(h.state.users[0].avatarFileId, ''); assert.equal((await h.call({ action: 'profileAvatar' })).data, null);
  assert.ok(h.objects.has(sealed)); assert.equal(h.calls.filter(c => c[0] === 'delete').length, 0);
});
test('昵称和版本严格校验，停用身份与身份不匹配不能读写资料', async () => {
  const h = harness();
  for (const patch of [{ nickname: '' }, { nickname: '字'.repeat(31) }, { nickname: '猫\n咪' }, { nickname: { $ne: null } },
    { expectedVersion: -1 }, { expectedVersion: '0' }, { avatarUploadSessionId: {} }, { avatarUploadSessionId: false }, { removeAvatar: 'true' }]) {
    assert.equal((await h.call(profileEvent('', patch))).code, 'INVALID_ARGUMENT');
  }
  h.state.users[0]._openid = 'different';
  for (const action of ['getProfile', 'saveProfile', 'profileAvatar']) assert.equal((await h.call({ ...profileEvent(), action })).code, 'IDENTITY_MISMATCH');
  h.state.users[0]._openid = identity.openid; h.state.users[0].status = 'suspended';
  for (const action of ['getProfile', 'saveProfile', 'profileAvatar']) assert.equal((await h.call({ ...profileEvent(), action })).code, 'ACCOUNT_UNAVAILABLE');
});
test('读取头像期间账号停用或头像更新，云端不会返回旧图片', async () => {
  let changed = false;
  const h = harness({ downloadHook(state) { if (changed) state.users[0].avatarFileId = ''; } });
  const session = await upload(h, 'avatar'); assert.equal((await h.call(profileEvent(session.id))).ok, true);
  changed = true; assert.equal((await h.call({ action: 'profileAvatar' })).code, 'PROFILE_CHANGED');
});
test('昵称审核失败不更新个人资料或消费头像，客户端伪造审核结果无效', async () => {
  for (const result of [{ errCode: 0, result: { suggest: 'review' }, traceId: 'trace' }, { errCode: 87014 }, { errCode: 0 }]) {
    const h = harness({ nicknameCheck: async () => result }), session = await upload(h, 'avatar');
    const before = clone(h.state.users);
    assert.equal((await h.call(profileEvent(session.id, { nicknameSafety: { status: 'approved' }, openid: 'forged' }))).ok, false);
    assert.deepEqual(h.state.users, before); assert.equal(h.state.upload_sessions[0].status, 'uploaded');
    assert.equal(h.calls.find(call => call[0] === 'nicknameCheck')[1].openid, identity.openid);
  }
});
test('昵称检查成功后保存匹配审核凭据；幂等重试无需重复检查，诊断只读', async () => {
  const h = harness();
  const before = clone(h.state);
  assert.deepEqual((await h.call({ action: 'checkProfileNickname', nickname: '客户端不能指定' })).data, { approved: true, provider: 'wechat_msg_sec_check_v2', persisted: false });
  assert.deepEqual(h.state, before);
  assert.equal((await h.call(profileEvent())).ok, true);
  assert.equal(require('../cloud-shared/nickname-safety').approvedNickname(h.state.users[0]), true);
  h.runtime.cloud.openapi.security.msgSecCheck = async () => { throw new Error('offline'); };
  assert.equal((await h.call(profileEvent())).ok, true);
  assert.equal((await h.call(profileEvent('', { nickname: '新昵称', expectedVersion: 1, requestKey: 'profile_save_002' }))).code, 'NICKNAME_CHECK_UNAVAILABLE');
  assert.equal(h.state.users[0].nickname, '校园小猫观察者');
});
test('安全检查期间个人资料变化或账号停用，最终事务不覆盖新资料', async () => {
  const h = harness({ nicknameCheck: async (payload, state) => { state.users[0].profileVersion = 1; return { errCode: 0, result: { suggest: 'pass' }, traceId: 'trace' }; } });
  assert.equal((await h.call(profileEvent())).code, 'PROFILE_CHANGED');assert.equal(h.state.users[0].nickname, undefined);
  const suspended = harness({ nicknameCheck: async (payload, state) => { state.users[0].status = 'suspended'; return { errCode: 0, result: { suggest: 'pass' }, traceId: 'trace' }; } });
  assert.equal((await suspended.call(profileEvent())).code, 'ACCOUNT_UNAVAILABLE');assert.equal(suspended.state.users[0].nickname, undefined);
});
const tinyJpeg = () => Buffer.from(jpeg.encode({ width: 2, height: 2, data: Buffer.from([255, 120, 50, 255, 255, 120, 50, 255, 255, 120, 50, 255, 255, 120, 50, 255]) }).data);
function jpegWithPrivateMetadata() {
  const bytes = tinyJpeg(), comment = Buffer.from('PRIVATE_GPS_MARKER'), header = Buffer.alloc(4);
  header[0] = 0xff; header[1] = 0xfe; header.writeUInt16BE(comment.length + 2, 2);
  return Buffer.concat([bytes.subarray(0, 2), header, comment, bytes.subarray(2)]);
}
const clone = value => structuredClone(value);

function harness(options = {}) {
  const state = { users: [clone(activeUser)], cats: [{ _id: 'public-cat', name: '测试猫', visibility: 'published', deletedAt: null }], ...clone(options.records || {}) };
  const objects = new Map(), calls = [], queries = [], uploaded = [];
  let transactionTail = Promise.resolve(), failed = false, failNextCommit = false;
  const db = { command: Command, serverDate: () => new Date(), collection: name => collection(name, state),
    async runTransaction(handler) {
      const result = transactionTail.then(async () => {
        const staged = clone(state);
        const answer = await handler({ collection: name => collection(name, staged) });
        if (failNextCommit) { failNextCommit = false; throw new Error('simulated commit failure'); }
        if (options.failCommitOnce && !failed) { failed = true; throw new Error('simulated commit failure'); }
        Object.keys(state).forEach(key => delete state[key]);
        Object.assign(state, staged);
        return answer;
      });
      transactionTail = result.catch(() => {});
      return result;
    } };
  function collection(physicalName, store) {
    assert.ok(physicalName.startsWith(collections.PREFIX));
    const name = physicalName.slice(collections.PREFIX.length);
    if (!store[name]) store[name] = [];
    function query(filter = {}, ordering = [], skip = 0, limit = 100) { return {
      where: f => query(f, ordering, skip, limit), orderBy: (key, direction) => query(filter, ordering.concat([[key, direction]]), skip, limit),
      skip: n => query(filter, ordering, n, limit), limit: n => query(filter, ordering, skip, n),
      async get() { queries.push({ name, filter }); let data = store[name].filter(record => matchesQuery(record, filter));
        for (const [key, direction] of ordering.slice().reverse()) data = data.slice().sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (direction === 'desc' ? -1 : 1));
        return { data: data.slice(skip, skip + limit).map(clone) }; }
    }; }
    return Object.assign(query(), {
      async add({ data }) {
        if (store[name].some(record => record._id === data._id)) throw new Error('duplicate id');
        if (options.failPhotoAdd && name === 'cat_photos') throw new Error('simulated photo write failure');
        store[name].push(clone(data)); return { _id: data._id };
      }, doc(id) { return {
        async get() { const data = store[name].find(record => record._id === id);
          if (!data && options.missingDocThrows) throw { errMsg: 'document.get:fail document with _id ' + id + ' does not exist' };
          return { data: data ? clone(data) : null }; },
        async set({ data }) {
          const index = store[name].findIndex(record => record._id === id);
          const row = { ...clone(data), _id: id };
          if (index === -1) store[name].push(row);
          else store[name][index] = row;
        },
        async update({ data }) { const record = store[name].find(record => record._id === id); assert.ok(record); Object.assign(record, clone(data)); return { stats: { updated: 1 } }; }
      }; }
    });
  }
  const cloud = {
    openapi: { security: { async msgSecCheck(payload) { calls.push(['nicknameCheck', payload]);
      if (options.nicknameCheck) return options.nicknameCheck(payload, state);
      return { errCode: 0, result: { suggest: 'pass' }, traceId: 'test-profile-trace' }; } } },
    async downloadFile({ fileID }) { calls.push(['download', fileID]); if (options.downloadHook) await options.downloadHook(state);
      if (options.downloadFails) throw new Error('temporary storage failure');
      const bytes = objects.get(fileID); if (!bytes) throw new Error('object missing'); return { fileContent: Buffer.from(bytes), statusCode: 200 }; },
    async uploadFile({ cloudPath, fileContent }) { const id = fileId(cloudPath); calls.push(['upload', cloudPath]); uploaded.push(id); objects.set(id, Buffer.from(fileContent)); return { fileID: id }; },
    async deleteFile({ fileList }) { calls.push(['delete', fileList]); fileList.forEach(id => objects.delete(id)); return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) }; },
    async getTempFileURL({ fileList }) { calls.push(['url', fileList]); return { fileList: fileList.map(item => ({ fileID: item.fileID, tempFileURL: 'https://private.example/image?sign=temporary', status: 0, maxAge: options.linkMaxAge === undefined ? item.maxAge : options.linkMaxAge })) }; }
  };
  const runtime = { db, cloud, collection: name => db.collection(collections.tableName(name)), tableName: collections.tableName, policy,
    fault: (code, message) => Object.assign(new Error(message), { businessCode: code }), requirePermission(user, permission) { if (!policy.can(user, permission)) throw this.fault('FORBIDDEN', 'forbidden'); },
    asIso: value => value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null };
  runtime.requirePermission = (user, permission) => { if (!policy.can(user, permission)) throw runtime.fault('FORBIDDEN', 'forbidden'); };
  const authority = { async assertOwner(file, actor) { calls.push(['authority', file]); if (options.authorityFails) throw runtime.fault('UPLOAD_OWNER_UNVERIFIED', 'unverified'); assert.equal(actor.identity.openid, identity.openid); } };
  const download = async (file, maximum) => { const result = await cloud.downloadFile({ fileID: file }); if (result.fileContent.length > maximum) throw runtime.fault('INVALID_IMAGE', 'too large'); return result.fileContent; };
  const gateway = createGateway(runtime, { enabled: options.enabled !== false, authorityResponseVerified: true }, undefined, authority, download);
  return { state, objects, calls, queries, uploaded, runtime, failNextCommit() { failNextCommit = true; }, async call(event, actor = auth) {
    try { return { ok: true, data: await gateway.handle(event, actor) }; }
    catch (error) { return { ok: false, code: error.businessCode || 'INTERNAL_ERROR', message: error.message }; }
  } };
}
async function upload(h, purpose = 'cat_photo', requestKey = 'upload_key_001', bytes = tinyPng()) {
  const created = await h.call({ action: 'createUpload', purpose, requestKey }); assert.equal(created.ok, true);
  const file = fileId(created.data.cloudPath); h.objects.set(file, bytes);
  const confirmed = await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: file });
  assert.equal(confirmed.ok, true, confirmed.message);
  return { id: created.data.uploadSessionId, file, cloudPath: created.data.cloudPath };
}
test('启用副本登记后核验事务提交封存登记，提交业务保留登记且不影响上传', async () => {
  const h = harness(); h.runtime.storageLedger = require('../cloud-shared/storage-ledger').createStorageLedger(h.runtime);
  const session = await upload(h), row = h.state.upload_sessions[0]; assert.equal(row.generatedFiles.length, 1); assert.equal(row.generatedFiles[0].fileId, row.sealedFileId); assert.equal(row.generatedFiles[0].committed, true);
  const submitted = await h.call(photoEvent(session)); assert.equal(submitted.ok, true); assert.equal(h.state.upload_sessions[0].status, 'consumed'); assert.equal(h.state.upload_sessions[0].generatedFiles[0].committed, true);
});
test('封存登记失败不开始上传副本，原上传记录可重试', async () => {
  const h = harness(); h.runtime.storageLedger = { track: async () => { throw h.runtime.fault('STORAGE_LEDGER_FULL', '登记失败'); } };
  const created = await h.call({ action: 'createUpload', purpose: 'cat_photo', requestKey: 'upload_ledger_fail' }); const file = fileId(created.data.cloudPath); h.objects.set(file, tinyPng());
  const confirmed = await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: file }); assert.equal(confirmed.code, 'STORAGE_LEDGER_FULL'); assert.equal(h.uploaded.length, 0); assert.equal(h.state.upload_sessions[0].status, 'created');
});
function photoEvent(session, requestKey = 'photo_key_001') { return { action: 'submitPhoto', requestKey, uploadSessionId: session.id, catId: 'public-cat', discoveredAt: '2026-10-08T09:00:00.000Z', discoveredLocation: '图书馆旁', description: '在台阶休息', confirmedByUser: true }; }
function newCatEvent(session) { return { action: 'submitNewCat', requestKey: 'newcat_key_001', uploadSessionId: session.id, discoveredAt: '2026-10-08T09:00:00.000Z', discoveredLocation: '图书馆旁', coatColor: '橘白', estimatedSex: 'unknown', description: '第一次见到，暂未确认身份' }; }
const discoveryMap = { _id: 'example-campus-map', campusId: 'main-campus', version: 3, widthPx: 900, heightPx: 900,
  isCurrent: true, visibility: 'published', deletedAt: null,
  fileId: 'cloud://example-env.example-bucket/yzym/public/maps/example-campus-map/v3.jpg' };
const discoveryPoint = { mapId: discoveryMap._id, mapVersion: 3, xRatio: 0, yRatio: 1 };
test('地图标记选填；本人可读，留空保持旧请求指纹，不依赖地图服务', async () => {
  for (const makeEvent of [photoEvent, newCatEvent]) {
    const h = harness(), session = await upload(h), event = makeEvent(session);
    const saved = await h.call(event); assert.equal(saved.ok, true); assert.equal(saved.data.discoveredPoint, null);
    assert.equal((await h.call({ ...event, discoveredPoint: null })).ok, true);
    assert.equal(h.queries.some(q => q.name === 'campus_maps'), false);
  }
});
test('新猫和已有猫照片的地图标记仅存入投稿，关联附图一致，不改变公开位置', async () => {
  for (const makeEvent of [photoEvent, newCatEvent]) {
    const h = harness({ records: { campus_maps: [discoveryMap] } }), session = await upload(h);
    const beforeCats = clone(h.state.cats), event = { ...makeEvent(session), discoveredPoint: { ...discoveryPoint, latitude: 99, role: 'super_volunteer' } };
    const result = await h.call(event); assert.equal(result.ok, true); assert.deepEqual(result.data.discoveredPoint, discoveryPoint);
    assert.deepEqual(h.state.cat_photos[0].discoveredPoint, discoveryPoint);
    if (makeEvent === newCatEvent) assert.deepEqual(h.state.new_cat_reports[0].discoveredPoint, discoveryPoint);
    assert.deepEqual(h.state.cats, beforeCats); assert.equal(h.state.cat_locations, undefined);
    const mine = await h.call({ action: 'getMine', type: makeEvent === photoEvent ? 'photos' : 'newCats', id: result.data.id });
    assert.deepEqual(mine.data.discoveredPoint, discoveryPoint);
    h.state.campus_maps[0].version = 4;
    assert.equal((await h.call(event)).ok, true, '底图更新后已提交记录仍可幂等重试');
    assert.equal((await h.call({ ...event, discoveredPoint: { ...discoveryPoint, xRatio: .4 } })).code, 'REQUEST_KEY_REUSED');
  }
});
test('伪造坐标、地图编号和过期底图拒绝提交且不消费照片，取消标记可继续', async () => {
  for (const makeEvent of [photoEvent, newCatEvent]) {
    const h = harness({ records: { campus_maps: [discoveryMap] } }), session = await upload(h), event = makeEvent(session);
    for (const bad of [{}, [], false, { ...discoveryPoint, xRatio: '0.2' }, { ...discoveryPoint, xRatio: NaN },
      { ...discoveryPoint, yRatio: 1.1 }, { ...discoveryPoint, xRatio: -.1 }, { ...discoveryPoint, mapId: { $ne: '' } }, { ...discoveryPoint, mapVersion: 0 }]) {
      assert.equal((await h.call({ ...event, discoveredPoint: bad })).code, 'INVALID_ARGUMENT');
    }
    for (const patch of [{ mapId: 'fake-map' }, { mapVersion: 4 }]) assert.equal((await h.call({ ...event, discoveredPoint: { ...discoveryPoint, ...patch } })).code, 'MAP_CHANGED');
    assert.equal(h.state.upload_sessions[0].status, 'uploaded'); assert.equal(h.state.cat_photos?.length || 0, 0);
    assert.equal((await h.call(event)).ok, true);
  }
});
function observationEvent(ids = []) { return { action: 'submitObservation', requestKey: 'observation_001', catId: 'public-cat', observedAt: '2026-10-08T09:00:00.000Z', locationName: '图书馆旁', catState: 'resting', description: '趴在台阶上休息', uploadSessionIds: ids }; }

test('关闭投稿拦截所有新投稿和投稿上传，已提交请求仍可核对，重开后可继续', async () => {
  const h = harness({ missingDocThrows: true });
  const settings = require('../cloud-shared/submission-settings').createSubmissionSettings(h.runtime);
  const manager = { ...auth, user: { ...auth.user, role: 'super_volunteer' } };
  h.state.users[0].role = manager.user.role;

  const photos = await upload(h);
  const newCat = await upload(h, 'new_cat', 'upload_pending_newcat');
  const openUpload = await h.call({ action: 'createUpload', purpose: 'observation', requestKey: 'pending_upload_001' });
  const pendingFile = fileId(openUpload.data.cloudPath);
  h.objects.set(pendingFile, tinyPng());
  const confirmation = { action: 'confirmUpload', uploadSessionId: openUpload.data.uploadSessionId, fileId: pendingFile };
  const previous = photoEvent(photos);
  const saved = await h.call(previous);
  assert.equal(saved.ok, true);

  assert.deepEqual(await settings.read(), { enabled: true, version: 0 });
  await assert.rejects(settings.save({ enabled: false, expectedVersion: 0 }, auth), { businessCode: 'FORBIDDEN' });
  await assert.rejects(settings.save({ enabled: false, expectedVersion: 0 }, { ...manager, identity: { ...identity, openid: 'other' } }), { businessCode: 'IDENTITY_MISMATCH' });
  assert.deepEqual(await settings.save({ enabled: false, expectedVersion: 0 }, manager), { enabled: false, version: 1 });
  await assert.rejects(settings.save({ enabled: true, expectedVersion: 0 }, manager), { businessCode: 'CONFLICT' });

  for (const purpose of ['cat_photo', 'new_cat', 'observation']) {
    assert.equal((await h.call({ action: 'createUpload', purpose, requestKey: 'blocked_upload_001' })).code, 'SUBMISSIONS_PAUSED');
  }
  for (const event of [confirmation, photoEvent(photos, 'blocked_photo_001'), newCatEvent(newCat),
    observationEvent(), { ...observationEvent(), entryKind: 'sticky_note', noteNameConsent: false }]) {
    assert.equal((await h.call(event)).code, 'SUBMISSIONS_PAUSED');
  }
  assert.equal((await h.call(previous)).data.id, saved.data.id);
  assert.equal((await h.call({ action: 'listMine', type: 'photos' })).data.items.length, 1);
  assert.ok(await upload(h, 'avatar', 'allowed_avatar_001'));
  assert.equal(h.state.upload_sessions.find(row => row._id === newCat.id).status, 'uploaded');
  assert.equal(h.state.new_cat_reports?.length || 0, 0);
  assert.equal(h.state.observations?.length || 0, 0);

  assert.deepEqual(await settings.save({ enabled: true, expectedVersion: 1 }, manager), { enabled: true, version: 2 });
  assert.equal((await h.call(confirmation)).ok, true);
  assert.equal((await h.call(newCatEvent(newCat))).ok, true);
  assert.equal((await h.call(observationEvent())).ok, true);
  assert.deepEqual(h.state.review_logs.map(log => log.enabled), [false, true]);
});

test('图片完整解码、重编码并核验真实 PNG/JPEG，不接受改扩展名的脚本或损坏文件', () => {
  for (const [bytes, expected] of [[tinyPng(), 'image/png'], [tinyJpeg(), 'image/jpeg']]) {
    const result = image.normalize(bytes, config); assert.equal(result.mimeType, expected); assert.equal(result.width, 2); assert.equal(result.height, 2);
    assert.equal(result.contentHash, crypto.createHash('sha256').update(result.bytes).digest('hex'));
  }
  for (const bytes of [Buffer.from('<svg><script>alert(1)</script></svg>'), tinyPng().subarray(0, 40), tinyJpeg().subarray(0, 100), Buffer.alloc(config.maxSizeBytes + 1)]) {
    assert.throws(() => image.normalize(bytes, config), error => error.businessCode === 'INVALID_IMAGE');
  }
  const large = tinyPng(); large.writeUInt32BE(10000, 16);
  assert.throws(() => image.normalize(large, config), error => error.businessCode === 'INVALID_IMAGE');
});
test('未核验存储权限时上传被关闭，文字观察仍可以待审核提交', async () => {
  const h = harness({ enabled: false }); assert.equal((await h.call({ action: 'capabilities' })).data.uploadsEnabled, false);
  assert.equal((await h.call({ action: 'createUpload', purpose: 'cat_photo', requestKey: 'upload_123' })).code, 'UPLOADS_NOT_READY');
  const result = await h.call(observationEvent()); assert.equal(result.ok, true); assert.equal(result.data.status, 'pending');
  assert.equal(h.state.observations[0].publicPhotoFileIds.length, 0); assert.equal(h.calls.length, 0);
});
test('并发创建同一会话只保留一个服务端路径，用途更改和过期请求均拒绝', async () => {
  const h = harness(); const event = { action: 'createUpload', purpose: 'cat_photo', requestKey: 'same_request_001' };
  const results = await Promise.all([h.call(event), h.call(event), h.call(event)]);
  assert.ok(results.every(r => r.ok)); assert.equal(h.state.upload_sessions.length, 1); assert.equal(new Set(results.map(r => r.data.cloudPath)).size, 1);
  assert.match(results[0].data.cloudPath, /^yzym\/pending\/u_[a-f0-9]{64}\/us_[a-f0-9]{64}\/[a-f0-9]{32}\.upload$/);
  assert.equal((await h.call({ ...event, purpose: 'new_cat' })).code, 'REQUEST_KEY_REUSED');
  h.state.upload_sessions[0].expiresAt = new Date(0); assert.equal((await h.call(event)).code, 'UPLOAD_EXPIRED');
});
test('确认只接受当前环境、当前桶和本人会话的精确路径，拒绝他人会话', async () => {
  const h = harness(); const created = await h.call({ action: 'createUpload', purpose: 'cat_photo', requestKey: 'upload_own_001' });
  const good = fileId(created.data.cloudPath);
  for (const candidate of [good.replace(config.environmentId, 'other-env'), good.replace(config.storageBucket, 'other-bucket'), good + '?x=1', fileId('yzym/pending/other/file.png'), 'https://example.com/file.png']) {
    assert.equal((await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: candidate })).code, 'UPLOAD_MISMATCH');
  }
  assert.equal(h.calls.length, 0);
  const stranger = { identity: { ...identity, openid: 'other' }, user: { ...activeUser, _id: 'u_other' } };
  assert.equal((await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: good }, stranger)).code, 'NOT_FOUND');
});
test('封存图片去除附加原始数据，重复确认不重写，提交只固定 pending且不产生公开图和贡献', async () => {
  const h = harness(); const original = jpegWithPrivateMetadata();
  const session = await upload(h, 'cat_photo', 'upload_sealed_001', original);
  const sealed = h.state.upload_sessions[0].sealedFileId;
  assert.match(sealed, /\/yzym\/sealed\//); assert.ok(!h.objects.get(sealed).includes(Buffer.from('PRIVATE_GPS_MARKER')));
  h.objects.set(session.file, tinyJpeg());
  assert.equal((await h.call({ action: 'confirmUpload', uploadSessionId: session.id, fileId: session.file })).ok, true);
  assert.equal(h.uploaded.length, 1); assert.equal(h.state.upload_sessions[0].sealedFileId, sealed);
  const result = await h.call({ ...photoEvent(session), status: 'approved', ownerUserId: 'another', publicFileId: session.file, isValidContribution: true, role: 'super_volunteer' });
  assert.equal(result.ok, true); assert.equal(result.data.status, 'pending');
  const photo = h.state.cat_photos[0]; assert.equal(photo.ownerUserId, activeUser._id); assert.equal(photo.privateFileId, sealed);
  assert.equal(photo.publicFileId, ''); assert.equal(photo.isValidContribution, false); assert.equal(photo.safetyStatus, 'manual_required'); assert.ok(!h.state.contribution_events);
  assert.ok(!('privateFileId' in result.data)); assert.ok(!('ownerUserId' in result.data));
});
test('提交请求重试幂等，改变内容拒绝，另一个请求不能再次消费已用照片', async () => {
  const h = harness({ missingDocThrows: true }); const session = await upload(h); const event = photoEvent(session);
  const results = await Promise.all([h.call(event), h.call(event), h.call(event)]);
  assert.ok(results.every(r => r.ok)); assert.equal(new Set(results.map(r => r.data.id)).size, 1); assert.equal(h.state.cat_photos.length, 1);
  assert.equal((await h.call({ ...event, discoveredLocation: '另一处' })).code, 'REQUEST_KEY_REUSED');
  assert.equal((await h.call({ ...event, requestKey: 'photo_other_002' })).code, 'UPLOAD_ALREADY_USED');
});
test('会话确认失败释放租约，重试可成功；过期租约可恢复，不留下公开数据', async () => {
  const h = harness(); const created = await h.call({ action: 'createUpload', purpose: 'cat_photo', requestKey: 'retry_upload_001' });
  const id = fileId(created.data.cloudPath); h.objects.set(id, Buffer.from('invalid_image_payload_abcdef'));
  assert.equal((await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: id })).code, 'INVALID_IMAGE');
  assert.equal(h.state.upload_sessions[0].verificationToken, ''); assert.equal(h.state.upload_sessions[0].status, 'created');
  h.state.upload_sessions[0].verificationToken = 'old-crashed-process'; h.state.upload_sessions[0].verificationLeaseUntil = new Date(0);
  h.objects.set(id, tinyPng()); assert.equal((await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: id })).ok, true);
});
test('账户在文件读取期间被停用时，不保存封存引用并清理本次副本', async () => {
  const h = harness({ downloadHook(state) { state.users[0].status = 'suspended'; } });
  const created = await h.call({ action: 'createUpload', purpose: 'cat_photo', requestKey: 'suspend_upload_001' });
  const id = fileId(created.data.cloudPath); h.objects.set(id, tinyPng());
  const result = await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: id });
  assert.equal(result.code, 'ACCOUNT_UNAVAILABLE'); assert.equal(h.state.upload_sessions[0].sealedFileId, '');
  assert.equal(h.uploaded.length, 1); assert.equal(h.objects.has(h.uploaded[0]), false);
});
test('新猫事务将上报、初始照片、会话消费一并提交，不建立正式猫咪档案', async () => {
  const h = harness(); const session = await upload(h); const event = newCatEvent(session);
  const results = await Promise.all([h.call(event), h.call(event)]); assert.ok(results.every(r => r.ok));
  assert.equal(h.state.new_cat_reports.length, 1); assert.equal(h.state.cat_photos.length, 1); assert.equal(h.state.cats.length, 1);
  const report = h.state.new_cat_reports[0], photo = h.state.cat_photos[0];
  assert.equal(report.status, 'pending'); assert.equal(report.initialPhotoId, photo._id); assert.equal(photo.newCatReportId, report._id); assert.equal(photo.catId, null);
  assert.equal(report.resolvedCatId, null); assert.equal(h.state.upload_sessions[0].consumedById, report._id);
});
test('新猫关联照片写入失败时，事务回滚上报和会话消费', async () => {
  const h = harness({ failPhotoAdd: true }); const session = await upload(h); const result = await h.call(newCatEvent(session));
  assert.equal(result.ok, false); assert.equal(h.state.new_cat_reports?.length || 0, 0); assert.equal(h.state.cat_photos?.length || 0, 0);
  assert.equal(h.state.upload_sessions[0].status, 'uploaded');
});
test('观察记录校验公开猫咪、状态和可选照片用途，重复照片不会消费', async () => {
  const h = harness(); const session = await upload(h, 'observation');
  assert.equal((await h.call(observationEvent([session.id, session.id]))).code, 'INVALID_ARGUMENT');
  assert.equal((await h.call({ ...observationEvent(), catId: 'draft-cat' })).code, 'CAT_NOT_AVAILABLE');
  assert.equal((await h.call({ ...observationEvent(), catState: 'diagnosed_disease' })).code, 'INVALID_ARGUMENT');
  const result = await h.call(observationEvent([session.id])); assert.equal(result.ok, true); assert.equal(result.data.status, 'pending'); assert.equal(result.data.imageCount, 1);
  assert.equal(h.state.upload_sessions[0].consumedByType, 'observation'); assert.equal(h.state.observations[0].publicPhotoFileIds.length, 0);
});
test('未来时间、查询注入、不手动确认和超长文字均拒绝', async () => {
  const h = harness(); const session = await upload(h);
  for (const event of [{ ...photoEvent(session), catId: { $ne: null } }, { ...photoEvent(session), discoveredAt: '2099-01-01T00:00:00Z' },
    { ...photoEvent(session), discoveredAt: '2020-02-31T00:00:00Z' }, { ...photoEvent(session), confirmedByUser: false }, { ...photoEvent(session), description: '字'.repeat(301) }]) assert.equal((await h.call(event)).ok, false);
  assert.equal(h.state.cat_photos?.length || 0, 0); assert.equal(h.state.upload_sessions[0].status, 'uploaded');
});
test('本人列表按身份过滤，私有字段不返回，其他账号不能读取记录或索取图片', async () => {
  const h = harness(); const session = await upload(h); const submitted = await h.call(photoEvent(session));
  const privateRecord = { ...h.state.cat_photos[0], _id: 'other-record', ownerUserId: 'other-owner', reviewReason: 'secret' }; h.state.cat_photos.push(privateRecord);
  const own = await h.call({ action: 'listMine', type: 'photos' }); assert.equal(own.data.items.length, 1); assert.equal(own.data.items[0].id, submitted.data.id);
  for (const field of ['ownerUserId', 'privateFileId', 'fileHash', 'uploadSessionId', 'reviewerUserId']) assert.ok(!(field in own.data.items[0]));
  assert.equal((await h.call({ action: 'getMine', type: 'photos', id: 'other-record' })).code, 'NOT_FOUND');
  assert.equal((await h.call({ action: 'privateImage', type: 'photos', id: 'other-record' })).code, 'NOT_FOUND');
  const imageResult = await h.call({ action: 'privateImage', type: 'photos', id: submitted.data.id });
  assert.equal(imageResult.ok, true); assert.equal(imageResult.data.mimeType, 'image/png'); assert.ok(Buffer.from(imageResult.data.imageBase64, 'base64').length > 0); assert.ok(!('url' in imageResult.data));
});
test('本人预览返回图片内容而非签名链接，审核历史不泄露审核人身份', async () => {
  const h = harness({ linkMaxAge: 3600, records: { review_logs: [{ _id: 'review-1', ownerUserId: activeUser._id, deletedAt: null,
    targetType: 'photo', targetId: 'photo-1', action: 'reject', toStatus: 'rejected', reason: '照片模糊', operatedAt: new Date(), operatorUserId: 'private-reviewer' }] } });
  const session = await upload(h); const submitted = await h.call(photoEvent(session));
  const preview = await h.call({ action: 'privateImage', type: 'photos', id: submitted.data.id });
  assert.equal(preview.ok, true); assert.ok(!('url' in preview.data)); assert.ok(!('privateFileId' in preview.data));
  const reviews = await h.call({ action: 'listMine', type: 'reviews' }); assert.equal(reviews.data.items[0].reviewReason, '照片模糊'); assert.ok(!('operatorUserId' in reviews.data.items[0]));
});
test('读库故障不会被当成不存在从而覆盖已提交数据', async () => {
  const h = harness(); h.runtime.db.runTransaction = async handler => handler({ collection() { return { doc() { return { async get() { throw { errMsg: 'document.get:fail network timeout' }; } }; } }; } });
  const result = await h.call(observationEvent()); assert.equal(result.code, 'INTERNAL_ERROR'); assert.equal(h.state.observations?.length || 0, 0);
});
test('入口必须调用可信 currentUser，伪造 event 身份不传入网关身份参数', async () => {
  const source = fs.readFileSync(path.join(functionRoot, 'index.js'), 'utf8'), module = { exports: {} }; let received;
  const runtime = { endpoint(name, handler) { return handler; }, async currentUser() { return auth; } };
  vm.runInNewContext(source, { module, exports: module.exports, require(name) { if (name === './lib/runtime') return runtime; if (name === './lib/notification-queue') return require('../cloud-shared/notification-queue'); if (name === './lib/storage-ledger') return require('../cloud-shared/storage-ledger'); if (name === './lib/gateway') return { createGateway() { return { handle(event, current) { received = current; return current.user.role; } }; } }; throw new Error(name); } });
  assert.equal(await module.exports.main({ role: 'super_volunteer', ownerUserId: 'another', openid: 'other' }), 'user'); assert.equal(received, auth);
});
test('事务提交失败不消费照片，相同请求可重试且只创建一条', async () => {
  const h = harness(); const session = await upload(h), event = newCatEvent(session); h.failNextCommit();
  const failure = await h.call(event); assert.equal(failure.ok, false); assert.equal(h.state.upload_sessions[0].status, 'uploaded');
  assert.equal(h.state.new_cat_reports?.length || 0, 0); assert.equal(h.state.cat_photos?.length || 0, 0);
  assert.equal((await h.call(event)).ok, true); assert.equal(h.state.new_cat_reports.length, 1); assert.equal(h.state.cat_photos.length, 1);
});
test('并发核验用租约阻止二次封存，失败的归属校验绝不下载图片', async () => {
  let release, entered; const readStarted = new Promise(resolve => { entered = resolve; }); const readGate = new Promise(resolve => { release = resolve; });
  const h = harness({ async downloadHook() { entered(); await readGate; } });
  const session = await h.call({ action: 'createUpload', purpose: 'cat_photo', requestKey: 'concurrent_upload_001' });
  const id = fileId(session.data.cloudPath); h.objects.set(id, tinyPng());
  const request = { action: 'confirmUpload', uploadSessionId: session.data.uploadSessionId, fileId: id };
  const first = h.call(request); await readStarted; const second = await h.call(request); assert.equal(second.code, 'UPLOAD_BUSY');
  release(); assert.equal((await first).ok, true); assert.equal(h.uploaded.length, 1); assert.equal((await h.call(request)).ok, true); assert.equal(h.uploaded.length, 1);
  const denied = harness({ authorityFails: true }); const another = await denied.call({ action: 'createUpload', purpose: 'cat_photo', requestKey: 'denied_upload_001' });
  const refused = await denied.call({ action: 'confirmUpload', uploadSessionId: another.data.uploadSessionId, fileId: fileId(another.data.cloudPath) });
  assert.equal(refused.code, 'UPLOAD_OWNER_UNVERIFIED'); assert.equal(denied.calls.filter(call => call[0] === 'download').length, 0); assert.equal(denied.state.upload_sessions[0].verificationToken, '');
});
test('公告上传只接受数据库中的超级志愿者，新建和重试均重新验权', async () => {
  const h = harness(), event = { action: 'createUpload', purpose: 'announcement', requestKey: 'notice_upload_001' };
  const stale = { identity, user: { ...activeUser, role: 'super_volunteer' } };
  assert.equal((await h.call(event, stale)).ok, false); h.state.users[0].role = 'volunteer'; h.state.users[0].permissions = ['announcement.publish']; assert.equal((await h.call(event, stale)).ok, false);
  h.state.users[0].role = 'super_volunteer'; const created = await h.call(event, stale); assert.equal(created.ok, true); assert.equal(created.data.purpose, 'announcement');
  h.state.users[0].role = 'user'; assert.equal((await h.call(event, stale)).ok, false);
  assert.equal((await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: fileId(created.data.cloudPath) }, stale)).ok, false); assert.equal(h.uploaded.length, 0);
});
test('公告照片核验途中撤权不会保存封存引用，本次无引用副本被清理', async () => {
  const h = harness({ downloadHook(state) { state.users[0].role = 'user'; } }); h.state.users[0].role = 'super_volunteer'; const actor = { identity, user: { ...activeUser, role: 'super_volunteer' } };
  const created = await h.call({ action: 'createUpload', purpose: 'announcement', requestKey: 'notice_upload_002' }, actor); const id = fileId(created.data.cloudPath); h.objects.set(id, tinyPng());
  assert.equal((await h.call({ action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: id }, actor)).ok, false); assert.equal(h.state.upload_sessions[0].status, 'created'); assert.equal(h.state.upload_sessions[0].sealedFileId, ''); assert.ok(h.uploaded.every(file => !h.objects.has(file)));
});
test('封存提交成功后丢失回应，重试返回已核验会话且不会删除被引用图片', async () => {
  const h = harness(); h.state.users[0].role = 'super_volunteer'; const actor = { identity, user: { ...activeUser, role: 'super_volunteer' } };
  const created = await h.call({ action: 'createUpload', purpose: 'announcement', requestKey: 'notice_upload_003' }, actor), id = fileId(created.data.cloudPath); h.objects.set(id, tinyPng());
  const tx = h.runtime.db.runTransaction, uploadFile = h.runtime.cloud.uploadFile; let loseAck = false;
  h.runtime.cloud.uploadFile = async p => { const result = await uploadFile(p); loseAck = true; return result; };
  h.runtime.db.runTransaction = async fn => { const result = await tx(fn); if (loseAck) { loseAck = false; throw new Error('lost ack'); } return result; };
  const request = { action: 'confirmUpload', uploadSessionId: created.data.uploadSessionId, fileId: id }; assert.equal((await h.call(request, actor)).ok, false); assert.equal(h.state.upload_sessions[0].status, 'uploaded'); assert.equal(h.objects.has(h.state.upload_sessions[0].sealedFileId), true);
  assert.equal((await h.call(request, actor)).ok, true); assert.equal(h.uploaded.length, 1);
});
test('归属接口从可信 SDK 身份取权限，未知响应和不一致身份均失败关闭', async () => {
  const source = fs.readFileSync(path.join(functionRoot, 'lib/storage-authority.js'), 'utf8');
  function loadAuthority(response, info = { openId: identity.openid, appId: identity.appid }, verified = true) {
    let permissionCall; const module = { exports: {} };
    const sdk = { init({ env }) { assert.equal(env, config.environmentId); return { auth() { return { getUserInfo() { return info; } }; }, async getFileAuthority(value) { permissionCall = value; return response; } }; } };
    vm.runInNewContext(source, { module, exports: module.exports, require(name) { assert.equal(name, '@cloudbase/node-sdk'); return sdk; } });
    return { value: module.exports.createStorageAuthority({ ...config, authorityResponseVerified: verified }), permissionCall: () => permissionCall };
  }
  const file = fileId('yzym/pending/test/image.upload');
  const passed = { path: file, cosFileId: 'opaque-storage-metadata', read: true, write: true };
  const allowed = loadAuthority({ data: [passed] }); await allowed.value.assertOwner(file, auth);
  assert.equal(allowed.permissionCall().fileList[0].path, file); assert.equal(allowed.permissionCall().fileList[0].type, 'READWRITE');
  for (const candidate of [{ data: [] }, { code: 'PERMISSION_DENIED', data: [passed] }, { data: [{ ...passed, cosFileId: '' }] },
    { data: [{ ...passed, path: 'other' }] }, { data: [passed, passed] }, { data: [{ ...passed, read: false, write: false }] },
    { data: [{ ...passed, read: true, write: false }] }, { data: [{ ...passed, read: false, write: true }] },
    { data: [{ path: file, cosFileId: 'opaque-storage-metadata' }] }, { data: [{ ...passed, read: 'true' }] },
    { data: [{ ...passed, write: 1 }] }, { data: [{ cosFileId: 'opaque-storage-metadata', read: true, write: true }] }]) {
    await assert.rejects(() => loadAuthority(candidate).value.assertOwner(file, auth), error => error.businessCode === 'UPLOAD_OWNER_UNVERIFIED');
  }
  await assert.rejects(() => loadAuthority({ data: [passed] }, { openId: 'spoofed', appId: identity.appid }).value.assertOwner(file, auth), error => error.businessCode === 'UPLOAD_OWNER_UNVERIFIED');
  await assert.rejects(() => loadAuthority({ data: [passed] }, undefined, false).value.assertOwner(file, auth), error => error.businessCode === 'UPLOAD_OWNER_UNVERIFIED');
});
test('下载流无 Content-Length 时仍限制字节数，拒绝超大头、重定向和明文 URL', async () => {
  function requestFixture({ chunks = [], headers = {}, statusCode = 200 } = {}) {
    const fixture = { responseDestroyed: false, requestDestroyed: false, requestCount: 0 };
    fixture.request = (url, options, callback) => {
      fixture.requestCount++; assert.equal(url.protocol, 'https:'); assert.equal(options.headers['Accept-Encoding'], 'identity');
      const request = new EventEmitter(); request.destroy = () => { fixture.requestDestroyed = true; };
      const response = new EventEmitter(); response.statusCode = statusCode; response.headers = headers; response.destroy = () => { fixture.responseDestroyed = true; };
      setImmediate(() => { callback(response); if (fixture.responseDestroyed) return;
        for (const chunk of chunks) { response.emit('data', chunk); if (fixture.responseDestroyed) return; }
        response.emit('end'); });
      return request;
    };
    return fixture;
  }
  const good = requestFixture({ chunks: [Buffer.alloc(3), Buffer.alloc(5)] });
  assert.equal((await fetchBounded('https://private.example/photo', 8, good.request)).length, 8);
  const tooLarge = requestFixture({ chunks: [Buffer.alloc(5), Buffer.alloc(4)] });
  await assert.rejects(() => fetchBounded('https://private.example/photo', 8, tooLarge.request), error => error.businessCode === 'INVALID_IMAGE');
  assert.equal(tooLarge.responseDestroyed, true); assert.equal(tooLarge.requestDestroyed, true);
  const sizeHeader = requestFixture({ headers: { 'content-length': '900' } });
  await assert.rejects(() => fetchBounded('https://private.example/photo', 8, sizeHeader.request), error => error.businessCode === 'INVALID_IMAGE');
  const redirect = requestFixture({ statusCode: 302, headers: { location: 'https://malicious.example/' } });
  await assert.rejects(() => fetchBounded('https://private.example/photo', 8, redirect.request), error => error.businessCode === 'UPLOAD_NOT_READY');
  assert.equal(redirect.requestCount, 1);
  for (const url of ['http://private.example/photo', 'https://user:password@private.example/photo', 'file:///tmp/image']) assert.throws(() => fetchBounded(url, 8), error => error.businessCode === 'UPLOAD_NOT_READY');
});
test('下载链接必须是 SDK 对精确 fileID 的成功结果，不接受客户端自选 URL 或其他文件结果', async () => {
  const expected = fileId('yzym/pending/test/image.upload'); let requested, fetched;
  const cloud = { async getTempFileURL(params) { requested = params; return { fileList: [{ fileID: expected, status: 0, tempFileURL: 'https://private.example/photo' }] }; } };
  const bytes = await downloadBounded(cloud, expected, 8, async (url, limit) => { fetched = { url, limit }; return Buffer.alloc(8); });
  assert.equal(bytes.length, 8); assert.equal(requested.fileList[0].fileID, expected); assert.equal(requested.fileList[0].maxAge, 60); assert.equal(fetched.limit, 8);
  for (const result of [{ fileID: 'another', status: 0, tempFileURL: 'https://private.example/photo' }, { fileID: expected, status: -1, tempFileURL: 'https://private.example/photo' }]) {
    await assert.rejects(() => downloadBounded({ async getTempFileURL() { return { fileList: [result] }; } }, expected, 8), error => error.businessCode === 'UPLOAD_NOT_READY');
  }
});

test('新猫建议名字选填，留空兼容老版请求，名字和其他字段同样被云端校验', async () => {
  const blank = harness(), session = await upload(blank), event = newCatEvent(session);
  const first = await blank.call(event);
  const retry = await blank.call({ ...event, suggestedName: '  ' });
  assert.equal(first.ok, true); assert.equal(retry.data.id, first.data.id); assert.equal(blank.state.new_cat_reports.length, 1);
  assert.equal(blank.state.new_cat_reports[0].suggestedName, '');
  const named = harness(), namedSession = await upload(named);
  const saved = await named.call({ ...newCatEvent(namedSession), suggestedName: '  小奶糖  ' });
  assert.equal(saved.ok, true); assert.equal(saved.data.suggestedName, '小奶糖');
  assert.equal(named.state.new_cat_reports[0].suggestedName, '小奶糖');
  assert.equal(named.state.cats.length, 1, '建议名字不能绕过审核建立新档案');
  for (const suggestedName of ['猫'.repeat(31), '小猫\n新名字', { $ne: '' }]) {
    const invalid = harness(), photo = await upload(invalid);
    assert.equal((await invalid.call({ ...newCatEvent(photo), suggestedName })).code, 'INVALID_ARGUMENT');
    assert.equal(invalid.state.upload_sessions[0].status, 'uploaded');
  }
});
test('三类投稿在同一事务创建通知任务；重试不重复，任务写入失败会一同回滚', async () => {
  const { createNotifications } = require('../cloud-shared/notification-queue');
  const template = { enabled: true, miniprogramState: 'formal', reviewQueue: { templateId: 'test_queue_template_abcdefghijk', fields: { thing1: 'recordType', phrase2: 'result' } } };
  for (const [type, makeEvent] of [['photos', photoEvent], ['newCats', newCatEvent], ['observations', () => observationEvent()]]) {
    const h = harness(); h.runtime.notifications = createNotifications(h.runtime, template);
    const session = type === 'observations' ? null : await upload(h);
    const event = makeEvent(session), first = await h.call(event); assert.equal(first.ok, true);
    assert.equal((await h.call(event)).data.id, first.data.id);
    assert.equal(h.state.notification_jobs.filter(j => j.kind === 'broadcast').length, 1);
    assert.equal(h.state.notification_jobs[0].recordType, type);
    assert.equal(h.state.notification_jobs[0].recordId, first.data.id);
    assert.equal(h.state.notification_jobs[0].ownerUserId, activeUser._id);
  }
  const h = harness(); h.runtime.notifications = createNotifications(h.runtime, template);
  const session = await upload(h); h.failNextCommit();
  assert.equal((await h.call(newCatEvent(session))).ok, false);
  assert.equal(h.state.notification_jobs?.length || 0, 0); assert.equal(h.state.new_cat_reports?.length || 0, 0);
});

test('便利贴固定待审、默认匿名，重试不重复且一分钟内新留言限流', async () => {
  const h = harness(); const event = { ...observationEvent(), entryKind: 'sticky_note', noteNameConsent: false, description: '又遇见你啦', noteAuthorName: '伪造署名', status: 'approved', ownerUserId: 'other' };
  const one = await h.call(event); assert.equal(one.ok, true); assert.equal(one.data.entryKind, 'sticky_note'); assert.equal(one.data.status, 'pending');
  const row = h.state.observations[0]; assert.equal(row.noteAuthorName, '校园猫友'); assert.equal(row.ownerUserId, activeUser._id); assert.deepEqual(row.publicPhotoFileIds, []);
  assert.equal((await h.call(event)).ok, true); assert.equal(h.state.observations.length, 1);
  assert.equal((await h.call({ ...event, requestKey: 'next_note_001' })).code, 'TOO_FREQUENT');
  assert.equal((await h.call({ ...event, description: '改了文字' })).code, 'REQUEST_KEY_REUSED');
});
test('便利贴署名只接受经安全检查的本人昵称，照片与超长内容被拒绝', async () => {
  const h = harness(); h.state.users[0].nickname = '未核验昵称';
  const event = { ...observationEvent(), entryKind: 'sticky_note', noteNameConsent: true };
  assert.equal((await h.call(event)).ok, true); assert.equal(h.state.observations[0].noteAuthorName, '校园猫友');
  const second = harness(); assert.equal((await second.call({ ...event, description: '字'.repeat(301) })).code, 'INVALID_ARGUMENT');
  assert.equal((await second.call({ ...event, uploadSessionIds: ['a_session'] })).code, 'INVALID_ARGUMENT');
  assert.equal((await second.call({ ...event, noteNameConsent: undefined })).code, 'INVALID_ARGUMENT');
  assert.equal((await second.call({ ...event, entryKind: 'public_now' })).code, 'INVALID_ARGUMENT');
});

test('本人投稿列表按来源分离：新猫报告只在新猫分类，关联照片在各审核状态均不重复展示',async()=>{
 const h=harness();const oldSession=await upload(h,'cat_photo','separate_old_photo');const old=await h.call(photoEvent(oldSession));assert.equal(old.ok,true);
 const newSession=await upload(h,'cat_photo','separate_new_cat');const report=await h.call(newCatEvent(newSession));assert.equal(report.ok,true);
 for(const status of ['pending','approved','rejected','withdrawn']){
  const linked=h.state.cat_photos.find(p=>p.newCatReportId===report.data.id);linked.status=status;linked.catId=status==='approved'?'public-cat':null;h.state.new_cat_reports[0].status=status;
  const photos=await h.call({action:'listMine',type:'photos'});assert.deepEqual(photos.data.items.map(r=>r.id),[old.data.id]);
  const newCats=await h.call({action:'listMine',type:'newCats'});assert.equal(newCats.data.items.length,1);assert.equal(newCats.data.items[0].id,report.data.id);assert.equal(newCats.data.items[0].status,status);assert.equal(newCats.data.items[0].imageCount,1);
 }
 assert.equal(h.state.cat_photos.length,2);assert.equal(h.state.new_cat_reports.length,1);
});
test('本人照片分页不被新猫附图挤占，保留本人限制及历史缺省字段',async()=>{
 const base={ownerUserId:activeUser._id,status:'pending',deletedAt:null,description:'老猫照片',catId:'public-cat',submittedAt:new Date('2026-10-01T00:00:00Z')};
 const originals=Array.from({length:24},(_,i)=>({...base,_id:'normal-'+i,newCatReportId:null,submittedAt:new Date(1700000000000+i)}));
 const linked=Array.from({length:40},(_,i)=>({...base,_id:'attached-'+i,newCatReportId:'new-report',submittedAt:new Date(1800000000000+i)}));
 const h=harness({records:{cat_photos:[...originals,...linked,{...base,_id:'legacy-no-link'},{...base,_id:'legacy-empty-link',newCatReportId:''},{...base,_id:'other-owner',ownerUserId:'other'}]}});
 const first=await h.call({action:'listMine',type:'photos'});assert.equal(first.data.items.length,20);assert.equal(first.data.nextCursor,'offset_20');
 const next=await h.call({action:'listMine',type:'photos',cursor:first.data.nextCursor});assert.equal(next.data.items.length,6);assert.equal(next.data.nextCursor,null);
 const ids=[...first.data.items,...next.data.items].map(r=>r.id);assert.ok(ids.includes('legacy-no-link'));assert.ok(ids.includes('legacy-empty-link'));assert.ok(ids.every(id=>!id.startsWith('attached-')&&id!=='other-owner'));assert.equal(new Set(ids).size,26);
});


test('本人状态筛选在分页之前执行，能查到后续页旧投稿且隔离其他用户和新猫附图',async()=>{
 const base={ownerUserId:activeUser._id,deletedAt:null,catId:'public-cat',newCatReportId:null};
 const records=[...Array.from({length:30},(_,i)=>({...base,_id:'done'+i,status:'approved',submittedAt:new Date(1800000000000+i)})),...Array.from({length:23},(_,i)=>({...base,_id:'pending'+i,status:'pending',submittedAt:new Date(1700000000000+i)})),{...base,_id:'other',ownerUserId:'other',status:'pending'},{...base,_id:'linked',status:'pending',newCatReportId:'report'}];
 const h=harness({records:{cat_photos:records}});
 const first=await h.call({action:'listMine',type:'photos',status:'pending'});assert.equal(first.ok,true);assert.equal(first.data.items.length,20);assert.equal(first.data.nextCursor,'offset_20');
 const second=await h.call({action:'listMine',type:'photos',status:'pending',cursor:first.data.nextCursor});assert.equal(second.data.items.length,3);assert.equal(second.data.nextCursor,null);assert.ok([...first.data.items,...second.data.items].every(r=>r.id.startsWith('pending')));
 for(const status of ['bad',{},null])assert.equal((await h.call({action:'listMine',type:'photos',status})).ok,false);
 assert.equal((await h.call({action:'listMine',type:'photos',status:'rejected'})).data.items.length,0);
});
