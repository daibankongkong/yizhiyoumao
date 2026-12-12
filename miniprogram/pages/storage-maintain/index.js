const { enhancePage } = require('../../utils/page-experience');
const review = require('../../services/review');
const service = require('../../services/storage-maintenance');
const { errorText } = require('../../utils/submission-draft');
const { dateLabel } = require('../../utils/dates');
const labels = { pending: '过期上传原文件', sealed: '无引用封存副本', public_cat: '未提交的猫咪公开副本', public_announcement: '未提交的公告公开副本' };
const reasons = { pending: '上传会话已过期，原文件未被业务记录引用。', sealed: '上传会话已过期，这份封存副本目前没有业务引用。', public_cat: '这份公开副本尚未被猫咪记录采用，目前没有业务引用。', public_announcement: '这份公开副本尚未被公告采用，目前没有业务引用。' };
Page(enhancePage('storage-maintain', {
  data: { allowed: false, loading: true, busy: false, items: [], counts: {}, scannedSessions: 0, cursor: '', error: '', receipt: null, pending: false, selected: null, confirmed: false, technicalOpen: false },
  onLoad() { this._alive = true; this._generation = 0; },
  onShow() { this._visible = true; return this.refresh(); },
  onHide() { this._visible = false; this._generation++; this.setData({ items: [], selected: null, confirmed: false }); },
  onUnload() { this._alive = false; this._generation++; this._payload = null; },
  async onPullDownRefresh() { try { await this.refresh(); } finally { wx.stopPullDownRefresh(); } },
  failure(e) { const patch = { error: errorText(e) }; if (service.PRIVATE_ERRORS.includes(e.code)) { this._payload = null; Object.assign(patch, { allowed: false, items: [], selected: null, pending: false, confirmed: false, receipt: null }); } this.setData(patch); },
  async refresh() {
    if (this.data.busy) return; const generation = ++this._generation; this.setData({ loading: true, error: '', items: [], selected: null, confirmed: false });
    try { const cap = await review.capabilities(); if (cap.role !== 'super_volunteer') throw Object.assign(new Error('仅超级志愿者可维护存储'), { code: 'FORBIDDEN' }); if (!this._alive || generation !== this._generation) return; this.setData({ allowed: true }); const r = await service.preview({ cursor: this.data.cursor || null }); if (this._alive && generation === this._generation) this.setData({ items: r.items.map(row => Object.assign({}, row, { label: labels[row.kind] || '过期临时文件', reason: reasons[row.kind] || '上传会话已过期，目前没有业务引用。', expiryLabel: dateLabel(row.expiresAt, true) })), counts: r.counts, scannedSessions: r.scannedSessions, nextCursor: r.nextCursor || '' }); }
    catch (e) { if (this._alive && generation === this._generation) this.failure(e); } finally { if (this._alive && generation === this._generation) this.setData({ loading: false }); }
  },
  next() { if (!this.data.busy && !this.data.pending && this.data.nextCursor) { this.setData({ cursor: this.data.nextCursor, receipt: null }); return this.refresh(); } },
  first() { if (!this.data.busy && !this.data.pending) { this.setData({ cursor: '', receipt: null }); return this.refresh(); } },
  select(event) { if (this.data.busy || this.data.pending) return; const selected = this.data.items.find(r => r.fileKey === event.currentTarget.dataset.key && r.sessionId === event.currentTarget.dataset.session); if (selected) { this._payload = null; this.setData({ selected, confirmed: false, receipt: null, error: '' }); } },
  toggleTechnical() { this.setData({ technicalOpen: !this.data.technicalOpen }); },
  confirm(event) { if (!this.data.busy && !this.data.pending) this.setData({ confirmed: event.detail.value.includes('delete') }); },
  accepted(r) { this.setData({ receipt: r, pending: r.status === 'pending', selected: null, confirmed: false }); if (r.status !== 'pending') this._payload = null; },
  async execute() {
    if (this.data.busy || !this.data.allowed || (!this._payload && (!this.data.selected || !this.data.confirmed))) return;
    const generation = this._generation; this.setData({ busy: true, error: '' });
    try {
      if (!this._payload) {
        const answer = await wx.showModal({ title: '永久清理这一份文件', content: '系统会再次核对过期时间、上传租约与业务引用。确认后仅删除这一份无引用文件，删除无法恢复。审核原图、正式记录和公告不会随此操作删除。', confirmText: '确认清理', confirmColor: '#A64332' });
        if (!answer.confirm || !this._alive || generation !== this._generation) return;
      const row = this.data.selected;
        this._payload = { sessionId: row.sessionId, fileKey: row.fileKey, planFingerprint: row.planFingerprint, safetyConfirmed: true, requestKey: row.resumeRequestKey || 'clean_' + Date.now().toString(36) + '_' + row.fileKey };
      }
      this.setData({ pending: true });
      const r = await service.execute(this._payload); if (this._alive && generation === this._generation) this.accepted(r);
    } catch (e) { if (this._alive && generation === this._generation) { this.failure(e); if (e.code === 'SAVE_VERIFICATION_PENDING') this.setData({ pending: true }); else { this._payload = null; this.setData({ pending: false, selected: null, confirmed: false }); } } }
    finally { if (this._alive) { this.setData({ busy: false }); if (generation !== this._generation && this._visible) this.refresh(); } }
    if (this._alive && generation === this._generation && !this.data.pending && this.data.receipt) return this.refresh();
  },
  async verify() {
    if (this.data.busy || !this._payload) return; const generation = this._generation; this.setData({ busy: true, error: '' });
    try { const r = await service.result(this._payload); if (this._alive && generation === this._generation) this.accepted(r); }
    catch (e) { if (this._alive && generation === this._generation) { this.failure(e); if (e.code === 'SAVE_NOT_CONFIRMED') { this._payload = null; this.setData({ pending: false }); } } }
    finally { if (this._alive) { this.setData({ busy: false }); if (generation !== this._generation && this._visible) this.refresh(); } }
  }
}, wx));
