const crypto = require('crypto');
const model = require('./food-campaign-data');
const ID = 'food_campaign';
function createFoodCampaign(runtime) {
  const { collection, db, tableName, policy, fault } = runtime;
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  async function doc(tx, table, id) {
    try { const result = await tx.collection(tableName(table)).doc(id).get(); return Array.isArray(result.data) ? result.data[0] || null : result.data || null; }
    catch (error) { if (typeof error.errMsg === 'string' && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw error; }
  }
  function content(row) {
    if (!row) return model.defaults();
    if (row.kind !== 'food_campaign' || row.status !== 'configuration' || row.deletedAt !== null) throw fault('CONFLICT', '活动配置需要维护人员核对');
    try { return model.validate(row.content); }
    catch (_) { throw fault('CONFIG_INVALID', '活动配置暂时无法读取，请联系维护人员'); }
  }
  function dto(row) {
    const clean = content(row);
    return { content:clean,version:row ? row.version : 0,effectivePhase:model.effectivePhase(clean),rewardSystemEnabled:false,updatedAt:row && row.updatedAt ? new Date(row.updatedAt).toISOString() : null };
  }
  async function userIn(tx, auth) {
    const user = await doc(tx, 'users', auth.user._id);
    if (!policy.isVolunteer(user) || user.deletedAt !== null) throw fault('FORBIDDEN', '需要在职志愿者权限，普通志愿者和超级志愿者均可编辑');
    if (!auth.identity || user._id !== auth.identity.userId || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份核对失败');
    return user;
  }
  async function read() {
    const result = await collection('announcements').where({ _id:ID,kind:'food_campaign',status:'configuration',deletedAt:null }).limit(1).get();
    return dto(result.data[0] || null);
  }
  async function editor(auth) {
    return db.runTransaction(async tx => { await userIn(tx, auth); return dto(await doc(tx, 'announcements', ID)); });
  }
  async function save(event, auth) {
    if (!Number.isSafeInteger(event.expectedVersion) || event.expectedVersion < 0) throw fault('INVALID_ARGUMENT', '版本无效，请刷新活动内容');
    if (event.safetyConfirmed !== true) throw fault('CONFIRMATION_REQUIRED', '请先确认已核对本次公开内容');
    if (typeof event.requestKey !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(event.requestKey)) throw fault('INVALID_ARGUMENT', '保存请求编号无效');
    let clean;
    try { clean = model.validate(event.content); }
    catch (error) { throw fault('INVALID_ARGUMENT', error.message); }
    const fingerprint = hash(JSON.stringify(clean)), logId = 'food_campaign_' + hash(auth.user._id + ':' + event.requestKey);
    return db.runTransaction(async tx => {
      const user = await userIn(tx, auth), previous = await doc(tx, 'announcements', ID), priorRequest = await doc(tx, 'review_logs', logId);
      content(previous);
      if (priorRequest) {
        if (priorRequest.actorUserId !== user._id || priorRequest.contentHash !== fingerprint || priorRequest.previousVersion !== event.expectedVersion) throw fault('REQUEST_KEY_REUSED', '请求编号已用于其他修改，请重新保存');
        return Object.assign(dto(previous), { replayed:true });
      }
      if ((previous ? previous.version : 0) !== event.expectedVersion) throw fault('CONFLICT', '其他志愿者已更新活动，已保留你的填写，请刷新后核对再保存');
      const version = event.expectedVersion + 1, now = new Date();
      const row = { kind:'food_campaign',status:'configuration',deletedAt:null,content:clean,version,updatedAt:now,updatedBy:user._id };
      await tx.collection(tableName('announcements')).doc(ID).set({ data:row });
      await tx.collection(tableName('review_logs')).doc(logId).set({ data:{ action:'food_campaign_update',actorUserId:user._id,contentHash:fingerprint,previousVersion:event.expectedVersion,version,status:'committed',createdAt:now } });
      return dto(row);
    });
  }
  return { read, editor, save };
}
module.exports = { createFoodCampaign };
