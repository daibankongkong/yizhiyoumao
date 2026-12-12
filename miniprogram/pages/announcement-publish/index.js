const { finish, back } = require('../../utils/navigation');
const { enhancePage } = require('../../utils/page-experience');
const review = require('../../services/review');
const service = require('../../services/announcements');
const submissions = require('../../services/submissions');
const { requestKey, errorText, isCancel } = require('../../utils/submission-draft');
const { ANNOUNCEMENT_CATEGORIES } = require('../../config/enums');
const PRIVATE_ERRORS = ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED', 'UNAUTHENTICATED', 'APP_NOT_ALLOWED', 'UNAUTHORIZED', 'USER_DISABLED'];
function emptyForm() { return { title: '', body: '', summary: '', category: ANNOUNCEMENT_CATEGORIES[0], isPinned: false, safetyConfirmed: false }; }
Page(enhancePage('announcement-publish', {
  data: { loading: true, allowed: false, busy: false, submitting: false, form: emptyForm(), photos: [], categories: ANNOUNCEMENT_CATEGORIES, categoryIndex: 0, preview: false, error: '', result: null, editing: false, conflict: false, reason: '', pendingVerification: false },
  onLoad(options = {}) { this._id = options.id || ''; this.setData({ editing: !!this._id }); if (this._id) wx.setNavigationBarTitle({ title: '编辑公告' }); this._alive = true; this._generation = 0; this._uploadGeneration = 0; },
  onShow() { if (!this.data.busy && !this.data.submitting) return this.refresh(); },
  onUnload() { this._alive = false; this._generation += 1; this._uploadGeneration += 1; this._mutationKey = null; this._mutationPayload = null; this._pendingSave = null; },
  failure(error) {
    const patch = { error: errorText(error) };
    if (PRIVATE_ERRORS.includes(error.code)) {
      this._generation += 1; this._uploadGeneration += 1; this._mutationKey = null; this._mutationPayload = null; this._pendingSave = null;
      Object.assign(patch, { allowed: false, loading: false, busy: false, form: emptyForm(), photos: [], preview: false, result: null, pendingVerification: false });
    }
    this.setData(patch);
  },
  async refresh() {
    if (this.data.busy || this.data.submitting) return;
    const generation = ++this._generation; this.setData({ loading: true, error: '' });
    try {
      const cap = await review.capabilities();
      if (!this._alive || generation !== this._generation) return;
      if (cap.role !== 'super_volunteer' || !cap.permissions.includes('announcement.publish')) throw Object.assign(new Error('公告仅由超级志愿者发布'), { code: 'FORBIDDEN' });
      this.setData({ allowed: true });
      if (this._id && !this.data.result && !this.data.pendingVerification) {
        const row = await service.get(this._id);
        if (!this._alive || generation !== this._generation) return;
        if (!this._loaded) this.applySource(row);
        else if (row.status !== 'published' || row.publishVersion !== this._version) this.setData({ conflict: true, error: '公告已被更新或撤回。草稿仍在，请重新读取并核对。' });
        else if (row.imagesUnavailable) this.setData({ conflict: true, error: '原照片读取不完整，请重新读取后核对。' });
        else this.setData({ photos: this.data.photos.map(photo => { const fresh = row.photos.find(p => p.key === photo.key); return photo.kind === 'existing' && fresh ? Object.assign({}, photo, { filePath: fresh.url }) : photo; }) });
      }
    } catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive && generation === this._generation) this.setData({ loading: false }); }
  },
  applySource(row) {
    this._version = row.publishVersion; this._loaded = true;
    const conflict = row.status !== 'published' || row.imagesUnavailable;
    this.setData({ form: { title: row.title, body: row.body, summary: row.summary, category: row.category, isPinned: row.isPinned, safetyConfirmed: false },
      categoryIndex: this.data.categories.indexOf(row.category), photos: row.photos.map(p => ({ id: p.key, key: p.key, kind: 'existing', filePath: p.url, status: 'uploaded' })),
      reason: '', conflict: !!conflict, error: conflict ? '公告已撤回或原照片读取不完整，请重新读取。' : '' });
  },
  async reloadSource() {
    if (!this._id || this.data.busy || this.data.submitting || this.data.pendingVerification) return;
    const answer = await wx.showModal({ title: '重新读取公告', content: '本页未保存的修改将被最新公告替换。', confirmText: '重新读取' });
    if (!answer.confirm || !this._alive) return;
    this._loaded = false; this._mutationKey = null; this._mutationPayload = null; return this.refresh();
  },
  reasonChanged(event) { if (!this.data.busy && !this.data.submitting && !this.data.pendingVerification) this.setData({ reason: event.detail.value, 'form.safetyConfirmed': false }); },
  field(event) {
    const name = event.detail.field;
    if (this.data.allowed && !this.data.busy && !this.data.submitting && !this.data.pendingVerification && ['title', 'body', 'summary'].includes(name)) this.setData({ ['form.' + name]: event.detail.value, 'form.safetyConfirmed': false });
  },
  category(event) { const index = Number(event.detail.value); if (!this.data.busy && !this.data.submitting && !this.data.pendingVerification && this.data.categories[index]) this.setData({ categoryIndex: index, 'form.category': this.data.categories[index], 'form.safetyConfirmed': false }); },
  pinned(event) { if (!this.data.busy && !this.data.submitting && !this.data.pendingVerification) this.setData({ 'form.isPinned': event.detail.value === true, 'form.safetyConfirmed': false }); },
  confirmed(event) { if (!this.data.busy && !this.data.submitting && !this.data.pendingVerification) this.setData({ 'form.safetyConfirmed': event.detail.value.includes('public') }); },
  togglePreview() { if (!this.data.busy && !this.data.submitting && !this.data.pendingVerification) this.setData({ preview: !this.data.preview }); },
  updatePhoto(id, patch) { if (this._alive) this.setData({ photos: this.data.photos.map(p => p.id === id ? Object.assign({}, p, patch) : p) }); },
  async choose() {
    if (!this.data.allowed || this.data.busy || this.data.submitting || this.data.pendingVerification || this.data.photos.length >= 3) return;
    const generation = this._uploadGeneration; this.setData({ busy: true, error: '', 'form.safetyConfirmed': false });
    try {
      const selected = await submissions.choosePhoto();
      if (!this._alive || generation !== this._uploadGeneration) return;
      const photo = { kind: 'upload', id: requestKey(), requestKey: requestKey(), filePath: selected.filePath, status: 'uploading', progress: 0, error: '', uploadSessionId: '' };
      this.setData({ photos: this.data.photos.concat([photo]) });
      await this.uploadPhoto(photo, generation);
    } catch (error) { if (this._alive && generation === this._uploadGeneration && !isCancel(error)) this.failure(error); }
    finally { if (this._alive) this.setData({ busy: false }); }
  },
  async uploadPhoto(photo, generation) {
    this.updatePhoto(photo.id, { status: 'uploading', progress: 0, error: '' });
    try {
      const result = await service.upload(photo, progress => { if (this._alive && generation === this._uploadGeneration) this.updatePhoto(photo.id, { progress }); });
      if (this._alive && generation === this._uploadGeneration) this.updatePhoto(photo.id, { status: 'uploaded', progress: 100, uploadSessionId: result.uploadSessionId });
    } catch (error) {
      if (!this._alive || generation !== this._uploadGeneration) return;
      if (PRIVATE_ERRORS.includes(error.code)) this.failure(error);
      else this.updatePhoto(photo.id, { status: 'failed', error: errorText(error), requestKey: error.code === 'UPLOAD_EXPIRED' ? requestKey() : photo.requestKey });
    }
  },
  async retryPhoto(event) {
    if (!this.data.allowed || this.data.busy || this.data.submitting || this.data.pendingVerification) return;
    const photo = this.data.photos.find(p => p.id === event.currentTarget.dataset.id && p.status === 'failed'); if (!photo) return;
    this.setData({ busy: true, 'form.safetyConfirmed': false, error: '' });
    try { await this.uploadPhoto(photo, this._uploadGeneration); } finally { if (this._alive) this.setData({ busy: false }); }
  },
  removePhoto(event) { if (!this.data.busy && !this.data.submitting && !this.data.pendingVerification) this.setData({ photos: this.data.photos.filter(p => p.id !== event.currentTarget.dataset.id), 'form.safetyConfirmed': false }); },
  previewPhoto(event) { const photo = this.data.photos.find(p => p.id === event.currentTarget.dataset.id); if (photo) wx.previewImage({ current: photo.filePath, urls: this.data.photos.map(p => p.filePath) }); },
  async publish() {
    if (!this.data.allowed || this.data.busy || this.data.submitting || this.data.result || this.data.conflict || this.data.pendingVerification) return;
    const f = this.data.form;
    if (!f.title.trim() || !f.body.trim()) { this.setData({ error: '请填写公告标题与正文。' }); return; }
    if (this.data.photos.some(p => p.status !== 'uploaded')) { this.setData({ error: '请完成所有照片上传，或移除上传失败的照片。' }); return; }
    if (!f.safetyConfirmed) { this.setData({ error: '请核对内容与照片，勾选确认可以公开。' }); return; }
    const payload = { title: f.title, body: f.body, summary: f.summary, category: f.category, isPinned: f.isPinned, safetyConfirmed: true, uploadSessionIds: this.data.photos.map(p => p.uploadSessionId) };
    if (this.data.editing) {
      if (!this.data.reason.trim()) { this.setData({ error: '请填写修改原因。' }); return; }
      Object.assign(payload, { id: this._id, expectedVersion: this._version, reason: this.data.reason.trim(), photos: this.data.photos.map(p => p.kind === 'existing' ? { kind: 'existing', key: p.key } : { kind: 'upload', uploadSessionId: p.uploadSessionId }) });
      delete payload.uploadSessionIds;
    }
    const generation = this._generation; this.setData({ submitting: true, error: '' });
    try {
      const answer = await wx.showModal({ title: this.data.editing ? '保存公告修改' : '发布校园公告', content: '“' + f.title + '”及' + this.data.photos.length + '张照片将公开显示在公告页。请确认内容准确。', confirmText: this.data.editing ? '确认保存' : '确认发布' });
      if (!answer.confirm || !this._alive || generation !== this._generation) return;
      payload.requestKey = review.mutationKey(this, payload);
      if (this.data.editing) this._pendingSave = payload;
      const result = await (this.data.editing ? service.edit(payload) : service.publish(payload));
      if (this._alive && generation === this._generation) { this._pendingSave = null; this.setData({ result, form: emptyForm(), photos: [], preview: false, pendingVerification: false }); }
    } catch (error) {
      if (!this._alive || generation !== this._generation) return;
      this.failure(error);
      if (error.code === 'SAVE_VERIFICATION_PENDING') this.setData({ pendingVerification: true });
      if (['VERSION_CONFLICT', 'ANNOUNCEMENT_WITHDRAWN', 'NOT_FOUND'].includes(error.code)) this.setData({ conflict: true });
      if (['UPLOAD_EXPIRED', 'UPLOAD_ALREADY_USED', 'PUBLISH_CONFLICT'].includes(error.code)) this.setData({ photos: this.data.photos.map(p => p.kind === 'existing' ? p : Object.assign({}, p, { status: 'failed', uploadSessionId: '', requestKey: requestKey(), error: '请重新上传这张照片，再核对并发布。' })), 'form.safetyConfirmed': false });
    } finally { if (this._alive) this.setData({ submitting: false }); }
  },
  async verifySaved() {
    if (!this._pendingSave || this.data.submitting || this.data.busy) return;
    const generation = this._generation; this.setData({ submitting: true, error: '' });
    try {
      const result = await service.confirmEdit(this._pendingSave);
      if (this._alive && generation === this._generation) { this._pendingSave = null; this.setData({ result, form: emptyForm(), photos: [], preview: false, pendingVerification: false }); }
    } catch (error) {
      if (this._alive && generation === this._generation) { this.failure(error); if (error.code === 'SAVE_NOT_CONFIRMED') this.setData({ pendingVerification: false }); }
    } finally { if (this._alive) this.setData({ submitting: false }); }
  },
  openPublished() { if (this.data.result && this.data.result.latestStatus !== 'withdrawn') return finish('/pages/announcement-detail/index?id=' + encodeURIComponent(this.data.result.id)); },
  startNew() { if (this.data.editing) { back('/pages/announcement-manage/index'); return; } if (!this.data.submitting && !this.data.busy) { this._mutationKey = null; this._mutationPayload = null; this.setData({ result: null, form: emptyForm(), categoryIndex: 0, photos: [], preview: false, error: '' }); } }
}, wx));
