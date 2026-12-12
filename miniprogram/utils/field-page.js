const review = require('../services/review');
const service = require('../services/field-maintenance');
const { errorText } = require('./submission-draft');
const PRIVATE_ERRORS = ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED', 'UNAUTHENTICATED', 'APP_NOT_ALLOWED'];
function createFieldPage(kind, permission) {
  return {
    data: { allowed: false, loading: true, loadingMore: false, loadingSelected: false, submitting: false, cats: [], catCursor: '', selected: null,
      form: {}, map: null, point: {}, records: [], recordCursor: '', loadingRecords: false, error: '', success: '', conflict: false, catQuery: '' },
    onLoad() { this._alive = true; this._generation = 0; this._detailGeneration = 0; this._started = false; },
    onShow() { if (!this._started) { this._started = true; return this.loadCats(false); } },
    onUnload() { this._alive = false; this._generation += 1; this._detailGeneration += 1; this._mutationKey = null; this._mutationPayload = null; },
    failure(error) {
      const patch = { error: errorText(error) };
      if (['VERSION_CONFLICT', 'MAP_CHANGED'].includes(error.code)) patch.conflict = true;
      if (PRIVATE_ERRORS.includes(error.code)) { this._generation += 1; this._detailGeneration += 1; Object.assign(patch, { allowed: false, cats: [], selected: null, form: {}, map: null, point: {}, records: [], loading: false, loadingMore: false, loadingSelected: false, loadingRecords: false }); }
      this.setData(patch);
    },
    async loadCats(append) {
      if (this.data.submitting || this.data.loadingMore || (append && !this.data.catCursor)) return;
      const generation = ++this._generation;
      this.setData(append ? { loadingMore: true, error: '' } : { loading: true, cats: [], catCursor: '', selected: null, map: null, point: {}, form: {}, records: [], error: '' });
      if (!append) this._detailGeneration += 1;
      try {
        const cap = await review.capabilities();
        if (!cap.permissions.includes(permission)) throw Object.assign(new Error('当前账号没有此维护权限'), { code: 'FORBIDDEN' });
        const result = await service.listCats(kind, append ? this.data.catCursor : null);
        if (!this._alive || generation !== this._generation) return;
        this.setData({ allowed: true, cats: append ? this.data.cats.concat(result.items.filter(c => !this.data.cats.some(old => old.id === c.id))) : result.items, catCursor: result.nextCursor || '' });
      } catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
      finally { if (this._alive && generation === this._generation) this.setData({ loading: false, loadingMore: false }); }
    },
    refresh() { return this.loadCats(false); },
    moreCats() { return this.loadCats(true); },
    searchCats(event) { this.setData({ catQuery: event.detail.value }); },
    open(event) { const id = event.detail && event.detail.id || event.currentTarget && event.currentTarget.dataset.id; if (this.data.allowed && !this.data.submitting && !this.data.loadingSelected && this.data.cats.some(cat => cat.id === id)) return this.loadSelected(id); },
    close() { if (this.data.submitting) return; this._detailGeneration += 1; this.setData({ selected: null, form: {}, map: null, point: {}, records: [], recordCursor: '', loadingSelected: false, loadingRecords: false, error: '', conflict: false }); },
    async reread() {
      if (!this.data.selected || this.data.submitting) return;
      const id = this.data.selected.id, answer = await wx.showModal({ title: '重新读取最新资料', content: '未保存的修改会清除。请记下需要的修改，再核对最新资料。', confirmText: '重新读取' });
      if (answer.confirm && this._alive && !this.data.submitting && this.data.selected && this.data.selected.id === id) return this.loadSelected(id);
    },
    async confirmAndSave(payload, invoke, title, content) {
      const generation = this._detailGeneration; this.setData({ submitting: true, error: '' }); let saved = false;
      try {
        const answer = await wx.showModal({ title, content, confirmText: '确认保存' });
        if (!answer.confirm || !this._alive || generation !== this._detailGeneration) return;
        payload.requestKey = review.mutationKey(this, payload);
        await invoke(payload);
        if (!this._alive || generation !== this._detailGeneration) return;
        saved = true; this.setData({ success: '已保存，变更已记录。', selected: null, form: {}, map: null, point: {}, records: [] });
      } catch (error) { if (this._alive && generation === this._detailGeneration) this.failure(error); }
      finally { if (this._alive) this.setData({ submitting: false }); }
      if (saved && this._alive) await this.loadCats(false);
    }
  };
}
module.exports = { createFieldPage };
