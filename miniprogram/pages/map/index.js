const config = require('../../config/env');
const campusMap = require('../../config/campus-map');
const catalog = require('../../services/catalog');
const { createManualView } = require('../../utils/public-view');
const routes = require('../../config/routes');
const { navigate } = require('../../utils/navigation');
const { errorText } = require('../../utils/submission-draft');
const { thumbnailUrl } = require('../../utils/public-photo');
Page({
  data: { demo: config.mode === 'demo', schoolName: config.schoolName || '', map: null, markers: [], places: [], selectedPlace: null, placeIndex: 0, focusId: '', selected: null, loading: true, error: '', draftMap: false, guideOpen: false, overview: false, cluster: [] },
  onLoad() { this._alive = true; this._visible = true; this._generation = 0; this._view = createManualView(); return this.loadMap(); },
  onShow() { this._visible = true; if (this._shown && !this._pending && !(this._view && this._view.fresh())) return this.loadMap(); this._shown = true; },
  clearMap() { this.setData({ map: null, markers: [], places: [], selectedPlace: null, focusId: '', selected: null, cluster: [], draftMap: false }); },

  onHide() { this._visible = false; this._generation += 1; this._pending = false; this.setData({ loading: false, selected: null, cluster: [] }); if (this._view && !this._view.fresh()) this.clearMap(); },
  onUnload() { this._alive = false; this._visible = false; this._generation += 1; if (this._view) this._view.dispose(); },
  async onPullDownRefresh() { try { await this.loadMap(); } finally { wx.stopPullDownRefresh(); } },
  async loadMap() {
    if (this._pending) return;
    const generation = ++this._generation; this._pending = true;
    const local = campusMap.draftEnabled ? campusMap.draft : null;
    this.setData({ loading: true, error: '' });
    try {
      if (this.data.demo) return;
      if (!this.data.map && local) this.applyMap(local, [], true);
      // 两个接口各自核对当前公开地图；只使用与正式底图匹配的点位。
      const locations = catalog.listLocations().then(items => ({ items }), error => ({ error }));
      const map = await catalog.getCampusMap();
      if (!this._alive || generation !== this._generation) return;
      if (!map) {
        this.applyMap(local, [], !!local);
        if (this._view) this._view.accept();
        return;
      }
      const sameArtwork = local && local.id === map.id && local.version === map.version
        && local.widthPx * map.heightPx === local.heightPx * map.widthPx;
      const base = sameArtwork ? Object.assign({}, map, { imageUrl: local.imageUrl }) : map;
      const previous = this.data.map;
      const keepMarkers = previous && previous.id === map.id && previous.version === map.version;
      this.applyMap(base, keepMarkers ? this.data.markers : [], false);
      const { items, error } = await locations;
      if (!this._alive || generation !== this._generation) return;
      if (error) throw error;
      if (!this.data.map) return; // 底图在读取点位期间加载失败，由页面的重试入口处理。
      this.applyMap(base, items.filter(item => item.cat && item.mapId === map.id), false);
      if (this._view) this._view.accept();
    } catch (error) {
      if (this._alive && generation === this._generation) this.setData({ error: errorText(error) || '地图暂时无法更新' });
    }
    finally { if (this._alive && generation === this._generation) { this._pending = false; this.setData({ loading: false }); } }
  },
  applyMap(map, markers, draftMap) {
    const selectedId = this.data.selected && this.data.selected._id;
    const sameMap = !!(this.data.map && map && this.data.map.id === map.id);
    const places = map && campusMap.draft && map.id === campusMap.draft.id ? (campusMap.places || []) : [];
    markers = markers.map(marker => ({ ...marker, cat: { ...marker.cat, mapThumbnail: thumbnailUrl(marker.cat && marker.cat.coverFileId, 160) || '' } }));
    const cluster = sameMap ? (this.data.cluster || []).map(item => markers.find(marker => marker._id === item._id)).filter(Boolean) : [];
    this.setData(Object.assign({ map, markers, draftMap, places, cluster: cluster.length > 1 ? cluster : [], selected: sameMap ? markers.find(marker => marker._id === selectedId) || null : null }, sameMap ? {} : { selectedPlace: null, focusId: '', placeIndex: 0 }));
  },
  onResize() { const board = this.selectComponent && this.selectComponent('#campus-board'); if (board) board.resetView(); },
  refresh() { return this.loadMap(); },
  toggleGuide() { this.setData({ guideOpen: !this.data.guideOpen, selected: null, selectedPlace: null, cluster: [] }); },
  quickPlace(event) { this.pickPlace({ detail: { value: event.currentTarget.dataset.index } }); },
  pickPlace(event) { const place = this.data.places[Number(event.detail.value)]; if (place) this.selectPlace({ detail: { id: place.id } }); },
  selectPlace(event) {
    if (!this.data.map) return;
    const placeIndex = this.data.places.findIndex(place => place.id === event.detail.id);
    if (placeIndex < 0) return;
    const place = this.data.places[placeIndex], same = this.data.focusId === place.id;
    this.setData({ placeIndex, selectedPlace: place, focusId: place.id, selected: null, guideOpen: false, cluster: [] });
    if (same) this.onResize();
  },
  closePlace() { this.setData({ selectedPlace: null }); },
  resetMap() {
    this.setData({ overview: !!this.data.focusId || !this.data.overview, focusId: '', selectedPlace: null, selected: null, guideOpen: false, cluster: [] });
  },
  selectMarker(event) { if (this.data.draftMap) return; const selected = this.data.markers.find(marker => marker._id === event.detail.id); if (selected) this.setData({ selected, selectedPlace: null, guideOpen: false, cluster: [] }); },
  selectCluster(event) {
    const ids = new Set(event.detail.ids);
    const cluster = this.data.markers.filter(marker => ids.has(marker._id));
    if (cluster.length > 1 && !this.data.draftMap) this.setData({ cluster, selected: null, selectedPlace: null, guideOpen: false });
  },
  selectClusterCat(event) { this.selectMarker({ detail: { id: event.currentTarget.dataset.id } }); },
  closeCluster() { this.setData({ cluster: [] }); },
  mapError(event) { if (this._view) this._view.clear(); this.clearMap(); this.setData({ error: event.detail.message }); },
  closeCard() { this.setData({ selected: null }); },
  openCat() { if (this.data.selected) navigate(routes.cat_detail + '?id=' + encodeURIComponent(this.data.selected.catId)); }
});
