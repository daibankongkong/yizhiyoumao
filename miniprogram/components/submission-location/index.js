const catalog = require('../../services/catalog');
const campusMap = require('../../config/campus-map');
const { errorText } = require('../../utils/submission-draft');
function validPoint(point) {
  return !!point && typeof point.mapId === 'string' && Number.isInteger(point.mapVersion) && point.mapVersion > 0 &&
    [point.xRatio, point.yRatio].every(value => Number.isFinite(value) && value >= 0 && value <= 1);
}
Component({
  properties: { value: { type: Object, value: null }, disabled: Boolean, readonly: Boolean },
  data: { enabled: false, open: false, loading: false, map: null, places: [], pendingPoint: null, error: '', notice: '' },
  observers: { value(value) { this.setData({ enabled: validPoint(value) }); } },
  lifetimes: {
    attached() { this._alive = true; this._generation = 0; this.setData({ enabled: validPoint(this.data.value) }); },
    detached() { this._alive = false; this._generation++; }
  },
  methods: {
    toggle(event) {
      if (this.data.disabled || this.data.readonly) return;
      if (event.detail.value.includes('map')) return this.openMap();
      this.setData({ enabled: false });
      this.triggerEvent('change', { point: null });
    },
    openMap() {
      if (this.data.disabled || this.data.open || (this.data.readonly && !validPoint(this.data.value))) return;
      this.setData({ open: true, enabled: true, map: null, pendingPoint: null, notice: '' });
      return this.loadMap();
    },
    async loadMap() {
      if (!this.data.open) return;
      const generation = ++this._generation;
      this.setData({ loading: true, map: null, places: [], error: '', pendingPoint: null });
      try {
        const map = await catalog.getCampusMap();
        if (!this._alive || !this.data.open || generation !== this._generation) return;
        if (!map) throw new Error('校园地图暂时不可用。可以取消标记，继续填写并提交。');
        const saved = this.data.value, hasSaved = validPoint(saved);
        const sameMap = hasSaved && saved.mapId === map.id && saved.mapVersion === map.version;
        if (this.data.readonly && !sameMap) throw new Error('这条标记对应的校园底图已更新，暂时无法查看原位置。请参考文字地点。');
        this.setData({ map, places: map.id === campusMap.draft.id ? campusMap.places : [],
          pendingPoint: sameMap ? Object.assign({}, saved) : null,
          notice: hasSaved && !sameMap ? '校园底图已更新，请重新点选本次发现位置。' : '' });
      } catch (error) {
        if (this._alive && this.data.open && generation === this._generation) this.setData({ error: errorText(error) });
      } finally {
        if (this._alive && generation === this._generation) this.setData({ loading: false });
      }
    },
    point(event) {
      const map = this.data.map;
      if (!this._alive || !this.data.open || this.data.disabled || this.data.readonly || !map || this.data.loading || this.data.error || event.detail.mapId !== map.id) return;
      const point = { mapId: map.id, mapVersion: map.version, xRatio: event.detail.xRatio, yRatio: event.detail.yRatio };
      if (validPoint(point)) this.setData({ pendingPoint: point, notice: '' });
    },
    confirm() {
      if (!this.data.open || this.data.disabled || this.data.readonly || this.data.loading || this.data.error || !validPoint(this.data.pendingPoint)) return;
      const point = Object.assign({}, this.data.pendingPoint);
      this.setData({ open: false, enabled: true, map: null, pendingPoint: null });
      this._generation++;
      this.triggerEvent('change', { point });
    },
    cancel() {
      this._generation++;
      this.setData({ open: false, loading: false, enabled: validPoint(this.data.value), map: null, places: [], pendingPoint: null, error: '', notice: '' });
    },
    imageError() { if (this._alive && this.data.open) this.setData({ error: '地图图片暂时无法显示，请重新读取，或取消标记继续投稿。' }); },
    reset() { const board = this.selectComponent('#discovery-board'); if (board) board.resetView(); },
    stay() {}
  }
});
