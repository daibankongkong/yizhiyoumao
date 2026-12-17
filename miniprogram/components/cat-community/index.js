const api = require('../../services/cat-community');
const { BADGES } = require('../../utils/cat-community-data');
const { requestKey, errorText } = require('../../utils/submission-draft');
const { navigate } = require('../../utils/navigation');
Component({
  properties: { archiveHeader: { type: Boolean, value: false }, detailsVisible: { type: Boolean, value: true }, cat: { type: Object, value: null, observer(cat) { if (this._alive) this.syncCat(cat); } } },
  data: { summary: null, mine: null, loadingMine: true, busy: false, savingKind: '', savingBadge: '', error: '', errorAction: '' },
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
        this.setData({ mine: null, error: '', errorAction: '' });
        this.loadMine();
      }
      this.setData({ summary: cat.community || null });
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
      if (!['favorite', 'badge'].includes(kind) || this._busy || this._pendingMine || !this._visible || !this.data.mine) return;
      const payload = { catId: this._catId, kind, value, expectedVersion: this.data.mine.version };
      const fingerprint = JSON.stringify(payload);
      if (fingerprint !== this._lastPayload) { this._lastPayload = fingerprint; this._requestKey = requestKey(); }
      payload.requestKey = this._requestKey; this._busy = true; this.setData({ busy: true, savingKind: kind, savingBadge: kind === 'badge' ? value || this.data.mine.badge : '', error: '', errorAction: kind });
      const generation = this._generation;
      try {
        const result = await api.save(payload);
        if (!this._alive || generation !== this._generation) return;
        this.setData({ mine: result.mine, summary: result.summary });
        this.triggerEvent('summary', { summary: result.summary });
        wx.showToast({ title: kind === 'favorite' ? value ? '已加入我的收藏' : '已取消收藏' : value ? '徽章已赠予' : '已撤回徽章', icon: 'none' });
      } catch (e) {
        if (this._alive && generation === this._generation) {
          this.setData({ error: errorText(e) });
          if (['CAT_NOT_AVAILABLE','VERSION_CONFLICT','ACCOUNT_UNAVAILABLE','IDENTITY_MISMATCH','PROFILE_REQUIRED','UNAUTHENTICATED'].includes(e.code)) this.setData({ mine: null });
        }
      } finally { this._busy = false; if (this._alive) { this.setData({ busy: false, savingKind: '', savingBadge: '' }); if (generation !== this._generation && this._visible) this.loadMine(); } }
    },
    favorite() { if (this.data.mine) return this.save('favorite', !this.data.mine.favorite); },
    openNotes() { navigate('/pages/cat-notes/index?id=' + encodeURIComponent(this._catId)); },
    giveBadge(event) {
      const key = event.currentTarget.dataset.key;
      if (this.data.mine && BADGES.some(b => b.key === key)) return this.save('badge', this.data.mine.badge === key ? '' : key);
    }
  }
});
