const crypto = require('crypto');
const PROVIDER = 'wechat_msg_sec_check_v2';
const digest = nickname => crypto.createHash('sha256').update(nickname, 'utf8').digest('hex');

function approvedNickname(user) {
  const safety = user && user.nicknameSafety;
  return !!(user && typeof user.nickname === 'string' && user.nickname.length > 0 && user.nickname.length <= 30 &&
    safety && safety.status === 'approved' && safety.provider === PROVIDER &&
    safety.contentHash === digest(user.nickname) && typeof safety.traceId === 'string' && safety.traceId.length > 0);
}

async function checkNickname(runtime, nickname, auth, previous) {
  if (previous && previous.nickname === nickname && approvedNickname(previous)) return previous.nicknameSafety;
  const check = runtime.cloud && runtime.cloud.openapi && runtime.cloud.openapi.security && runtime.cloud.openapi.security.msgSecCheck;
  if (typeof check !== 'function') throw runtime.fault('NICKNAME_CHECK_UNAVAILABLE', '昵称安全检查暂时不可用，请稍后再保存');
  let timer, result;
  try {
    // 身份只取自可信微信上下文，禁止客户端指定被检测用户或审核结论。
    result = await Promise.race([
      runtime.cloud.openapi.security.msgSecCheck({ version: 2, scene: 1, openid: auth.identity.openid, content: nickname, nickname }),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('nickname check timeout')), 1800); })
    ]);
  } catch (error) {
    if (error && (error.errCode === 87014 || error.errcode === 87014)) throw runtime.fault('NICKNAME_NOT_ALLOWED', '昵称未通过安全检查，请换一个昵称');
    throw runtime.fault('NICKNAME_CHECK_UNAVAILABLE', '昵称安全检查暂时不可用，请稍后再保存');
  } finally { clearTimeout(timer); }
  const code = result && (result.errCode === undefined ? result.errcode : result.errCode);
  const suggest = result && result.result && result.result.suggest;
  if (code === 87014 || (code === 0 && ['risky', 'review'].includes(suggest))) throw runtime.fault('NICKNAME_NOT_ALLOWED', '昵称未通过安全检查，请换一个昵称');
  const traceId = result && (result.traceId || result.trace_id);
  if (code !== 0 || suggest !== 'pass' || typeof traceId !== 'string' || !traceId.trim() || traceId.length > 128) {
    throw runtime.fault('NICKNAME_CHECK_UNAVAILABLE', '昵称安全检查暂时不可用，请稍后再保存');
  }
  return { provider: PROVIDER, status: 'approved', contentHash: digest(nickname), traceId, checkedAt: runtime.db.serverDate() };
}

module.exports = { approvedNickname, checkNickname };
