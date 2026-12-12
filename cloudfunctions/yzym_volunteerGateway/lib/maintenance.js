const v = require('./validation');
const ACTIONS = ['listCatsForMaintenance', 'getCatForMaintenance', 'editCat'];
const STATUS = ['active', 'under_observation', 'rescued', 'adopted', 'missing', 'deceased', 'archived'];
const PUBLIC_PREFIX = require('./storage-config').root + 'yzym/public/cats/';

function createMaintenance(runtime) {
  const { db, collection, tableName, policy, requirePermission, fault } = runtime;
  const tc = (tx, name) => tx.collection(tableName(name));
  async function doc(tx, name, id) {
    try { const r = await tc(tx, name).doc(id).get(); return Array.isArray(r.data) ? r.data[0] || null : r.data || null; }
    catch (error) { if (typeof error.errMsg === 'string' && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw error; }
  }
  function actorId(auth) {
    if (!auth || !auth.identity || !auth.user || auth.identity.userId !== auth.user._id) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    return v.identifier(auth.identity.userId);
  }
  function checkActor(user, auth) {
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (user._id !== actorId(auth) || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    requirePermission(user, 'cat.edit'); return user;
  }
  async function reader(auth) {
    const r = await collection('users').where({ _id: actorId(auth) }).limit(1).get();
    return checkActor(r.data[0], auth);
  }
  function storedVersion(cat) {
    const version = cat.profileVersion === undefined ? 0 : cat.profileVersion;
    if (!Number.isInteger(version) || version < 0 || version > 1000000) throw fault('INVALID_STATE', '档案版本需要核对');
    return version;
  }
  function published(cat) { return cat && cat.visibility === 'published' && cat.deletedAt === null; }
  function dto(cat) {
    const result = { id: cat._id, profileVersion: storedVersion(cat), coverPhotoId: cat.coverPhotoId || null };
    for (const key of ['name', 'sex', 'coatColor', 'ageEstimate', 'breed', 'bodySize', 'neuterStatus', 'intro', 'frequentLocationName', 'status']) result[key] = typeof cat[key] === 'string' ? cat[key] : '';
    result.personalityTags = Array.isArray(cat.personalityTags) ? cat.personalityTags.filter(s => typeof s === 'string').slice(0, 6) : [];
    result.aliases = Array.isArray(cat.aliases) ? cat.aliases.filter(s => typeof s === 'string').slice(0, 8) : [];
    result.birthMonth = typeof cat.birthMonth === 'string' ? cat.birthMonth : '';
    result.interactionGuide = typeof cat.interactionGuide === 'string' ? cat.interactionGuide : '';
    result.adoptionStatus = require('./cat-community-data').ADOPTION.some(a => a.value === cat.adoptionStatus) ? cat.adoptionStatus : 'unknown';
    return result;
  }
  async function list(event, auth) {
    await reader(auth); const skip = v.offset(event.cursor);
    const r = await collection('cats').where({ visibility: 'published', deletedAt: null }).orderBy('updatedAt', 'desc').skip(skip).limit(21).get();
    return { items: r.data.slice(0, 20).map(cat => ({ id: cat._id, name: cat.name || '待补充名字', status: cat.status, profileVersion: storedVersion(cat) })), nextCursor: r.data.length > 20 ? 'offset_' + (skip + 20) : null };
  }
  async function get(event, auth) {
    await reader(auth);
    const r = await collection('cats').where({ _id: v.identifier(event.id), visibility: 'published', deletedAt: null }).limit(1).get();
    return r.data[0] ? dto(r.data[0]) : null;
  }
  async function edit(event, auth) {
    const id = v.identifier(event.id), expectedVersion = v.version(event.expectedVersion), key = v.requestKey(event.requestKey);
    const reason = v.text(event.reason, '变更说明', 1, 500), fields = v.cat(event.cat);
    fields.frequentLocationName = v.text(event.cat.frequentLocationName, '常出没地点', 1, 100);
    fields.status = v.choice(event.cat.status, STATUS, '猫咪状态');
    // 旧客户端未传的新字段保持原值；新维护表单才显式更新。
    if (event.cat.aliases !== undefined) {
      if (!Array.isArray(event.cat.aliases) || event.cat.aliases.length > 8) throw v.invalid('别名最多 8 个');
      fields.aliases = event.cat.aliases.map(s => v.text(s, '别名', 1, 20));
      if (new Set(fields.aliases).size !== fields.aliases.length) throw v.invalid('别名不能重复');
    }
    if (event.cat.birthMonth !== undefined) {
      fields.birthMonth = v.text(event.cat.birthMonth, '估计出生月份', 0, 7);
      const currentMonth = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
      if (fields.birthMonth && (!/^(19[9][0-9]|20[0-9]{2})-(0[1-9]|1[0-2])$/.test(fields.birthMonth) || fields.birthMonth > currentMonth)) throw v.invalid('出生月份应为有效的 YYYY-MM，且不能晚于本月');
    }
    if (event.cat.interactionGuide !== undefined) fields.interactionGuide = v.text(event.cat.interactionGuide, '相处指南', 0, 500);
    if (event.cat.adoptionStatus !== undefined) fields.adoptionStatus = v.choice(event.cat.adoptionStatus, require('./cat-community-data').ADOPTION.map(a => a.value), '领养状态');
    const coverPhotoId = event.coverPhotoId === undefined || event.coverPhotoId === null ? null : event.coverPhotoId === '' ? '' : v.identifier(event.coverPhotoId, '封面照片编号');
    const fingerprint = v.fingerprint({ id, expectedVersion, reason, fields, coverPhotoId });
    const logId = v.id('cat_edit', actorId(auth), key);
    return db.runTransaction(async tx => {
      const actor = checkActor(await doc(tx, 'users', actorId(auth)), auth);
      // 与撤权事务争用用户文档，防止用过期授权完成公开修改。
      await tc(tx, 'users').doc(actor._id).update({ data: { lastReviewActionAt: db.serverDate() } });
      const log = await doc(tx, 'review_logs', logId);
      if (log) {
        if (log.deletedAt !== null || log.operatorUserId !== actor._id || log.requestAction !== 'editCat' || log.requestKey !== key || log.requestFingerprint !== fingerprint || !log.result) throw fault('REQUEST_KEY_REUSED', '提交内容已改变，请重新提交');
        return log.result;
      }
      const cat = await doc(tx, 'cats', id);
      if (!published(cat)) throw fault('NOT_FOUND', '档案不存在或已停止公开');
      const current = storedVersion(cat);
      if (current !== expectedVersion) throw fault('VERSION_CONFLICT', '档案已被更新，请重新读取并核对修改内容');
      if (current === 1000000) throw fault('INVALID_STATE', '档案版本需要核对');
      const patch = Object.assign({}, fields);
      if (coverPhotoId === '') { patch.coverPhotoId = null; patch.coverFileId = ''; }
      else if (coverPhotoId !== null) {
        const photo = await doc(tx, 'cat_photos', coverPhotoId);
        const prefix = PUBLIC_PREFIX + id + '/';
        if (!photo || photo.deletedAt !== null || photo.status !== 'approved' || photo.catId !== id || typeof photo.publicFileId !== 'string' || !photo.publicFileId.startsWith(prefix) || !/^[A-Za-z0-9_./-]+\.(jpg|png)$/.test(photo.publicFileId.slice(prefix.length)) || photo.publicFileId.includes('..')) throw fault('INVALID_COVER', '封面只能选择这只猫咪已审核通过的公开照片');
        patch.coverPhotoId = photo._id; patch.coverFileId = photo.publicFileId;
      }
      const changedFields = Object.keys(patch).filter(k => JSON.stringify(cat[k]) !== JSON.stringify(patch[k]));
      if (!changedFields.length) throw fault('NO_CHANGE', '资料没有变化，请修改后再保存');
      const before = {}, after = {};
      for (const field of changedFields) { before[field] = cat[field] === undefined ? null : cat[field]; after[field] = patch[field]; }
      const version = current + 1, result = { id, profileVersion: version, changedFields, reviewLogId: logId };
      await tc(tx, 'cats').doc(id).update({ data: Object.assign(patch, { profileVersion: version, updatedAt: db.serverDate(), updatedBy: actor._id }) });
      await tc(tx, 'review_logs').add({ data: { _id: logId, schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null,
        targetType: 'cat', targetId: id, ownerUserId: null, action: 'edit_cat', requestAction: 'editCat', operatorUserId: actor._id, operatorRole: actor.role,
        reason, changedFields, before, after, fromStatus: cat.status, toStatus: fields.status, version, requestId: logId,
        operatedAt: db.serverDate(), requestKey: key, requestFingerprint: fingerprint, result } });
      return result;
    });
  }
  return { supports: action => ACTIONS.includes(action), async handle(event, auth) {
    if (event.action === 'listCatsForMaintenance') return list(event, auth);
    if (event.action === 'getCatForMaintenance') return get(event, auth);
    if (event.action === 'editCat') return edit(event, auth);
    throw fault('INVALID_ACTION', '不支持此档案维护操作');
  } };
}
module.exports = { createMaintenance, ACTIONS };
