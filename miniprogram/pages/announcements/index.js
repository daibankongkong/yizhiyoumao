const catalog = require('../../services/catalog');
const { createManualView } = require('../../utils/public-view');
const routes = require('../../config/routes');
const { navigate } = require('../../utils/navigation');
const { dateLabel } = require('../../utils/dates');
const { ANNOUNCEMENT_CATEGORIES } = require('../../config/enums');
const { errorText } = require('../../utils/submission-draft');
Page({
  data: { items: [], visibleItems: [], tabs: [{ label: '全部', value: 'all' }].concat(ANNOUNCEMENT_CATEGORIES.map(value => ({ label: value, value }))), category: 'all', loading: true, error: '' },
  onLoad() { this._alive = true; this._visible = true; this._generation = 0; this._shown = false; this._view = createManualView(); return this.loadItems(); },
  onShow() { this._visible = true; if (!this._shown) { this._shown = true; return; } if (!this._pending && !(this._view && this._view.fresh())) return this.loadItems(); },

  onHide() { this._visible = false; this._generation += 1; this._pending = false; },
  onUnload() { this._visible = false; this._alive = false; this._generation += 1; if (this._view) this._view.dispose(); },
  async onPullDownRefresh() { try { await this.loadItems(); } finally { wx.stopPullDownRefresh(); } },
  async loadItems() {
    if (this._pending) return;
    const generation = ++this._generation, startedAt = Date.now(); this._pending = true; this.setData({ loading: !(this._view && this._view.fresh()), error: '' });
    try {
      const items = (await catalog.listAnnouncements()).map(item => Object.assign({}, item, { publishedLabel: dateLabel(item.publishedAt) }));
      if (this._alive && generation === this._generation) { if (this._view && !this._view.accept(startedAt)) throw new Error('公告读取超时，请重试'); this.setData({ items, visibleItems: items.filter(item => this.data.category === 'all' || item.category === this.data.category) }); }
    } catch (error) { if (this._alive && generation === this._generation) { if (this._view) this._view.clear(); this.setData({ items: [], visibleItems: [], error: errorText(error) }); } }
    finally { if (this._alive && generation === this._generation) { this._pending = false; this.setData({ loading: false }); } }
  },
  filter() { this.setData({ visibleItems: this.data.items.filter(item => this.data.category === 'all' || item.category === this.data.category) }); },
  changeCategory(event) { const category = event.detail.value; if (this.data.tabs.some(t => t.value === category)) { this.setData({ category }); this.filter(); } },
  open(event) { navigate(routes.announcement_detail + '?id=' + encodeURIComponent(event.currentTarget.dataset.id)); }
});
