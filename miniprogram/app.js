const config = require('./config/env');
App({
  globalData: { user: null, cloudReady: false, cloudError: '', identityConnecting: false, identityError: '' },
  connectIdentity() {
    if (!this.globalData.cloudReady || config.mode !== 'cloud') return Promise.resolve(null);
    // 后台连接不阻塞公开浏览；失败保留个人页重试入口。
    return require('./services/auth').login(this).catch(() => null);
  },
  onShow() {
    if (this.globalData.cloudReady && !this.globalData.user && !this.globalData.identityConnecting) this.connectIdentity();
  },
  onLaunch() {
    require('./services/private-preview').cleanup().catch(() => {});
    if (config.mode === 'demo') return;
    if (config.mode !== 'cloud' || !config.cloudEnvId) {
      this.globalData.cloudError = '请在 config/env.js 填写环境 ID，并确认 mode 配置。';
      return;
    }
    if (!wx.cloud) {
      this.globalData.cloudError = '当前基础库不支持云开发，请更新微信开发者工具和基础库。';
      return;
    }
    try {
      wx.cloud.init({ env: config.cloudEnvId, traceUser: true });
      this.globalData.cloudReady = true;
      this.connectIdentity();
    } catch (error) {
      this.globalData.cloudError = error.message || error.errMsg || '云开发初始化失败';
    }
  }
});
