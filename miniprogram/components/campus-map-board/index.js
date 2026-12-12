const mapTiles = require('../../utils/campus-map-tiles');
function pointValid(point) { return point && [point.xRatio, point.yRatio].every(n => Number.isFinite(n) && n >= 0 && n <= 1); }
function mapKey(map) { return map ? [map.id, map.version, map.widthPx / map.heightPx].join('|') : ''; }
function validRect(rect) { return rect && [rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0; }
function screenPoint(point, frame, board) { return { left: Math.round((board.left - frame.left + point.xRatio * board.width) * 2) / 2, top: Math.round((board.top - frame.top + point.yRatio * board.height) * 2) / 2 }; }
function clusterMarkers(markers, frame) {
  const groups = [];
  const visible = markers.filter(point => point.left >= 0 && point.top >= 0 && point.left <= frame.width && point.top <= frame.height);
  visible.sort((a, b) => a.left - b.left || a.top - b.top);
  for (const marker of visible) {
    // 限制每组的宽高，避免沿一串相邻点把相隔很远的区域连在一起。
    const nearby = groups.find(group => group.every(other => Math.abs(marker.left - other.left) < 52 && Math.abs(marker.top - other.top) < 54));
    if (nearby) nearby.push(marker);
    else groups.push([marker]);
  }
  return groups.filter(group => group.length > 1).map(group => {
    const ids = group.map(point => point._id);
    return {
      id: ids.slice().sort().join('|'), ids,
      left: Math.round(group.reduce((sum, point) => sum + point.left, 0) / group.length),
      top: Math.round(group.reduce((sum, point) => sum + point.top, 0) / group.length)
    };
  });
}
Component({
  properties: { map: { type: Object, value: {} }, markers: { type: Array, value: [] }, places: { type: Array, value: [] }, fullscreen: { type: Boolean, value: false }, portraitDetail: Boolean, lazyTiles: Boolean, clusterPins: Boolean, focusId: { type: String, value: '' }, selectedId: { type: String, value: '' }, point: { type: Object, value: {} }, hideReset: Boolean, pointLabel: { type: String, value: '常出没区域' }, picker: { type: Boolean, value: false }, disabled: { type: Boolean, value: false } },
  data: { boardWidth: 0, boardHeight: 320, frameHeight: 320, startX: 0, startY: 0, hasPoint: false, pointX: 0, pointY: 0, boardVisible: true, resetting: false, showAllPlaces: false, overlayMarkers: [], overlayPlaces: [], overlayClusters: [], visibleTiles: [] },
  observers: {
    map(map) { const key = mapKey(map); if (key !== this._mapKey) { this._mapKey = key; if (this._alive) this.resetView(); } else if (this._alive) { this.renderTiles(); this.scheduleOverlay(); } },
    'fullscreen, picker, portraitDetail, focusId'() { if (this._alive) this.resetView(); },
    'markers, places, selectedId'() { if (this._alive) { this.renderOverlay(); this.scheduleOverlay(); } },
    point(point) { this.setData({ hasPoint: !!pointValid(point), pointX: pointValid(point) ? point.xRatio * 100 : 0, pointY: pointValid(point) ? point.yRatio * 100 : 0 }); }
  },
  lifetimes: { attached() { this._alive = true; this._mapKey = mapKey(this.data.map); }, ready() { try { this._pixelRatio = wx.getWindowInfo().pixelRatio; } catch (_) { this._pixelRatio = 2; } this.measure(); }, detached() { this._alive = false; this.stopOverlay(); this._resetGeneration = (this._resetGeneration || 0) + 1; } },
  pageLifetimes: { hide() { this._hidden = true; this.stopOverlay(); }, show() { this._hidden = false; this.scheduleOverlay(); } },
  methods: {
    measure() {
      const map = this.data.map;
      if (!map || !Number.isFinite(map.widthPx) || !Number.isFinite(map.heightPx) || map.widthPx <= 0 || map.heightPx <= 0) return;
      this.createSelectorQuery().select('.viewport').boundingClientRect(rect => {
        if (!this._alive || !rect || !rect.width || mapKey(this.data.map) !== mapKey(map)) return;
        this.setData(this.layout(rect, map), () => this.scheduleOverlay());
      }).exec();
    },
    layout(rect, map) {
      if (!this.data.fullscreen) {
        const height = rect.width * map.heightPx / map.widthPx;
        return { boardWidth: rect.width, boardHeight: height, frameHeight: Math.min(height, 420), startX: 0, startY: 0 };
      }
      const frameHeight = rect.height || 320;
      const focus = (this.data.places || []).find(item => item.id === this.data.focusId && pointValid(item));
      const widthAtFullHeight = frameHeight * map.widthPx / map.heightPx;
      const containWidth = Math.min(rect.width, widthAtFullHeight);
      const zoomPortrait = this.data.portraitDetail && !this.data.picker && frameHeight > rect.width;
      const boardWidth = focus ? Math.max(rect.width, widthAtFullHeight)
        : Math.min(containWidth * (zoomPortrait ? 1.4 : 1), widthAtFullHeight);
      const boardHeight = boardWidth * map.heightPx / map.widthPx;
      const clamp = (value, lower) => lower > 0 ? lower / 2 : Math.min(0, Math.max(lower, value));
      return { boardWidth, boardHeight, frameHeight,
        startX: clamp(rect.width / 2 - boardWidth * (focus ? focus.xRatio : .5), rect.width - boardWidth),
        startY: clamp(frameHeight * (focus ? .45 : .5) - boardHeight * (focus ? focus.yRatio : .5), frameHeight - boardHeight) };
    },
    resetView() {
      if (!this._alive || this.data.resetting) return;
      this.stopOverlay(); this._overlayRects = null; this._tileFailures = {}; this._gestureBlocked = false;
      const generation = this._resetGeneration = (this._resetGeneration || 0) + 1;
      // 原生手势自行更新位姿。只有明确复位时重建容器，避免事件回写形成反馈循环。
      this.setData({ boardVisible: false, resetting: true, showAllPlaces: false, overlayMarkers: [], overlayPlaces: [], overlayClusters: [], visibleTiles: [] }, () => {
        if (!this._alive || generation !== this._resetGeneration) return;
        this.setData({ boardVisible: true, resetting: false }, () => {
          if (this._alive && generation === this._resetGeneration) this.measure();
        });
      });
    },
    scale(event) {
      if (!this._alive || !this.data.fullscreen || this.data.resetting) return;
      const scale = Number(event.detail.scale);
      if (!Number.isFinite(scale) || scale < 1 || scale > 5) return;
      this._gestureBlocked = true;
      // 只在跨越层级时更新，保留一点回差，避免缩放手势频繁闪烁标签。
      if (!this.data.showAllPlaces && scale >= 1.5) this.setData({ showAllPlaces: true });
      else if (this.data.showAllPlaces && scale <= 1.3) this.setData({ showAllPlaces: false });
      this.renderOverlay(); this.scheduleOverlay();
    },
    // 标记独立于原生缩放层，以实际屏幕坐标绘制，避免父层放大再缩小造成位图模糊。
    change() { this.scheduleOverlay(); },
    overlayActive() { return this._alive && !this._hidden && this.data.fullscreen && !this.data.picker && !this.data.resetting && this.data.boardVisible; },
    surfaceActive() { return this._alive && !this._hidden && !this.data.resetting && this.data.boardVisible && (this.overlayActive() || mapTiles.matches(this.data.map)); },
    scheduleOverlay() {
      if (!this.surfaceActive()) return;
      this._overlayDirty = true;
      if (this._overlayTimer || this._overlayReading) return;
      const generation = this._overlayGeneration || 0;
      this._overlayTimer = setTimeout(() => {
        if (generation !== (this._overlayGeneration || 0)) return;
        this._overlayTimer = null; this.readOverlay();
      }, 32);
    },
    readOverlay() {
      if (!this.surfaceActive()) return;
      this._overlayDirty = false; this._overlayReading = true;
      const generation = this._overlayGeneration || 0;
      const query = this.createSelectorQuery();
      query.select('.map-frame').boundingClientRect(); query.select('.board').boundingClientRect();
      query.exec(rects => {
        if (generation !== (this._overlayGeneration || 0) || !this.surfaceActive()) return;
        this._overlayReading = false;
        if (rects && validRect(rects[0]) && validRect(rects[1])) {
          this._overlayRects = { frame: rects[0], board: rects[1] }; this.renderOverlay(); this.renderTiles();
        }
        if (this._overlayDirty) this.scheduleOverlay();
      });
    },
    renderOverlay() {
      if (!this.overlayActive() || !this._overlayRects) return;
      const { frame, board } = this._overlayRects;
      const markers = (this.data.markers || []).filter(pointValid).map(item => Object.assign({ _id: item._id, cat: item.cat }, screenPoint(item, frame, board)));
      const overlayClusters = this.data.clusterPins ? clusterMarkers(markers, frame) : [];
      const grouped = new Set(overlayClusters.flatMap(cluster => cluster.ids));
      const overlayMarkers = markers.filter(marker => !grouped.has(marker._id)).map(marker => ({
        ...marker, cat: { name: marker.cat?.name || '猫咪', coverFileId: marker.cat?.mapThumbnail || marker.cat?.coverFileId || '' }
      }));
      const overlayPlaces = (this.data.places || []).filter(item => pointValid(item) && (this.data.showAllPlaces || this.data.focusId === item.id || item.kind !== 'building' || item.number === 1 || item.number === 2 || item.number === 8))
        .map(item => Object.assign({ id: item.id, kind: item.kind, name: item.name }, screenPoint(item, frame, board)))
        .filter(place => place.id === this.data.focusId || !overlayClusters.some(cluster => Math.abs(cluster.left - place.left) < 34 && Math.abs(cluster.top - place.top) < 26));
      const patch = {};
      if (JSON.stringify(overlayMarkers) !== JSON.stringify(this.data.overlayMarkers)) patch.overlayMarkers = overlayMarkers;
      if (JSON.stringify(overlayPlaces) !== JSON.stringify(this.data.overlayPlaces)) patch.overlayPlaces = overlayPlaces;
      if (JSON.stringify(overlayClusters) !== JSON.stringify(this.data.overlayClusters)) patch.overlayClusters = overlayClusters;
      if (Object.keys(patch).length) this.setData(patch);
    },
    renderTiles() {
      if (!this.surfaceActive() || !this._overlayRects) return;
      const { frame, board } = this._overlayRects;
      const showTiles = !this.data.lazyTiles || this.data.focusId || (this.data.boardWidth > 0 && board.width >= this.data.boardWidth * 1.1);
      const candidates = showTiles ? mapTiles.visibleTiles(this.data.map, frame, board, this._pixelRatio) : [];
      const urls = this.data.map.tileUrls || {};
      this._tileSources = this._tileSources || {};
      candidates.forEach(tile => {
        const cached = this._tileSources[tile.id];
        if ((!cached || cached.until < Date.now()) && /^https:\/\//.test(urls[tile.id] || '')) this._tileSources[tile.id] = { src: urls[tile.id], until: Date.now() + 8 * 60 * 1000 };
      });
      this._tileFailures = this._tileFailures || {};
      const visibleTiles = candidates.filter(tile => this._tileSources[tile.id] && !(this._tileFailures[tile.id] > Date.now())).map(tile => ({
        id: tile.id, src: this._tileSources[tile.id].src, left: tile.x * 100, top: tile.y * 100, width: tile.width * 100, height: tile.height * 100
      }));
      if (JSON.stringify(visibleTiles) !== JSON.stringify(this.data.visibleTiles)) this.setData({ visibleTiles });
    },
    tileError(event) {
      this._tileFailures = this._tileFailures || {};
      this._tileFailures[event.currentTarget.dataset.id] = Date.now() + 10000;
      if (this._tileSources) delete this._tileSources[event.currentTarget.dataset.id];
      this.renderTiles();
    },
    gestureStart(event) {
      const touches = event.touches || [];
      this._gestureBlocked = touches.length !== 1;
      this._gestureStart = touches[0] ? { x: touches[0].clientX, y: touches[0].clientY } : null;
    },
    gestureMove(event) {
      const touches = event.touches || [], start = this._gestureStart, touch = touches[0];
      if (touches.length !== 1 || !start || !touch || Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 8) this._gestureBlocked = true;
    },
    gestureCancel() { this._gestureBlocked = true; this._gestureStart = null; },
    stopOverlay() {
      if (this._overlayTimer) clearTimeout(this._overlayTimer);
      this._overlayTimer = null; this._overlayReading = false; this._overlayDirty = false;
      this._overlayGeneration = (this._overlayGeneration || 0) + 1;
    },
    tapOverlay(touch) {
      if (!this.overlayActive() || this.data.disabled) return;
      const generation = this._overlayGeneration || 0;
      // 穿透的独立图层不抢占拖动/双指手势；只在原生地图确认 tap 后检查实际命中区域。
      this.createSelectorQuery().selectAll('.overlay-hit').boundingClientRect(rects => {
        if (generation !== (this._overlayGeneration || 0) || !this.overlayActive() || this.data.disabled) return;
        let hit = null, priority = 0;
        (rects || []).forEach(rect => {
          if (!validRect(rect) || touch.clientX < rect.left || touch.clientX > rect.left + rect.width || touch.clientY < rect.top || touch.clientY > rect.top + rect.height) return;
          const data = rect.dataset || {};
          const cluster = data.kind === 'cluster' && this.data.overlayClusters.find(item => item.id === data.id);
          const current = cluster || (data.kind === 'marker' ? (this.data.markers || []).some(item => item._id === data.id) : (this.data.places || []).some(item => item.id === data.id));
          const rank = cluster ? 2 : data.kind === 'marker' ? (data.id === this.data.selectedId ? 3 : 2) : 1;
          if (current && rank >= priority) { hit = data; priority = rank; }
        });
        if (hit?.kind === 'cluster') {
          const cluster = this.data.overlayClusters.find(item => item.id === hit.id);
          if (cluster) this.triggerEvent('cluster', { ids: cluster.ids });
        } else if (hit) this.triggerEvent(hit.kind === 'marker' ? 'select' : 'place', { id: hit.id });
      }).exec();
    },
    place(event) {
      if (this._gestureBlocked || this.data.disabled || this.data.resetting) return;
      const touch = (event.changedTouches && event.changedTouches[0]) || (event.touches && event.touches[0]) || (event.detail && { clientX: event.detail.x, clientY: event.detail.y });
      if (!touch || !Number.isFinite(touch.clientX) || !Number.isFinite(touch.clientY)) return;
      if (this.data.fullscreen && !this.data.picker) { this.tapOverlay(touch); return; }
      if (!this.data.picker || this.data.disabled) return;
      const mapId = this.data.map.id;
      this.createSelectorQuery().select('.board').boundingClientRect(rect => {
        if (!this._alive || this.data.disabled || this.data.map.id !== mapId || !rect || !rect.width || !rect.height) return;
        const xRatio = (touch.clientX - rect.left) / rect.width, yRatio = (touch.clientY - rect.top) / rect.height;
        if (pointValid({ xRatio, yRatio })) this.triggerEvent('point', { mapId, xRatio: Math.round(xRatio * 10000) / 10000, yRatio: Math.round(yRatio * 10000) / 10000 });
      }).exec();
    },
    marker(event) { if (!this._gestureBlocked && !this.data.disabled && !this.data.picker) this.triggerEvent('select', { id: event.currentTarget.dataset.id }); },
    choosePlace(event) {
      if (this.data.disabled || this._gestureBlocked) return;
      const place = this.data.places.find(item => item.id === event.currentTarget.dataset.id);
      if (!place) return;
      if (this.data.picker && this.data.map && this.data.map.id && pointValid(place)) this.triggerEvent('point', { mapId: this.data.map.id, xRatio: place.xRatio, yRatio: place.yRatio });
      else if (!this.data.picker) this.triggerEvent('place', { id: place.id });
    },
    imageError() { this.triggerEvent('imageerror', { message: '底图暂时无法显示，请重新读取。' }); }
  }
});
