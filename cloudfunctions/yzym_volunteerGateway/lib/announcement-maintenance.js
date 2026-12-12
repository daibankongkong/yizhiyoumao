const v = require('./validation');
const media = require('./announcement-images');
const ACTIONS = ['listAnnouncementsForMaintenance', 'getAnnouncementForMaintenance', 'announcementHistory', 'editAnnouncement', 'confirmAnnouncementEdit', 'withdrawAnnouncement', 'cleanupAnnouncementPhotos'];
const PENDING_LIMIT = 30;
function snapshot(row) {
  const result = {};
  for (const key of ['title', 'body', 'summary', 'category', 'isPinned', 'status', 'publishVersion', 'imageFileIds', 'uploadSessionIds']) result[key] = row[key] === undefined ? null : row[key];
  return result;
}
function createAnnouncementMaintenance(runtime, helpers) {
  const { db, collection, tableName, fault, asIso, cloud } = runtime;
  const { actor, document, doc, session, sessionSnapshot, images, payload: publishPayload, dto } = helpers;
  const tc = (tx, name) => tx.collection(tableName(name));
  function available(row) { if (!row || row.deletedAt !== null || !['published', 'withdrawn'].includes(row.status)) throw fault('NOT_FOUND', '公告不存在或不可维护'); return row; }
  function version(row) { if (!Number.isInteger(row.publishVersion) || row.publishVersion < 1 || row.publishVersion >= 1000000) throw fault('INVALID_STATE', '公告版本需要核对'); return row.publishVersion; }
  function queued(row) {
    return [...new Set((Array.isArray(row.obsoletePublicFileIds) ? row.obsoletePublicFileIds : []).filter(id => media.publicIds({ _id: row._id, imageFileIds: [id] }).length === 1))];
  }
  function summary(row) { return Object.assign(dto(row), { publishVersion: version(row), category: row.category, isPinned: row.isPinned === true, updatedAt: asIso(row.updatedAt), photoCleanupPending: queued(row).length > 0 }); }
  function safeSnapshot(row) { if (!row || typeof row !== 'object') return null; const result = {}; for (const key of ['title', 'body', 'summary', 'category', 'isPinned', 'status', 'publishVersion']) if (row[key] !== undefined) result[key] = row[key]; result.imageCount = Array.isArray(row.imageFileIds) ? row.imageFileIds.length : Number(row.imageCount) || 0; return result; }
  async function list(event, auth) {
    await actor(auth); const status = v.choice(event.status || 'published', ['published', 'withdrawn'], '公告状态'), skip = v.offset(event.cursor);
    const r = await collection('announcements').where({ status, deletedAt: null }).orderBy('isPinned', 'desc').orderBy('publishedAt', 'desc').skip(skip).limit(21).get();
    await actor(auth); return { items: r.data.slice(0, 20).map(summary), nextCursor: r.data.length > 20 ? 'offset_' + (skip + 20) : null };
  }
  async function get(event, auth) {
    await actor(auth); const id = v.identifier(event.id), row = available(await document('announcements', id));
    const photos = row.status === 'published' ? await media.displayedImages(cloud, row, true) : [];
    const current = available(await document('announcements', id)); await actor(auth);
    if (version(current) !== version(row)) throw fault('VERSION_CONFLICT', '公告已更新，请重新读取');
    return Object.assign(summary(row), { body: row.body || '', summary: row.summary || '', photos, imagesUnavailable: row.status === 'published' && photos.length !== media.publicIds(row).length });
  }
  async function history(event, auth) {
    await actor(auth); const id = v.identifier(event.id), skip = v.offset(event.cursor); available(await document('announcements', id));
    const r = await collection('review_logs').where({ targetType: 'announcement', targetId: id, deletedAt: null }).orderBy('operatedAt', 'desc').skip(skip).limit(11).get();
    await actor(auth); return { items: r.data.slice(0, 10).map(row => ({ id: row._id, version: row.version, action: row.action, reason: row.reason || '', operatedAt: asIso(row.operatedAt), before: safeSnapshot(row.before), after: safeSnapshot(row.after) })), nextCursor: r.data.length > 10 ? 'offset_' + (skip + 10) : null };
  }
  function photoSelection(value) {
    if (!Array.isArray(value) || value.length > 3) throw v.invalid('公告照片最多3张');
    const result = value.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw v.invalid('公告照片选择无效');
      if (item.kind === 'existing' && typeof item.key === 'string' && /^[a-f0-9]{64}$/.test(item.key)) return { kind: 'existing', key: item.key };
      if (item.kind === 'upload') return { kind: 'upload', uploadSessionId: v.identifier(item.uploadSessionId, '上传会话') };
      throw v.invalid('公告照片选择无效');
    });
    if (new Set(result.map(p => p.kind + ':' + (p.key || p.uploadSessionId))).size !== result.length) throw v.invalid('照片不能重复');
    return result;
  }
  function mutation(event) {
    const p = { id: v.identifier(event.id), expectedVersion: v.version(event.expectedVersion), reason: v.text(event.reason, '维护说明', 1, 500), action: event.action };
    if (event.safetyConfirmed !== true) throw fault('SAFETY_CONFIRMATION_REQUIRED', '请确认本次公告操作');
    if (event.action === 'editAnnouncement') {
      const clean = publishPayload(Object.assign({}, event, { uploadSessionIds: [] }));
      Object.assign(p, { title: clean.title, body: clean.body, summary: clean.summary || clean.body.slice(0, 120), category: clean.category, isPinned: clean.isPinned, photos: photoSelection(event.photos) });
    }
    return p;
  }
  async function preflight(tx, p, auth, key, fingerprint, sealedSnapshots) {
    const user = await actor(auth, tx); await tc(tx, 'users').doc(user._id).update({ data: { lastAnnouncementActionAt: db.serverDate() } });
    const logId = v.id('annm', user._id, key), log = await doc(tx, 'review_logs', logId);
    if (log) {
      if (log.deletedAt !== null || log.operatorUserId !== user._id || log.requestAction !== p.action || log.requestFingerprint !== fingerprint || log.targetId !== p.id || !log.result) throw fault('REQUEST_KEY_REUSED', '操作编号已经用于其他内容');
      return { done: true, result: log.result, logId };
    }
    const row = available(await doc(tx, 'announcements', p.id));
    if (version(row) !== p.expectedVersion) throw fault('VERSION_CONFLICT', '公告已更新，请重新读取后核对');
    if (row.status !== 'published') throw fault('ANNOUNCEMENT_WITHDRAWN', '公告已经撤回，不能再次编辑或撤回');
    const sessions = [], existing = media.publicIds(row);
    for (const photo of p.photos || []) {
      if (photo.kind === 'existing') { if (!existing.some(file => v.hash(file) === photo.key)) throw fault('INVALID_PHOTO_SELECTION', '保留照片必须属于当前公告版本'); }
      else { const upload = session(await doc(tx, 'upload_sessions', photo.uploadSessionId), auth); if (sealedSnapshots && sealedSnapshots[upload._id] !== sessionSnapshot(upload)) throw fault('PUBLISH_CONFLICT', '照片核验信息已变化，请重新上传'); sessions.push(upload); }
    }
    if (p.action === 'editAnnouncement' && queued(row).length > PENDING_LIMIT) throw fault('PHOTO_CLEANUP_PENDING', '请先完成旧照片清理，再编辑');
    return { done: false, row, user, sessions, logId };
  }
  async function cleanup(id) {
    // 公告旧副本不能再进入保留照片白名单，随机新副本路径不会复用；只清理已提交的队列。
    let row;
    try { row = available(await document('announcements', id)); } catch (_) { return { pending: 1, unconfirmed: true }; }
    const files = queued(row).filter(file => !(row.imageFileIds || []).includes(file));
    if (!files.length) return { pending: queued(row).length };
    const succeeded = [];
    try { const r = await cloud.deleteFile({ fileList: files }); for (const entry of r.fileList || []) if (files.includes(entry.fileID) && entry.status === 0) succeeded.push(entry.fileID); } catch (_) { /* 保留队列，允许重试，不把业务操作误报为失败。 */ }
    try {
      return await db.runTransaction(async tx => {
        const current = available(await doc(tx, 'announcements', id));
        const remaining = queued(current).filter(file => !succeeded.includes(file));
        await tc(tx, 'announcements').doc(id).update({ data: { obsoletePublicFileIds: remaining, photoCleanupStatus: remaining.length ? 'pending' : 'complete', lastPhotoCleanupAt: db.serverDate() } });
        return { pending: remaining.length };
      });
    } catch (_) { return { pending: files.length }; }
  }
  async function mutate(event, auth) {
    await actor(auth); const p = mutation(event), key = v.requestKey(event.requestKey), fingerprint = v.fingerprint(p);
    const initial = await db.runTransaction(tx => preflight(tx, p, auth, key, fingerprint));
    if (initial.done) { const state = await cleanup(p.id); return Object.assign({}, initial.result, { photoCleanupPending: state.pending > 0 }); }
    const snapshots = Object.fromEntries(initial.sessions.map(s => [s._id, sessionSnapshot(s)])), created = [], newFiles = {};
    let attemptedCommit = false, committed = false, result;
    try {
      for (const s of initial.sessions) { const verified = await images.verified(s.sealedFileId, auth.user._id, s.contentHash); await actor(auth); newFiles[s._id] = await images.publish(verified, p.id, s._id, created); }
      attemptedCommit = true;
      result = await db.runTransaction(async tx => {
        const current = await preflight(tx, p, auth, key, fingerprint, snapshots); if (current.done) return current.result;
        await images.commit(tx, Object.values(newFiles));
        const before = snapshot(current.row), existing = media.publicIds(current.row);
        const fileIds = p.action === 'withdrawAnnouncement' ? [] : p.photos.map(photo => photo.kind === 'upload' ? newFiles[photo.uploadSessionId] : existing.find(file => v.hash(file) === photo.key));
        const patch = p.action === 'withdrawAnnouncement' ? { status: 'withdrawn', isPinned: false, imageFileIds: [], withdrawnAt: db.serverDate(), withdrawnByUserId: current.user._id, withdrawalReason: p.reason } : { title: p.title, body: p.body, summary: p.summary, category: p.category, isPinned: p.isPinned, imageFileIds: fileIds };
        const changedFields = Object.keys(patch).filter(k => JSON.stringify(current.row[k]) !== JSON.stringify(patch[k]));
        if (!changedFields.length) throw fault('NO_CHANGE', '公告内容没有变化');
        const obsolete = [...new Set(queued(current.row).concat(existing.filter(file => !fileIds.includes(file))))];
        const updated = Object.assign({}, current.row, patch, { publishVersion: version(current.row) + 1, lastEditorUserId: current.user._id, updatedAt: db.serverDate(),
          uploadSessionIds: [...new Set((current.row.uploadSessionIds || []).concat(current.sessions.map(s => s._id)))], obsoletePublicFileIds: obsolete, photoCleanupStatus: obsolete.length ? 'pending' : 'none' });
        await tc(tx, 'announcements').doc(p.id).update({ data: Object.assign({}, patch, { publishVersion: updated.publishVersion, lastEditorUserId: updated.lastEditorUserId, updatedAt: updated.updatedAt, uploadSessionIds: updated.uploadSessionIds, obsoletePublicFileIds: obsolete, photoCleanupStatus: updated.photoCleanupStatus }) });
        for (const s of current.sessions) await tc(tx, 'upload_sessions').doc(s._id).update({ data: { status: 'consumed', consumedByType: 'announcement', consumedById: p.id, updatedAt: db.serverDate() } });
        const result = Object.assign(summary(updated), { reviewLogId: current.logId });
        await tc(tx, 'review_logs').add({ data: { _id: current.logId, schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null, targetType: 'announcement', targetId: p.id, ownerUserId: null,
          action: p.action === 'editAnnouncement' ? 'edit_announcement' : 'withdraw_announcement', requestAction: p.action, operatorUserId: current.user._id, operatorRole: current.user.role, reason: p.reason,
          before, after: snapshot(updated), changedFields, fromStatus: current.row.status, toStatus: updated.status, version: updated.publishVersion, operatedAt: db.serverDate(), requestKey: key, requestFingerprint: fingerprint, result } });
        return result;
      }); committed = true;
    } catch (error) {
      if (!attemptedCommit) { await images.cleanup(created); throw error; }
      try {
        const log = await document('review_logs', initial.logId);
        if (log && log.requestFingerprint === fingerprint && log.requestAction === p.action && log.targetId === p.id && log.operatorUserId === auth.user._id && log.result) { await actor(auth); result = log.result; committed = true; }
        else if (!log) { const current = await document('announcements', p.id); if (current && version(current) === p.expectedVersion && current.status === 'published') await images.cleanup(created); }
      } catch (_) { /* 提交结果不明时，保留可能被引用的新图。 */ }
      if (!committed) throw error;
    }
    // 并发同请求产生的额外副本不是审计中实际提交的照片，核对后清理。
    const log = await document('review_logs', initial.logId).catch(() => null);
    if (log && log.after && Array.isArray(log.after.imageFileIds)) await images.cleanup(created.filter(file => !log.after.imageFileIds.includes(file)));
    const state = await cleanup(p.id); return Object.assign({}, result, { photoCleanupPending: state.pending > 0 });
  }
  async function confirmEdit(event, auth) {
    await actor(auth);
    const p = mutation(Object.assign({}, event, { action: 'editAnnouncement' })), key = v.requestKey(event.requestKey);
    const logId = v.id('annm', auth.user._id, key), log = await document('review_logs', logId);
    if (!log) throw fault('SAVE_NOT_CONFIRMED', '尚未找到这次修改的已提交记录，可以重新保存原草稿');
    if (log.deletedAt !== null || log.operatorUserId !== auth.user._id || log.targetId !== p.id || log.requestAction !== 'editAnnouncement' || log.action !== 'edit_announcement' || log.requestFingerprint !== v.fingerprint(p) || log.version !== p.expectedVersion + 1 || !log.result || log.result.id !== p.id || log.result.reviewLogId !== logId || log.result.publishVersion !== log.version)
      throw fault('SAVE_RECEIPT_MISMATCH', '保存回执与这次修改不一致，请保留草稿并核对记录');
    if (event.reviewLogId !== undefined && event.reviewLogId !== logId) throw fault('SAVE_RECEIPT_MISMATCH', '保存回执编号不一致');
    const current = available(await document('announcements', p.id)); await actor(auth);
    if (version(current) < log.version) throw fault('SAVE_RECEIPT_MISMATCH', '公告版本与保存记录不一致');
    return Object.assign({}, log.result, { verified: true, latestVersion: version(current), latestStatus: current.status, latestChanged: version(current) !== log.version || current.status !== 'published', photoCleanupPending: queued(current).length > 0 });
  }
  return { supports: action => ACTIONS.includes(action), async handle(event, auth) {
    if (event.action === 'listAnnouncementsForMaintenance') return list(event, auth);
    if (event.action === 'getAnnouncementForMaintenance') return get(event, auth);
    if (event.action === 'announcementHistory') return history(event, auth);
    if (event.action === 'confirmAnnouncementEdit') return confirmEdit(event, auth);
    if (event.action === 'cleanupAnnouncementPhotos') { await actor(auth); const id = v.identifier(event.id); available(await document('announcements', id)); const result = await cleanup(id); await actor(auth); return { id, photoCleanupPending: result.pending > 0 }; }
    return mutate(event, auth);
  } };
}
module.exports = { createAnnouncementMaintenance, snapshot };
