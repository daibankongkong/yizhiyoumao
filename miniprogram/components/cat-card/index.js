const albums = require('../../services/public-albums');
const { createManualView } = require('../../utils/public-view');
const { thumbnailUrl } = require('../../utils/public-photo');
const imageKey = url => String(url || '').split('?')[0];
const sameStars = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);
const sameSlides = (left, right) => left.length === right.length && left.every((slide, index) => {
  const other = right[index];
  return slide.id === other.id && slide.kind === other.kind && slide.url === other.url && slide.src === other.src && slide.failed === other.failed && slide.ready === other.ready;
});
Component({
  properties: { favorite: { type: Boolean, value: false }, catalogTile: { type: Boolean, value: false }, focusReveal: { type: Boolean, value: false }, motionEnabled: { type: Boolean, value: true }, cat: { type: Object, value: {}, observer(cat) { if (this._alive) this.syncCat(cat); } }, expanded: { type: Boolean, value: false }, hintVisible: { type: Boolean, value: false }, initialPhoto: { type: Object, value: null }, submissionPaused: { type: Boolean, value: false } },
  data: { ratingStars: [false, false, false, false, false], ratingLabel: '猫友尚未评分', newPhotos: false, slides: [], current: 0, inView: false, retainPhotos: false, albumLoading: false, albumLoaded: false, albumError: '', retryingImage: '', nextCursor: null, unavailable: false },
  lifetimes: {
    attached() {
      this._alive = true; this._pageVisible = true; this._serial = 0; this._rows = []; this._loadedPages = 0;
      this._loadedImages = new Map(); this._latestUrls = new Map(); this._stale = true;
      this._initialPhotoId = this.data.initialPhoto && this.data.initialPhoto.id;
      this._view = createManualView();
      this.syncCat(this.data.cat);
    },
    ready() { this._ready = true; this.watchVisibility(); },
    detached() { this._alive = false; this.suspend(true); }
  },
  pageLifetimes: {
    hide() { this._pageVisible = false; this.suspend(); },
    show() { if (!this._alive || this._pageVisible) return; this._pageVisible = true; this.setData({ newPhotos: !!(this.data.cat && this.data.cat.latestPhotoApprovedAt && require('../../utils/new-photos').hasNew(this.data.cat)) }); this.watchVisibility(); }
  },
  methods: {
    toggleFavorite() { this.triggerEvent('favorite', { catId: this.data.cat._id }); },
    syncCat(cat) {
      const overall = cat && cat.community && cat.community.overall;
      const rated = typeof overall === 'number' && Number.isFinite(overall) && overall >= 0 && overall <= 5;
      const count = rated ? Math.round(overall) : 0;
      const patch = {
        newPhotos: !!(cat && cat.latestPhotoApprovedAt && require('../../utils/new-photos').hasNew(cat)),
        ratingStars: [1, 2, 3, 4, 5].map(n => n <= count),
        ratingLabel: rated ? '猫友评分 ' + overall + ' 星' : '猫友尚未评分'
      };
      const id = cat && cat._id || '';
      if (id !== this._catId) {
        this._catId = id; this._serial++; this._pending = false; this._rows = []; this._loadedPages = 0;
        this._loadedImages.clear(); this._latestUrls.clear(); this._stale = true;
        this._view.clear();
        Object.assign(patch, { current: 0, retainPhotos: false, albumLoaded: false, albumLoading: false, albumError: '', retryingImage: '', nextCursor: null, unavailable: false });
      }
      this.syncSlides(patch);
      if (!this.data.albumLoaded && this.canLoad()) this.loadAlbum(false);
    },
    syncSlides(patch = {}, options = {}) {
      const state = Object.assign({}, this.data, patch);
      const selected = state.slides[state.current] || state.initialPhoto, cover = state.cat && state.cat.coverFileId;
      const slides = [], urls = new Set();
      const previous = new Map(this.data.slides.map(slide => [slide.id, slide]));
      const latest = new Map();
      const add = row => {
        if (!row.url || urls.has(imageKey(row.url))) return;
        urls.add(imageKey(row.url));
        latest.set(row.id, row.url);
        const old = previous.get(row.id);
        const retry = options.retryId === row.id;
        const preserve = !retry && old && !old.failed && this._loadedImages.get(row.id) === old.url
          && this.imageMounted(row.id, old.url) && imageKey(old.url) === imageKey(row.url);
        const url = preserve ? old.url : row.url;
        const src = state.catalogTile && !state.expanded ? thumbnailUrl(url) : url;
        slides.push(Object.assign({}, row, { url, src, ready: !retry && !!(state.focusReveal && this._loadedImages.get(row.id) === url), failed: !retry && !!(old && old.url === url && old.failed) }));
      };
      if (!state.unavailable) {
        if (cover) add({ id: 'cover', kind: 'cover', url: cover });
        this._rows.forEach(row => add({ id: row._id, kind: 'album', url: row.imageUrl }));
      }
      this._latestUrls = latest;
      let found = this._initialPhotoId ? slides.findIndex(row => row.id === this._initialPhotoId) : -1;
      if (found >= 0) this._initialPhotoId = null;
      else found = selected ? slides.findIndex(row => row.id === selected.id) : -1;
      patch.slides = slides;
      patch.current = found >= 0 ? found : Math.min(state.current, Math.max(0, slides.length - 1));
      // 父页刷新时，内容相同便不重新跨桥发送整本相册。
      const changes = {};
      Object.keys(patch).forEach(key => {
        const same = key === 'slides' ? sameSlides(this.data.slides, patch.slides)
          : key === 'ratingStars' ? sameStars(this.data.ratingStars, patch.ratingStars)
          : this.data[key] === patch[key];
        if (!same) changes[key] = patch[key];
      });
      if (Object.keys(changes).length) this.setData(changes);
      this.pruneLoadedImages();
    },
    imageMounted(id, url) {
      if (!(this.data.inView || this.data.retainPhotos)) return false;
      const index = this.data.slides.findIndex(slide => slide.id === id && slide.url === url && !slide.failed);
      return index >= 0 && index >= this.data.current - 1 && index <= this.data.current + 1;
    },
    pruneLoadedImages() {
      for (const [id, url] of this._loadedImages) if (!this.imageMounted(id, url)) this._loadedImages.delete(id);
    },
    clearAlbum() {
      this._rows = []; this._loadedPages = 0; this._stale = true;
      this._loadedImages.clear(); this._latestUrls.clear();
      if (this._view) this._view.clear();
      this.syncSlides({ albumLoaded: false, nextCursor: null });
    },
    canLoad() { return this._alive && this._pageVisible && this.data.inView && !!this._catId && !this.data.unavailable; },
    watchVisibility() {
      if (!this._ready || !this._alive || !this._pageVisible) return;
      if (this._observer) this._observer.disconnect();
      if (typeof this.createIntersectionObserver !== 'function') {
        this.syncSlides({ inView: true, retainPhotos: false });
        if (!this._view.fresh()) this.loadAlbum(false);
        return;
      }
      this._observer = this.createIntersectionObserver({ thresholds: [0], nativeMode: true });
      this._observer.relativeToViewport({ top: 200, bottom: 200 }).observe('.cat-card', result => {
        if (!this._alive || !this._pageVisible) return;
        const inView = result.intersectionRatio > 0;
        if (!inView) this._loadedImages.clear();
        if (inView !== this.data.inView || this.data.retainPhotos) this.syncSlides({ inView, retainPhotos: false });
        if (inView && !this._view.fresh()) this.loadAlbum(false);
        else if (!inView && !this._view.fresh()) this.clearAlbum();
      });
    },

    suspend(dispose) {
      this._serial++; this._pending = false;
      if (this._observer) this._observer.disconnect();
      this._observer = null;
      const expired = !this._view.fresh();
      if (dispose || expired) {
        this._loadedImages.clear(); this._latestUrls.clear();
        if (dispose) { this._view.clear(); this._rows = []; this._loadedPages = 0; }
        else this.clearAlbum();
      }
      // 原生大图预览也会触发 page hide。只停请求，不销毁仍在有效快照内的图片节点。
      if (this._alive) this.syncSlides({ retainPhotos: !dispose && !expired && (this.data.inView || this.data.retainPhotos), inView: false, albumLoading: false, retryingImage: '' });
    },
    async loadAlbum(append) {
      if (!this.canLoad() || this._pending || (append && !this.data.nextCursor)) return;
      const serial = ++this._serial, catId = this._catId;
      const pagesToRefresh = Math.max(1, this._loadedPages);

      this._pending = true; this.setData({ albumLoading: true, albumError: '' });
      try {
        const response = await albums.loadPage(catId, append ? this.data.nextCursor : null,
          () => this.canLoad() && this._serial === serial && this._catId === catId);
        if (!this._alive || !this._pageVisible || serial !== this._serial || !response) return;
        let result = response.result, refreshedPages = 1;
        let freshRows = result.items || [];
        // 刷新已翻过的分页，避免定时核对时把用户从后面的照片拉回第一页。
        while (!append && result.catAvailable !== false && result.nextCursor && refreshedPages < pagesToRefresh) {
          const next = await albums.loadPage(catId, result.nextCursor,
            () => this.canLoad() && this._serial === serial && this._catId === catId);
          if (!this._alive || !this._pageVisible || serial !== this._serial || !next) return;
          result = next.result; refreshedPages++; freshRows = freshRows.concat(result.items || []);
        }
        if (result.catAvailable === false) {
          this._view.clear(); this._rows = []; this._loadedPages = 0;
          this._loadedImages.clear(); this._latestUrls.clear(); this._stale = true;
          this.setData({ unavailable: true, albumLoaded: true, nextCursor: null }); this.syncSlides(); return;
        }
        // 本次读取成功后保留相册，直到用户手动刷新或切换猫咪。
        if (!append) { this._view.accept(Date.now()); this._stale = false; }
        const rows = append ? this._rows.concat(freshRows) : freshRows;
        const seen = new Set();
        this._rows = rows.filter(row => {
          if (!row || !row._id || seen.has(row._id)) return false;
          seen.add(row._id); return true;
        });
        this._loadedPages = append ? this._loadedPages + 1 : refreshedPages;
        this.syncSlides({ albumLoaded: true, nextCursor: result.nextCursor || null });
      } catch (_) {
        if (this._alive && serial === this._serial) {
          if (!this.canLoad()) this.clearAlbum();
          this.setData({ albumError: '相册暂时未连上，点此重试' });
        }
      } finally {
        if (this._alive && serial === this._serial) {
          this._pending = false; this.setData({ albumLoading: false });
          if (this._refreshRequested) {
            this._refreshRequested = false;
            this.refresh();
          }

        }
      }
    },
    refresh() {
      if (this._pending) { this._refreshRequested = true; return; }
      if (this.canLoad()) return this.loadAlbum(false);
      this.clearAlbum();
    },
    interact() {
      if (!this._pageVisible) return;
      if (!this.data.inView) this.syncSlides({ inView: true, retainPhotos: false });
      if (!this._view.fresh()) this.loadAlbum(false);
    },
    change(event) {
      const current = Number(event.detail.current);
      if (!Number.isInteger(current) || current < 0 || current >= this.data.slides.length) return;
      if (event.detail.source === 'touch') this._initialPhotoId = null;
      this.syncSlides({ current });
      if (event.detail.source === 'touch') {
        if (this.data.newPhotos) { require('../../utils/new-photos').markSeen(this.data.cat); this.setData({ newPhotos: false }); }
        this._swipedAt = Date.now();
        if (current >= this.data.slides.length - 2 && this.data.nextCursor) this.loadAlbum(true);
      }
    },
    more() { this.loadAlbum(true); },
    retry() { this.loadAlbum(!!this.data.albumLoaded && !!this.data.nextCursor); },
    async retryImage(event) {
      if (!this.canLoad() || this._pending || this.data.retryingImage) return;
      const { id, kind } = event.currentTarget.dataset;
      const slide = this.data.slides.find(item => item.id === id && item.kind === kind && item.failed);
      if (!slide) return;
      if (kind === 'cover') {
        this.triggerEvent('coverretry', { catId: this._catId });
        return;
      }
      const catId = this._catId;
      const serial = this._serial;
      const retry = this._imageRetry = {};
      this.setData({ retryingImage: id });
      try {
        const result = await require('../../services/catalog').recordPreview(catId, 'album', id);
        if (!this._alive || this._imageRetry !== retry || this._catId !== catId || serial !== this._serial || this.data.unavailable) return;
        const url = result.imageUrls && result.imageUrls[0];
        if (result.available === false) this._rows = this._rows.filter(item => item._id !== id);
        else if (url) this._rows = this._rows.map(item => item._id === id ? Object.assign({}, item, { imageUrl: url }) : item);
        else return;
        this._loadedImages.delete(id);
        this.syncSlides({}, { retryId: id });
      } catch (_) {
        // 只保留这一张图的重试入口。
      } finally {
        if (this._alive && this._imageRetry === retry && this._catId === catId && this.data.retryingImage === id) this.setData({ retryingImage: '' });
      }
    },
    hold() {},
    quickAction(event) {
      const action = event.currentTarget.dataset.action;
      if (!this._alive || !this._pageVisible || this.data.unavailable || !this._catId || !this.data.expanded || !['upload', 'notes', 'album'].includes(action)) return;
      this.triggerEvent('quickaction', { catId: this._catId, action });
    },
    open() {
      if (!this._alive || !this._pageVisible || this.data.unavailable || !this._catId || Date.now() - (this._swipedAt || 0) < 250) return;
      const slide = this.data.slides[this.data.current];
      const photo = slide && !slide.failed ? { id: slide.id, kind: slide.kind, url: slide.url } : null;
      this.triggerEvent('open', { catId: this._catId, photo });
    },
    imageLoad(event) {
      const { id, url } = event.currentTarget.dataset || {};
      if (this._alive && this._pageVisible && typeof url === 'string' && this.imageMounted(id, url)) {
        this._loadedImages.set(id, url);
        if (this.data.focusReveal) {
          const index = this.data.slides.findIndex(row => row.id === id && row.url === url);
          if (index >= 0 && !this.data.slides[index].ready) this.setData({ ['slides[' + index + '].ready']: true });
        }
      }
    },
    imageError(event) {
      const { id, url } = event.currentTarget.dataset || {};
      if (!this._alive || !this._pageVisible || typeof url !== 'string' || !this.imageMounted(id, url)) return;
      const index = this.data.slides.findIndex(row => row.id === id && row.url === url);
      this._loadedImages.delete(id);
      const latest = this._latestUrls.get(id);
      if (latest && latest !== url) this.syncSlides({}, { retryId: id });
      else this.setData({ ['slides[' + index + '].failed']: true });
    }
  }
});
