const v = require('./validation');
const { validFile, obsoleteFiles } = require('./photo-files');
const TYPES = { photos: { table: 'cat_photos', target: 'photo', permission: 'photo.review' }, observations: { table: 'observations', target: 'observation', permission: 'observation.review' } };
const ACTIONS = ['listPublishedContent', 'getPublishedContent', 'withdrawPublishedContent', 'confirmContentWithdrawal', 'cleanupWithdrawnContent'];
function createContentWithdrawals(runtime) {
  const { db, collection, tableName, policy, fault, requirePermission, cloud, asIso } = runtime;
  const tc = (tx, name) => tx.collection(tableName(name));
  function type(value) { v.choice(value, Object.keys(TYPES), '记录类型'); return TYPES[value]; }
  async function doc(name, id, tx) {
    if (!tx) { const r = await collection(name).where({ _id: id }).limit(1).get(); return r.data[0] || null; }
    try { const r = await tc(tx, name).doc(id).get(); return Array.isArray(r.data) ? r.data[0] || null : r.data || null; }
    catch (error) { if (error.errMsg && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw error; }
  }
  async function actor(auth, meta, tx) {
    const user = await doc('users', auth.user._id, tx);
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (!auth.identity || user._id !== auth.identity.userId || user._id !== auth.user._id || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    if (!policy.isVolunteer(user)) throw fault('FORBIDDEN', '需要志愿者权限');
    requirePermission(user, meta.permission); return user;
  }
  function available(row) { if (!row || row.deletedAt !== null || !['approved', 'withdrawn'].includes(row.status)) throw fault('CONTENT_UNAVAILABLE', '记录尚未通过或已不可维护'); return row; }
  function version(row) { return v.version(row.reviewVersion === undefined ? 0 : row.reviewVersion); }
  function publicFiles(row, kind) { return kind === 'photos' ? [row.publicFileId, row.thumbnailFileId].filter(Boolean) : Array.isArray(row.publicPhotoFileIds) ? row.publicPhotoFileIds : []; }
  function queue(row) { return obsoleteFiles(row); }
  function dto(row, kind) { return { id: row._id, type: kind, newCatReportId: kind === 'photos' ? row.newCatReportId || null : null, catId: row.catId, status: row.status, reviewVersion: version(row), description: row.description || '',
    location: row.discoveredLocation || row.locationName || '', observedAt: asIso(row.discoveredAt || row.observedAt), submittedAt: asIso(row.submittedAt), withdrawnAt: asIso(row.withdrawnAt),
    withdrawalReason: row.withdrawalReason || '', isValidContribution: row.isValidContribution === true, hasPhoto: kind === 'photos' ? !!row.privateFileId : Array.isArray(row.privatePhotoFileIds) && row.privatePhotoFileIds.length > 0,
    imageCount: kind === 'photos' ? row.privateFileId ? 1 : 0 : Math.min(3, (row.privatePhotoFileIds || []).length), photoCleanupPending: queue(row).length > 0 }; }
  function payload(event) {
    type(event.type); if (event.safetyConfirmed !== true) throw fault('SAFETY_CONFIRMATION_REQUIRED', '请核对记录并确认撤回');
    return { type: event.type, id: v.identifier(event.id), expectedVersion: v.version(event.expectedVersion), reason: v.text(event.reason, '撤回原因', 1, 500), requestKey: v.requestKey(event.requestKey), safetyConfirmed: true };
  }
  function matches(log, p, auth) { return log && log.deletedAt === null && log.operatorUserId === auth.user._id && log.targetId === p.id && log.targetType === TYPES[p.type].target && log.action === 'withdraw_' + TYPES[p.type].target && log.requestFingerprint === v.fingerprint(p) && log.version === p.expectedVersion + 1 && log.result && log.result.id === p.id && log.result.status === 'withdrawn' && log.result.reviewVersion === log.version; }
  async function hideTimeline(tx, row, sourceType, sourceId, eventType, userId, logId) {
    const id = 'tl_' + v.hash(sourceType + ':' + sourceId + ':' + eventType), event = await doc('cat_timeline', id, tx);
    if (!event || event.deletedAt !== null) return;
    if (event.catId !== row.catId || event.sourceType !== sourceType || event.sourceId !== sourceId || event.eventType !== eventType) throw fault('LINKED_EVENT_INVALID', '关联时间线需要核对');
    await tc(tx, 'cat_timeline').doc(id).update({ data: { visibility: 'hidden', withdrawnAt: db.serverDate(), withdrawalReviewLogId: logId, updatedAt: db.serverDate(), updatedBy: userId } });
  }
  async function cleanup(kind, id) {
    const meta = type(kind);
    try {
      const row = available(await doc(meta.table, id));
      if (row.status !== 'withdrawn') return { photoCleanupPending: queue(row).length > 0 };
      const log = row.withdrawalReviewLogId ? await doc('review_logs', row.withdrawalReviewLogId) : null;
      if (!log || log.deletedAt !== null || log.targetId !== id || log.targetType !== meta.target || log.action !== 'withdraw_' + meta.target || log.toStatus !== 'withdrawn' || log.version !== version(row)) return { photoCleanupPending: true };
      const files = queue(row); if (!files.length) return { photoCleanupPending: false };
      const succeeded = [];
      try { const r = await cloud.deleteFile({ fileList: files }); for (const f of r.fileList || []) if (files.includes(f.fileID) && f.status === 0) succeeded.push(f.fileID); } catch (_) { /* 业务已提交，保留队列重试。 */ }
      return await db.runTransaction(async tx => {
        const current = available(await doc(meta.table, id, tx));
        if (current.status !== 'withdrawn' || current.withdrawalReviewLogId !== row.withdrawalReviewLogId || version(current) !== version(row)) return { photoCleanupPending: true };
        const remaining = queue(current).filter(file => !succeeded.includes(file));
        await tc(tx, meta.table).doc(id).update({ data: { obsoletePublicFileIds: remaining, photoCleanupStatus: remaining.length ? 'pending' : 'complete', lastPhotoCleanupAt: db.serverDate() } });
        return { photoCleanupPending: remaining.length > 0 };
      });
    } catch (_) { return { photoCleanupPending: true }; }
  }
  async function withdraw(event, auth) {
    const p = payload(event), meta = type(p.type), logId = v.id('cw', auth.user._id, p.requestKey);
    await actor(auth, meta); let result;
    try {
      result = await db.runTransaction(async tx => {
        const user = await actor(auth, meta, tx); await tc(tx, 'users').doc(user._id).update({ data: { lastContentActionAt: db.serverDate() } });
        const old = await doc('review_logs', logId, tx);
        if (old) { if (!matches(old, p, auth) || old.result.reviewLogId !== logId) throw fault('REQUEST_KEY_REUSED', '操作编号已用于其他内容'); return old.result; }
        const row = available(await doc(meta.table, p.id, tx));
        if (version(row) !== p.expectedVersion) throw fault('VERSION_CONFLICT', '记录版本已经变化，请重新读取');
        if (row.status !== 'approved') throw fault('CONTENT_ALREADY_WITHDRAWN', '这条记录已经撤回');
        const files = [...new Set(publicFiles(row, p.type))];
        if (files.length > 3 || files.some(file => !validFile(file, row))) throw fault('INVALID_PUBLIC_REFERENCE', '公开照片归属需要核对');
        const patch = { status: 'withdrawn', reviewVersion: version(row) + 1, withdrawnAt: db.serverDate(), withdrawnByUserId: user._id, withdrawalReason: p.reason,
          withdrawalReviewLogId: logId, updatedAt: db.serverDate(), obsoletePublicFileIds: [...new Set(queue(row).concat(files))], photoCleanupStatus: files.length || queue(row).length ? 'pending' : 'none' };
        if (p.type === 'photos') {
          Object.assign(patch, { publicFileId: '', thumbnailFileId: '', isValidContribution: false });
          if (row.contributionReviewStatus) patch.contributionReviewStatus = 'revoked';
          if (/^[a-f0-9]{64}$/.test(row.fileHash || '')) {
            const claimId = 'hash_' + v.hash(row.fileHash), claim = await doc('contribution_events', claimId, tx);
            if (claim && claim.deletedAt === null && claim.photoId === row._id && claim.ownerUserId === row.ownerUserId) {
              const revoke = { eligible: false, revokedAt: db.serverDate(), revokeReason: p.reason, revocationReviewLogId: logId, updatedAt: db.serverDate() };
              if (claim.contributionReviewStatus) revoke.contributionReviewStatus = 'revoked';
              await tc(tx, 'contribution_events').doc(claimId).update({ data: revoke });
            }
          }
          await hideTimeline(tx, row, 'photo', row._id, 'new_photo', user._id, logId);
          if (typeof row.newCatReportId === 'string') {
            const report = await doc('new_cat_reports', v.identifier(row.newCatReportId), tx);
            if (report && report.initialPhotoId === row._id && report.ownerUserId === row.ownerUserId && report.resolvedCatId === row.catId) await hideTimeline(tx, row, 'new_cat_report', report._id, 'first_found', user._id, logId);
          }
        } else { patch.publicPhotoFileIds = []; await hideTimeline(tx, row, 'observation', row._id, 'health_observation', user._id, logId); }
        const cat = await doc('cats', v.identifier(row.catId), tx);
        if (cat && cat.deletedAt === null) {
          const catPatch = { lastPublicContentActionAt: db.serverDate(), updatedAt: db.serverDate(), updatedBy: user._id };
          if (p.type === 'photos' && (cat.coverPhotoId === row._id || files.includes(cat.coverFileId))) Object.assign(catPatch, { coverPhotoId: null, coverFileId: '', profileVersion: v.version(cat.profileVersion === undefined ? 0 : cat.profileVersion) + 1 });
          await tc(tx, 'cats').doc(cat._id).update({ data: catPatch });
        }
        await tc(tx, meta.table).doc(row._id).update({ data: patch });
        const receipt = { id: row._id, type: p.type, status: 'withdrawn', reviewVersion: patch.reviewVersion, reviewLogId: logId };
        await tc(tx, 'review_logs').add({ data: { _id: logId, schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null, targetType: meta.target, targetId: row._id, ownerUserId: row.ownerUserId,
          action: 'withdraw_' + meta.target, requestAction: 'withdrawPublishedContent', operatorUserId: user._id, operatorRole: user.role, reason: p.reason, fromStatus: row.status, toStatus: 'withdrawn',
          changedFields: Object.keys(patch), operatedAt: db.serverDate(), version: patch.reviewVersion, requestKey: p.requestKey, requestFingerprint: v.fingerprint(p), result: receipt } });
        return receipt;
      });
    } catch (error) {
      const log = await doc('review_logs', logId).catch(() => null);
      if (!matches(log, p, auth) || log.result.reviewLogId !== logId) throw error;
      await actor(auth, meta); result = log.result;
    }
    // 已提交的撤回不因后续清理失败变成业务失败；当前队列独立显示。
    const clean = await cleanup(p.type, p.id); return Object.assign({}, result, clean);
  }
  async function handle(event, auth) {
    const meta = type(event.type); await actor(auth, meta);
    if (event.action === 'withdrawPublishedContent') return withdraw(event, auth);
    if (event.action === 'listPublishedContent') {
      const status = v.choice(event.status || 'approved', ['approved', 'withdrawn'], '记录状态'), skip = v.offset(event.cursor);
      const r = await collection(meta.table).where({ status, deletedAt: null }).orderBy('submittedAt', 'desc').skip(skip).limit(21).get();
      await actor(auth, meta); return { items: r.data.slice(0, 20).map(row => dto(row, event.type)), nextCursor: r.data.length > 20 ? 'offset_' + (skip + 20) : null };
    }
    if (event.action === 'getPublishedContent') { const row = available(await doc(meta.table, v.identifier(event.id))); await actor(auth, meta); return dto(row, event.type); }
    if (event.action === 'cleanupWithdrawnContent') { const id = v.identifier(event.id), row = available(await doc(meta.table, id)); if (row.status !== 'withdrawn') throw fault('CONTENT_NOT_WITHDRAWN', '请先撤回记录'); const result = await cleanup(event.type, id); await actor(auth, meta); return Object.assign({ id }, result); }
    if (event.action === 'confirmContentWithdrawal') {
      const p = payload(event), logId = v.id('cw', auth.user._id, p.requestKey), log = await doc('review_logs', logId);
      if (!log) throw fault('SAVE_NOT_CONFIRMED', '尚未找到这次撤回记录，可以重试原操作');
      if (!matches(log, p, auth) || log.result.reviewLogId !== logId) throw fault('SAVE_RECEIPT_MISMATCH', '撤回回执与本次操作不一致');
      const row = available(await doc(meta.table, p.id)); await actor(auth, meta);
      if (row.status !== 'withdrawn' || version(row) !== log.version || row.withdrawalReviewLogId !== logId) throw fault('SAVE_RECEIPT_MISMATCH', '记录状态与撤回回执不一致');
      return Object.assign({}, log.result, { verified: true, photoCleanupPending: queue(row).length > 0 });
    }
    throw fault('INVALID_ACTION', '不支持此公开内容维护操作');
  }
  return { supports: action => ACTIONS.includes(action), handle, validFile };
}
module.exports = { createContentWithdrawals };
