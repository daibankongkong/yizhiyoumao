const test = require('node:test');
const assert = require('node:assert/strict');
const { checkNickname, approvedNickname } = require('../cloud-shared/nickname-safety');
const auth = { identity: { openid: 'trusted-openid' } };
function runtime(check) {
  return { cloud: check ? { openapi: { security: { msgSecCheck: check } } } : {},
    db: { serverDate: () => new Date() }, fault: (code, message) => Object.assign(new Error(message), { businessCode: code }) };
}
test('文字安全检查严格识别通过结果，使用可信身份并记录精确昵称指纹', async () => {
  let payload;
  const r = runtime(async value => { payload = value; return { errcode: 0, result: { suggest: 'pass' }, trace_id: 'trace-123' }; });
  const safety = await checkNickname(r, '校园猫咪观察员', auth);
  assert.deepEqual(payload, { version: 2, scene: 1, openid: 'trusted-openid', content: '校园猫咪观察员', nickname: '校园猫咪观察员' });
  assert.equal(approvedNickname({ nickname: '校园猫咪观察员', nicknameSafety: safety }), true);
  assert.equal(approvedNickname({ nickname: '其他昵称', nicknameSafety: safety }), false);
  await checkNickname(runtime(async () => { throw new Error('must not call'); }), '校园猫咪观察员', auth, { nickname: '校园猫咪观察员', nicknameSafety: safety });
});
test('风险、复核、未知和故障响应都不能当作通过；没有配置不能静默放行', async () => {
  for (const response of [null, { errCode: '0', result: { suggest: 'pass' }, traceId: 'trace' },
    { errCode: 0, result: { suggest: 'pass' } }, { errCode: -1, result: { suggest: 'pass' }, traceId: 'trace' },
    { errCode: 0, result: { suggest: 'unknown' }, traceId: 'trace' }]) {
    await assert.rejects(checkNickname(runtime(async () => response), '猫咪', auth), error => error.businessCode === 'NICKNAME_CHECK_UNAVAILABLE');
  }
  for (const suggest of ['review', 'risky']) await assert.rejects(checkNickname(runtime(async () => ({ errCode: 0, result: { suggest }, traceId: 'trace' })), '猫咪', auth), error => error.businessCode === 'NICKNAME_NOT_ALLOWED');
  await assert.rejects(checkNickname(runtime(async () => { throw { errCode: 87014 }; }), '猫咪', auth), error => error.businessCode === 'NICKNAME_NOT_ALLOWED');
  await assert.rejects(checkNickname(runtime(), '猫咪', auth), error => error.businessCode === 'NICKNAME_CHECK_UNAVAILABLE');
});
test('安全接口超时拒绝保存，不沿用未审核的旧昵称', async () => {
  await assert.rejects(checkNickname(runtime(() => new Promise(() => {})), '猫咪', auth), error => error.businessCode === 'NICKNAME_CHECK_UNAVAILABLE');
  assert.equal(approvedNickname({ nickname: '旧昵称', rankingConsent: true }), false);
});
