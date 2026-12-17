const catalog = require('../../services/catalog');
const { dateLabel } = require('../../utils/dates');
const { previewPublicImage } = require('../../services/images');
const { createManualView } = require('../../utils/public-view');
const states = { normal: '状态正常', eating: '正在进食', resting: '休息中', needs_attention: '需要关注', not_seen: '暂未发现', other: '其他观察' };
function photoMonths(items) {
  const groups = new Map();
  const sorted = items.slice().sort((a, b) => (Date.parse(b.discoveredAt || b.approvedAt) || 0) - (Date.parse(a.discoveredAt || a.approvedAt) || 0));
  sorted.forEach(item => {
    const label = dateLabel(item.discoveredAt || item.approvedAt);
    const key = /^\d{4}\.\d{2}\./.test(label) ? label.slice(0, 7) : 'unknown';
    if (!groups.has(key)) groups.set(key, { key, label: key === 'unknown' ? '时间待记录' : key.slice(0, 4) + '年' + Number(key.slice(5)) + '月', photos: [] });
    groups.get(key).photos.push(item);
  });
  return Array.from(groups.values());
}
Component({
  properties: { cat: { type: Object, value: {} }, active: { type: String, value: 'album' }, compact: { type: Boolean, value: false } },
  data: { items: [], monthGroups: [], nextCursor: null, loading: false, loadingMore: false, error: '', catAvailable: true },
  observers: { 'cat, active': function() { if (this._alive && this.key() !== this._key) this.reload(); } },
  lifetimes: {
    attached() { this._alive = true; this._visible = true; this.initView(); this.reload(); },
    detached() { this._alive = false; if (this._view) this._view.dispose(); this._generation = (this._generation || 0) + 1; }
  },
  pageLifetimes: {
    show() { if (this._alive) { this._visible = true; if (!this._pending && (!this._view || !this._view.fresh())) this.reload(); } },
    hide() { this._visible = false; this._generation = (this._generation || 0) + 1; this._pending = false; this.setData({ loading: false, loadingMore: false }); if (this._view && !this._view.fresh()) this.clearRecords(); }
  },
  methods: {
    key() { return (this.data.cat && this.data.cat._id || '') + ':' + this.data.active; },
    initView() {
      if (this._view) return;
      this._loadedPages = 0;
      this._view = createManualView();
    },
    clearRecords() { this._loaded = false; this._loadedPages = 0; this.setData({ items: [], monthGroups: [], nextCursor: null }); },

    reload() {
      this.initView();
      const key = this.key(), changed = this._key !== key;
      if (!changed && this._pending) return;
      this._key = key;
      this._generation = (this._generation || 0) + 1;
      if (changed) { this._view.clear(); this._loaded = false; this._loadedPages = 0; this.setData({ items: [], monthGroups: [], nextCursor: null, error: '', loadingMore: false, catAvailable: true }); }
      return this.load(false);
    },
    more() { if (this.data.nextCursor && !this._pending) return this.load(true); },
    async readPage(catId, active, cursor) {
      if (active !== 'observations') return catalog.listRecords(catId, active === 'timeline' ? 'album' : active, cursor);
      // 两路各保留自己的游标；不把未审核照片或私有投稿带入公开档案。
      const position = cursor || {};
      const empty = { items: [], nextCursor: null, catAvailable: true };
      const streams = await Promise.all([
        position.notesDone ? empty : catalog.listRecords(catId, 'observations', position.notes || null, true),
        position.photosDone ? empty : catalog.listRecords(catId, 'album', position.photos || null, true)
      ]);
      const notes = streams[0], photos = streams[1];
      if (notes.catAvailable === false || photos.catAvailable === false) return { items: [], nextCursor: null, catAvailable: false };
      const items = (notes.items || []).map(row => Object.assign({}, row, { sourceType: 'observations', sourceId: row._id }));
      (photos.items || []).forEach(row => {
        if (typeof row.description !== 'string' || !row.description.trim()) return;
        items.push(Object.assign({}, row, { _id: 'photo:' + row._id, sourceId: row._id, sourceType: 'album',
          observedAt: row.discoveredAt || row.approvedAt, locationName: row.discoveredLocation || '', images: row.imageUrl ? [row.imageUrl] : [] }));
      });
      return { items, catAvailable: true, nextCursor: notes.nextCursor || photos.nextCursor ? {
        notes: notes.nextCursor || null, photos: photos.nextCursor || null, notesDone: !notes.nextCursor, photosDone: !photos.nextCursor
      } : null };
    },
    async load(append) {
      const generation = this._generation, active = this.data.active, cat = this.data.cat;
      if (!this._alive || this._visible === false || !cat || !cat._id || !['album', 'timeline', 'observations'].includes(active)) return;
      this.initView();
      const pagesToRefresh = Math.max(1, this._loadedPages || 0);
       this._pending = true;
      this.setData(append ? { loadingMore: true, error: '' } : { loading: !this._loaded, error: '' });
      const current = () => this._alive && this._visible !== false && generation === this._generation;
      try {
        let result = await this.readPage(cat._id, active, append ? this.data.nextCursor : null);
        if (!current()) return;
        let rows = result.items || [], pages = 1;
        while (!append && result.catAvailable !== false && result.nextCursor && pages < pagesToRefresh) {
          result = await this.readPage(cat._id, active, result.nextCursor);
          if (!current()) return;
          rows = rows.concat(result.items || []); pages++;
        }
        if (result.catAvailable === false) {
          this._view.clear(); this._loaded = true; this._loadedPages = 0;
          this.setData({ items: [], monthGroups: [], nextCursor: null, catAvailable: false }); return;
        }
        if (!append && !this._view.accept(Date.now())) return;
        this._loaded = true;
        const items = rows.map(row => Object.assign({}, row, {
          timeLabel: dateLabel(row.discoveredAt || row.eventAt || row.observedAt, true), stateLabel: states[row.catState] || '事实观察'
        }));
        const all = append ? this.data.items.concat(items) : items;
        this._loadedPages = append ? (this._loadedPages || 0) + 1 : pages;
        const seen = new Set();
        const unique = all.filter(row => { if (seen.has(row._id)) return false; seen.add(row._id); return true; });
        if (active === 'observations') unique.sort((a, b) => (Date.parse(b.observedAt) || 0) - (Date.parse(a.observedAt) || 0));
        this.setData({ items: unique, monthGroups: active === 'timeline' ? photoMonths(unique) : [], nextCursor: result.nextCursor || null, catAvailable: true });
      } catch (error) {
        if (current()) {
          if (!append && !this._loaded) { this._view.clear(); this.clearRecords(); }
          this.setData({ error: error.message || '记录暂时无法读取，请稍后重试' });
        }
      } finally {
        if (current()) {
          this._pending = false; this.setData({ loading: false, loadingMore: false });

        }
      }
    },
    photoFailed(event) {
      const { id } = event.currentTarget.dataset;
      const index = this.data.items.findIndex(item => item._id === id && item.imageUrl === event.currentTarget.dataset.src);
      if (index < 0) return;
      const patch = { ['items[' + index + '].failed']: true };
      if (this.data.active === 'timeline') {
        this.data.monthGroups.forEach((month, group) => {
          const position = month.photos.findIndex(photo => photo._id === id);
          if (position >= 0) patch['monthGroups[' + group + '].photos[' + position + '].failed'] = true;
        });
      }
      this.setData(patch);
    },
    async preview(event) {
      if (this._previewing) return;
      const row = this.data.items.find(item => item._id === event.currentTarget.dataset.id);
      if (!row) return;
      const generation = this._generation, active = this.data.active, catId = this.data.cat._id;
      this._previewing = true;
      try {
        const result = await catalog.recordPreview(catId, row.sourceType || (active === 'timeline' ? 'album' : active), row.sourceId || row._id);
        if (!this._alive || this._visible === false || generation !== this._generation) return;
        const image = result.available && result.imageUrls[Number(event.currentTarget.dataset.index || 0)];
        if (image) await previewPublicImage(image);
        else { this.setData({ error: '这张照片已不可查看，请刷新记录。' }); this.reload(); }
      } catch (error) { if (this._alive && generation === this._generation) this.setData({ error: error.message || '照片暂时无法核对，请稍后重试' }); }
      finally { this._previewing = false; }
    }
  }
});
