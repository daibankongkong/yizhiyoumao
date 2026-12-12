const config = require('../config/env');
const { call } = require('./cloud');
const auth = require('./auth');
async function invoke(action, payload) {
  if (config.mode !== 'cloud') return { enabled: false };
  if (!getApp().globalData.user) await auth.login();
  return call('notifications', Object.assign({}, payload, { action }));
}
function capabilities(context) { return invoke('capabilities', context); }
// 必须直接在按钮点击中调用；模板 ID 已在 capabilities 中提前读取。
// 这里不能先 await 登录或云函数，否则微信会丢失用户手势。
function authorize(templateId) {
  return new Promise((resolve, reject) => {
    if (!templateId || typeof wx.requestSubscribeMessage !== 'function') {
      reject(new Error('当前微信版本暂不支持消息订阅，请在“我的”查看审核进度'));
      return;
    }
    wx.requestSubscribeMessage({
      tmplIds: [templateId],
      success(result) { resolve(!!result && result[templateId] === 'accept'); },
      fail() { reject(new Error('未能打开微信订阅窗口，可稍后重试或在“我的”查看进度')); }
    });
  });
}
function recordSubscription(payload) { return invoke('recordSubscription', payload); }
function cancelQueueSubscription(payload) { return invoke('cancelQueueSubscription', Object.assign({},payload,{channel:'reviewQueue'})); }
module.exports = { capabilities, authorize, recordSubscription, cancelQueueSubscription };
