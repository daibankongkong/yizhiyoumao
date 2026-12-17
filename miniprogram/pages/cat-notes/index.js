const catalog = require('../../services/catalog');
const submissions = require('../../services/submissions');
const { dateLabel } = require('../../utils/dates');
const { requestKey, errorText } = require('../../utils/submission-draft');
const { createManualView } = require('../../utils/public-view');
const { navigate } = require('../../utils/navigation');
const { protectPage } = require('../../utils/form-guard');
const { watchSubmissionAvailability } = require('../../utils/submission-availability');

Page(watchSubmissionAvailability(protectPage({
  data: { cat: null, items: [], nextCursor: '', loading: true, loadingMore: false, refreshing: false, error: '', note: '', noteReady: false, noteFocused: false, nameConsent: false, writing: false, submitting: false, submitError: '', receipt: '', retryLoading: false, retryError: '', retryReason: '' },
  onLoad(options = {}) {
    this._alive = true; this._visible = true; this._generation = 0; this._loadedPages = 0; this._catId = options.id || '';
    this._view = createManualView();
    this._retryId = typeof options.retryId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(options.retryId) ? options.retryId : '';
    if (!this._retryId && options.write === '1') this.setData({ writing: true, noteFocused: true });
    const wall = this.load(false);
    return this._retryId ? Promise.all([wall, this.loadRejectedNote()]) : wall;
  },
  async loadRejectedNote() {
    if (!this._retryId || this.data.retryLoading || this.data.writing || this.data.submitting) return;
    this.setData({ retryLoading: true, retryError: '' });
    try {
      const row = await submissions.getRejected('observations', this._retryId);
      if (!this._alive) return;
      if (row.catId !== this._catId) throw new Error('这条留言与当前猫咪不一致，请返回记录列表重新打开');
      if (row.entryKind !== 'sticky_note') throw new Error('请回到“我的记录”，从原观察记录进入重投');
      const note = typeof row.description === 'string' ? row.description : '';
      this.setData({ note, noteReady: !!note.trim(), writing: true, nameConsent: false,
        retryReason: row.reviewReason || '请核对后重新提交。' });
      this._retryId = '';
    } catch (error) {
      if (this._alive) this.setData({ retryError: errorText(error) });
    } finally {
      if (this._alive) this.setData({ retryLoading: false });
    }
  },
  onShow() {
    this._visible = true; this.restoreTitle();
    if (this._shown && !this._view.fresh()) this.load(false, true); this._shown = true;
  },

  onHide() { this._visible = false; this._generation++; this._pending = false; },
  onUnload() { this._alive = false; this._visible = false; this._generation++; this._view.dispose(); },
  async onPullDownRefresh() { try { await this.load(false); } finally { wx.stopPullDownRefresh(); } },
  async load(append = false, quiet = false) {
    if (!this._alive || this._pending || (append === true && !this.data.nextCursor)) return;
    // bindtap 会传事件对象，只把显式 true 当作追加。
    append = append === true; quiet = quiet === true;
    this._pending = true; const generation = ++this._generation, started = Date.now();
    this.setData({ loading: !append && !quiet && !this._view.fresh(), loadingMore: append, error: '' });
    try {
      const cat = await catalog.getCat(this._catId);
      if (!cat) throw new Error('这份档案暂未公开，请返回图鉴');
      const pages = append ? 1 : quiet ? Math.max(1, this._loadedPages) : 1;
      const result = { items: [], nextCursor: append ? this.data.nextCursor : null, catAvailable: true };
      let loadedPages = 0;
      do {
        const page = await catalog.listNotes(this._catId, result.nextCursor);
        if (!this._alive || !this._visible || generation !== this._generation) return;
        if (!page.catAvailable) { result.catAvailable = false; break; }
        result.items.push(...page.items); result.nextCursor = page.nextCursor || null; loadedPages++;
      } while (result.nextCursor && loadedPages < pages);
      if (!this._alive || !this._visible || generation !== this._generation) return;
      if (!result.catAvailable) throw new Error('这份档案暂未公开，请返回图鉴');
      if (append ? !this._view.fresh() : !this._view.accept(started)) throw new Error('内容已过期，请重新读取');
      const rows = result.items.map((row, index) => Object.assign({}, row, { timeLabel: dateLabel(row.submittedAt, true), paper: (append ? this.data.items.length : 0) + index }));
      const combined = append ? this.data.items.concat(rows) : rows;
      const items = Array.from(new Map(combined.map(row => [row._id, row])).values());
      items.sort((a, b) => (Date.parse(b.submittedAt) || 0) - (Date.parse(a.submittedAt) || 0));
      this._loadedPages = append ? this._loadedPages + loadedPages : loadedPages;
      this.setData({ cat, items, nextCursor: result.nextCursor || '' });
      this.restoreTitle();
    } catch (e) { if (this._alive && generation === this._generation) { this._view.clear(); this.setData({ cat: null, items: [], nextCursor: '', error: errorText(e) }); } }
    finally { if (this._alive && generation === this._generation) { this._pending = false; this.setData({ loading: false, loadingMore: false }); } }
  },
  restoreTitle() {
    if (!this._alive || !this._visible) return;
    if (typeof getCurrentPages === 'function') { const pages = getCurrentPages(); if (pages[pages.length - 1] !== this) return; }
    wx.setNavigationBarTitle({ title: this.data.cat ? this.data.cat.name + '的便利贴墙' : '便利贴墙' });
  },
  async refreshNotes() {
    if (this._pending || this.data.submitting || this.data.refreshing) return;
    this.setData({ refreshing: true });
    try { await this.load(false, true); }
    finally { this.setData({ refreshing: false }); }
  },
  more() { return this.load(true); },
  toggleWriting() {
    if (this.data.submissionPaused) return;
    if (this.data.submitting || this.data.retryLoading) return;
    const writing = !this.data.writing;
    this._retryId = '';
    this.setData({ writing, noteFocused: writing, submitError: '', retryError: '' });
  },
  focusNote() { this.setData({ noteFocused: true }); },
  blurNote() { this.setData({ noteFocused: false }); },
  inputNote(event) { if (!this.data.submitting && !this.data.retryLoading) { const note = event.detail.value; this.setData({ note, noteReady: !!note.trim(), submitError: '', receipt: '' }); } },
  consent(event) { if (!this.data.submitting && !this.data.retryLoading) this.setData({ nameConsent: event.detail.value.includes('name') }); },
  async submit() {
    if (this.data.submissionPaused) return;
    if (this._saving || this.data.retryLoading || !this.data.cat) return;
    const description = this.data.note.trim();
    if (!description || description.length > 300) { this.setData({ submitError: '请写下 1–300 字的便利贴内容。' }); return; }
    const signature = JSON.stringify({ catId: this._catId, description, consent: this.data.nameConsent });
    if (this._signature !== signature) { this._signature = signature; this._key = requestKey(); this._observedAt = new Date().toISOString(); }
    this._saving = true; this.setData({ submitting: true, noteFocused: false, submitError: '', receipt: '' });
    try {
      await submissions.submitObservation({ entryKind: 'sticky_note', catId: this._catId, description, noteNameConsent: this.data.nameConsent,
        observedAt: this._observedAt, locationName: '便利贴墙留言', catState: 'other', uploadSessionIds: [], requestKey: this._key });
      this._signature = ''; this._key = ''; this._observedAt = '';
      if (this._alive) { this.setData({ note: '', noteReady: false, nameConsent: false, writing: false, retryReason: '', receipt: '便利贴已提交，审核通过后会贴在这里。可在“我的记录”的便利贴分类查看进度。' }); if (this._exitGuard) this._exitGuard.clean(); }
    } catch (e) { if (this._alive) this.setData({ submitError: errorText(e) }); }
    finally { this._saving = false; if (this._alive) this.setData({ submitting: false }); }
  },
  async previewLegacyPhoto(event) {
    const id = event.currentTarget.dataset.id;
    const row = this.data.items.find(item => item._id === id);
    if (!row || !row.images || !row.images.length || this._previewing) return;
    this._previewing = true;
    const generation = this._generation;
    try {
      const result = await catalog.recordPreview(this._catId, 'observations', id);
      if (!this._alive || !this._visible || generation !== this._generation) return;
      if (!result.available || !result.imageUrls.length) throw new Error('附图已更新，请刷新便利贴墙');
      wx.previewImage({ current: result.imageUrls[Number(event.currentTarget.dataset.index)] || result.imageUrls[0], urls: result.imageUrls });
    } catch (error) { if (this._alive) wx.showToast({ title: errorText(error), icon: 'none' }); }
    finally { this._previewing = false; }
  },
  myNotes() { navigate('/pages/my-uploads/index?type=observations'); },
  backHome() { navigate('/pages/home/index'); },
  onShareAppMessage() { return { title: this.data.cat ? this.data.cat.name + '的便利贴墙 · 一职有猫' : '一职有猫 · 便利贴墙', path: '/pages/cat-notes/index?id=' + encodeURIComponent(this._catId) }; }
}, { scope: (_data, page) => page._catId, snapshot: data => ({ note: data.note.trim(), nameConsent: data.nameConsent }), edit: ['inputNote', 'consent'] }, wx)));
