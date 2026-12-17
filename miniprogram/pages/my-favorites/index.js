const api = require('../../services/cat-community');
const catalog = require('../../services/catalog');
const albums = require('../../services/public-albums');
const { createManualView, MAX_AGE } = require('../../utils/public-view');
const { errorText } = require('../../utils/submission-draft');
const { navigate } = require('../../utils/navigation');
const { sortFavorites, recentPhoto } = require('../../utils/favorite-updates');

// 收藏最多有 200 项，列表无需传送全部档案、长简介和互动统计。
function favoriteFields({ _id, name, frequentLocationName, coatColor, coverFileId, photoUpdates }) {
  return { _id, name, frequentLocationName, coatColor, coverFileId, photoUpdates };
}

function favoriteList(cats) {
  return {
    cats,
    recentCount: cats.filter(cat => cat.hasRecentPhotos).length,
    unknownCount: cats.filter(cat => !cat.photoStatsKnown).length
  };
}

Page({
  data: { ...favoriteList([]), recentOnly: false, loading: true, refreshing: false, error: '' },
  onLoad() { this._alive = true; this._visible = true; this._generation = 0; this._view = createManualView(); return this.load(); },
  onShow() { this._visible = true; if (this._shown && !this._view.fresh()) return this.load(); this._shown = true; },
  onHide() {
    this._visible = false; this._generation++; this._pending = false;
    this.stopPhotos(); this._view.clear();
    this.setData(favoriteList([]));
  },
  onUnload() { this._alive = false; this._generation++; this.stopPhotos(); this._view.dispose(); },
  async onPullDownRefresh() { try { await this.load(); } finally { wx.stopPullDownRefresh(); } },
  async load() {
    if (!this._alive || !this._visible || this._pending) return;
    const generation = ++this._generation, started = Date.now();
    const current = () => this._alive && this._visible && generation === this._generation;
    this._pending = true;
    this.stopPhotos();
    this.setData({ loading: !this._view.fresh(), refreshing: true, error: '' });
    try {
      const { catIds } = await api.favorites(), cats = [];
      for (let i = 0; i < catIds.length; i += 20) {
        if (!current()) return;
        const ids = catIds.slice(i, i + 20);
        const rows = await catalog.getCatsByIds(ids, true);
        cats.push(...rows.filter(cat => ids.includes(cat._id)).map(favoriteFields));
      }
      if (!current()) return;
      if (!this._view.accept(started)) throw new Error('内容已过期，请重新读取');
      this.setData(favoriteList(sortFavorites(cats, catIds)));
    } catch (e) {
      if (current()) {
        this._view.clear();
        this.setData({ ...favoriteList([]), error: errorText(e) });
      }
    } finally {
      if (current()) {
        this._pending = false;
        this.setData({ loading: false, refreshing: false }, () => this.watchPhotos());
      }
    }
  },
  toggleRecent() {
    if (!this._visible || this._pending) return;
    this.stopPhotos();
    const patch = { recentOnly: !this.data.recentOnly };
    this.data.cats.forEach((cat, index) => {
      if (cat.update) patch['cats[' + index + '].update'] = null;
    });
    this.setData(patch, () => this.watchPhotos());
  },
  stopPhotos() {
    if (this._photos && this._photos.observer) this._photos.observer.disconnect();
    this._photos = null;
  },
  watchPhotos() {
    if (!this._alive || !this._visible || this._pending || this._photos || !this.data.recentOnly || !this.data.recentCount) return;
    const session = this._photos = { visible: new Set(), pending: new Set() };
    const show = id => {
      session.visible.add(id);
      this.loadPhoto(id);
    };
    if (typeof this.createIntersectionObserver !== 'function') {
      this.data.cats.filter(cat => cat.hasRecentPhotos).forEach(cat => show(cat._id));
      return;
    }
    // 只为接近视口的收藏排队。共用图鉴的两路并发上限，滚出后跳过未开始的请求。
    session.observer = this.createIntersectionObserver({ thresholds: [0], observeAll: true });
    session.observer.relativeToViewport({ top: 200, bottom: 200 }).observe('.favorite-cat', entry => {
      if (session !== this._photos) return;
      const id = entry.dataset && entry.dataset.id || (entry.id || '').slice('favorite-'.length);
      if (!id) return;
      if (entry.intersectionRatio > 0) show(id);
      else session.visible.delete(id);
    });
  },
  async loadPhoto(id, retry = false) {
    const session = this._photos;
    const cat = this.data.cats.find(item => item._id === id);
    if (!session || !session.visible.has(id) || session.pending.has(id) || !cat || !cat.hasRecentPhotos) return;
    if (!retry && cat.update && (cat.update.error || Date.now() - cat.update.startedAt < MAX_AGE)) return;
    const needed = () => this._photos === session && session.visible.has(id);
    session.pending.add(id);
    if (cat.update) this.setPhoto(id, null);
    try {
      const response = await albums.loadPage(id, null, needed);
      if (!response || !needed()) return;
      const { result, startedAt } = response;
      if (result.catAvailable === false) {
        session.visible.delete(id);
        this.setData(favoriteList(this.data.cats.filter(item => item._id !== id)));
        return;
      }
      if (Date.now() - startedAt >= MAX_AGE) throw new Error('照片链接已过期');
      this.setPhoto(id, { ...recentPhoto(cat, result), startedAt });
    } catch (_) {
      if (needed()) this.setPhoto(id, { error: '新照片读取失败' });
    } finally { session.pending.delete(id); }
  },
  setPhoto(id, update) {
    const index = this.data.cats.findIndex(cat => cat._id === id);
    if (index >= 0) this.setData({ ['cats[' + index + '].update']: update });
  },
  photoFailed(event) {
    const { id, src } = event.currentTarget.dataset;
    const cat = this.data.cats.find(item => item._id === id);
    if (this._photos && cat && cat.update && cat.update.src === src) this.setPhoto(id, { error: '新照片加载失败' });
  },
  coverFailed(event) {
    const { id, src } = event.currentTarget.dataset;
    const index = this.data.cats.findIndex(cat => cat._id === id && cat.coverThumbnail === src);
    if (!this.data.recentOnly && index >= 0) this.setData({ ['cats[' + index + '].coverFailed']: true });
  },
  openPhoto(event) {
    const { id } = event.currentTarget.dataset;
    const cat = this.data.cats.find(item => item._id === id);
    if (!cat) return;
    if (this.data.recentOnly && cat.update && cat.update.error) {
      return cat.update.refresh ? this.load() : this.loadPhoto(id, true);
    }
    if (!this.data.recentOnly && cat.coverFailed) return this.load();
    this.open(event);
  },
  open(event) {
    const { id, tab } = event.currentTarget.dataset;
    const cat = this.data.cats.find(item => item._id === id);
    if (!cat || (this.data.recentOnly && !cat.hasRecentPhotos)) return;
    navigate('/pages/cat-detail/index?id=' + encodeURIComponent(id) + (tab === 'album' ? '&tab=album' : ''));
  },
  home() { navigate('/pages/home/index'); }
});
