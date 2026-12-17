const { catMatcher } = require('../../utils/cat-search');
const validation = require('../../utils/form-validation');
const { enhancePage } = require('../../utils/page-experience');
const config = require('../../config/env');
const catalog = require('../../services/catalog');
const submissions = require('../../services/submissions');
const ai = require('../../services/ai');
const routes = require('../../config/routes');
const { navigate, back, finish } = require('../../utils/navigation');
const draft = require('../../utils/submission-draft');
const submitAttempt = (page, method, payload) => draft.submitAttempt(page, method, payload, submissions);
const { watchSubmissionAvailability } = require('../../utils/submission-availability');

function canResumeClue(page) {
  const data = page.data;
  if (data.demo || data.success || data.submissionUncertain || data.retrySourceId || page._draftRouteId ||
      page._preferredCatId || data.photoPath || data.uploadSessionId || data.location || data.description) return false;
  try {
    const local = require('../../utils/local-drafts');
    const owner = local.owner();
    return !!(owner && wx.getStorageSync && wx.setStorageSync && local.createStore(wx, owner).read('new-cat'));
  } catch (_) { return false; }
}

Page(watchSubmissionAvailability(enhancePage('upload', {
  data: { invalidField: '', validationMessage: '', errorDiagnostic: '', submittedRecordId: '', notificationRecordType: 'photos', demo: config.mode === 'demo', cats: [], catOptions: [], searchingCats: false, catMatches: [], catQuery: '', catIndex: -1, selectedCatName: '', selectedCatId: '', loading: true, choosingPhoto: false, uploading: false, uploadStage: '', uploadProgress: 0, submitting: false, photoPath: '', uploadSessionId: '', photoError: '', error: '', confirmed: false, location: '', discoveredPoint: null, description: '', date: '', time: '', today: '', aiFeatureEnabled: config.aiEnabled === true, aiLoading: false, aiProgressVisible: false, aiProgress: 0, aiWaitText: '', aiCandidates: [], aiFeatures: '', aiNote: 'AI 辅助识别暂未启用，请由你核对并确认猫咪。', success: false },
  onLoad(options) { this._alive = true; this._visible = true; this._aiGeneration = 0; this._preferredCatId = options.catId || ''; this._requestKey = draft.requestKey(); const current = draft.currentDiscovery(); this.setData({ date: current.date, time: current.time, today: current.date }); return this.loadCats(); },
  onShow() {
    this._visible = true;
    this.setData({ newCatDraftAvailable: canResumeClue(this) });
    if (typeof wx.setNavigationBarTitle === 'function') wx.setNavigationBarTitle({ title: '猫咪照片投稿' });
    const shared = draft.getDraft(this._draftId);
    if (!shared) return;
    if (shared.submitted) this.setData({ success: true, submittedRecordId: shared.submittedRecordId || '', notificationRecordType: 'newCats', successText: '新猫线索已提交，等待志愿者审核。' });
    else {
      if (shared.uploadSessionId !== this.data.uploadSessionId) { this.stopAiProgress(); this._requestKey = draft.requestKey(); this._aiGeneration++; this._aiConsentSession = ''; this.setData({ aiLoading: false, aiProgressVisible: false, aiCandidates: [], aiFeatures: '', aiNote: this.data.aiFeatureEnabled ? '照片已更换，可重新辅助识别或手动核对。' : 'AI 辅助识别暂未启用，请由你核对并确认猫咪。' }); }
      this.setData({ photoPath: shared.photoPath || '', uploadSessionId: shared.uploadSessionId || '', location: shared.location || '', discoveredPoint: shared.discoveredPoint || null, description: shared.description || '', date: shared.date || this.data.date, time: shared.time || this.data.time, confirmed: false, photoError: '' });
    }
  },
  onHide() { this.stopAiProgress(); this._visible = false; this._aiGeneration++; if (this._alive) this.setData(Object.assign({ aiLoading: false, aiProgressVisible: false }, this.data.aiLoading ? { aiNote: '已离开识别页面，可重新尝试或在下方手动核对。' } : {})); },
  onUnload() { this.stopAiProgress(); this._alive = false; this._aiGeneration++; draft.clearDraft(this._draftId); },
  async loadCats() { this.setData({ loading: true, error: '', searchingCats: false, catQuery: '', catMatches: [] }); try { const selectedId = this._selectionLoaded ? this.data.selectedCatId : this._preferredCatId; const cats = await catalog.listCats(); if (!this._alive) return; const catIndex = cats.findIndex(cat => cat._id === selectedId); this._selectionLoaded = true; this.setData({ cats, catOptions: [{ name: '请选择猫咪' }].concat(cats), catIndex, selectedCatName: catIndex >= 0 ? cats[catIndex].name : '', selectedCatId: catIndex >= 0 ? cats[catIndex]._id : '', confirmed: false }); } catch (error) { if (this._alive) this.setData({ error: draft.errorText(error), errorDiagnostic: draft.errorDetails(error) }); } finally { if (this._alive) this.setData({ loading: false }); } },
  async choosePhoto() {
    if (this.data.submissionPaused) return;
    if (this._choosingPhoto || this.data.uploading || this.data.submitting) return;
    this.stopAiProgress(); this._choosingPhoto = true; this._aiGeneration++; this._aiConsentSession = ''; this.setData({ choosingPhoto: true, aiProgressVisible: false, photoError: '', error: '', uploadStage: 'selecting', uploadProgress: 0, aiLoading: false, aiCandidates: [], aiFeatures: '', aiNote: this.data.aiFeatureEnabled ? '可选用 AI 查找相似猫咪，也可以直接手动核对。' : 'AI 辅助识别暂未启用，请由你核对并确认猫咪。' });
    try {
      const photo = await submissions.choosePhoto();
      if (!this._alive) return;
      this.setData({ photoPath: photo.filePath, choosingPhoto: false, uploading: true, uploadStage: 'checking', uploadProgress: 0, uploadSessionId: '', confirmed: false });
      this._requestKey = draft.requestKey();
      const uploaded = await submissions.uploadSelectedPhoto(photo, 'cat_photo', { onStage: stage => { if (this._alive && this.data.uploading) this.setData({ uploadStage: stage }); }, onProgress: progress => { if (this._alive && this.data.uploading) this.setData({ uploadProgress: progress }); } });
      if (!this._alive) return;
      this.setData({ uploadSessionId: uploaded.uploadSessionId });

    } catch (error) { if (this._alive && !draft.isCancel(error)) this.setData({ photoError: draft.errorText(error) }); }
    finally { this._choosingPhoto = false; if (this._alive) this.setData({ choosingPhoto: false, uploading: false, uploadStage: '' }); }
  },
  stopAiProgress() {
    if (this._aiProgressTimer) clearTimeout(this._aiProgressTimer);
    this._aiProgressTimer = null;
  },
  startAiProgress(current) {
    this.stopAiProgress();
    const started = Date.now();
    this.setData({ aiProgressVisible: true, aiProgress: 8, aiWaitText: '正在查找相似猫咪…' });
    const tick = () => {
      if (!current()) { this.stopAiProgress(); return; }
      const seconds = (Date.now() - started) / 1000;
      const progress = Math.min(94, Math.floor(8 + 86 * (1 - Math.exp(-seconds / 12))));
      this.setData({ aiProgress: progress, aiWaitText: seconds < 12 ? '正在查找相似猫咪…' : seconds < 28 ? '还在比对，请稍等一会儿…' : '这次比对稍久，仍在等待结果…' });
      this._aiProgressTimer = setTimeout(tick, 700);
    };
    this._aiProgressTimer = setTimeout(tick, 700);
  },
  async recognizePhoto() {
    if (!this.data.aiFeatureEnabled || !this.data.uploadSessionId || this.data.aiLoading || this.data.uploading || this.data.submitting || this.data.success) return;
    const session = this.data.uploadSessionId, generation = ++this._aiGeneration;
    const current = () => this._alive && this._visible && generation === this._aiGeneration && session === this.data.uploadSessionId && !this.data.success;
    this.setData({ aiLoading: true, aiProgressVisible: false, aiProgress: 0, aiCandidates: [], aiFeatures: '', aiNote: '正在准备辅助比对…' });
    try {
      if (this._aiConsentSession !== session) {
        const answer = await wx.showModal({ title: '使用 AI 辅助识猫', content: '将本次照片和已公开的校园猫参考照片发送给千问进行比对。结果仅供参考，仍需你核对确认；不使用 AI 也能正常投稿。', confirmText: '同意识别', cancelText: '手动核对', confirmColor: '#125847' });
        if (!current()) return;
        if (!answer.confirm) { this.setData({ aiNote: '你可以在下方手动核对并选择猫咪。' }); return; }
        this._aiConsentSession = session;
      }
      if (!current()) return;
      this.setData({ aiNote: '正在比较猫咪的脸部、毛色和花纹…' });
      this.startAiProgress(current);
      const result = await ai.recognize(session, { externalAiConsent: true });
      if (!current()) return;
      if (!result || result.status !== 'succeeded') { this.setData({ aiNote: 'AI 辅助识别暂未开放，请在下方手动核对猫咪。' }); return; }
      this.stopAiProgress();
      this.setData({ aiProgress: 100, aiWaitText: '比对完成，请核对结果' });
      const candidates = (Array.isArray(result.candidates) ? result.candidates : []).filter(item => item && this.data.cats.some(cat => cat._id === item.catId)).slice(0,3).map(item => ({ catId: item.catId, name: this.data.cats.find(cat => cat._id === item.catId).name, reason: (Array.isArray(item.reasons) ? item.reasons : []).filter(value => typeof value === 'string').slice(0,3).join('；') }));
      const note = result.matchStatus === 'uncertain' ? (result.quality === 'multiple' ? '照片里有多只猫，请换成单只猫的清晰照片，或手动核对。' : '这张照片的个体特征不够清楚，可换一张脸部和花纹清晰的照片，或手动核对。') : result.isCat === false ? '暂未识别到清晰的猫咪，你仍可换图或手动核对。' : candidates.length ? '以下是相似线索，请对比档案照片后再确认。' : '暂未找到相似候选，这不代表一定是新猫。你仍可手动选择或提交新猫线索。';
      this.setData({ aiCandidates: result.isCat === true && result.matchStatus !== 'uncertain' ? candidates : [], aiFeatures: (Array.isArray(result.features) ? result.features : []).filter(value => typeof value === 'string').slice(0,4).join('；'), aiNote: note });
    } catch (error) { if (current()) this.setData({ aiNote: (error.code ? draft.errorText(error) : '辅助识别暂时不可用') + '。你仍可在下方手动确认猫咪。' }); }
    finally { if (generation === this._aiGeneration) { this.stopAiProgress(); if (this._alive) this.setData({ aiLoading: false, aiProgressVisible: this.data.aiProgress === 100 }); } }
  },
  chooseAiCandidate(event) {
    if (this.data.uploading || this.data.submitting || this.data.success) return;
    const candidate = this.data.aiCandidates[Number(event.currentTarget.dataset.index)];
    const index = candidate ? this.data.cats.findIndex(cat => cat._id === candidate.catId) : -1;
    if (index < 0) return;
    this.selectCat({ detail: { value: index + 1 } });
    if (wx.pageScrollTo) wx.pageScrollTo({ selector: '#validation-cat', duration: 200 });
  },
  resumeNewCat() {
    if (!this.data.submissionStatusReady || this.data.submissionPaused || this.data.choosingPhoto ||
        this.data.uploading || this.data.submitting || !this.data.newCatDraftAvailable) return;
    if (!canResumeClue(this)) return this.setData({ newCatDraftAvailable: false });
    return navigate(routes.new_cat + '?resumeDraft=1');
  },
  toggleCatSearch() {
    if (this.data.submitting || this.data.submissionUncertain || this.data.loading) return;
    this.setData({ searchingCats: !this.data.searchingCats, catMatches: [], catQuery: '' });
  },
  searchCats(event) {
    if (!this.data.searchingCats) return;
    const catQuery = event.detail.value;
    const query = catQuery.trim().toLowerCase();
    const catMatches = [];
    const matches = catMatcher(query);
    if (query) this.data.cats.forEach((cat, index) => {
      if (matches(cat)) {
        catMatches.push({ id: cat._id, name: cat.name, index, info: [cat.coatColor, cat.frequentLocationName].filter(Boolean).join(' · ') });
      }
    });
    this.setData({ catQuery, catMatches });
  },
  chooseSearchResult(event) {
    if (!this.data.searchingCats) return;
    const { id, index } = event.currentTarget.dataset;
    if (this.data.cats[index] && this.data.cats[index]._id === id && this.data.catMatches.some(item => item.id === id)) {
      // 复用原生选择器的确认重置与草稿流程。第 0 项为“请选择猫咪”。
      this.selectCat({ detail: { value: Number(index) + 1 } });
    }
  },
  selectCat(event) {
    if (this.data.submitting || this.data.submissionUncertain) return;
    const catIndex = Number(event.detail.value) - 1;
    const cat = this.data.cats[catIndex];
    this.setData({
      invalidField: '', validationMessage: '', catIndex: cat ? catIndex : -1,
      selectedCatName: cat ? cat.name : '', selectedCatId: cat ? cat._id : '', confirmed: false,
      searchingCats: false, catQuery: '', catMatches: []
    });
  },
  previewComparison() { if(this.data.photoPath)wx.previewImage({current:this.data.photoPath,urls:[this.data.photoPath]}); },
  confirmCat(event) { this.setData({ invalidField: '', validationMessage: '' }); this.setData({ confirmed: event.detail.value.indexOf('confirmed') >= 0 }); },
  changeField(event) { this.setData({ invalidField: '', validationMessage: '' }); if (!this.data.submitting && ['location', 'discoveredPoint', 'date', 'time', 'description'].indexOf(event.detail.field) >= 0) this.setData({ [event.detail.field]: event.detail.value }); },
  reportNewCat() {
    if (this.data.submissionPaused) return;
    if (this.data.choosingPhoto || this.data.uploading || this.data.submitting || this.data.submissionUncertain || this.data.success) return;
    if (!this.data.photoPath && !this.data.uploadSessionId && !this.data.location && !this.data.description && !this.data.discoveredPoint) { navigate(routes.new_cat); return; }
    if (this.data.photoPath && !this.data.uploadSessionId) { this.setData({ error: '请先上传好这张照片，再转为新猫线索。' }); return; }
    const value = { photoPath: this.data.photoPath, uploadSessionId: this.data.uploadSessionId, location: this.data.location, discoveredPoint: this.data.discoveredPoint, date: this.data.date, time: this.data.time, description: this.data.description };
    const old = draft.getDraft(this._draftId);
    if (old && !old.submitted && old.uploadSessionId === value.uploadSessionId) draft.updateDraft(this._draftId, value);
    else { draft.clearDraft(this._draftId); this._draftId = draft.saveDraft(value); }
    return navigate(routes.new_cat + '?draftId=' + encodeURIComponent(this._draftId), { preserveDraft: true });
  },
  async submit() {
    if (this.data.submissionPaused) return;
    if (this.data.searchingCats || this.data.loadingRetry || this.data.choosingPhoto || this.data.submitting || this.data.uploading || this.data.success) return;
    this.setData({ error: '', invalidField: '', validationMessage: '' });
    try {
      const cat = this.data.cats[this.data.catIndex];
      if (!this.data.uploadSessionId) throw validation.invalid('photo', '请先选择并上传照片');
      if (!cat || !this.data.confirmed) throw validation.invalid('cat', '请核对并确认照片对应的猫咪');
      if (!this.data.location.trim()) throw validation.invalid('location', '请填写发现地点');
      let discoveredAt; try { discoveredAt = draft.discoveryISO(this.data.date, this.data.time); } catch (error) { throw validation.invalid('date', error.message); }
      this.setData({ submitting: true });
      const result = await submitAttempt(this, 'submitPhoto', Object.assign({}, this.data.discoveredPoint ? { discoveredPoint: this.data.discoveredPoint } : {}, { requestKey: this._requestKey, uploadSessionId: this.data.uploadSessionId, catId: cat._id, discoveredAt, discoveredLocation: this.data.location.trim(), description: this.data.description.trim(), confirmedByUser: true }));
      if (!this._alive) return;
      if (!result || !['pending','approved','rejected','withdrawn'].includes(result.status)) throw new Error('提交状态需要确认，请前往“我的记录”查看');
      this.setData({ success: true, submittedRecordId: result.id || '', notificationRecordType: 'photos', successText: '照片已提交，等待志愿者审核。' });
    } catch (error) { if (this._alive) { this.setData({ error: draft.errorText(error), errorDiagnostic: draft.errorDetails(error) }); validation.locate(this, error); } }
    finally { if (this._alive) this.setData({ submitting: false }); }
  },
  myUploads() {
    const type = this.data.notificationRecordType === 'newCats' ? 'newCats' : 'photos';
    const id = this.data.submittedRecordId;
    return finish(routes.my_uploads + '?type=' + type + (id ? '&id=' + encodeURIComponent(id) : ''));
  },
  returnAfterSubmit() { return back(routes.home, { skipTasks: true }); }
}, wx)));
