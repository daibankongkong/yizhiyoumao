const v = require('./validation');
function createAccess(runtime) {
  const { db, collection, tableName, policy, fault, requirePermission } = runtime;
  const tc = (tx, name) => tx.collection(tableName(name));
  async function doc(tx, name, id) {
    try { const r = await tc(tx, name).doc(id).get(); return Array.isArray(r.data) ? r.data[0] || null : r.data || null; }
    catch (error) { if (typeof error.errMsg === 'string' && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw error; }
  }
  function actorId(auth) {
    if (!auth || !auth.identity || !auth.user || auth.identity.userId !== auth.user._id) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    return v.identifier(auth.identity.userId);
  }
  function check(user, auth, permission) {
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (user._id !== actorId(auth) || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    requirePermission(user, permission); return user;
  }
  async function reader(auth, permission) {
    const r = await collection('users').where({ _id: actorId(auth) }).limit(1).get(); return check(r.data[0], auth, permission);
  }
  function published(cat) { if (!cat || cat.visibility !== 'published' || cat.deletedAt !== null) throw fault('NOT_FOUND', '猫咪档案不存在或已停止公开'); return cat; }
  function version(value) { if (value === undefined) return 0; if (!Number.isInteger(value) || value < 0 || value >= 1000000) throw fault('INVALID_STATE', '维护版本需要核对'); return value; }
  function time(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) throw fault('INVALID_ARGUMENT', '请选择完整的发生时间');
    const result = new Date(value), stamp = result.getTime();
    if (!Number.isFinite(stamp) || result.toISOString() !== value || stamp < Date.UTC(2000, 0, 1) || stamp > Date.now()) throw fault('INVALID_ARGUMENT', '发生时间应在2000年以后且不晚于现在');
    return result;
  }
  function base() { return { schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null }; }
  async function mutate(event, auth, permission, payload, apply) {
    const key = v.requestKey(event.requestKey), logId = v.id('field', actorId(auth), key), fingerprint = v.fingerprint({ action: event.action, payload });
    return db.runTransaction(async tx => {
      const actor = check(await doc(tx, 'users', actorId(auth)), auth, permission);
      // 和并发撤权争用用户文档；幂等重试仍须有权限。
      await tc(tx, 'users').doc(actor._id).update({ data: { lastReviewActionAt: db.serverDate() } });
      const previous = await doc(tx, 'review_logs', logId);
      if (previous) {
        if (previous.deletedAt !== null || previous.operatorUserId !== actor._id || previous.requestAction !== event.action || previous.requestKey !== key || previous.requestFingerprint !== fingerprint || !previous.result) throw fault('REQUEST_KEY_REUSED', '提交内容已经变化，请重新提交');
        return previous.result;
      }
      const cat = published(await doc(tx, 'cats', payload.catId));
      const change = await apply(tx, cat, actor, logId);
      // 与停止公开猫咪的事务发生写冲突，不改变首次记录和最近出现时间。
      await tc(tx, 'cats').doc(cat._id).update({ data: { lastMaintenanceActionAt: db.serverDate() } });
      const result = Object.assign({}, change.result, { reviewLogId: logId });
      await tc(tx, 'review_logs').add({ data: Object.assign(base(), { _id: logId, targetType: change.targetType, targetId: change.targetId, ownerUserId: null,
        action: change.action, operatorUserId: actor._id, operatorRole: actor.role, reason: payload.reason, changedFields: change.changedFields,
        before: change.before || {}, after: change.after || {}, fromStatus: change.fromStatus || null, toStatus: 'published',
        requestAction: event.action, requestKey: key, requestFingerprint: fingerprint, requestId: logId, operatedAt: db.serverDate(), version: change.version, result }) });
      return result;
    });
  }
  return { tc, doc, reader, published, version, time, base, mutate };
}
module.exports = { createAccess };
