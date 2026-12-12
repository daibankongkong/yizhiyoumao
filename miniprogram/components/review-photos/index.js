const review = require('../../services/review');
const preview = require('../../services/private-preview');
const { errorText } = require('../../utils/submission-draft');
Component({
  properties: { recordId: { type: String, value: '' }, type: { type: String, value: 'photos' }, count: { type: Number, value: 0 }, version: { type: Number, value: 0 }, disabled: { type: Boolean, value: false } },
  data: { photos: [], current: 0 },
  observers: { 'recordId,type,count,version'() { if (this._alive) this.reset(); } },
  lifetimes: { attached() { this._alive = true; this._visible = true; this._serial = 0; this.reset(); }, detached() { this._alive = false; this.clear(); } },
  pageLifetimes: { hide() { this._visible = false; this.clear(); }, show() { if (!this._visible) { this._visible = true; this.reset(); } } },
  methods: {
    clear() {
      const serial = ++this._serial; clearTimeout(this._timer);
      (this.data.photos || []).forEach(photo => { if (photo.path) preview.remove(photo.path); });
      if (this._alive) this.setData({ photos: [], current: 0 });
      Promise.resolve().then(() => { if (this._alive && serial === this._serial) this.triggerEvent('reset'); });
    },
    reset() {
      this.clear();
      if (!this._visible || !this.data.recordId) return;
      this.setData({ photos: Array.from({ length: Math.min(3, Math.max(0, this.data.count)) }, (_, index) => ({ index, path: '', loading: true, error: '', previewToken: '', expiresAt: 0 })) });
      this.loadAll(this._serial);
    },
    async loadAll(serial) {
      if (!this.data.photos.length) return;
      await this.load(0, serial);
      if (!this._alive || !this._visible || serial !== this._serial) return;
      await Promise.all(this.data.photos.slice(1).map(photo => this.load(photo.index, serial)));
    },
    scheduleExpiry() {
      clearTimeout(this._timer);
      const expiry = Math.min(...this.data.photos.filter(photo => photo.path).map(photo => photo.expiresAt));
      if (Number.isFinite(expiry)) this._timer = setTimeout(() => this.expire(), Math.max(0, expiry - Date.now()));
    },
    async load(index, serial = this._serial) {
      const photo = this.data.photos[index];
      if (!photo || !this._alive || !this._visible || serial !== this._serial || photo._loading) return;
      photo._loading = true;
      this.setData({ ['photos[' + index + '].loading']: true, ['photos[' + index + '].error']: '' });
      try {
        const result = await review.reviewImage(this.data.type, this.data.recordId, index, { withMetadata: true });
        const item = typeof result === 'string' ? { path: result, previewToken: '', expiresAt: Date.now() + 100000 } : result;
        if (!this._alive || !this._visible || serial !== this._serial) { if (item && item.path) preview.remove(item.path); return; }
        if (!item || !item.path) throw new Error('照片未能读取，请重试');
        this.setData({ ['photos[' + index + '].path']: item.path, ['photos[' + index + '].previewToken']: item.previewToken || '', ['photos[' + index + '].expiresAt']: item.expiresAt || Date.now() + 100000 });
        this.scheduleExpiry();
      } catch (error) {
        if (this._alive && serial === this._serial) { this.setData({ ['photos[' + index + '].error']: errorText(error) }); this.triggerEvent('failure', { code: error.code, message: errorText(error) }); }
      } finally {
        photo._loading = false;
        if (this._alive && serial === this._serial && this.data.photos[index]) this.setData({ ['photos[' + index + '].loading']: false });
      }
    },
    expire() { this.clear(); if (this._alive && this._visible) this.setData({ photos: Array.from({ length: Math.min(3, this.data.count) }, (_, index) => ({ index, path: '', loading: false, error: '核对预览已过期，请重新加载' })) }); },
    retry() { const index = this.data.current; if (!this.data.disabled && this.data.photos[index] && !this.data.photos[index].loading) return this.load(index); },
    select(event) { const index = Number(event.currentTarget.dataset.index); if (!this.data.disabled && this.data.photos[index]) this.setData({ current: index }); },
    loaded(event) { const index = Number(event.currentTarget.dataset.index), path = event.currentTarget.dataset.path; if (this._visible && this.data.photos[index] && this.data.photos[index].path === path) this.triggerEvent('checked', { index }); },
    failed(event) {
      const index = Number(event.currentTarget.dataset.index), path = event.currentTarget.dataset.path, photo = this.data.photos[index];
      if (!photo || !this._visible || photo.path !== path) return;
      preview.remove(photo.path);
      this.setData({ ['photos[' + index + '].path']: '', ['photos[' + index + '].previewToken']: '', ['photos[' + index + '].error']: '照片未能显示，请重新加载' });
      this.triggerEvent('reset', { index });
    },
    open() {
      const photo = this.data.photos[this.data.current];
      if (this.data.disabled || !photo || !photo.path) return;
      if (!(photo.expiresAt > Date.now())) { this.expire(); return; }
      this.triggerEvent('preview', { index: this.data.current, path: photo.path, previewToken: photo.previewToken, expiresAt: photo.expiresAt });
    }
  }
});
