const config = require('../../config/env');
const routes = require('../../config/routes');
const catalog = require('../../services/catalog');
const { navigate } = require('../../utils/navigation');
const { createManualView } = require('../../utils/public-view');
const { orderCats } = require('../../utils/cat-order');
// 只向视图层同步实际变化，避免定时核验把相同卡片重新发送一遍。
// 仍比较完整字段（包括图片签名），不把结果当作公开内容缓存。
const searchText = new WeakMap();
function matchesKeyword(cat, word) {
  let text = searchText.get(cat);
  if (text === undefined) {
    text = [cat.name, ...(cat.aliases || []), cat.coatColor, cat.frequentLocationName].filter(Boolean).join(' ').toLowerCase();
    searchText.set(cat, text);
  }
  return text.includes(word);
}

function sameData(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && sameData(a[key], b[key]));
}
const { watchSubmissionAvailability } = require('../../utils/submission-availability');

Page(watchSubmissionAvailability({
  data: { headerInset: 72, favorites: {}, demo: config.mode === 'demo', cats: [], visibleCats: [], expandedCatId: '', expandedCat: null, expandedPhoto: null, keyword: '', recentOnly: false, searchFocused: false, areas: ['食堂', '图书馆', '操场'], area: '', locations: ['全部地点'], colors: ['全部毛色'], locationIndex: 0, colorIndex: 0, loading: true, error: '', catalogTitle: '校园猫咪图鉴', photoMotionEnabled: true, refreshing: false, pageVisible: true },
  updateData(values) {
    const patch = {};
    Object.keys(values).forEach(key => { if (!sameData(this.data[key], values[key])) patch[key] = values[key]; });
    if (Object.keys(patch).length) this.setData(patch);
  },
  clearCatalog() {
    this._catalogLoaded = false;
    this.updateData({ cats: [], visibleCats: [], expandedCatId: '', expandedCat: null, expandedPhoto: null, loading: !!this._visible });
  },
  updateHeaderInset() {
    const menu = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
    const info = wx.getWindowInfo && wx.getWindowInfo();
    const statusBar = info && info.statusBarHeight || 0;
    const bottom = menu && menu.bottom > statusBar ? menu.bottom : (statusBar || 28) + 44;
    this.updateData({ headerInset: Math.ceil(bottom) + 4 });
  },
  onResize() { this.updateHeaderInset(); },
  onLoad() {
    this.updateHeaderInset();
    this._visible = true;
    this._view = createManualView();
    return this.loadCats();
  },
  onShow() {
    this._visible = true; this.updateData({ pageVisible: true });
    this.readFavorites();
    if (typeof wx.showShareMenu === 'function') {
      wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'], fail() {} });
    }
    if (this._shown && !this._pending && !(this._view && this._view.fresh())) return this.loadCats();
    this._shown = true;

  },
  async readFavorites() {
    const generation = this._favoritesGeneration = (this._favoritesGeneration || 0) + 1;
    try {
      const result = await require('../../services/cat-community').favorites();
      if (this._visible && generation === this._favoritesGeneration) {
        this.updateData({ favorites: Object.fromEntries(result.catIds.map(id => [id, true])) });
      }
    } catch (_) { /* 公开图鉴在未登录时仍可浏览。 */ }
  },
  async favoriteCat(event) {
    const id = event.detail.catId;
    if (this._favoriteBusy || !this.data.cats.some(cat => cat._id === id)) return;
    const desired = !this.data.favorites[id];
    this._favoriteBusy = true;
    try {
      const api = require('../../services/cat-community');
      const { mine, available } = await api.mine(id);
      if (!available || !mine) throw new Error('档案暂时不可用');
      if (!this._visible) return;
      if (mine.favorite !== desired) {
        await api.save({ catId: id, kind: 'favorite', value: desired, expectedVersion: mine.version,
          requestKey: require('../../utils/submission-draft').requestKey() });
      }
      if (this._visible) {
        this._favoritesGeneration++;
        this.updateData({ favorites: Object.assign({}, this.data.favorites, { [id]: desired }) });
        wx.showToast({ title: desired ? '已加入收藏' : '已取消收藏', icon: 'none' });
      }
    } catch (error) {
      if (this._visible) { wx.showToast({ title: error.message || '请重试', icon: 'none' }); this.readFavorites(); }
    } finally { this._favoriteBusy = false; }
  },
  togglePhotoMotion() { this.updateData({ photoMotionEnabled: !this.data.photoMotionEnabled }); },

  onUnload() { this._visible = false; if (this._view) this._view.dispose(); this._requestId = (this._requestId || 0) + 1; },
  onHide() { this._visible = false; this.updateData({ pageVisible: false, searchFocused: false }); this._requestId = (this._requestId || 0) + 1; this._pending = false; this.closeExpanded(); if (this._view && !this._view.fresh()) this.clearCatalog(); },
  async onPullDownRefresh() { try { await this.refreshCatalog(); } finally { wx.stopPullDownRefresh(); } },
  async retryCover(event) {
    const id = event.detail.catId;
    if (!this._visible || this._pending || !this.data.cats.some(cat => cat._id === id)) return;
    const requestId = this._requestId;
    try {
      const fresh = await catalog.getCat(id);
      if (!this._visible || requestId !== this._requestId) return;
      const cats = this.data.cats.flatMap(cat => cat._id === id ? (fresh ? [fresh] : []) : [cat]);
      const expanded = this.data.expandedCatId === id;
      this.updateData(Object.assign({ cats }, this.filtered(Object.assign({}, this.data, { cats })),
        expanded ? { expandedCat: fresh, expandedCatId: fresh ? id : '', expandedPhoto: fresh ? this.data.expandedPhoto : null } : {}));
      for (const card of this.selectAllComponents ? this.selectAllComponents('.catalog-cat') : []) {
        if (fresh && fresh.coverFileId && card.data.cat._id === id && card.data.cat.coverFileId === fresh.coverFileId) {
          card.syncSlides({}, { retryId: 'cover' });
        }
      }
    } catch (_) {
      if (this._visible && typeof wx.showToast === 'function') wx.showToast({ title: '照片暂时无法读取，请再试一次', icon: 'none' });
    }
  },
  async refreshCatalog({ reshuffle = true } = {}) {
    if (this._pending || this.data.refreshing) return;
    this.setData({ refreshing: true });
    try {
      await this.loadCats({ reshuffle });
      if (!this._visible || this.data.error) return;
      const cards = this.selectAllComponents ? this.selectAllComponents('.catalog-cat') : [];
      await Promise.all(cards.map(card => card.refresh()));
    } finally { this.setData({ refreshing: false }); }
  },
  onTabItemTap() {
    // 点击首页使用当前数据本地换序，首次数据尚未返回时等待读取完成。
    if (!(this._view && this._view.fresh())) {
      this._reshuffleOnLoad = true;
      return;
    }
    const cats = orderCats(this.data.cats, this._displayOrder || [], true);
    this._displayOrder = cats.map(cat => cat._id);
    this.updateData(Object.assign({ cats }, this.filtered(Object.assign({}, this.data, { cats }))));
  },
  async loadCats(options = {}) {
    const requestId = this._requestId = (this._requestId || 0) + 1;

    this._pending = true;
    this.updateData({ loading: !this._catalogLoaded, error: '' });
    try {
      const records = await catalog.listCats();
      if (requestId !== this._requestId) return;
      const receivedAt = Date.now();
      if (this._view && !this._view.accept(receivedAt)) throw new Error('expired');
      this._catalogLoaded = true;
      const cats = orderCats(records, this._displayOrder || [], options.reshuffle === true || this._reshuffleOnLoad === true);
      this._reshuffleOnLoad = false;
      this._displayOrder = cats.map(cat => cat._id);
      // 筛选选项沿用数据顺序，不跟着卡片洗牌改变位置。
      const selectedLocation = this.data.locations[this.data.locationIndex], selectedColor = this.data.colors[this.data.colorIndex];
      const locations = ['全部地点'].concat(Array.from(new Set(records.map(cat => cat.frequentLocationName).filter(Boolean))));
      const colors = ['全部毛色'].concat(Array.from(new Set(records.map(cat => cat.coatColor).filter(Boolean))));
      const state = { cats, locations, area: this.data.area, colors, locationIndex: Math.max(0, locations.indexOf(selectedLocation)), colorIndex: Math.max(0, colors.indexOf(selectedColor)), keyword: this.data.keyword, recentOnly: this.data.recentOnly };
      const expandedCat = cats.find(cat => cat._id === this.data.expandedCatId) || null;
      this.updateData(Object.assign({}, state, this.filtered(state), { expandedCat, expandedCatId: expandedCat ? expandedCat._id : '', expandedPhoto: expandedCat ? this.data.expandedPhoto : null, loading: false }));
    } catch (error) {
      if (requestId === this._requestId) {
        if (!this._catalogLoaded) {
          if (this._view) this._view.clear();
          this.updateData({ cats: [], visibleCats: [], expandedCatId: '', expandedCat: null, expandedPhoto: null, error: '图鉴暂时没有打开，请稍后重试。' });
        } else if (options.reshuffle && typeof wx.showToast === 'function') {
          wx.showToast({ title: '暂时没能更新，请稍后再试', icon: 'none' });
        }
      }
    } finally { if (requestId === this._requestId) { this._pending = false; this.updateData({ loading: false }); } }
  },
  filtered(state) {
    const { cats, keyword, locationIndex, colorIndex, locations, colors } = state;
    const word = keyword.trim().toLowerCase();
    const catalogTitle = word ? '搜索结果' : locationIndex ? locations[locationIndex] + '的猫咪' : colorIndex ? colors[colorIndex] + '猫咪图鉴' : '校园猫咪图鉴';
    let visibleCats = cats;
    if (word || locationIndex || colorIndex || state.area) {
      visibleCats = cats.filter(cat => (!locationIndex || cat.frequentLocationName === locations[locationIndex])
        && (!colorIndex || cat.coatColor === colors[colorIndex])
        && (!state.area || (cat.frequentLocationName || '').includes(state.area))
        && (!word || matchesKeyword(cat, word)));
    }
    if (state.recentOnly) {
      const { recentPhotoTime } = require('../../utils/new-photos');
      const now = Date.now();
      visibleCats = visibleCats.map(cat => ({ cat, time: recentPhotoTime(cat, now) }))
        .filter(item => item.time).sort((a, b) => b.time - a.time).map(item => item.cat);
    }
    return { catalogTitle: state.area && !word ? state.area + '的猫咪' : catalogTitle, visibleCats };
  },
  focusSearch() { this.updateData({ searchFocused: true }); },
  blurSearch() { this.updateData({ searchFocused: false }); },
  clearSearch() { this.filter({ keyword: '' }); },
  search(event) { this.filter({ keyword: event.detail.value }); },
  locationChange(event) { this.filter({ locationIndex: Number(event.detail.value), area: '' }); },
  colorChange(event) { this.filter({ colorIndex: Number(event.detail.value) }); },
  toggleRecent() { this.filter({ recentOnly: !this.data.recentOnly }); },
  clearFilters() { this.filter({ area: '', keyword: '', locationIndex: 0, colorIndex: 0, recentOnly: false }); },
  filter(changes = {}) { const state = Object.assign({}, this.data, changes); this.updateData(Object.assign({}, changes, this.filtered(state), { expandedCatId: '', expandedCat: null, expandedPhoto: null })); },
  photoActions(event) {
    const cat = this.data.cats.find(item => item._id === event.detail.catId);
    if (!cat) return;
    if (this.data.expandedCatId === cat._id) { this.dismissCardHint(); return navigate(routes.cat_detail + '?id=' + encodeURIComponent(cat._id)); }
    let showCardHint = true;
    try { showCardHint = !wx.getStorageSync('yzym-card-hint-v1'); } catch (_) {}
    this.updateData({ expandedCatId: cat._id, expandedCat: cat, expandedPhoto: event.detail.photo || null, showCardHint });
  },
  dismissCardHint() { if (this.data.showCardHint) { try { wx.setStorageSync('yzym-card-hint-v1', true); } catch (_) {} this.updateData({showCardHint:false}); } },
  closeExpanded() { if (this.data.expandedCatId) this.dismissCardHint(); this.updateData({ expandedCatId: '', expandedCat: null, expandedPhoto: null }); },
  blockBackdropScroll() {},
  quickAction(event) {
    const { catId, action } = event.detail || {};
    if (catId !== this.data.expandedCatId || !this.data.cats.some(cat => cat._id === catId)) return;
    const id = encodeURIComponent(catId);
    if (action === 'upload' && !this.data.submissionPaused) return navigate(routes.upload + '?catId=' + id);
    if (action === 'notes') return navigate(routes.cat_notes + '?id=' + id);
    if (action === 'album') return navigate(routes.cat_detail + '?id=' + id + '&tab=album');
  },
  quickPlace(event) { this.filter({ locationIndex: 0, area: event.currentTarget.dataset.area }); },
  openPhoto() { if (!this.data.submissionPaused) return navigate(routes.upload); },
  openNewCat() { if (!this.data.submissionPaused) return navigate(routes.new_cat); },
  openLeaderboard() { navigate(routes.leaderboard); },
  onShareAppMessage() {
    return { title: '一职有猫 · 在校园里，记住每一只猫。', path: routes.home };
  },
  onShareTimeline() {
    return { title: '一职有猫 · 在校园里，记住每一只猫。', query: '' };
  }
}));
