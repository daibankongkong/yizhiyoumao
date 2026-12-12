const v = require('./validation');
const ledger = require('./storage-ledger');
const names = require('./collections').LOGICAL_NAMES;
const ACTIONS = ['storageCleanupPreview', 'storageCleanupExecute', 'storageCleanupResult'];
function createStorageMaintenance(runtime) {
  const { db, tableName, collection, fault, policy, asIso, cloud } = runtime;
  const tc = (tx, name) => tx.collection(tableName(name));
  async function doc(name, id, tx) { if (tx) return ledger.txDoc(runtime, tx, name, id); const r = await collection(name).where({ _id: id }).limit(1).get(); return r.data[0] || null; }
  async function actor(auth, tx) {
    const user = await doc('users', auth.user._id, tx);
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号无法维护');
    if (!auth.identity || user._id !== auth.identity.userId || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份需要核对');
    if (user.role !== 'super_volunteer') throw fault('FORBIDDEN', '存储维护仅由超级志愿者操作');
    if (tx) await tc(tx, 'users').doc(user._id).update({ data: { lastStorageMaintenanceAt: db.serverDate() } });
    return user;
  }
  function expiry(session, now) { return session.expiresAt instanceof Date && session.expiresAt.getTime() + ledger.GRACE_MS <= now && !(session.verificationLeaseUntil instanceof Date && session.verificationLeaseUntil.getTime() > now); }
  function pending(session) {
    const prefix = 'yzym/pending/' + session.ownerUserId + '/' + session._id + '/';
    return typeof session.cloudPath === 'string' && session.cloudPath.startsWith(prefix) && /^[a-f0-9]{32}\.upload$/.test(session.cloudPath.slice(prefix.length)) ? ledger.ROOT + session.cloudPath : null;
  }
  function entries(session) {
    if (!/^us_[a-f0-9]{64}$/.test(session._id || '') || !/^u_[a-f0-9]{64}$/.test(session.ownerUserId || '') || session.deletedAt !== null || !['created', 'uploaded', 'consumed', 'expired'].includes(session.status)) return [];
    const list = (Array.isArray(session.generatedFiles) ? session.generatedFiles : []).filter(e => e && ledger.fileKind(e.fileId, session) === e.kind && e.key === ledger.hash(e.fileId));
    const original = pending(session); if (original) list.push({ fileId: original, key: ledger.hash(original), kind: 'pending', committed: false });
    if (ledger.fileKind(session.sealedFileId, session) === 'sealed' && !list.some(e => e.fileId === session.sealedFileId)) list.push({ fileId: session.sealedFileId, key: ledger.hash(session.sealedFileId), kind: 'sealed', committed: true });
    return list.filter((e, i) => list.findIndex(other => other.fileId === e.fileId) === i);
  }
  async function references() {
    const refs = new Set();
    function collect(value, depth = 0) {
      if (depth > 40) throw fault('STORAGE_SCAN_LIMIT', '引用结构需要进一步核对，暂不清理');
      if (typeof value === 'string') { if (value.startsWith('cloud://') || /^us_[a-f0-9]{64}$/.test(value)) refs.add(value); }
      else if (Array.isArray(value)) value.forEach(x => collect(x, depth + 1));
      else if (value && typeof value === 'object' && !(value instanceof Date)) Object.values(value).forEach(x => collect(x, depth + 1));
    }
    await Promise.all(names.filter(n => n !== 'upload_sessions').map(async name => {
      for (let offset = 0; offset <= 300; offset += 100) {
        const r = await collection(name).skip(offset).limit(offset === 300 ? 1 : 100).get();
        if (offset === 300 && r.data.length) throw fault('STORAGE_SCAN_LIMIT', '引用记录超过本版安全扫描范围，已停止清理');
        for (const row of r.data) if (!(name === 'review_logs' && row.action === 'storage_cleanup')) collect(row);
        if (r.data.length < 100) break;
      }
    }));
    return refs;
  }
  function disposition(session, entry, refs, now) {
    const state = (session.storageCleanupStates || {})[entry.key];
    if (state && state.status === 'complete') return 'complete';
    if (refs.has(entry.fileId) || (entry.kind === 'sealed' && refs.has(session._id))) return 'referenced';
    if (!expiry(session, now)) return 'grace_or_verifying';
    if (entry.leaseUntil && (!(entry.leaseUntil instanceof Date) || entry.leaseUntil.getTime() > now)) return 'grace_or_verifying';
    if (entry.kind === 'sealed' && (session.status === 'consumed' || session.consumedById || session.consumedByType)) return 'retained_original';
    if (entry.kind.startsWith('public_') && entry.committed !== false) return 'committed_copy';
    return 'candidate';
  }
  function fingerprint(session, entry) { return v.fingerprint({ id: session._id, owner: session.ownerUserId, expiresAt: session.expiresAt, fileId: entry.fileId, kind: entry.kind, committed: entry.committed, leaseUntil: entry.leaseUntil || null }); }
  function dto(session, entry) { return { sessionId: session._id, fileKey: entry.key, kind: entry.kind, expiresAt: asIso(session.expiresAt), planFingerprint: fingerprint(session, entry), pending: !!(session.storageCleanupStates || {})[entry.key] }; }
  function payload(event) {
    if (event.safetyConfirmed !== true) throw fault('SAFETY_CONFIRMATION_REQUIRED', '请确认永久清理这一份无引用文件');
    if (!/^[a-f0-9]{64}$/.test(event.fileKey || '') || !/^[a-f0-9]{64}$/.test(event.planFingerprint || '')) throw v.invalid('清理计划编号无效');
    return { sessionId: v.identifier(event.sessionId), fileKey: event.fileKey, planFingerprint: event.planFingerprint, requestKey: v.requestKey(event.requestKey), safetyConfirmed: true };
  }
  function matching(log, p, auth) { return log && log.action === 'storage_cleanup' && log.deletedAt === null && log.operatorUserId === auth.user._id && log.requestFingerprint === v.fingerprint(p); }
  async function readResult(event, auth) {
    const p = payload(event), log = await doc('review_logs', v.id('sc', auth.user._id, p.requestKey)); await actor(auth);
    if (!log) throw fault('SAVE_NOT_CONFIRMED', '尚未找到清理记录，请重新核对计划');
    if (!matching(log, p, auth)) throw fault('REQUEST_KEY_REUSED', '清理编号已经用于其他内容');
    return { reviewLogId: log._id, status: log.toStatus, verified: true, sessionId: p.sessionId, fileKey: p.fileKey };
  }
  async function execute(event, auth) {
    const p = payload(event), logId = v.id('sc', auth.user._id, p.requestKey), refs = await references();
    await actor(auth);
    const claim = await db.runTransaction(async tx => {
      const user = await actor(auth, tx), old = await doc('review_logs', logId, tx);
      if (old) { if (!matching(old, p, auth)) throw fault('REQUEST_KEY_REUSED', '清理编号已用于其他内容'); if (old.toStatus === 'complete') return { complete: true }; if (old.toStatus !== 'pending') throw fault('STORAGE_PLAN_CHANGED', '引用已变更，请重新生成计划'); }
      const session = await doc('upload_sessions', p.sessionId, tx), entry = session && entries(session).find(e => e.key === p.fileKey);
      if (!entry || fingerprint(session, entry) !== p.planFingerprint || disposition(session, entry, refs, Date.now()) !== 'candidate') throw fault('STORAGE_PLAN_CHANGED', '文件或引用已变更，请重新生成计划');
      const states = Object.assign({}, session.storageCleanupStates), previous = states[entry.key];
      if (previous && previous.reviewLogId !== logId && (!(previous.claimedAt instanceof Date) || previous.claimedAt.getTime() + 10 * 60 * 1000 > Date.now())) throw fault('STORAGE_CLEANUP_BUSY', '已有清理操作，请十分钟后重新核对计划');
      states[entry.key] = { status: 'pending', reviewLogId: logId, claimedAt: new Date() };
      const patch = { storageCleanupStates: states, storageVersion: (session.storageVersion || 0) + 1, updatedAt: db.serverDate() };
      if (['created', 'uploaded'].includes(session.status)) patch.status = 'expired';
      await tc(tx, 'upload_sessions').doc(session._id).update({ data: patch });
      if (!old) await tc(tx, 'review_logs').add({ data: { _id: logId, schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null, action: 'storage_cleanup', targetType: 'upload_session', targetId: session._id, ownerUserId: null, operatorUserId: user._id, operatorRole: user.role, requestKey: p.requestKey, requestFingerprint: v.fingerprint(p), fileKey: entry.key, fileId: entry.fileId, fromStatus: 'candidate', toStatus: 'pending', operatedAt: db.serverDate() } });
      return { fileId: entry.fileId };
    });
    if (claim.complete) return readResult(p, auth);
    // 领取后再扫一遍；登记/提交共用会话写锁，正在清理的副本不能新建业务引用。
    const latest = await references(); await actor(auth);
    if (latest.has(claim.fileId)) {
      await db.runTransaction(async tx => { await actor(auth, tx); await tc(tx, 'review_logs').doc(logId).update({ data: { toStatus: 'blocked', updatedAt: db.serverDate() } }); });
      throw fault('STORAGE_PLAN_CHANGED', '发现新的引用，文件已保留');
    }
    let success = false;
    try { const r = await cloud.deleteFile({ fileList: [claim.fileId] }); success = (r.fileList || []).some(f => f.fileID === claim.fileId && f.status === 0); } catch (_) { /* 领取审计保留，允许同一请求重试。 */ }
    if (success) await db.runTransaction(async tx => {
      const session = await doc('upload_sessions', p.sessionId, tx), states = Object.assign({}, session.storageCleanupStates);
      if (!states[p.fileKey] || states[p.fileKey].reviewLogId !== logId) throw fault('STORAGE_PLAN_CHANGED', '清理回执需要核对');
      states[p.fileKey] = { status: 'complete', reviewLogId: logId, completedAt: db.serverDate() };
      await tc(tx, 'upload_sessions').doc(session._id).update({ data: { storageCleanupStates: states, storageVersion: (session.storageVersion || 0) + 1, updatedAt: db.serverDate() } });
      await tc(tx, 'review_logs').doc(logId).update({ data: { toStatus: 'complete', completedAt: db.serverDate(), updatedAt: db.serverDate() } });
    });
    return readResult(p, auth);
  }
  async function preview(event, auth) {
    const skip = v.offset(event.cursor), refs = await references();
    const r = await collection('upload_sessions').orderBy('expiresAt', 'asc').skip(skip).limit(21).get();
    const counts = { candidate: 0, referenced: 0, grace_or_verifying: 0, retained_original: 0, committed_copy: 0, complete: 0 }, items = [];
    for (const session of r.data.slice(0, 20)) for (const entry of entries(session)) {
      const status = disposition(session, entry, refs, Date.now()); counts[status]++;
      if (status === 'candidate') {
        const item = dto(session, entry), state = (session.storageCleanupStates || {})[entry.key];
        if (state && state.status === 'pending' && state.reviewLogId) {
          const log = await doc('review_logs', state.reviewLogId);
          if (log && log.deletedAt === null && log.action === 'storage_cleanup' && log.operatorUserId === auth.user._id && log.toStatus === 'pending') item.resumeRequestKey = log.requestKey;
        }
        items.push(item);
      }
    }
    await actor(auth); return { items, counts, scannedSessions: Math.min(20, r.data.length), nextCursor: r.data.length > 20 ? 'offset_' + (skip + 20) : null, graceHours: 24, inventoryScope: 'registered_session_files' };
  }
  async function handle(event, auth) { await actor(auth); if (event.action === 'storageCleanupPreview') return preview(event, auth); if (event.action === 'storageCleanupResult') return readResult(event, auth); if (event.action === 'storageCleanupExecute') return execute(event, auth); throw fault('INVALID_ACTION', '未知存储维护操作'); }
  return { supports: action => ACTIONS.includes(action), handle, entries, disposition };
}
module.exports = { createStorageMaintenance };
