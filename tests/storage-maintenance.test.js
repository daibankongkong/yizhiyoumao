const test = require('node:test'), assert = require('node:assert/strict');
const { createStore } = require('./helpers/transaction-store');
const ledger = require('../cloud-shared/storage-ledger');
const { createStorageMaintenance } = require('../cloudfunctions/yzym_volunteerGateway/lib/storage-maintenance');
const { createImages } = require('../cloudfunctions/yzym_volunteerGateway/lib/private-image');
const user = { _id: 'u_' + 'a'.repeat(64), _openid: 'test-openid', appId: 'wx0000000000000000', role: 'super_volunteer', status: 'active', deletedAt: null };
const identity = { userId: user._id, openid: user._openid, appid: user.appId };
const id = 'us_' + 'b'.repeat(64), old = new Date(Date.now() - 3 * ledger.GRACE_MS);
const sealed = ledger.ROOT + 'yzym/sealed/' + user._id + '/' + id + '/' + 'c'.repeat(32) + '.png';
const publicFile = ledger.ROOT + 'yzym/public/cats/cat_one/photo_one/' + 'd'.repeat(32) + '.png';
function session(patch = {}) { return { _id: id, ownerUserId: user._id, deletedAt: null, status: 'uploaded', purpose: 'cat_photo', expiresAt: old, sealedFileId: sealed, cloudPath: 'yzym/pending/' + user._id + '/' + id + '/' + 'e'.repeat(32) + '.upload', verificationLeaseUntil: null, ...patch }; }
function harness(patch = {}, extra = {}) {
  const empty = Object.fromEntries(require('../cloud-shared/collections').LOGICAL_NAMES.map(n => [n, []]));
  const h = createStore({ ...empty, users: [user], upload_sessions: [session(patch)], review_logs: [], ...extra }, identity), deletions = [];
  h.runtime.cloud = { deleteFile: async ({ fileList }) => { deletions.push(...fileList); return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) }; } };
  const api = createStorageMaintenance(h.runtime);
  return Object.assign(h, { api, deletions, call: (action, payload = {}) => api.handle({ ...payload, action }, h.auth()) });
}
async function candidate(h, kind) { return (await h.call('storageCleanupPreview')).items.find(r => r.kind === kind); }
const payload = row => ({ sessionId: row.sessionId, fileKey: row.fileKey, planFingerprint: row.planFingerprint, safetyConfirmed: true, requestKey: 'test_cleanup_' + row.fileKey });
test('清理预览完全只读、字段白名单，不返回原图地址、用户身份和临时链接', async () => {
  const h = harness(), before = structuredClone(h.state), r = await h.call('storageCleanupPreview'); assert.equal(r.items.length, 2); assert.deepEqual(h.state, before); assert.equal(h.deletions.length, 0);
  const text = JSON.stringify(r); for (const hidden of [ledger.ROOT, user._id, user._openid, 'sealedFileId', 'fileId']) assert.ok(!text.includes(hidden)); assert.equal(r.graceHours, 24);
});
test('仅真实超级志愿者可预览或清理，身份不符和事务前撤权拒绝', async () => {
  for (const patch of [{ role: 'user' }, { role: 'volunteer', permissions: ['photo.review'] }, { status: 'suspended' }, { _openid: 'other' }]) { const h = harness(); Object.assign(h.state.users[0], patch); await assert.rejects(h.call('storageCleanupPreview')); assert.equal(h.deletions.length, 0); }
  const h = harness(), p = payload(await candidate(h, 'sealed')); h.beforeNextTransaction(state => { state.users[0].role = 'user'; }); await assert.rejects(h.call('storageCleanupExecute', p), e => e.businessCode === 'FORBIDDEN'); assert.equal(h.deletions.length, 0);
});
test('业务记录包含任意审核状态的原图和公开引用都保留，包括软删除与嵌套字段', async () => {
  for (const extra of [{ cat_photos: [{ status: 'pending', privateFileId: sealed }] }, { observations: [{ status: 'rejected', privatePhotoFileIds: [sealed] }] }, { announcements: [{ status: 'withdrawn', history: { original: sealed } }] }, { cat_photos: [{ deletedAt: new Date(), privateFileId: sealed }] }, { ai_results: [{ uploadSessionId: id }] }]) {
    const h = harness({}, extra), r = await h.call('storageCleanupPreview'); assert.equal(r.items.filter(x => x.kind === 'sealed').length, 0); assert.equal(r.counts.referenced, 1);
  }
});
test('24小时缓冲、未过期、核验租约、消费原图与已提交公开副本都保留', async () => {
  for (const patch of [{ expiresAt: new Date() }, { verificationLeaseUntil: new Date(Date.now() + 10000) }, { status: 'unknown' }]) assert.equal((await harness(patch).call('storageCleanupPreview')).items.length, 0);
  const consumed = harness({ status: 'consumed', consumedById: 'photo_one' }); const r = await consumed.call('storageCleanupPreview'); assert.equal(r.items.filter(x => x.kind === 'sealed').length, 0); assert.equal(r.counts.retained_original, 1);
  const committed = harness({ generatedFiles: [{ key: ledger.hash(publicFile), fileId: publicFile, kind: 'public_cat', leaseUntil: old, committed: true }] }); assert.equal((await committed.call('storageCleanupPreview')).counts.committed_copy, 1);
});
test('范围与路径校验拒绝外国环境、伪造登记、封面地图和目录穿越', async () => {
  const invalid = [publicFile.replace('example-env.', 'other.'), ledger.ROOT + 'yzym/public/maps/map_one/v1.jpg', sealed + '?secret=1', ledger.ROOT + 'yzym/sealed/../../private.png'];
  for (const file of invalid) { const h = harness({ cloudPath: '../file', sealedFileId: file, generatedFiles: [{ key: ledger.hash(file), fileId: file, kind: 'public_cat', leaseUntil: old, committed: false }] }); assert.equal((await h.call('storageCleanupPreview')).items.length, 0); }
  const h = harness({}, { cats: [{ coverFileId: sealed }] }); assert.equal((await h.call('storageCleanupPreview')).counts.referenced, 1);
});
test('每次仅删除预览匹配的一份文件，审计可回读、同请求重放不重复删除', async () => {
  const h = harness(), p = payload(await candidate(h, 'sealed')); const r = await h.call('storageCleanupExecute', p); assert.equal(r.status, 'complete'); assert.equal(r.verified, true); assert.deepEqual(h.deletions, [sealed]); assert.equal(h.state.upload_sessions[0].status, 'expired'); assert.equal(h.state.review_logs.length, 1);
  assert.equal((await h.call('storageCleanupResult', p)).status, 'complete'); assert.equal((await h.call('storageCleanupExecute', p)).status, 'complete'); assert.equal(h.deletions.length, 1);
  await assert.rejects(h.call('storageCleanupExecute', { ...p, fileKey: '1'.repeat(64) }), e => e.businessCode === 'REQUEST_KEY_REUSED');
});
test('预览后新增引用、改动登记或取消确认均拒绝删除', async () => {
  const h = harness(), p = payload(await candidate(h, 'sealed')); h.state.cat_photos = [{ privateFileId: sealed }]; await assert.rejects(h.call('storageCleanupExecute', p), e => e.businessCode === 'STORAGE_PLAN_CHANGED'); assert.equal(h.deletions.length, 0);
  const changed = harness(), p2 = payload(await candidate(changed, 'sealed')); changed.state.upload_sessions[0].expiresAt = new Date(); await assert.rejects(changed.call('storageCleanupExecute', p2));
  await assert.rejects(changed.call('storageCleanupExecute', { ...p2, safetyConfirmed: false }), e => e.businessCode === 'SAFETY_CONFIRMATION_REQUIRED');
});
test('领取审计事务失败不调用存储删除；删除故障保留pending并允许原请求重试', async () => {
  const rollback = harness(), p = payload(await candidate(rollback, 'sealed')); rollback.failNextCommit(); await assert.rejects(rollback.call('storageCleanupExecute', p)); assert.equal(rollback.deletions.length, 0); assert.equal(rollback.state.review_logs.length, 0);
  const h = harness(), q = payload(await candidate(h, 'sealed')); let fail = true; h.runtime.cloud.deleteFile = async ({ fileList }) => { h.deletions.push(...fileList); if (fail) throw new Error('timeout'); return { fileList: fileList.map(fileID => ({ fileID, status: 0 })) }; };
  assert.equal((await h.call('storageCleanupExecute', q)).status, 'pending'); assert.equal((await h.call('storageCleanupResult', q)).status, 'pending'); fail = false; assert.equal((await h.call('storageCleanupExecute', q)).status, 'complete'); assert.equal(h.state.review_logs.length, 1);
});
test('签发陌生成功文件或错误删除状态不确认清理，引用扫描超限停止', async () => {
  const h = harness(), p = payload(await candidate(h, 'sealed')); h.runtime.cloud.deleteFile = async () => ({ fileList: [{ fileID: 'foreign', status: 0 }, { fileID: sealed, status: '0' }] }); assert.equal((await h.call('storageCleanupExecute', p)).status, 'pending');
  const large = harness({}, { cats: Array.from({ length: 301 }, (_, i) => ({ _id: 'cat_' + i })) }); await assert.rejects(large.call('storageCleanupPreview'), e => e.businessCode === 'STORAGE_SCAN_LIMIT'); assert.equal(large.deletions.length, 0);
});
test('领取后再发现引用会标记blocked并保留文件', async () => {
  const h = harness(), p = payload(await candidate(h, 'sealed')), original = h.runtime.cloud.deleteFile; let calls = 0;
  const oldCollection = h.runtime.collection; h.runtime.collection = name => { const c = oldCollection(name); if (name !== 'cats') return c; const originalSkip = c.skip; c.skip = n => { const q = originalSkip(n), get = q.limit; q.limit = value => { const bounded = get(value), oldGet = bounded.get; bounded.get = async () => { calls++; if (calls === 2) h.state.cats.push({ coverFileId: sealed }); return oldGet(); }; return bounded; }; return q; }; return c; };
  // 工厂捕获引用扫描用的collection。
  h.api = createStorageMaintenance(h.runtime); await assert.rejects(h.api.handle({ ...p, action: 'storageCleanupExecute' }, h.auth()), e => e.businessCode === 'STORAGE_PLAN_CHANGED'); assert.equal(h.deletions.length, 0); assert.equal(h.state.review_logs[0].toStatus, 'blocked'); assert.equal(h.runtime.cloud.deleteFile, original);
});
test('副本登记先于上传，业务事务提交登记；已领取副本不能再建立引用', async () => {
  const h = harness({ status: 'consumed', consumedById: 'photo_one', generatedFiles: [] }), l = ledger.createStorageLedger(h.runtime); h.runtime.storageLedger = l;
  let uploaded = false; h.runtime.cloud.uploadFile = async ({ cloudPath }) => { assert.equal(h.state.upload_sessions[0].generatedFiles.length, 1); uploaded = true; return { fileID: ledger.ROOT + cloudPath }; };
  const images = createImages(h.runtime, { download: async () => Buffer.alloc(25), image: { normalize: bytes => ({ bytes, extension: 'png' }) } });
  const verified = await images.verified(sealed, user._id), files = []; const file = await images.publish(verified, 'cat_one', 'photo_one', files); assert.equal(uploaded, true); assert.equal(verified.sessionId, id);
  await h.runtime.db.runTransaction(tx => images.commit(tx, files)); assert.equal(h.state.upload_sessions[0].generatedFiles[0].committed, true);
  const row = h.state.upload_sessions[0]; row.generatedFiles[0].committed = false; row.generatedFiles[0].leaseUntil = old;
  h.runtime.cloud.deleteFile = async () => { throw new Error('timeout'); }; const plan = await candidate(h, 'public_cat'); assert.equal(plan.fileKey, ledger.hash(file)); await h.call('storageCleanupExecute', payload(plan)); await assert.rejects(h.runtime.db.runTransaction(tx => images.commit(tx, files)), e => e.businessCode === 'STORAGE_REFERENCE_UNVERIFIED');
});
test('登记失败不上传，短租约保护未完成副本，孤立副本只限登记路径', async () => {
  const h = harness({ generatedFiles: [] }), l = ledger.createStorageLedger(h.runtime); await l.track(id, publicFile); assert.equal((await h.call('storageCleanupPreview')).items.filter(r => r.kind === 'public_cat').length, 0); h.state.upload_sessions[0].generatedFiles[0].leaseUntil = old; assert.equal((await candidate(h, 'public_cat')).fileKey, ledger.hash(publicFile));
  await assert.rejects(l.track(id, ledger.ROOT + 'yzym/public/maps/map_one/v1.jpg')); h.state.upload_sessions[0].status = 'expired'; await assert.rejects(l.track(id, publicFile.replace('d'.repeat(32), 'f'.repeat(32))));
});
