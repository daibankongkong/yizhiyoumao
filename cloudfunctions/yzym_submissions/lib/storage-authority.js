const cloudbase = require('@cloudbase/node-sdk');
function unavailable() { return Object.assign(new Error('照片归属暂时无法确认，请重新上传或稍后重试'), { businessCode: 'UPLOAD_OWNER_UNVERIFIED' }); }
function createStorageAuthority(config) {
  const app = cloudbase.init({ env: config.environmentId });
  return {
    async assertOwner(fileId, auth) {
      // node SDK 从微信云函数可信上下文读取身份，不接受 event、客户端 OPENID 或改写环境变量。
      const current = app.auth().getUserInfo();
      if (!current || current.openId !== auth.identity.openid || current.appId !== auth.identity.appid) throw unavailable();
      let response;
      try { response = await app.getFileAuthority({ fileList: [{ path: fileId, type: 'READWRITE' }] }); }
      catch (_) { throw unavailable(); }
      // 正式启用前必须真实验证此接口对本人 pending 通过，对 sealed/他人文件拒绝。
      if (!config.authorityResponseVerified || !response || response.code || !Array.isArray(response.data) || response.data.length !== 1) throw unavailable();
      const item = response.data[0];
      // 已实测：拒绝项也会有非空 cosFileId，只有 read/write 两个明确 true 才代表通过。
      if (!item || typeof item.cosFileId !== 'string' || item.cosFileId.length < 1 || item.cosFileId.length > 2000 ||
          item.path !== fileId || item.read !== true || item.write !== true || (item.code && item.code !== 'SUCCESS')) throw unavailable();
    }
  };
}
module.exports = { createStorageAuthority };
