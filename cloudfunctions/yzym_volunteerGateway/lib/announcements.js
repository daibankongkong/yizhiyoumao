const v = require('./validation');
const { createImages } = require('./private-image');
const { createAnnouncementMaintenance, snapshot: versionSnapshot } = require('./announcement-maintenance');
const PERMISSION = 'announcement.publish';
const CATEGORIES = ['重要通知', '救助动态', '喂养提示', '活动通知'];
function createAnnouncements(runtime, deps = {}) {
  const { db, collection, tableName, policy, fault, requirePermission, asIso } = runtime;
  const images = createImages(runtime, Object.assign({}, deps, { config: Object.assign({}, deps.config, { publicPrefix: 'yzym/public/announcements/' }) }));
  const tc = (tx, name) => tx.collection(tableName(name));
  async function document(name, id) { const r = await collection(name).where({ _id: id }).limit(1).get(); return r.data[0] || null; }
  async function doc(tx, name, id) {
    try { const r = await tc(tx, name).doc(id).get(); return Array.isArray(r.data) ? r.data[0] || null : r.data || null; }
    catch (error) { if (typeof error.errMsg === 'string' && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw error; }
  }
  async function actor(auth, tx) {
    const user = tx ? await doc(tx, 'users', auth.user._id) : await document('users', auth.user._id);
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法发布');
    if (!auth.identity || user._id !== auth.identity.userId || user._id !== auth.user._id || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    if (user.role !== 'super_volunteer') throw fault('FORBIDDEN', '公告仅由超级志愿者发布');
    requirePermission(user, PERMISSION); return user;
  }
  function payload(event) {
    const ids = event.uploadSessionIds === undefined ? [] : event.uploadSessionIds;
    if (!Array.isArray(ids) || ids.length > 3 || new Set(ids).size !== ids.length) throw v.invalid('每篇公告最多3张照片，且不能重复');
    if (event.safetyConfirmed !== true) throw fault('SAFETY_CONFIRMATION_REQUIRED', '请核对公告与照片，并确认可以公开');
    return { title: v.text(event.title, '公告标题', 1, 80), body: v.text(event.body, '公告正文', 1, 10000),
      summary: v.text(event.summary, '公告摘要', 0, 200), category: v.choice(event.category, CATEGORIES, '公告分类'),
      isPinned: v.boolean(event.isPinned, '是否置顶'), uploadSessionIds: ids.map(id => v.identifier(id, '上传会话')), safetyConfirmed: true };
  }
  function session(row, auth) {
    if (!row || row.deletedAt !== null || row.ownerUserId !== auth.user._id) throw fault('UPLOAD_NOT_FOUND', '公告照片不存在或不属于当前账号');
    if (row.purpose !== 'announcement') throw fault('UPLOAD_PURPOSE_MISMATCH', '请使用公告编辑页上传的照片');
    if (row.status === 'consumed') throw fault('UPLOAD_ALREADY_USED', '照片已用于其他记录，请重新上传');
    if (row.status !== 'uploaded' || !/^[a-f0-9]{64}$/.test(row.contentHash || '')) throw fault('UPLOAD_NOT_READY', '请完成照片上传与核验');
    if (!(row.expiresAt instanceof Date) || row.expiresAt.getTime() <= Date.now()) throw fault('UPLOAD_EXPIRED', '照片上传已过期，请重新选择');
    return row;
  }
  function snapshot(row) { return v.fingerprint({ id: row._id, owner: row.ownerUserId, purpose: row.purpose, status: row.status, file: row.sealedFileId, hash: row.contentHash, expiresAt: row.expiresAt }); }
  function matching(record, auth, key, fingerprint) {
    if (!record || record.deletedAt !== null || record.status !== 'published' || record.publisherUserId !== auth.user._id || record.requestKey !== key || record.requestFingerprint !== fingerprint) throw fault('REQUEST_KEY_REUSED', '发布编号已经用于其他内容，请重新核对');
    return record;
  }
  function dto(record) { return { id: record._id, status: record.status, title: record.title, imageCount: record.imageFileIds.length, publishedAt: asIso(record.publishedAt), publishVersion: record.publishVersion }; }
  async function preflight(tx, p, auth, id, key, fingerprint, snapshots) {
    const user = await actor(auth, tx);
    // 撤销角色和发布争用同一用户文档；即使是幂等重试也重新验权。
    await tc(tx, 'users').doc(user._id).update({ data: { lastAnnouncementActionAt: db.serverDate() } });
    const previous = await doc(tx, 'announcements', id);
    if (previous) return { done: true, record: matching(previous, auth, key, fingerprint) };
    const sessions = [];
    for (const uploadId of p.uploadSessionIds) {
      const row = session(await doc(tx, 'upload_sessions', uploadId), auth);
      if (snapshots && snapshots[uploadId] !== snapshot(row)) throw fault('PUBLISH_CONFLICT', '照片核验信息已变化，请重新上传');
      sessions.push(row);
    }
    return { done: false, user, sessions };
  }
  async function publish(event, auth) {
    await actor(auth);
    const p = payload(event), key = v.requestKey(event.requestKey), id = v.id('ann', auth.user._id, key), fingerprint = v.fingerprint(p);
    const initial = await db.runTransaction(tx => preflight(tx, p, auth, id, key, fingerprint));
    if (initial.done) return dto(initial.record);
    const snapshots = Object.fromEntries(initial.sessions.map(row => [row._id, snapshot(row)])), created = [], publicIds = [];
    let attemptedCommit = false;
    try {
      for (const row of initial.sessions) {
        const verified = await images.verified(row.sealedFileId, auth.user._id, row.contentHash);
        await actor(auth); // 下载过程中撤权不能继续创建公开副本。
        publicIds.push(await images.publish(verified, id, row._id, created));
      }
      attemptedCommit = true;
      const record = await db.runTransaction(async tx => {
        const current = await preflight(tx, p, auth, id, key, fingerprint, snapshots);
        if (current.done) return current.record;
        await images.commit(tx, publicIds);
        const base = { schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null };
        const record = Object.assign({}, base, { _id: id, title: p.title, body: p.body, summary: p.summary || p.body.slice(0, 120), category: p.category,
          isPinned: p.isPinned, imageFileIds: publicIds, uploadSessionIds: p.uploadSessionIds, status: 'published', publishedAt: db.serverDate(),
          publisherUserId: current.user._id, lastEditorUserId: current.user._id, publishVersion: 1, requestKey: key, requestFingerprint: fingerprint, safetyStatus: 'publisher_confirmed' });
        await tc(tx, 'announcements').add({ data: record });
        for (const row of current.sessions) await tc(tx, 'upload_sessions').doc(row._id).update({ data: { status: 'consumed', consumedByType: 'announcement', consumedById: id, updatedAt: db.serverDate() } });
        await tc(tx, 'review_logs').add({ data: Object.assign({}, base, { _id: v.id('apub', current.user._id, key), targetType: 'announcement', targetId: id, ownerUserId: null,
          action: 'publish_announcement', requestAction: 'publishAnnouncement', operatorUserId: current.user._id, operatorRole: current.user.role,
          reason: '发布校园公告', changedFields: ['title', 'body', 'category', 'isPinned', 'imageFileIds', 'status'], before: {},
          fromStatus: null, toStatus: 'published', version: 1, requestKey: key, requestFingerprint: fingerprint, operatedAt: db.serverDate(), after: versionSnapshot(record) }) });
        return record;
      });
      await images.cleanup(created.filter(file => !record.imageFileIds.includes(file)));
      return dto(record);
    } catch (error) {
      if (!attemptedCommit) { await images.cleanup(created); throw error; }
      // 提交回应丢失时，先核对持久记录与会话。无法证明结果时保留副本，防止删掉已公开图。
      try {
        const saved = await document('announcements', id);
        if (saved) {
          matching(saved, auth, key, fingerprint);
          await actor(auth);
          await images.cleanup(created.filter(file => !saved.imageFileIds.includes(file)));
          return dto(saved);
        }
        const current = await Promise.all(p.uploadSessionIds.map(uploadId => document('upload_sessions', uploadId)));
        if (current.every(row => row && row.status === 'uploaded' && snapshots[row._id] === snapshot(row))) await images.cleanup(created);
      } catch (_) { /* 结果不明，留给重试和后续孤立文件清理。 */ }
      throw error;
    }
  }
  const maintenance = createAnnouncementMaintenance(runtime, { actor, document, doc, session, sessionSnapshot: snapshot, images, payload, dto });
  return { supports: action => action === 'publishAnnouncement' || maintenance.supports(action), handle: (event, auth) => event.action === 'publishAnnouncement' ? publish(event, auth) : maintenance.handle(event, auth) };
}
module.exports = { createAnnouncements, CATEGORIES };
