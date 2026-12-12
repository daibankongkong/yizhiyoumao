const api = require('../../services/cat-community');
const { DIMENSIONS, BADGES } = require('../../utils/cat-community-data');
const { requestKey, errorText } = require('../../utils/submission-draft');
const { navigate } = require('../../utils/navigation');
const stars = value => [1, 2, 3, 4, 5].map(n => ({ value: n, filled: n <= Math.round(value || 0) }));
function dimensions(rating) { return DIMENSIONS.map(d => Object.assign({}, d, { value: rating && rating[d.key] || 0, stars: stars(rating && rating[d.key]) })); }
function ratingProgress(draft) {
  const selected = DIMENSIONS.filter(d => draft[d.key] >= 1 && draft[d.key] <= 5);
  return { ratedCount: selected.length, draftOverall: selected.length === DIMENSIONS.length ? (selected.reduce((sum, d) => sum + draft[d.key], 0) / selected.length).toFixed(1) : '' };
}
Component({
  properties: { archiveHeader: { type: Boolean, value: false }, detailsVisible: { type: Boolean, value: true }, cat: { type: Object, value: null, observer(cat) { if (this._alive) this.syncCat(cat); } } },
  data: { summary: null, mine: null, loadingMine: true, busy: false, savingKind: '', savingBadge: '', error: '', errorAction: '', expanded: false, ratingOpen: false, editingRating: false, hasRatingDraft: false, ratedCount: 0, draftOverall: '', draft: {}, dimensions: dimensions(null), overallStars: stars(0), badges: BADGES },
  lifetimes: {
    attached() { this._alive = true; this._visible = true; this._generation = 0; this.syncCat(this.data.cat); },
    detached() { this._alive = false; this._generation++; }
  },
  pageLifetimes: {
    hide() { this._visible = false; this._generation++; this._pendingMine = false; },
    show() { this._visible = true; if (this._alive && this._catId && !this._busy) this.loadMine(); }
  },
  methods: {
    syncCat(cat) {
      if (!cat || !cat._id) return;
      if (this._catId !== cat._id) {
        this._catId = cat._id; this._generation++; this._pendingMine = false;
        this.setData({ mine: null, error: '', errorAction: '', expanded: false, ratingOpen: false, editingRating: false, hasRatingDraft: false, ratedCount: 0, draftOverall: '', draft: {}, dimensions: dimensions(null) });
        this.loadMine();
      }
      this.setData({ summary: cat.community || null, overallStars: stars(cat.community && cat.community.overall) });
    },
    async loadMine() {
      if (!this._alive || !this._visible || this._pendingMine || this._busy) return;
      const generation = ++this._generation, id = this._catId; this._pendingMine = true;
      this.setData({ loadingMine: true, error: '', errorAction: '' });
      try {
        const result = await api.mine(id);
        if (!this._alive || !this._visible || generation !== this._generation) return;
        if (!result.available) throw new Error('档案暂未公开，请返回图鉴');
        this.setData({ mine: result.mine });
      } catch (e) { if (this._alive && generation === this._generation) this.setData({ mine: null, error: errorText(e) }); }
      finally { if (this._alive && generation === this._generation) { this._pendingMine = false; this.setData({ loadingMine: false }); } }
    },
    async save(kind, value) {
      if (this._busy || !this._visible || !this.data.mine) return;
      const payload = { catId: this._catId, kind, value, expectedVersion: this.data.mine.version };
      const fingerprint = JSON.stringify(payload);
      if (fingerprint !== this._lastPayload) { this._lastPayload = fingerprint; this._requestKey = requestKey(); }
      payload.requestKey = this._requestKey; this._busy = true; this.setData({ busy: true, savingKind: kind, savingBadge: kind === 'badge' ? value || this.data.mine.badge : '', error: '', errorAction: kind });
      const generation = this._generation;
      try {
        const result = await api.save(payload);
        if (!this._alive || generation !== this._generation) return;
        this.setData({ mine: result.mine, summary: result.summary, overallStars: stars(result.summary.overall), editingRating: kind === 'rating' ? false : this.data.editingRating });
        if (kind === 'rating') this.setData(Object.assign({ hasRatingDraft: false, draft: {}, dimensions: dimensions(null) }, ratingProgress({})));
        this.triggerEvent('summary', { summary: result.summary });
        wx.showToast({ title: kind === 'favorite' ? value ? '已加入我的收藏' : '已取消收藏' : kind === 'rating' ? value ? '评分已保存' : '已移除我的评分' : value ? '徽章已赠予' : '已撤回徽章', icon: 'none' });
      } catch (e) {
        if (this._alive && generation === this._generation) {
          this.setData({ error: errorText(e) });
          if (['VERSION_CONFLICT','ACCOUNT_UNAVAILABLE','IDENTITY_MISMATCH','PROFILE_REQUIRED','UNAUTHENTICATED'].includes(e.code)) this.setData({ mine: null });
        }
      } finally { this._busy = false; if (this._alive) { this.setData({ busy: false, savingKind: '', savingBadge: '' }); if (generation !== this._generation && this._visible) this.loadMine(); } }
    },
    favorite() { if (this.data.mine) return this.save('favorite', !this.data.mine.favorite); },
    openNotes() { navigate('/pages/cat-notes/index?id=' + encodeURIComponent(this._catId)); },
    toggleDetails() { if (!this._busy) this.setData({ expanded: !this.data.expanded }); },
    toggleRating() { this.setData({ ratingOpen: !this.data.ratingOpen }); },
    editRating() {
      if (this._busy || !this.data.mine) return;
      const draft = Object.assign({}, this.data.hasRatingDraft ? this.data.draft : this.data.mine.rating || {});
      this.setData(Object.assign({ editingRating: true, ratingOpen: true, draft, dimensions: dimensions(draft), error: '', errorAction: 'rating' }, ratingProgress(draft)));
    },
    cancelRating() { if (!this._busy) this.setData({ editingRating: false }); },
    chooseStar(event) {
      if (this._busy || !this.data.editingRating) return;
      const { key } = event.currentTarget.dataset, value = Number(event.currentTarget.dataset.value);
      if (!DIMENSIONS.some(d => d.key === key) || !Number.isInteger(value) || value < 1 || value > 5) return;
      const draft = Object.assign({}, this.data.draft, { [key]: value }); this.setData(Object.assign({ draft, dimensions: dimensions(draft), hasRatingDraft: true, error: '', errorAction: 'rating' }, ratingProgress(draft)));
    },
    submitRating() {
      if (DIMENSIONS.some(d => !this.data.draft[d.key])) { this.setData({ error: '请为五项体验都选好星级，综合分会自动计算。', errorAction: 'rating' }); return; }
      return this.save('rating', this.data.draft);
    },
    removeRating() { return this.save('rating', null); },
    giveBadge(event) {
      const key = event.currentTarget.dataset.key;
      if (this.data.mine && BADGES.some(b => b.key === key)) return this.save('badge', this.data.mine.badge === key ? '' : key);
    }
  }
});
