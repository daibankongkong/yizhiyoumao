const participation = require('../../services/participation');
const { errorText } = require('../../utils/submission-draft');
Page({
  data: { item: null, loading: true, error: '', imageError: false },
  onLoad(options) { this._alive = true; this._generation = 0; this._shown = false; this._id = options.id || ''; return this.load(); },
  onShow() { this.startTimer(); if (!this._shown) { this._shown = true; return; } return this.load(); },
  startTimer() { this.stopTimer(); if (typeof setInterval === 'function') this._timer = setInterval(() => { if (!this._previewing) this.load(); }, 30000); },
  stopTimer() { if (this._timer && typeof clearInterval === 'function') clearInterval(this._timer); this._timer = null; },
  onHide() { this.stopTimer(); this._generation += 1; this.setData({ item: null }); },
  onUnload() { this.stopTimer(); this._alive = false; this._generation += 1; },
  async onPullDownRefresh() { try { await this.load(); } finally { wx.stopPullDownRefresh(); } },
  async load() {
    const generation = ++this._generation; this.setData({ item: null, loading: true, error: '', imageError: false });
    try { const item = await participation.announcement(this._id); if (this._alive && generation === this._generation) this.setData({ item }); }
    catch (error) { if (this._alive && generation === this._generation) this.setData({ error: errorText(error) }); }
    finally { if (this._alive && generation === this._generation) this.setData({ loading: false }); }
  },
  imageFailed() { if (this._alive) this.setData({ imageError: true }); },
  async previewImage(event) {
    if (this._previewing || !this.data.item) return;
    const generation = this._generation, version = this.data.item.publishVersion; this._previewing = true;
    try {
      const item = await participation.announcement(this._id);
      if (!this._alive || generation !== this._generation) return;
      this.setData({ item });
      if (!item || item.publishVersion !== version) { wx.showToast({ title: '公告已变更，请重新查看', icon: 'none' }); return; }
      const image = item.images[Number(event.currentTarget.dataset.index)];
      if (image) wx.previewImage({ current: image.url, urls: item.images.map(i => i.url), fail() { wx.showToast({ title: '图片暂时无法查看，请刷新公告', icon: 'none' }); } });
    } catch (error) { if (this._alive && generation === this._generation) this.setData({ item: null, error: errorText(error) }); }
    finally { this._previewing = false; }
  }
});
