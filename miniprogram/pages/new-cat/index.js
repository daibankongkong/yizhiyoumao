const validation = require('../../utils/form-validation');
const { enhancePage } = require('../../utils/page-experience');
const config = require('../../config/env');
const submissions = require('../../services/submissions');
const routes = require('../../config/routes');
const { back, finish } = require('../../utils/navigation');
const draft = require('../../utils/submission-draft');
const submitAttempt = (page, method, payload) => draft.submitAttempt(page, method, payload, submissions);
const colors = ['橘色', '橘白', '狸花', '三花', '奶牛', '黑色', '白色', '灰色', '其他 / 不确定'];
const sexes = [{ label: '不确定', value: 'unknown' }, { label: '公猫', value: 'male' }, { label: '母猫', value: 'female' }];
const { watchSubmissionAvailability } = require('../../utils/submission-availability');

Page(watchSubmissionAvailability(enhancePage('new-cat', {
  data: { invalidField: '', validationMessage: '', errorDiagnostic: '', submittedRecordId: '', demo: config.mode === 'demo', choosingPhoto: false, uploading: false, uploadStage: '', uploadProgress: 0, submitting: false, photoPath: '', uploadSessionId: '', photoError: '', error: '', suggestedName: '', location: '', discoveredPoint: null, description: '', date: '', time: '', today: '', colors, coatColor: '', colorIndex: -1, sexes, sexIndex: 0, success: false },
  onLoad(options) { this._alive = true; this._draftId = options.draftId || ''; const shared = draft.getDraft(this._draftId); this._requestKey = shared && shared.newCatRequestKey || draft.requestKey(); const current = draft.currentDiscovery(); this.setData(Object.assign({ date: current.date, time: current.time, today: current.date }, shared ? { photoPath: shared.photoPath || '', uploadSessionId: shared.uploadSessionId || '', location: shared.location || '', discoveredPoint: shared.discoveredPoint || null, description: shared.description || '', suggestedName: shared.suggestedName || '', coatColor: shared.coatColor || '', colorIndex: Number.isInteger(shared.colorIndex) ? shared.colorIndex : -1, sexIndex: Number.isInteger(shared.sexIndex) ? shared.sexIndex : 0, date: shared.date || current.date, time: shared.time || current.time, success: !!shared.submitted, submittedRecordId: shared.submittedRecordId || '' } : {})); },
  onUnload() {
    this._alive = false;
    if (!this.data.success) draft.updateDraft(this._draftId, { photoPath: this.data.photoPath, uploadSessionId: this.data.uploadSessionId, location: this.data.location, discoveredPoint: this.data.discoveredPoint, description: this.data.description, date: this.data.date, time: this.data.time, suggestedName: this.data.suggestedName, coatColor: this.data.coatColor, colorIndex: this.data.colorIndex, sexIndex: this.data.sexIndex, newCatRequestKey: this._requestKey });
  },
  async choosePhoto() { if (this.data.submissionPaused) return; if (this._choosingPhoto || this.data.uploading || this.data.submitting) return; this._choosingPhoto = true; this.setData({ choosingPhoto: true, photoError: '', error: '', uploadStage: 'selecting', uploadProgress: 0 }); try { const photo = await submissions.choosePhoto(); if (!this._alive) return; this.setData({ photoPath: photo.filePath, choosingPhoto: false, uploading: true, uploadStage: 'checking', uploadProgress: 0, uploadSessionId: '' }); this._requestKey = draft.requestKey(); const result = await submissions.uploadSelectedPhoto(photo, draft.getDraft(this._draftId) ? 'cat_photo' : 'new_cat', { onStage: stage => { if (this._alive && this.data.uploading) this.setData({ uploadStage: stage }); }, onProgress: progress => { if (this._alive && this.data.uploading) this.setData({ uploadProgress: progress }); } }); if (this._alive) this.setData({ uploadSessionId: result.uploadSessionId }); } catch (error) { if (this._alive && !draft.isCancel(error)) this.setData({ photoError: draft.errorText(error) }); } finally { this._choosingPhoto = false; if (this._alive) this.setData({ choosingPhoto: false, uploading: false, uploadStage: '' }); } },
  selectColor(event) { this.setData({ invalidField: '', validationMessage: '' }); const colorIndex = Number(event.detail.value); if (colors[colorIndex]) this.setData({ colorIndex, coatColor: colors[colorIndex] }); },
  selectSex(event) { const sexIndex = Number(event.detail.value); if (sexes[sexIndex]) this.setData({ sexIndex }); },
  changeField(event) { this.setData({ invalidField: '', validationMessage: '' }); if (!this.data.submitting && ['suggestedName','location', 'discoveredPoint', 'date', 'time', 'description'].indexOf(event.detail.field) >= 0) this.setData({ [event.detail.field]: event.detail.value }); },
  async submit() {
    if (this.data.submissionPaused) return;
    if (this.data.loadingRetry || this.data.choosingPhoto || this.data.submitting || this.data.uploading || this.data.success) return;
    this.setData({ error: '', invalidField: '', validationMessage: '' });
    try {
      if (!this.data.uploadSessionId) throw validation.invalid('photo', '请先选择并上传猫咪照片');
      if (!this.data.location.trim()) throw validation.invalid('location', '请填写发现地点');
      if (!this.data.coatColor) throw validation.invalid('color', '请选择毛色，不确定也可以');
      if (!this.data.description.trim()) throw validation.invalid('description', '请简单描述你看到的猫咪');
      if(this.data.suggestedName.trim().length > 30 || /[\r\n\t]/.test(this.data.suggestedName))throw validation.invalid('name', '猫咪名字请填写 30 字以内的单行文字');
      let discoveredAt; try { discoveredAt = draft.discoveryISO(this.data.date, this.data.time); } catch (error) { throw validation.invalid('date', error.message); }
      this.setData({ submitting: true });
      const result = await submitAttempt(this, 'submitNewCat', Object.assign({}, this.data.discoveredPoint ? { discoveredPoint: this.data.discoveredPoint } : {}, { requestKey: this._requestKey, uploadSessionId: this.data.uploadSessionId, discoveredAt, discoveredLocation: this.data.location.trim(), suggestedName: this.data.suggestedName.trim(), coatColor: this.data.coatColor, estimatedSex: sexes[this.data.sexIndex].value, description: this.data.description.trim() }));
      if (!this._alive) return;
      if (!result || !['pending','approved','rejected','withdrawn'].includes(result.status)) throw new Error('提交状态需要确认，请前往“我的记录”查看');
      draft.updateDraft(this._draftId, { submitted: true, submittedRecordId: result.id || '' });
      this.setData({ success: true, submittedRecordId: result.id || '' });
    } catch (error) { if (this._alive) { this.setData({ error: draft.errorText(error), errorDiagnostic: draft.errorDetails(error) }); validation.locate(this, error); } }
    finally { if (this._alive) this.setData({ submitting: false }); }
  },
  myUploads() {
    const id = this.data.submittedRecordId;
    return finish(routes.my_uploads + '?type=newCats' + (id ? '&id=' + encodeURIComponent(id) : ''));
  },
  returnAfterSubmit() { return back(routes.home, { skipTasks: true }); }
}, wx)));
