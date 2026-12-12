const cloud = require('./cloud');
const auth = require('./auth');
const config = require('../config/env');
async function invoke(action, payload) {
  if (config.mode !== 'cloud') throw new Error('演示模式暂不保存真实互动');
  if (!getApp().globalData.user) await auth.login();
  return cloud.call('participation', Object.assign({}, payload, { action }));
}
module.exports = {
  mine: catId => invoke('getCatInteraction', { catId }),
  save: payload => invoke('setCatInteraction', payload),
  favorites: () => invoke('getFavorites', {})
};
