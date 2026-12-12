const crypto = require('crypto');
const cloud = require('wx-server-sdk');
const policy = require('./policy');
const { tableName, EXPECTED_APP_ID } = require('./collections');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
function collection(name) { return db.collection(tableName(name)); }
function fault(code, message) { return Object.assign(new Error(message), { businessCode: code }); }
function wxIdentity() {
  const context = cloud.getWXContext();
  if (!context.OPENID || !context.APPID) throw fault('UNAUTHENTICATED', '请通过微信小程序连接身份');
  if (context.APPID !== (process.env.EXPECTED_APP_ID || EXPECTED_APP_ID)) throw fault('APP_NOT_ALLOWED', '当前小程序未关联此环境');
  const userId = 'u_' + crypto.createHash('sha256').update(context.APPID + ':' + context.OPENID).digest('hex');
  return { openid: context.OPENID, appid: context.APPID, userId };
}
async function findUser(userId) {
  // 查询不存在的用户时返回空数组；不把数据库故障当成“首次登录”。
  const result = await collection('users').where({ _id: userId }).limit(1).get();
  return result.data[0] || null;
}
async function currentUser() {
  const identity = wxIdentity();
  const user = await findUser(identity.userId);
  if (!user) throw fault('PROFILE_REQUIRED', '请先在“我的”页面连接微信身份');
  if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
  if (user._openid !== identity.openid || user.appId !== identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
  return { identity, user };
}
function requirePermission(user, permission) {
  if (!policy.can(user, permission)) throw fault('FORBIDDEN', '当前账号没有此操作权限');
}
function asIso(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}
function safeUser(user) {
  return { userId: user._id, nickname: user.nickname || '校园观察者', avatarFileId: user.avatarFileId || '', role: user.role, permissions: policy.effectivePermissions(user), status: user.status };
}
function endpoint(name, handler) {
  return async (event, context) => {
    const requestId = (context && context.request_id) || crypto.randomBytes(8).toString('hex');
    try { return { ok: true, code: 'OK', data: await handler(event || {}), requestId }; }
    catch (error) {
      console.error('[' + name + ']', { requestId, code: error.businessCode || error.errCode || 'INTERNAL_ERROR', message: error.message });
      return { ok: false, code: error.businessCode || 'INTERNAL_ERROR', message: error.businessCode ? error.message : '云端暂时无法完成，请提供请求编号协助排查', requestId };
    }
  };
}
module.exports = { cloud, db, collection, tableName, policy, fault, wxIdentity, findUser, currentUser, requirePermission, asIso, safeUser, endpoint };
