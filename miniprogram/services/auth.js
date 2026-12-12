const config = require('../config/env');
const { call } = require('./cloud');
let pending = null;
function login(appContext) {
  if (config.mode === 'demo') return Promise.reject(Object.assign(new Error('演示模式暂不连接微信身份'), { code: 'DEMO_MODE' }));
  // 启动、个人页和投稿共用正在进行的连接；不在本地缓存角色或身份。
  if (pending) return pending;
  const app = appContext || getApp();
  app.globalData.identityConnecting = true;
  app.globalData.identityError = '';
  const request = Promise.resolve().then(() => call('login')).then(user => {
    app.globalData.user = user;
    return user;
  }, error => {
    app.globalData.user = null;
    app.globalData.identityError = error.message || '微信身份暂时没有连上';
    throw error;
  }).finally(() => {
    if (pending === request) pending = null;
    app.globalData.identityConnecting = false;
  });
  pending = request;
  return request;
}
module.exports = { login };
