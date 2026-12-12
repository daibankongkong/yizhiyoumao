const catalog = require('../../services/catalog');
const routes = require('../../config/routes');
const submissions = require('../../services/submissions');
const { navigate, back, finish } = require('../../utils/navigation');
const { protectPage } = require('../../utils/form-guard');
const { invalid, locate } = require('../../utils/form-validation');
const draft = require('../../utils/submission-draft');

const recordsRoute = routes.my_uploads + '?type=observations';
const states = [
  { label: '请选择猫咪状态', value: '' },
  { label: '状态正常', value: 'normal' },
  { label: '正在进食', value: 'eating' },
  { label: '正在休息', value: 'resting' },
  { label: '需要关注', value: 'needs_attention' },
  { label: '这次没有看到', value: 'not_seen' },
  { label: '其他观察', value: 'other' }
];

function openNoteWall(catId) {
  return navigate(routes.cat_notes + '?id=' + encodeURIComponent(catId) + '&write=1', { replace: true });
}

const { watchSubmissionAvailability } = require('../../utils/submission-availability');

Page(watchSubmissionAvailability(protectPage({
  data: {
    cats: [], loading: true, error: '', errorDiagnostic: '', retryMode: false, retryReady: false,
    catName: '', reviewReason: '', date: '', time: '', today: '', location: '', description: '', states, stateIndex: 0,
    attachments: [], choosingPhoto: false, submitting: false, attachmentProgress: '', submissionUncertain: false,
    invalidField: '', validationMessage: '', submittedRecordId: '', success: false
  },
  onLoad(options = {}) {
    this._alive = true;
    this._preferredCatId = options.catId || '';
    this._retryId = options.retryId || '';
    if (this._retryId) {
      this._uploadSessions = new Map();
      this._photoSequence = 0;
      this.setData({ retryMode: true, today: draft.currentDiscovery().date });
      if (typeof wx.setNavigationBarTitle === 'function') wx.setNavigationBarTitle({ title: '修改观察记录' });
      return this.loadRetry();
    }
    return this.loadCats();
  },
  onReady() {
    if (!this._retryId && this._preferredCatId) return openNoteWall(this._preferredCatId);
  },
  onUnload() { this._alive = false; },
  async loadCats() {
    this.setData({ loading: true, error: '' });
    try {
      const cats = await catalog.listCats();
      if (this._alive) this.setData({ cats });
    } catch (error) {
      if (this._alive) this.setData({ error: draft.errorText(error) });
    } finally {
      if (this._alive) this.setData({ loading: false });
    }
  },
  openWall(event) {
    const catId = event.currentTarget.dataset.id;
    if (this.data.cats.some(cat => cat._id === catId)) return openNoteWall(catId);
  },
  async loadRetry() {
    if (!this._alive || !this.data.retryMode || this.data.retryReady || this._loadingRetry) return;
    this._loadingRetry = true;
    this.setData({ loading: true, error: '', errorDiagnostic: '' });
    try {
      const row = await submissions.getRejected('observations', this._retryId);
      if (!this._alive) return;
      if (row.entryKind === 'sticky_note') throw new Error('请从便利贴入口修改这条留言。');
      if (!Number.isInteger(row.imageCount) || row.imageCount < 0 || row.imageCount > 3) {
        throw new Error('暂时无法核对原投稿的附图，请返回我的记录后重试。');
      }
      const cat = await catalog.getCat(row.catId);
      if (!this._alive) return;
      if (!cat) throw new Error('这只猫咪的档案暂不可用。');
      const china = new Date(Date.parse(row.observedAt) + 8 * 60 * 60 * 1000);
      const dateTime = Number.isFinite(china.getTime()) ? china.toISOString() : '';
      const date = dateTime.slice(0, 10);
      const time = dateTime.slice(11, 16);
      this._original = { catId: cat._id, observedAt: row.observedAt, date, time, imageCount: row.imageCount };
      this.setData({
        retryReady: true, catName: cat.name, reviewReason: row.reviewReason || '', date, time,
        location: row.locationName || '', description: row.description || '',
        stateIndex: Math.max(0, states.findIndex(state => state.value === row.catState)),
        attachments: Array.from({ length: row.imageCount }, (_, index) => ({ key: 'original-' + index, originalIndex: index }))
      });
    } catch (error) {
      if (this._alive) this.setData({ error: draft.errorText(error), errorDiagnostic: draft.errorDetails(error) });
    } finally {
      this._loadingRetry = false;
      if (this._alive) this.setData({ loading: false });
    }
  },
  canEdit() {
    const { retryReady, submitting, submissionUncertain, choosingPhoto, success } = this.data;
    return this._alive && retryReady && !submitting && !submissionUncertain && !choosingPhoto && !success;
  },
  changeField(event) {
    if (!this.canEdit()) return;
    const { field, value } = event.detail;
    if (['location', 'date', 'time', 'description'].includes(field) && typeof value === 'string') this.setData({ [field]: value });
  },
  selectState(event) {
    const stateIndex = Number(event.detail.value);
    if (this.canEdit() && Number.isInteger(stateIndex) && states[stateIndex]) {
      this.setData({ stateIndex, invalidField: '', validationMessage: '' });
    }
  },
  async choosePhoto(event) {
    if (this.data.submissionPaused) return;
    if (!this.canEdit()) return;
    const key = event.currentTarget.dataset.key;
    const attachments = this.data.attachments.slice();
    const index = key ? attachments.findIndex(photo => photo.key === key) : attachments.length;
    if (index < 0 || index >= 3) return;
    this.setData({ choosingPhoto: true, error: '', errorDiagnostic: '' });
    try {
      const photo = await submissions.choosePhoto();
      if (!this._alive) return;
      this._uploadSessions.delete(key);
      attachments[index] = { ...photo, key: 'selected-' + ++this._photoSequence };
      this.setData({ attachments });
    } catch (error) {
      if (this._alive && !draft.isCancel(error)) this.setData({ error: draft.errorText(error), errorDiagnostic: draft.errorDetails(error) });
    } finally {
      if (this._alive) this.setData({ choosingPhoto: false });
    }
  },
  removePhoto(event) {
    if (!this.canEdit()) return;
    const key = event.currentTarget.dataset.key;
    this._uploadSessions.delete(key);
    this.setData({ attachments: this.data.attachments.filter(photo => photo.key !== key) });
  },
  async uploadAttachments(attachments) {
    const uploadSessionIds = [];
    for (const [index, attachment] of attachments.entries()) {
      if (!this._alive) break;
      let uploadSessionId = this._uploadSessions.get(attachment.key);
      if (!uploadSessionId) {
        this.setData({ attachmentProgress: '正在处理第 ' + (index + 1) + ' / ' + attachments.length + ' 张附图…' });
        const original = Number.isInteger(attachment.originalIndex);
        let path = '';
        try {
          if (original) path = await submissions.previewMine('observations', this._retryId, attachment.originalIndex);
          if (!this._alive) break;
          const result = await submissions.uploadSelectedPhoto(original ? { filePath: path } : attachment, 'observation');
          uploadSessionId = result && result.uploadSessionId;
          if (!uploadSessionId) throw new Error('无法确认附图上传结果，请重新提交。');
          this._uploadSessions.set(attachment.key, uploadSessionId);
        } finally {
          if (path) await require('../../services/private-preview').remove(path);
        }
      }
      uploadSessionIds.push(uploadSessionId);
    }
    return uploadSessionIds;
  },
  async submit() {
    if (this.data.submissionPaused) return;
    if (!this.canEdit()) return;
    this.setData({ submitting: true, error: '', errorDiagnostic: '', invalidField: '', validationMessage: '' });
    try {
      const { location, description, date, time, stateIndex, attachments } = this.data;
      const catState = states[stateIndex].value;
      const locationName = location.trim();
      const text = description.trim();
      if (!catState) throw invalid('state', '请选择猫咪状态。');
      if (!locationName || locationName.length > 80) throw invalid('location', '请填写 1–80 字的发现地点。');
      if (!text || text.length > 500) throw invalid('description', '请填写 1–500 字的观察描述。');
      const original = this._original;
      let observedAt;
      try {
        const selected = draft.discoveryISO(date, time);
        observedAt = date === original.date && time === original.time ? original.observedAt : selected;
      } catch (error) { throw invalid('date', error.message); }
      const source = await submissions.getRejected('observations', this._retryId);
      if (!this._alive) return;
      if (source.entryKind === 'sticky_note' || source.catId !== original.catId || source.imageCount !== original.imageCount) {
        throw new Error('原投稿已变更，请返回我的记录后重新打开。');
      }
      const uploadSessionIds = await this.uploadAttachments(attachments);
      if (!this._alive) return;
      this.setData({ attachmentProgress: '' });
      await this.sendObservation({
        entryKind: 'observation', catId: original.catId, observedAt, locationName, catState,
        description: text, uploadSessionIds, requestKey: draft.requestKey()
      });
    } catch (error) {
      if (this._alive) {
        this.setData({ error: draft.errorText(error), errorDiagnostic: draft.errorDetails(error) });
        locate(this, error);
      }
    } finally {
      if (this._alive) this.setData({ submitting: false, attachmentProgress: '' });
    }
  },
  async sendObservation(payload) {
    try {
      const result = await draft.submitAttempt(this, 'submitObservation', payload, submissions);
      if (!this._alive) return;
      this.setData({ success: true, submittedRecordId: result.id || '' });
      this._exitGuard.clean();
    } catch (error) {
      if (['UPLOAD_EXPIRED', 'UPLOAD_ALREADY_USED', 'UPLOAD_NOT_READY', 'NOT_FOUND'].includes(error.code)) this._uploadSessions.clear();
      throw error;
    }
  },
  async checkSubmission() {
    const pending = this._pendingSubmission;
    if (!this._alive || !pending || this.data.submitting) return;
    this.setData({ submitting: true, error: '', errorDiagnostic: '' });
    this._pendingSubmission = null;
    try {
      await this.sendObservation(pending.payload);
    } catch (error) {
      if (this._alive) this.setData({ error: draft.errorText(error), errorDiagnostic: draft.errorDetails(error) });
    } finally {
      if (this._alive) this.setData({ submitting: false });
    }
  },
  backToRecords() { return back(recordsRoute); },
  viewSubmitted() {
    const id = this.data.submittedRecordId;
    return finish(id ? recordsRoute + '&id=' + encodeURIComponent(id) : recordsRoute);
  }
}, {
  scope: data => data.retryReady && !data.success && 'observation-retry',
  snapshot: data => [data.location, data.date, data.time, data.description, data.stateIndex, data.attachments.map(photo => photo.key)],
  busy: data => data.submitting || data.choosingPhoto || data.submissionUncertain,
  edit: ['changeField', 'selectState', 'choosePhoto', 'removePhoto']
}, wx)));
