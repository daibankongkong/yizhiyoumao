const { navigate } = require('../../utils/navigation');
const { enhancePage } = require('../../utils/page-experience');
const review = require('../../services/review');
const service = require('../../services/announcements');
const { errorText } = require('../../utils/submission-draft');
const { dateLabel } = require('../../utils/dates');
const PRIVATE_ERRORS = ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED', 'UNAUTHENTICATED', 'APP_NOT_ALLOWED', 'UNAUTHORIZED', 'USER_DISABLED'];
const labels = { publish_announcement: '发布', edit_announcement: '修改', withdraw_announcement: '撤回' };
Page(enhancePage('announcement-manage', {
  data: { loading: true, allowed: false, status: 'published', items: [], cursor: null, busy: false, detail: null, history: [], historyCursor: null, reason: '', confirmed: false, error: '', success: '' },
  onLoad() { this._alive = true; this._generation = 0; },
  onShow() { if (!this.data.busy) return this.refresh(); },
  onHide() { this._generation += 1; this.setData({ detail: null, history: [], reason: '', confirmed: false }); },
  onUnload() { this._alive = false; this._generation += 1; },
  async onPullDownRefresh() { try { await this.refresh(); } finally { wx.stopPullDownRefresh(); } },
  failure(error) { const patch = { error: errorText(error) }; if (PRIVATE_ERRORS.includes(error.code)) { this._generation += 1; Object.assign(patch, { allowed: false, loading: false, items: [], detail: null, history: [], reason: '', confirmed: false }); } this.setData(patch); },
  async refresh() {
    if (this.data.busy) return;
    const generation = ++this._generation; this.setData({ loading: true, error: '', detail: null, history: [], reason: '', confirmed: false });
    try {
      const cap = await review.capabilities();
      if (!this._alive || generation !== this._generation) return;
      if (cap.role !== 'super_volunteer' || !cap.permissions.includes('announcement.publish')) throw Object.assign(new Error('需要超级志愿者权限'), { code: 'FORBIDDEN' });
      this.setData({ allowed: true }); const result = await service.list({ status: this.data.status });
      if (this._alive && generation === this._generation) this.setData({ items: result.items, cursor: result.nextCursor });
    } catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive && generation === this._generation) this.setData({ loading: false }); }
  },
  tab(event) { if (this.data.busy || !['published', 'withdrawn'].includes(event.currentTarget.dataset.status)) return; this.setData({ status: event.currentTarget.dataset.status, items: [], cursor: null, success: '' }); return this.refresh(); },
  async more() {
    if (this.data.busy || !this.data.cursor) return; const generation = this._generation; this.setData({ busy: true, error: '' });
    try { const result = await service.list({ status: this.data.status, cursor: this.data.cursor }); if (this._alive && generation === this._generation) this.setData({ items: this.data.items.concat(result.items), cursor: result.nextCursor }); }
    catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive) this.setData({ busy: false }); }
  },
  async open(event) {
    if (this.data.busy) return; const generation = ++this._generation; this.setData({ busy: true, error: '', detail: null, history: [], reason: '', confirmed: false, success: '' });
    try {
      const detail = await service.get(event.currentTarget.dataset.id), history = await service.history({ id: detail.id });
      if (this._alive && generation === this._generation) this.setData({ detail, history: history.items.map(this.labelHistory), historyCursor: history.nextCursor });
    } catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive) this.setData({ busy: false }); }
  },
  labelHistory(item) { return Object.assign({}, item, { actionLabel: labels[item.action] || '维护', timeLabel: dateLabel(item.operatedAt, true) }); },
  close() { if (!this.data.busy) { this._generation += 1; this.setData({ detail: null, history: [], reason: '', confirmed: false, error: '' }); } },
  async moreHistory() {
    if (this.data.busy || !this.data.detail || !this.data.historyCursor) return;
    const generation = this._generation; this.setData({ busy: true });
    try { const result = await service.history({ id: this.data.detail.id, cursor: this.data.historyCursor }); if (this._alive && generation === this._generation) this.setData({ history: this.data.history.concat(result.items.map(this.labelHistory)), historyCursor: result.nextCursor }); }
    catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive) this.setData({ busy: false }); }
  },
  edit() { if (!this.data.busy && this.data.detail && this.data.detail.status === 'published') navigate('/pages/announcement-publish/index?id=' + encodeURIComponent(this.data.detail.id)); },
  reasonChanged(event) { if (!this.data.busy) this.setData({ reason: event.detail.value, confirmed: false }); },
  confirm(event) { if (!this.data.busy) this.setData({ confirmed: event.detail.value.includes('withdraw') }); },
  async withdraw() {
    const detail = this.data.detail; if (this.data.busy || !detail || detail.status !== 'published') return;
    if (!this.data.reason.trim() || !this.data.confirmed) { this.setData({ error: '请填写撤回原因，并勾选确认。' }); return; }
    const generation = this._generation; this.setData({ busy: true, error: '' });
    try {
      const answer = await wx.showModal({ title: '撤回这篇公告', content: '“' + detail.title + '”将从公开列表和详情中隐藏，公开照片副本进入清理。保留文字历史，本版不支持恢复。', confirmText: '确认撤回', confirmColor: '#A64332' });
      if (!answer.confirm || !this._alive || generation !== this._generation) return;
      const payload = { id: detail.id, expectedVersion: detail.publishVersion, reason: this.data.reason.trim(), safetyConfirmed: true };
      payload.requestKey = review.mutationKey(this, Object.assign({ action: 'withdrawAnnouncement' }, payload));
      const result = await service.withdraw(payload);
      if (this._alive && generation === this._generation) this.setData({ detail: null, history: [], success: result.photoCleanupPending ? '公告已撤回，公开旧照片待清理。请到已撤回列表重试清理。' : '公告已撤回，当前公开照片副本已清理。', status: 'withdrawn', reason: '', confirmed: false });
    } catch (error) { if (this._alive && generation === this._generation) { this.failure(error); if (['VERSION_CONFLICT', 'ANNOUNCEMENT_WITHDRAWN', 'NOT_FOUND'].includes(error.code)) this.setData({ detail: null, history: [], reason: '', confirmed: false }); } }
    finally { if (this._alive) this.setData({ busy: false }); }
    if (this._alive && !this.data.detail && this.data.allowed) return this.refresh();
  },
  async cleanup() {
    if (this.data.busy || !this.data.detail) return; const generation = this._generation, id = this.data.detail.id; this.setData({ busy: true, error: '' });
    try { const result = await service.cleanup(id); if (this._alive && generation === this._generation) this.setData({ 'detail.photoCleanupPending': result.photoCleanupPending, success: result.photoCleanupPending ? '仍有旧照片待清理，请稍后重试。' : '当前待清理公开副本已清理。' }); }
    catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive) this.setData({ busy: false }); }
  },
  publish() { if (!this.data.busy) navigate('/pages/announcement-publish/index'); }
}, wx));
