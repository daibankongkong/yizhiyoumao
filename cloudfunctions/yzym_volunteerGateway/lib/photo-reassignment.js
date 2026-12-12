const v = require('./validation');
const { createImages } = require('./private-image');
const { validFile, obsoleteFiles } = require('./photo-files');
const ACTIONS = ['reassignPhoto', 'confirmPhotoReassignment', 'cleanupReassignedPhoto'];
function createPhotoReassignment(runtime, deps = {}) {
  const { db, collection, tableName, policy, fault, requirePermission, cloud } = runtime;
  const images = createImages(runtime, deps);
  const tc = (tx, name) => tx.collection(tableName(name));
  async function doc(name, id, tx) {
    if (!tx) { const r = await collection(name).where({ _id: id }).limit(1).get(); return r.data[0] || null; }
    try { const r = await tc(tx, name).doc(id).get(); return Array.isArray(r.data) ? r.data[0] || null : r.data || null; }
    catch (e) { if (typeof e.errMsg === 'string' && e.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw e; }
  }
  async function actor(auth, tx) {
    const user = await doc('users', auth.user._id, tx);
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (!auth.identity || user._id !== auth.identity.userId || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    if (!policy.isVolunteer(user)) throw fault('FORBIDDEN', '需要志愿者权限');
    requirePermission(user, 'photo.review'); return user;
  }
  function payload(event) {
    if (event.safetyConfirmed !== true) throw fault('SAFETY_CONFIRMATION_REQUIRED', '请核对照片和目标猫咪，并确认调整');
    return { id: v.identifier(event.id, '照片编号'), targetCatId: v.identifier(event.targetCatId, '目标猫咪'), expectedVersion: v.version(event.expectedVersion),
      reason: v.text(event.reason, '调整原因', 1, 500), requestKey: v.requestKey(event.requestKey), safetyConfirmed: true };
  }
  const version = row => v.version(row.reviewVersion === undefined ? 0 : row.reviewVersion);
  function available(row) {
    if (!row || row.deletedAt !== null || row.status !== 'approved') throw fault('CONTENT_UNAVAILABLE', '只有已通过且未撤回的照片可以调整归属');
    return row;
  }
  function matches(log, p, auth) {
    return log && log.deletedAt === null && log.action === 'reassign_photo' && log.targetType === 'photo' && log.targetId === p.id &&
      log.operatorUserId === auth.user._id && log.requestFingerprint === v.fingerprint(p) && log.version === p.expectedVersion + 1 &&
      log.result && log.result.id === p.id && log.result.catId === p.targetCatId && log.result.reviewVersion === log.version;
  }
  const snapshot = row => v.fingerprint({ catId: row.catId, owner: row.ownerUserId, version: version(row), fileHash: row.fileHash, privateFileId: row.privateFileId,
    publicFileId: row.publicFileId, thumbnailFileId: row.thumbnailFileId, newCatReportId: row.newCatReportId, isValidContribution: row.isValidContribution,
    obsoletePublicFileIds: row.obsoletePublicFileIds || [], photoStorageHistory: row.photoStorageHistory || [] });
  async function preflight(tx, p, auth, logId, expectedSnapshot) {
    const user = await actor(auth, tx);
    // 与权限撤销写同一账号，避免并发撤权仍提交。
    await tc(tx, 'users').doc(user._id).update({ data: { lastContentActionAt: db.serverDate() } });
    const old = await doc('review_logs', logId, tx);
    if (old) { if (!matches(old, p, auth) || old.result.reviewLogId !== logId) throw fault('REQUEST_KEY_REUSED', '操作编号已用于其他内容'); return { done: true, result: old.result }; }
    const photo = available(await doc('cat_photos', p.id, tx));
    if (version(photo) !== p.expectedVersion || (expectedSnapshot && snapshot(photo) !== expectedSnapshot)) throw fault('VERSION_CONFLICT', '照片已经变化，请重新读取后调整');
    if (photo.catId === p.targetCatId) throw v.invalid('请选择另一只猫咪');
    const target = await doc('cats', p.targetCatId, tx);
    if (!target || target.deletedAt !== null || target.visibility !== 'published') throw fault('CAT_NOT_AVAILABLE', '目标猫咪档案尚未公开或已撤回');
    const files = [...new Set([photo.publicFileId, photo.thumbnailFileId].filter(Boolean))];
    if (!files.length || files.some(file => !validFile(file, photo))) throw fault('INVALID_PUBLIC_REFERENCE', '当前公开照片归属需要核对');
    if (!/^[a-f0-9]{64}$/.test(photo.fileHash || '')) throw fault('IMAGE_CHANGED', '封存照片指纹需要核对');
    if (photo.photoStorageHistory && !Array.isArray(photo.photoStorageHistory)) throw fault('INVALID_PUBLIC_REFERENCE', '照片调整历史需要核对');
    if ((photo.photoStorageHistory || []).length >= 100) throw fault('STORAGE_LEDGER_FULL', '照片调整记录较多，请先联系超级志愿者维护');
    return { done: false, user, photo, target, files, snapshot: snapshot(photo) };
  }
  async function updateReferences(tx, photo, targetId, files, userId, logId) {
    const oldCat = await doc('cats', photo.catId, tx);
    if (oldCat && oldCat.deletedAt === null) {
      const patch = { updatedAt: db.serverDate(), updatedBy: userId, lastPublicContentActionAt: db.serverDate() };
      if (oldCat.coverPhotoId === photo._id || files.includes(oldCat.coverFileId)) Object.assign(patch,
        { coverPhotoId: null, coverFileId: '', profileVersion: v.version(oldCat.profileVersion === undefined ? 0 : oldCat.profileVersion) + 1 });
      await tc(tx, 'cats').doc(oldCat._id).update({ data: patch });
    }
    // 不替换目标封面、不改历史出现时间；只迁移这张照片的自动相册事件。
    await tc(tx, 'cats').doc(targetId).update({ data: { updatedAt: db.serverDate(), updatedBy: userId, lastPublicContentActionAt: db.serverDate() } });
    const eventId = 'tl_' + v.hash('photo:' + photo._id + ':new_photo'), event = await doc('cat_timeline', eventId, tx);
    if (event && event.deletedAt === null) {
      if (event.catId !== photo.catId || event.sourceType !== 'photo' || event.sourceId !== photo._id || event.eventType !== 'new_photo') throw fault('LINKED_EVENT_INVALID', '关联时间线需要核对');
      await tc(tx, 'cat_timeline').doc(eventId).update({ data: { catId: targetId, reassignmentReviewLogId: logId, updatedAt: db.serverDate(), updatedBy: userId } });
    }
    if (photo.newCatReportId) {
      const report = await doc('new_cat_reports', v.identifier(photo.newCatReportId), tx);
      if (!report || report.deletedAt !== null || report.initialPhotoId !== photo._id || report.ownerUserId !== photo.ownerUserId) throw fault('LINKED_EVENT_INVALID', '原始新猫线索关联需要核对');
      await tc(tx, 'new_cat_reports').doc(report._id).update({ data: { photoReassignedToCatId: targetId, photoReassignmentReviewLogId: logId, updatedAt: db.serverDate() } });
      const firstId = 'tl_' + v.hash('new_cat_report:' + report._id + ':first_found'), first = await doc('cat_timeline', firstId, tx);
      if (first && first.deletedAt === null && first.visibility === 'published') {
        if (first.catId !== report.resolvedCatId || first.sourceType !== 'new_cat_report' || first.sourceId !== report._id || first.eventType !== 'first_found') throw fault('LINKED_EVENT_INVALID', '首次记录来源需要核对');
        await tc(tx, 'cat_timeline').doc(firstId).update({ data: { visibility: 'hidden', reassignmentReviewLogId: logId, updatedAt: db.serverDate(), updatedBy: userId } });
      }
    }
  }
  async function cleanup(id) {
    try {
      const photo = available(await doc('cat_photos', id)), files = obsoleteFiles(photo);
      if (!files.length) return { photoCleanupPending: false };
      const log = photo.reassignmentReviewLogId ? await doc('review_logs', photo.reassignmentReviewLogId) : null;
      if (!log || log.deletedAt !== null || log.targetId !== id || log.action !== 'reassign_photo' || log.version !== version(photo) || !log.result || log.result.catId !== photo.catId) return { photoCleanupPending: true };
      const removable = files.filter(file => file !== photo.publicFileId && file !== photo.thumbnailFileId), succeeded = [];
      try { const r = await cloud.deleteFile({ fileList: removable }); for (const f of r.fileList || []) if (removable.includes(f.fileID) && f.status === 0) succeeded.push(f.fileID); } catch (_) { /* 公开归属已提交，旧副本留队列重试。 */ }
      return await db.runTransaction(async tx => {
        const current = available(await doc('cat_photos', id, tx));
        const remaining = obsoleteFiles(current).filter(file => !succeeded.includes(file));
        await tc(tx, 'cat_photos').doc(id).update({ data: { obsoletePublicFileIds: remaining, photoCleanupStatus: remaining.length ? 'pending' : 'complete', lastPhotoCleanupAt: db.serverDate() } });
        return { photoCleanupPending: remaining.length > 0 };
      });
    } catch (_) { return { photoCleanupPending: true }; }
  }
  async function move(event, auth) {
    const p = payload(event), logId = v.id('pm', auth.user._id, p.requestKey);
    const first = await db.runTransaction(tx => preflight(tx, p, auth, logId));
    if (first.done) return Object.assign({}, first.result, await cleanup(p.id));
    const created = [];
    let receipt;
    try {
      const verified = await images.verified(first.photo.privateFileId, first.photo.ownerUserId, first.photo.fileHash);
      const publicFile = await images.publish(verified, p.targetCatId, p.id, created);
      receipt = await db.runTransaction(async tx => {
        const state = await preflight(tx, p, auth, logId, first.snapshot);
        if (state.done) return state.result;
        await images.commit(tx, [publicFile]);
        await updateReferences(tx, state.photo, p.targetCatId, state.files, state.user._id, logId);
        const patch = { catId: p.targetCatId, publicFileId: publicFile, thumbnailFileId: publicFile, reviewVersion: version(state.photo) + 1,
          reassignedAt: db.serverDate(), reassignedByUserId: state.user._id, reassignmentReason: p.reason, reassignmentReviewLogId: logId,
          photoStorageHistory: (state.photo.photoStorageHistory || []).concat({ catId: state.photo.catId, fileIds: state.files, reviewLogId: logId }),
          obsoletePublicFileIds: [...new Set(obsoleteFiles(state.photo).concat(state.files))], photoCleanupStatus: 'pending', updatedAt: db.serverDate() };
        await tc(tx, 'cat_photos').doc(p.id).update({ data: patch });
        const result = { id: p.id, type: 'photos', status: 'approved', catId: p.targetCatId, previousCatId: state.photo.catId, reviewVersion: patch.reviewVersion, reviewLogId: logId };
        await tc(tx, 'review_logs').add({ data: { _id: logId, schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null,
          targetType: 'photo', targetId: p.id, ownerUserId: state.photo.ownerUserId, action: 'reassign_photo', requestAction: 'reassignPhoto',
          fromStatus: 'approved', toStatus: 'approved', fromCatId: state.photo.catId, toCatId: p.targetCatId, operatorUserId: state.user._id,
          operatorRole: state.user.role, reason: p.reason, changedFields: Object.keys(patch), operatedAt: db.serverDate(), version: patch.reviewVersion,
          requestKey: p.requestKey, requestFingerprint: v.fingerprint(p), result } });
        return result;
      });
    } catch (error) {
      // 写回执丢失时先核对审计与引用。读库失败保留副本，绝不误删可能已经提交的图片。
      try {
        const log = await doc('review_logs', logId), current = await doc('cat_photos', p.id);
        if (matches(log, p, auth) && log.result.reviewLogId === logId) receipt = log.result;
        const used = current ? [current.publicFileId, current.thumbnailFileId] : [];
        await images.cleanup(created.filter(file => !used.includes(file)));
      } catch (_) { /* 交由已登记的存储维护核对无引用副本。 */ }
      if (!receipt) throw error;
    }
    await actor(auth);
    // 同请求并发可能产生额外随机副本，只清理已证明未被当前记录引用的本次副本。
    try { const current = await doc('cat_photos', p.id); if (current) await images.cleanup(created.filter(file => ![current.publicFileId, current.thumbnailFileId].includes(file))); } catch (_) { /* 保守保留。 */ }
    return Object.assign({}, receipt, await cleanup(p.id));
  }
  async function handle(event, auth) {
    await actor(auth);
    if (event.action === 'reassignPhoto') return move(event, auth);
    if (event.action === 'cleanupReassignedPhoto') { const id = v.identifier(event.id); const result = await cleanup(id); await actor(auth); return Object.assign({ id }, result); }
    if (event.action === 'confirmPhotoReassignment') {
      const p = payload(event), logId = v.id('pm', auth.user._id, p.requestKey), log = await doc('review_logs', logId);
      if (!log) throw fault('SAVE_NOT_CONFIRMED', '尚未找到这次归属调整记录，可以重试原操作');
      if (!matches(log, p, auth) || log.result.reviewLogId !== logId) throw fault('SAVE_RECEIPT_MISMATCH', '归属调整回执不一致');
      const current = available(await doc('cat_photos', p.id)); await actor(auth);
      if (current.catId !== p.targetCatId || version(current) !== log.version || current.reassignmentReviewLogId !== logId) throw fault('SAVE_RECEIPT_MISMATCH', '照片已有新的调整，请重新读取');
      return Object.assign({}, log.result, { verified: true, photoCleanupPending: obsoleteFiles(current).length > 0 });
    }
    throw fault('INVALID_ACTION', '不支持此照片归属操作');
  }
  return { supports: action => ACTIONS.includes(action), handle };
}
module.exports = { createPhotoReassignment };
