const functions = require('../config/cloud-functions');
function call(name, data) {
  const deployedName = functions[name];
  if (!deployedName) return Promise.reject(Object.assign(new Error('未知云函数'), { code: 'INVALID_FUNCTION' }));
  const app = getApp();
  if (!app.globalData.cloudReady) {
    return Promise.reject(Object.assign(new Error(app.globalData.cloudError || '云开发尚未连接'), { code: 'CLOUD_NOT_READY' }));
  }
  return wx.cloud.callFunction({ name: deployedName, data: data || {} }).then(response => {
    const result = response.result;
    if (!result || result.ok !== true) {
      console.error('[一职有猫 云函数]', { name, code: result && result.code, requestId: result && result.requestId });
      throw Object.assign(new Error((result && result.message) || '云函数返回异常'), { code: (result && result.code) || 'BAD_RESPONSE', requestId: result && result.requestId });
    }
    return result.data;
  });
}
module.exports = { call };
