const { createMaintenance } = require('../../cloudfunctions/yzym_volunteerGateway/lib/maintenance');
const v = require('../../cloudfunctions/yzym_volunteerGateway/lib/validation');
const { EXPECTED_APP_ID } = require('../../cloud-shared/collections');
const FIELDS = ['name', 'sex', 'coatColor', 'ageEstimate', 'breed', 'bodySize', 'neuterStatus', 'personalityTags', 'intro', 'frequentLocationName', 'status', 'aliases', 'birthMonth', 'interactionGuide', 'adoptionStatus', 'coverPhotoId'];

function createService({ runtime, actorId, mode, imageSearchDeps }) {
  const maintenance = createMaintenance(runtime);
  async function auth() {
    const result = await runtime.collection('users').where({ _id: actorId }).limit(1).get();
    const user = result.data[0];
    if (!user || !runtime.policy.validUser(user) || user.deletedAt !== null || user.appId !== EXPECTED_APP_ID || !user._openid) throw runtime.fault('ACCOUNT_UNAVAILABLE', '管理员账号不可用，请核对服务端配置');
    runtime.requirePermission(user, 'cat.edit');
    return { user, identity: { userId: user._id, openid: user._openid, appid: user.appId } };
  }
  async function list(cursor) {
    await auth(); const skip = v.offset(cursor);
    const result = await runtime.collection('cats').where({ visibility: 'published', deletedAt: null }).orderBy('updatedAt', 'desc').skip(skip).limit(51).get();
    return { items: result.data.slice(0, 50).map(cat => {
      const item = { id: cat._id, profileVersion: cat.profileVersion === undefined ? 0 : cat.profileVersion };
      for (const key of FIELDS) if (cat[key] !== undefined) item[key] = cat[key];
      item.updatedAt = cat.updatedAt instanceof Date ? cat.updatedAt.toISOString() : typeof cat.updatedAt === 'string' ? cat.updatedAt : null;
      return item;
    }), nextCursor: result.data.length > 50 ? 'offset_' + (skip + 50) : null };
  }
  async function save(payload) {
    return maintenance.handle({ ...payload, action: 'editCat' }, await auth());
  }
  const tools = require('./archive-tools').createArchiveTools(runtime, auth, save);
  const map = require('./map-service').createMapService(runtime, auth, mode);
  const relationships = require('./relationships').createRelationships(runtime, auth);
  const management = require('./management').createManagement(runtime, auth);
  const imageSearch = require('./image-search').createImageSearch(runtime, auth, imageSearchDeps);
  const result = { tools, map, management, relationships, imageSearch, list, save, async get(id) { return maintenance.handle({ action: 'getCatForMaintenance', id }, await auth()); }, async session() { const { user } = await auth(); return { mode, nickname: user.nickname || '档案管理员', role: user.role, draftScope: require('node:crypto').createHash('sha256').update(JSON.stringify([mode,runtime.environmentId||'demo',user._id])).digest('hex') }; },
    async batch(payload) {
      await auth();
      if (!Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > 50) throw v.invalid('每次请选择 1–50 份档案');
      if (new Set(payload.items.map(item => item && item.id)).size !== payload.items.length) throw v.invalid('不能重复提交同一份档案');
      const fingerprint = require('node:crypto').createHash('sha256').update(JSON.stringify(payload.items)).digest('hex');
      const actor=await auth(),groupId='batch_'+require('node:crypto').createHash('sha256').update(actor.user._id+':'+fingerprint).digest('hex');
      await runtime.db.runTransaction(async tx=>{
        const tc=name=>tx.collection(runtime.tableName(name));
        const actorRow=(await tc('users').doc(actor.user._id).get()).data,u=Array.isArray(actorRow)?actorRow[0]:actorRow;
        if(!u||u.deletedAt!==null||u._openid!==actor.identity.openid||u.appId!==actor.identity.appid)throw runtime.fault('ACCOUNT_UNAVAILABLE','操作人已变化');runtime.requirePermission(u,'cat.edit');
        await tc('users').doc(u._id).update({data:{lastReviewActionAt:runtime.db.serverDate()}});
        let prior;try{const r=await tc('review_logs').doc(groupId).get();prior=Array.isArray(r.data)?r.data[0]:r.data;}catch(e){if(!e.errMsg?.includes('does not exist'))throw e;}
        if(prior)return;
        const members=[];for(const item of payload.items){let row;try{const r=await tc('cats').doc(v.identifier(item.id)).get();row=Array.isArray(r.data)?r.data[0]:r.data;}catch(e){if(!e.errMsg?.includes('does not exist'))throw e;}
          members.push({id:item.id,before:row?Object.fromEntries(FIELDS.filter(k=>k!=='coverPhotoId'&&row[k]!==undefined).map(k=>[k,row[k]])):null});}
        await tc('review_logs').add({data:{_id:groupId,targetType:'desktop_batch',targetId:groupId,action:'batch_change',operatorUserId:u._id,reason:'批量档案修改（每份档案另有明细）',members,status:'pending',deletedAt:null,createdAt:runtime.db.serverDate(),operatedAt:runtime.db.serverDate()}});
      });
      const results = [];
      // 每项使用完整版本快照和固定请求编号，可单独重试；明确返回部分成功。
      for (const item of payload.items) {
        try { results.push({ id: item.id, ok: true, data: await save(item) }); }
        catch (error) { results.push({ id: item && item.id, ok: false, code: error.businessCode || 'INTERNAL_ERROR', message: error.businessCode ? error.message : '保存结果未确认，请按原内容重试' }); }
      }
      await runtime.db.runTransaction(async tx=>{await tx.collection(runtime.tableName('review_logs')).doc(groupId).update({data:{status:results.every(r=>r.ok)?'complete':'partial',results,updatedAt:runtime.db.serverDate()}});});
      return { results, groupId };
    }, async logs() {
      await auth();
      const result = await runtime.collection('review_logs').where({ ownerUserId: null, targetType: 'cat', action: 'edit_cat', deletedAt: null }).orderBy('operatedAt', 'desc').limit(50).get();
      return { items: result.data.map(log => ({ id: log._id, catId: log.targetId, reason: log.reason, fields: log.changedFields, version: log.version,
        date: log.operatedAt instanceof Date ? log.operatedAt.toISOString() : log.operatedAt })) };
    } };
  result.operations=require('./operations').createOperations(runtime,auth,result);
  return result;
}
module.exports = { createService, FIELDS };
