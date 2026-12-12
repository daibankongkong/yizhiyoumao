const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createStore } = require('./helpers/transaction-store');
const { createAnnouncements } = require('../cloudfunctions/yzym_volunteerGateway/lib/announcements');
const { publicIds, displayedImages } = require('../cloud-shared/announcement-images');
const { PNG } = require('../cloudfunctions/yzym_volunteerGateway/node_modules/pngjs');
const identity = { userId: 'u_' + 'a'.repeat(64), openid: 'test-openid', appid: 'test-app' };
const actor = { _id: identity.userId, _openid: identity.openid, appId: identity.appid, role: 'super_volunteer', status: 'active', deletedAt: null, permissions: [] };
const prefix = 'cloud://example-env.example-bucket/';
const bytes = PNG.sync.write({ width: 2, height: 2, data: Buffer.alloc(16, 255) });
const sessionId = n => 'us_' + String(n).repeat(64);
function harness(count = 1) {
  const sessions = Array.from({ length: count }, (_, i) => ({ _id: sessionId(i + 1), ownerUserId: identity.userId, purpose: 'announcement', status: 'uploaded', deletedAt: null,
    expiresAt: new Date(Date.now() + 100000), sealedFileId: prefix + 'yzym/sealed/' + identity.userId + '/' + sessionId(i + 1) + '/' + 'c'.repeat(32) + '.png', contentHash: crypto.createHash('sha256').update(bytes).digest('hex') }));
  const h = createStore({ users: [actor], upload_sessions: sessions, announcements: [], review_logs: [], contribution_events: [{ _id: 'keep' }] }, identity);
  const files = new Map(), uploaded = [], deleted = []; let downloadHook, uploadHook;
  h.runtime.cloud = {
    async uploadFile({ cloudPath, fileContent }) { const fileID = prefix + cloudPath; files.set(fileID, fileContent); uploaded.push(fileID); if (uploadHook) await uploadHook(); return { fileID }; },
    async deleteFile({ fileList }) { deleted.push(...fileList); fileList.forEach(id => files.delete(id)); }
  };
  const collect = h.runtime.collection;
  h.runtime.collection = name => { if (h.proofReadFailed && name === 'announcements') throw new Error('read unavailable'); return collect(name); };
  const api = createAnnouncements(h.runtime, { async download() { if (downloadHook) await downloadHook(); return bytes; } });
  return Object.assign(h, { files, uploaded, deleted, api, downloadHook(fn) { downloadHook = fn; }, uploadHook(fn) { uploadHook = fn; },
    async call(event, auth = h.auth()) { try { return { ok: true, data: await api.handle(event, auth) }; } catch (error) { return { ok: false, code: error.businessCode || 'INTERNAL_ERROR' }; } } });
}
const publish = patch => ({ action: 'publishAnnouncement', title: ' 校园观察提示 ', body: '请轻声观察校园猫咪。\n记录看到的事实。', summary: '', category: '喂养提示', isPinned: false, safetyConfirmed: true, uploadSessionIds: [sessionId(1)], requestKey: 'announcement_publish_001', ...patch });
test('公告发布原子创建正文、独立公开照片、会话消费与审计，不计照片贡献', async () => {
  const h = harness(3), result = await h.call(publish({ uploadSessionIds: [sessionId(1), sessionId(2), sessionId(3)], isPinned: true, imageFileIds: ['private'], publisherUserId: 'fake', publishedAt: '2000' }));
  assert.equal(result.ok, true); assert.equal(result.data.imageCount, 3); assert.equal(result.data.title, '校园观察提示');
  const row = h.state.announcements[0]; assert.equal(row.publisherUserId, actor._id); assert.equal(row.status, 'published'); assert.equal(row.isPinned, true); assert.equal(row.publishVersion, 1);
  assert.ok(row.publishedAt instanceof Date); assert.equal(publicIds(row).length, 3); assert.equal(h.state.review_logs[0].action, 'publish_announcement');
  assert.ok(h.state.upload_sessions.every(s => s.status === 'consumed' && s.consumedById === row._id)); assert.equal(h.state.contribution_events.length, 1); assert.ok(!('imageFileIds' in result.data));
});
test('纯文字公告可以发布，空白摘要由正文生成，分类和布尔字段严格校验', async () => {
  const h = harness(0), result = await h.call(publish({ uploadSessionIds: [], category: '重要通知' })); assert.equal(result.ok, true); assert.equal(result.data.imageCount, 0); assert.equal(h.uploaded.length, 0);
  assert.equal(h.state.announcements[0].summary, publish().body);
  for (const patch of [{ title: '' }, { body: '' }, { body: 'a'.repeat(10001) }, { category: '支付' }, { isPinned: 'true' }, { safetyConfirmed: false }, { title: { $ne: null } }, { uploadSessionIds: 'private' }, { uploadSessionIds: [sessionId(1), sessionId(1)] }, { uploadSessionIds: [1,2,3,4] }]) assert.equal((await harness().call(publish(patch))).ok, false);
});
test('真实超级志愿者身份必须有效，普通志愿者不能靠伪造权限或前端角色发布', async () => {
  for (const role of ['user', 'volunteer']) { const h = harness(); const auth = h.auth(); h.state.users[0].role = role; h.state.users[0].permissions = ['announcement.publish']; assert.equal((await h.call(publish(), auth)).code, 'FORBIDDEN'); assert.equal(h.uploaded.length, 0); }
  for (const patch of [{ status: 'suspended' }, { deletedAt: new Date() }, { _openid: 'other' }, { appId: 'other' }]) { const h = harness(); const auth = h.auth(); Object.assign(h.state.users[0], patch); assert.equal((await h.call(publish(), auth)).ok, false); }
});
test('其他用户、普通猫咪用途、过期、未核验、已消费照片及封存内容变化全部拒绝', async () => {
  for (const patch of [{ ownerUserId: 'other' }, { purpose: 'cat_photo' }, { expiresAt: new Date(0) }, { status: 'created' }, { status: 'consumed' }, { contentHash: 'bad' }, { contentHash: '0'.repeat(64) }, { sealedFileId: prefix + 'yzym/public/cats/not-owned.png' }]) {
    const h = harness(); Object.assign(h.state.upload_sessions[0], patch); assert.equal((await h.call(publish())).ok, false); assert.equal(h.state.announcements.length, 0); assert.equal(h.uploaded.length, 0);
  }
});
test('下载或创建公开副本后撤权，最终发布仍被拒绝且清理本次无引用图', async () => {
  const beforeCopy = harness(), auth = beforeCopy.auth(); beforeCopy.downloadHook(() => { beforeCopy.state.users[0].role = 'user'; });
  assert.equal((await beforeCopy.call(publish(), auth)).code, 'FORBIDDEN'); assert.equal(beforeCopy.uploaded.length, 0);
  const afterCopy = harness(), stale = afterCopy.auth(); afterCopy.uploadHook(() => { afterCopy.state.users[0].role = 'user'; });
  assert.equal((await afterCopy.call(publish(), stale)).code, 'FORBIDDEN'); assert.equal(afterCopy.state.announcements.length, 0); assert.equal(afterCopy.files.size, 0); assert.equal(afterCopy.state.upload_sessions[0].status, 'uploaded');
});
test('照片信息在准备和提交之间变化不可发布，原封存图从不在失败清理名单内', async () => {
  const h = harness(); h.uploadHook(() => { h.state.upload_sessions[0].contentHash = 'd'.repeat(64); });
  assert.equal((await h.call(publish())).code, 'PUBLISH_CONFLICT'); assert.equal(h.state.announcements.length, 0); assert.ok(h.deleted.every(id => id.includes('/yzym/public/announcements/')));
});
test('并发和网络重试只创建一篇公告，换内容重放拒绝，消费照片不能用于另篇', async () => {
  const h = harness(), results = await Promise.all([h.call(publish()), h.call(publish()), h.call(publish())]); assert.ok(results.every(r => r.ok));
  assert.equal(h.state.announcements.length, 1); assert.equal(h.state.review_logs.length, 1); assert.equal(h.files.size, 1);
  const copies = h.uploaded.length; assert.deepEqual((await h.call(publish())).data, results[0].data); assert.equal(h.uploaded.length, copies);
  assert.equal((await h.call(publish({ title: '另一篇' }))).code, 'REQUEST_KEY_REUSED'); assert.equal((await h.call(publish({ requestKey: 'announcement_publish_002' }))).code, 'UPLOAD_ALREADY_USED');
  h.state.users[0].role = 'user'; assert.equal((await h.call(publish())).code, 'FORBIDDEN');
});
test('最终事务失败不会留下正文、会话消费或审计，已证明无引用副本可清理', async () => {
  const h = harness(); h.uploadHook(() => { h.failNextCommit(); }); assert.equal((await h.call(publish())).code, 'INTERNAL_ERROR');
  assert.equal(h.state.announcements.length, 0); assert.equal(h.state.review_logs.length, 0); assert.equal(h.state.upload_sessions[0].status, 'uploaded'); assert.equal(h.files.size, 0);
});
test('提交成功但回应丢失仍保留公开图并返回已提交结果；证明读取失败时保守保留', async () => {
  const h = harness(), original = h.runtime.db.runTransaction; let loseAck = false;
  h.uploadHook(() => { loseAck = true; }); h.runtime.db.runTransaction = async fn => { const result = await original(fn); if (loseAck) { loseAck = false; throw new Error('lost ack'); } return result; };
  assert.equal((await h.call(publish())).ok, true); assert.equal(h.files.size, 1); assert.equal(h.deleted.length, 0); assert.equal(h.state.announcements.length, 1);
  const unknown = harness();
  unknown.uploadHook(() => { unknown.failNextCommit(); unknown.proofReadFailed = true; });
  assert.equal((await unknown.call(publish())).ok, false); assert.equal(unknown.files.size, 1);
});
test('公开照片只来自本公告的精确路径，保持顺序，拒绝私有、跨公告和不安全链接', async () => {
  const id = 'ann_public', one = prefix + 'yzym/public/announcements/' + id + '/source/' + 'a'.repeat(32) + '.png', two = one.replace('a'.repeat(32), 'b'.repeat(32));
  const row = { _id: id, imageFileIds: [one, two, prefix + 'yzym/sealed/secret.png'] }; assert.deepEqual(publicIds(row), [one, two]);
  assert.equal(publicIds({ _id: 'other', imageFileIds: [one] }).length, 0);
  const cloud = { async getTempFileURL({ fileList }) { return { fileList: fileList.slice().reverse().map(item => ({ fileID: item.fileID, status: 0, tempFileURL: item.fileID === one ? 'https://example.test/one' : 'https://example.test/two' })) }; } };
  assert.deepEqual((await displayedImages(cloud, row)).map(i => i.url), ['https://example.test/one', 'https://example.test/two']);
  for (const url of ['http://example.test/photo', 'https://user:secret@example.test/photo', 'javascript:alert(1)']) assert.equal((await displayedImages({ async getTempFileURL() { return { fileList: [{ fileID: one, status: 0, tempFileURL: url }] }; } }, row)).length, 0);
});
