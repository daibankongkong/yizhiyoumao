const { call } = require('./cloud');
// AI 只返回候选，不更改猫咪身份或审核状态；未配置时保留手动确认流程。
async function recognize(uploadSessionId, options = {}) {
  try {
    // analyze 本身核验服务开关，省去识别前额外的一次云函数往返。
    return await call('aiRecognize', { action: 'analyze', uploadSessionId, externalAiConsent: options.externalAiConsent === true });
  } catch (error) {
    if (error.code !== 'AI_NOT_CONFIGURED') throw error;
    return {provider:'unconfigured', configured:false, status:'not_configured', candidates:[], requiresHumanConfirmation:true};
  }
}
module.exports = { recognize };
