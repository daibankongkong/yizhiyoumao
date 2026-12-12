const routes = require('../../config/routes');

// 兼容已发出的体验二维码：旧路径 pages/index/index 统一进入首页 tab。
Page({
  data: { opening: true, error: '' },
  onLoad() {
    this.openHome();
  },
  openHome() {
    if (this._opening) return;
    this._opening = true;
    this.setData({ opening: true, error: '' });
    wx.switchTab({
      url: routes.home,
      fail: () => {
        this.setData({ opening: false, error: '暂时无法进入首页，请重试。' });
      },
      complete: () => {
        this._opening = false;
      }
    });
  }
});
