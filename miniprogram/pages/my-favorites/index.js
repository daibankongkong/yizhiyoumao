const api = require('../../services/cat-community');
const catalog = require('../../services/catalog');
const { createManualView } = require('../../utils/public-view');
const { errorText } = require('../../utils/submission-draft');
const { navigate } = require('../../utils/navigation');
const { sortFavorites } = require('../../utils/favorite-updates');
Page({
  data: { cats: [], loading: true, error: '' },
  onLoad() { this._alive = true; this._visible = true; this._generation = 0; this._view = createManualView(); return this.load(); },
  onShow() { this._visible = true; if (this._shown && !this._view.fresh()) this.load(); this._shown = true; },

  onHide() { this._visible = false; this._generation++; this._pending = false; this._view.clear(); this.setData({ cats: [] }); },
  onUnload() { this._alive = false; this._generation++; this._view.dispose(); },
  async onPullDownRefresh() { try { await this.load(); } finally { wx.stopPullDownRefresh(); } },
  async load() {
    if (!this._alive || this._pending) return;
    const generation = ++this._generation, started = Date.now(); this._pending = true;
    this.setData({ loading: !this._view.fresh(), error: '' });
    try {
      const favorites = await api.favorites(), cats = [];
      for (let i = 0; i < favorites.catIds.length; i += 20) cats.push(...await catalog.getCatsByIds(favorites.catIds.slice(i, i + 20), true));
      if (!this._alive || !this._visible || generation !== this._generation) return;
      if (!this._view.accept(started)) throw new Error('内容已过期，请重新读取');
      this.setData({ cats: sortFavorites(cats, favorites.catIds) });
    } catch (e) { if (this._alive && generation === this._generation) { this._view.clear(); this.setData({ cats: [], error: errorText(e) }); } }
    finally { if (this._alive && generation === this._generation) { this._pending = false; this.setData({ loading: false }); } }
  },
  open(event) { const id = event.currentTarget.dataset.id; if (this.data.cats.some(c => c._id === id)) navigate('/pages/cat-detail/index?id=' + encodeURIComponent(id)); },
  home() { navigate('/pages/home/index'); }
});
