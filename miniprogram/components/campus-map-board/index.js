const mapTiles = require('../../utils/campus-map-tiles');
function pointValid(point) { return point && [point.xRatio, point.yRatio].every(n => Number.isFinite(n) && n >= 0 && n <= 1); }
function mapKey(map) { return map ? [map.campusId, map.id, map.version, map.widthPx / map.heightPx, mapTiles.atlasFor(map)].join('|') : ''; }
function validRect(rect) { return rect && [rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0; }
function screenPoint(point, frame, board) { return { left: Math.round((board.left - frame.left + point.xRatio * board.width) * 2) / 2, top: Math.round((board.top - frame.top + point.yRatio * board.height) * 2) / 2 }; }
// 与 .map-overlay 的屏幕像素尺寸对应，地名和头像都不随底图放大。
const pinWidth = 54, pinHeight = 58, photoSize = 36, clusterSize = 44;
const labelOffsets = [[0, 0], [0, -7], [0, 7], [-8, 0], [8, 0]];
const keyOffsets = [...labelOffsets, [0, -38], [0, 38], [0, -45], [0, 56]];
function clusterMarkers(markers, frame) {
  const groups = [];
  const visible = markers.filter(point => point.left >= 0 && point.top >= 0 && point.left <= frame.width && point.top <= frame.height);
  visible.sort((a, b) => a.left - b.left || a.top - b.top);
  for (const marker of visible) {
    // 限制每组的宽高，避免沿一串相邻点把相隔很远的区域连在一起。
    const nearby = groups.find(group => group.every(other => Math.abs(marker.left - other.left) < pinWidth + 4 && Math.abs(marker.top - other.top) < pinHeight + 4));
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
// 只有全屏浏览移动地名文字，原锚点、猫咪坐标和投稿选点均不改变。
function arrangeLabels(places, markers, clusters, frame, focusId) {
  // 头像圆心对齐坐标，猫名占用下方空间。聚合点的圆心就是整个按钮的中心。
  const occupied = markers.map(item => ({
    left: item.left, top: item.top + (pinHeight - photoSize) / 2, width: pinWidth, height: pinHeight
  }));
  for (const item of clusters) occupied.push({ left: item.left, top: item.top, width: clusterSize, height: clusterSize });
  const priority = item => item.id === focusId ? 3 : item.kind === 'entrance' ? 2 : item.kind === 'area' ? 1 : 0;
  const rpx = frame.width / 750;
  // 给竖屏的顶部工具栏和底部单行面板留出位置。
  const portrait = frame.height > frame.width;
  const topLimit = portrait ? Math.max(44, 88 * rpx) + 20 * rpx + 16 : 16;
  const bottomLimit = frame.height - (portrait ? Math.max(56, 150 * rpx) + 16 : 16);
  const result = [];
  for (const place of places.sort((a, b) => priority(b) - priority(a))) {
    if (place.left < 0 || place.left > frame.width || place.top < 0 || place.top > frame.height) continue;
    const important = priority(place) >= 2;
    const width = 12 * (place.name || '').length + (important ? 14 : 8);
    const height = important ? 24 : 20;
    const left = Math.max(width / 2 + 5, Math.min(frame.width - width / 2 - 5, place.left));
    const top = Math.max(topLimit, Math.min(bottomLimit, place.top));
    // 拖动时不让离开视野的地名黏在屏幕边缘。
    if (Math.abs(top - place.top) > (important ? 30 : 10) || Math.abs(left - place.left) > 18) continue;
    for (const [dx, dy] of important ? keyOffsets : labelOffsets) {
      const x = left + dx, y = top + dy;
      if (x < width / 2 + 5 || x > frame.width - width / 2 - 5 || y < topLimit || y > bottomLimit) continue;
      if (occupied.some(other => Math.abs(x - other.left) < (width + other.width) / 2 + 3 &&
        Math.abs(y - other.top) < (height + other.height) / 2 + 3)) continue;
      result.push({ ...place, left: x, top: y });
      occupied.push({ left: x, top: y, width, height });
      break;
    }
  }
  return result;
}
Component({
  properties: { map: { type: Object, value: {} }, markers: { type: Array, value: [] }, places: { type: Array, value: [] }, fullscreen: { type: Boolean, value: false }, portraitDetail: Boolean, clusterPins: Boolean, focusId: { type: String, value: '' }, selectedId: { type: String, value: '' }, point: { type: Object, value: {} }, hideReset: Boolean, pointLabel: { type: String, value: '常出没区域' }, picker: { type: Boolean, value: false }, disabled: { type: Boolean, value: false } },
  data: { atlasSrc: '', boardWidth: 0, boardHeight: 320, frameHeight: 320, startX: 0, startY: 0, hasPoint: false, pointX: 0, pointY: 0, boardVisible: true, resetting: false, showAllPlaces: false, overlayMarkers: [], overlayPlaces: [], overlayClusters: [], visibleTiles: [] },
  observers: {
    map(map) {
      const key = mapKey(map);
      if (key !== this._mapKey) {
        this._mapKey = key;
        this._tileSources = {};
        this.setData({ atlasSrc: mapTiles.atlasFor(map), visibleTiles: [] });
        if (this._alive) this.resetView();
      } else if (this._alive) { this.renderTiles(); this.scheduleOverlay(); }
    },
    'fullscreen, picker, portraitDetail, focusId'() { if (this._alive) this.resetView(); },
    'markers, places, selectedId'() { if (this._alive) { this.renderOverlay(); this.scheduleOverlay(); } },
    point(point) { this.setData({ hasPoint: !!pointValid(point), pointX: pointValid(point) ? point.xRatio * 100 : 0, pointY: pointValid(point) ? point.yRatio * 100 : 0 }); }
  },
  lifetimes: { attached() {
    this._alive = true; this._mapKey = mapKey(this.data.map);
    const atlasSrc = mapTiles.atlasFor(this.data.map);
    if (atlasSrc !== this.data.atlasSrc) this.setData({ atlasSrc });
  }, ready() { try { this._pixelRatio = wx.getWindowInfo().pixelRatio; } catch (_) { this._pixelRatio = 2; } this.measure(); }, detached() { this._alive = false; this.stopOverlay(); this._resetGeneration = (this._resetGeneration || 0) + 1; } },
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
      // 西侧实训楼外缘距画布左侧约 4%，默认视角只裁两侧各 3% 的校外区域。
      const boardWidth = focus ? Math.max(rect.width, widthAtFullHeight * 1.3, containWidth * 1.8)
        : Math.min(containWidth / (zoomPortrait ? .94 : 1), widthAtFullHeight);
      const boardHeight = boardWidth * map.heightPx / map.widthPx;
      const clamp = (value, lower) => lower > 0 ? lower / 2 : Math.min(0, Math.max(lower, value));
      return { boardWidth, boardHeight, frameHeight,
        startX: clamp(rect.width / 2 - boardWidth * (focus ? focus.xRatio : .5), rect.width - boardWidth),
        startY: clamp(frameHeight * (focus ? .45 : .5) - boardHeight * (focus ? focus.yRatio : .5), frameHeight - boardHeight) };
    },
    resetView() {
      if (!this._alive || this.data.resetting) return;
      this.stopOverlay(); this._overlayRects = null; this._tileFailures = {}; this._loadedTiles = new Set(); this._gestureBlocked = false;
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
    surfaceActive() { return this._alive && !this._hidden && !this.data.resetting && this.data.boardVisible && (this.overlayActive() || (!this.data.atlasSrc && mapTiles.matches(this.data.map))); },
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
      // 总览保留图书馆、食堂、实训楼，其余楼号在放大或选择地点后展开。
      const detail = this.data.showAllPlaces || this.data.focusId;
      const labels = (this.data.places || []).filter(item => pointValid(item) &&
        (detail || item.kind !== 'building' || [2, 8, 10].includes(item.number)))
        .map(item => Object.assign({ id: item.id, kind: item.kind, name: item.name }, screenPoint(item, frame, board)));
      const overlayPlaces = this.data.clusterPins
        ? arrangeLabels(labels, overlayMarkers, overlayClusters, frame, this.data.focusId) : labels;
      const patch = {};
      if (JSON.stringify(overlayMarkers) !== JSON.stringify(this.data.overlayMarkers)) patch.overlayMarkers = overlayMarkers;
      if (JSON.stringify(overlayPlaces) !== JSON.stringify(this.data.overlayPlaces)) patch.overlayPlaces = overlayPlaces;
      if (JSON.stringify(overlayClusters) !== JSON.stringify(this.data.overlayClusters)) patch.overlayClusters = overlayClusters;
      if (Object.keys(patch).length) this.setData(patch);
    },
    tileSource(tile, urls, now) {
      const url = urls[tile.id], cached = this._tileSources[tile.id];
      if (!/^https:\/\//.test(url || '')) return null;
      if (cached && cached.until > now) return cached.src;
      const failure = this._tileFailures[tile.id];
      if (failure && failure.src === url && failure.until > now) return null;
      this._tileSources[tile.id] = { src: url, until: now + 8 * 60 * 1000 };
      return url;
    },
    renderTiles(failedId) {
      // 矢量图和旧图切片是互斥的。缩放、点位刷新和投稿选点都使用同一张图。
      if (this.data.atlasSrc || !this.surfaceActive() || !this._overlayRects) return;
      const { frame, board } = this._overlayRects;
      // 底图立即可见。正式地图的签名返回后，首屏直接按实际像素选层。
      const urls = this.data.map.tileUrls;
      const candidates = urls ? mapTiles.visibleTiles(this.data.map, frame, board, this._pixelRatio) : [];
      const now = Date.now(), previous = new Map(this.data.visibleTiles.map(item => [item.id, item.src]));
      this._tileSources = this._tileSources || {};
      this._tileFailures = this._tileFailures || {};
      this._loadedTiles = this._loadedTiles || new Set();
      const backing = new Map(), foreground = [];
      const entry = (tile, src) => ({
        id: tile.id, src, left: tile.x * 100, top: tile.y * 100, width: tile.width * 100, height: tile.height * 100
      });
      for (const tile of candidates) {
        const src = tile.id === failedId ? null : this.tileSource(tile, urls, now);
        if (src) foreground.push(entry(tile, src));
        const parent = mapTiles.parentTile(tile.id);
        if (!parent || parent.id === failedId || backing.has(parent.id)) continue;
        // 升层只复用当前画面已有的下层。子片缺失时单独补它所在区域。
        if (src && (!previous.has(parent.id) || (previous.get(tile.id) === src && this._loadedTiles.has(tile.id)))) continue;
        const lower = this.tileSource(parent, urls, now);
        if (lower) backing.set(parent.id, entry(parent, lower));
      }
      const visibleTiles = [...backing.values(), ...foreground];
      if (visibleTiles.length === previous.size && visibleTiles.every((item, i) =>
        item.id === this.data.visibleTiles[i].id && item.src === this.data.visibleTiles[i].src)) return;
      this._loadedTiles = new Set(visibleTiles.filter(item => previous.get(item.id) === item.src && this._loadedTiles.has(item.id)).map(item => item.id));
      // 先卸载失败的 image，再挂载已续签的新地址，避免复用失败节点。
      this.setData({ visibleTiles }, () => {
        if (failedId && this._tileFailures[failedId]?.src !== this.data.map?.tileUrls?.[failedId]) this.renderTiles();
      });
    },
    currentTile(event) {
      const { id, src } = event.currentTarget.dataset;
      return this.data.visibleTiles.find(item => item.id === id && (!src || item.src === src));
    },
    tileLoaded(event) {
      const tile = this.currentTile(event);
      if (!tile || !this._alive) return;
      this._loadedTiles.add(tile.id);
      const parent = mapTiles.parentTile(tile.id);
      if (parent && this.data.visibleTiles.some(item => item.id === parent.id)) this.renderTiles();
    },
    tileError(event) {
      const tile = this.currentTile(event);
      if (!tile || !this._alive) return;
      this._tileFailures[tile.id] = { src: tile.src, until: Date.now() + 10000 };
      delete this._tileSources[tile.id];
      this.renderTiles(tile.id);
      if (this.overlayActive() && this.data.map.tileUrls?.[tile.id] === tile.src && this.triggerEvent) this.triggerEvent('tilerefresh');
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
    imageError(event) {
      const failed = event?.currentTarget?.dataset?.src;
      if (!this._alive || (failed && failed !== (this.data.atlasSrc || this.data.map.imageUrl))) return;
      if (this.data.atlasSrc) {
        // 不支持当前 SVG 的客户端保留原图和签名切片，不移动视口或重置选点。
        this.setData({ atlasSrc: '' }, () => this.scheduleOverlay());
        return;
      }
      this.triggerEvent('imageerror', { message: '底图暂时无法显示，请重新读取。' });
    }
  }
});
