const catalog = require('../../services/catalog');
const { maintenanceCats } = require('../../utils/maintenance-cats');
const { createPublicView, REFRESH_AFTER } = require('../../utils/public-view');

Component({
  properties: {
    cats: { type: Array, value: [], observer() { if (this._alive) { this.rebuild(); this.loadPhotos(); } } },
    query: { type: String, value: '', observer() { if (this._alive) this.rebuild(); } },
    actionLabel: { type: String, value: '编辑资料' },
    emptyDescription: { type: String, value: '新猫线索审核通过并正式建档后，会出现在这里。' },
    hasMore: { type: Boolean, value: false }, loadingMore: { type: Boolean, value: false }, disabled: { type: Boolean, value: false }
  },
  data: { rows: [], photosLoading: false, photoError: '' },
  lifetimes: {
    attached() {
      this._alive = true; this._visible = true; this._serial = 0; this._publicCats = {}; this._failedImages = {};
      this._view = createPublicView(() => { if (this._alive) { this._publicCats = {}; this.rebuild(); } });
      this.rebuild(); this.loadPhotos();
    },
    detached() { this._alive = false; this.suspend(); }
  },
  pageLifetimes: {
    hide() { this._visible = false; this.suspend(); },
    show() { if (!this._visible) { this._visible = true; this.loadPhotos(); } }
  },
  methods: {
    rebuild() { if (this._alive) this.setData({ rows: maintenanceCats(this.data.cats, this._publicCats || {}, this.data.query, this._failedImages || {}) }); },
    suspend() {
      this._serial++; clearTimeout(this._timer); if (this._view) this._view.clear();
      this._publicCats = {}; this._failedImages = {};
      if (this._alive) { this.setData({ photosLoading: false }); this.rebuild(); }
    },
    async loadPhotos() {
      if (!this._alive || !this._visible) return;
      const serial = ++this._serial, ids = Array.from(new Set(this.data.cats.map(cat => cat.id).filter(Boolean))), started = Date.now();
      clearTimeout(this._timer);
      if (!ids.length) { this._view.clear(); this._publicCats = {}; this.setData({ photosLoading: false, photoError: '' }); this.rebuild(); return; }
      const current = () => this._alive && this._visible && serial === this._serial;
      this.setData({ photosLoading: true, photoError: '' }); this._failedImages = {};
      try {
        // 常用首批照片一次读取；较早分页不受公开列表 30 条上限限制，补充读取最多 3 路。
        const cats = await catalog.listCats();
        if (!current()) return;
        if (!this._view.accept(started)) return;
        const matched = {};
        cats.forEach(cat => { const id = cat._id || cat.id; if (ids.includes(id)) matched[id] = cat; });
        this._publicCats = matched; this.rebuild();
        const missing = ids.filter(id => !Object.prototype.hasOwnProperty.call(matched, id)); let cursor = 0, failed = false;
        const worker = async () => {
          while (cursor < missing.length && current() && this._view.fresh()) {
            const id = missing[cursor++];
            try {
              const cat = await catalog.getCat(id);
              if (!current() || !this._view.fresh()) return;
              // 只接受请求所对应的公开档案，不把其他猫的照片挪作占位。
              if (cat && (cat._id || cat.id) !== id) { failed = true; continue; }
              this._publicCats[id] = cat || null; this.rebuild();
            } catch (_) { failed = true; }
          }
        };
        await Promise.all(Array.from({ length: Math.min(3, missing.length) }, worker));
        if (current() && failed) this.setData({ photoError: '部分照片资料暂未加载，仍可进入维护。' });
      } catch (_) {
        if (current()) { this._view.clear(); this._publicCats = {}; this.rebuild(); this.setData({ photoError: '照片资料暂未加载，仍可进入维护。' }); }
      } finally {
        if (current()) { this.setData({ photosLoading: false }); this._timer = setTimeout(() => this.loadPhotos(), REFRESH_AFTER); }
      }
    },
    failedImage(event) {
      const id = event.currentTarget.dataset.id;
      if (!this.data.cats.some(cat => cat.id === id)) return;
      this._failedImages[id] = true; this.rebuild(); this.setData({ photoError: '有照片未能显示，可以重试；资料维护不受影响。' });
    },
    search(event) { const query = String(event.detail.value || '').slice(0, 60); this.setData({ query }); this.rebuild(); this.triggerEvent('querychange', { value: query }); },
    clearSearch() { this.search({ detail: { value: '' } }); },
    open(event) {
      const row = this.data.rows.find(cat => cat.id === event.currentTarget.dataset.id);
      if (!this.data.disabled && row && !row.unavailable) this.triggerEvent('open', { id: row.id });
    },
    more() { if (!this.data.disabled && !this.data.loadingMore && this.data.hasMore) this.triggerEvent('more'); },
    refresh() { if (!this.data.disabled && !this.data.loadingMore) this.triggerEvent('refresh'); }
  }
});
