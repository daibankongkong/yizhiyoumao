const { errorText, errorDetails } = require('./submission-draft');
const routes = require('../config/routes');
const reviewReturn = require('./review-return');
const PERMISSION_ERRORS = ['FORBIDDEN', 'PERMISSION_DENIED', 'USER_DISABLED', 'UNAUTHORIZED', 'VOLUNTEER_REQUIRED', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED'];
function createReviewDetailPage({ review, catalog, privatePreview, navigation, wx }) {
  function permissionOptions(values) { return review.PERMISSION_OPTIONS.map(item => Object.assign({}, item, { selected: values.includes(item.value) })); }
  function initialForm(detail) { return { reason: '', resultSummary: detail.resultSummary || '', name: detail.type === 'newCats' ? detail.suggestedName || '' : '', intro: '', resolution: 'created', catId: '', safetyConfirmed: false, isValidContribution: true, permissions: (detail.type === 'applications' ? review.DEFAULT_PERMISSIONS : detail.permissions || []).slice() }; }
  return {
  data: { allowed: false, role: '', permissions: [], tabs: [], type: '', loading: true, loadingDetail: false, submitting: false, previewing: false, error: '', detailError: '', success: '', detail: null, form: {}, result: null, permissionOptions: [], imageOpened: false, checkedImageCount: 0, reasonTemplates: [], privatePreviewPath: '', cats: [], catOptions: [], catsLoading: false, catPickerIndex: 0, selectedCatLabel: '', sexLabel: '', colorLabel: '', canAssign: false, canRevoke: false, canNewCat: false, metadataOpen: false, continuous: false, nextLoading: false, nextEmpty: false },
  onLoad(options = {}) { this._alive = true; this._visible = true; this._capGeneration = 0; this._detailGeneration = 0; this._catsGeneration = 0; this._id = options.id || ''; this.setData({ type: options.type || '', continuous: options.continuous === '1' && ['photos', 'newCats', 'observations'].includes(options.type) }); },
  onShow() { this._visible = true; if (this.data.submitting) { this._resumeAfterSubmit = true; return; } return this.loadCapabilities(); },
  onHide() { this._visible = false; this._privatePreviewShared = false; this._capGeneration++; this._detailGeneration++; this._catsGeneration++; this._reviewedImages = []; this.setData({ detail: null, form: {}, privatePreviewPath: '', imageOpened: false, loadingDetail: false, previewing: false }); privatePreview.cleanup(); },
  onUnload() { this._alive = false; this._visible = false; this._privatePreviewShared = false; this._capGeneration++; this._detailGeneration++; this._catsGeneration++; this._mutationKey = null; this._mutationPayload = null; privatePreview.cleanup(); },
  async onPullDownRefresh() { try { await this.loadCapabilities(); } finally { wx.stopPullDownRefresh(); } },
  refresh() { return this.loadCapabilities(); },
  canUse(type) { return this.data.allowed && this.data.tabs.some(item => item.value === type); },
  async loadCapabilities() {
    if (this.data.submitting) return;
    const generation = ++this._capGeneration; this.setData({ loading: true, allowed: false, error: '' });
    try {
      const capability = await review.capabilities();
      if (!this._alive || generation !== this._capGeneration) return;
      if (!['volunteer', 'super_volunteer'].includes(capability.role)) throw Object.assign(new Error('需要志愿者权限'), {code:'FORBIDDEN'});
      const tabs = review.allowedQueues(capability);
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(this._id) || !tabs.some(item => item.value === this.data.type)) throw Object.assign(new Error('记录不可查看，或当前没有此类处理权限。请返回待办列表。'), {code:'FORBIDDEN'});
      this.setData({ allowed: true, role: capability.role, permissions: capability.permissions, tabs, canNewCat: capability.permissions.includes('newCat.review'), canAssign: capability.role === 'super_volunteer' && capability.permissions.includes('permission.assign'), canRevoke: capability.role === 'super_volunteer' && capability.permissions.includes('volunteer.manage') });
      if (!this.data.result) await this.loadDetail(this.data.type, this._id);
    } catch (error) { if (this._alive && generation === this._capGeneration) { this.setData({ allowed: false, detail: null, form: {}, result: null, privatePreviewPath: '', success: '', tabs: [], error: errorText(error) }); privatePreview.cleanup(); } }
    finally { if (this._alive && generation === this._capGeneration) this.setData({ loading: false }); }
  },
  async loadDetail(type, id) {
    const generation = ++this._detailGeneration; this._catsGeneration++;
    this.setData({ loadingDetail: true, previewing: false, detail: null, privatePreviewPath: '', detailError: '', success: '', imageOpened: false, cats: [], catOptions: [], catsLoading: false, selectedCatLabel: '', catPickerIndex: 0, metadataOpen: false });
    this._privatePreviewShared = false;
    this._contributionProof = '';
    this._mutationPayload = null; this._mutationKey = null;
    this._reviewedImages = [];
    try {
      const detail = await review.getReview(type, id);
      if (!this._alive || generation !== this._detailGeneration || type !== this.data.type) return;
      if (!detail) throw new Error('记录已变更或暂时不可查看，请重新读取列表');
      const form = initialForm(detail);
      detail.imageIndexes = Array.from({ length: Math.min(3, Math.max(0, Number(detail.imageCount) || (detail.hasPhoto ? 1 : 0))) }, (_, index) => index);
      const reasonTemplates = detail.type === 'photos' || detail.type === 'newCats' ? ['照片较模糊，暂时无法核对猫咪身份，请补充脸部及花纹清晰的照片。', '照片与所选猫咪档案不一致，请重新核对猫咪后投稿。', '发现时间或地点不够明确，请补充实际观察信息。', '内容包含可识别的个人信息，请处理后重新投稿。'] : detail.type === 'observations' ? ['描述不够明确，请补充本次观察的具体情况。', '内容包含个人联系方式等隐私信息，请修改后重新提交。', '所选猫咪或发现时间、地点需要重新核对。'] : [];
      this.setData({ detail, form, checkedImageCount: 0, reasonTemplates, permissionOptions: permissionOptions(form.permissions), sexLabel: ({ male: '公', female: '母', unknown: '未知' })[detail.estimatedSex] || '未知', colorLabel: detail.coatColor || '未知' });
    } catch (error) { if (this._alive && generation === this._detailGeneration) { this.setData({ detailError: errorText(error), errorDiagnostic: errorDetails(error) }); await this.permissionFailure(error); } }
    finally { if (this._alive && generation === this._detailGeneration) this.setData({ loadingDetail: false }); }
  },
  closeDetail() { return navigation.back(routes.volunteer_center + '?type=' + encodeURIComponent(this.data.type)); },
  gotoDecision() { if (wx.pageScrollTo) wx.pageScrollTo({ selector: '#review-decision', duration: 200 }); },
  toggleMetadata() { this.setData({ metadataOpen: !this.data.metadataOpen }); },
  openGuide() { return navigation.navigate(routes.volunteer_guide + '?topic=' + (this.data.type === 'newCats' ? 'newCats' : 'photos')); },
  addReason(event) {
    if (this.data.submitting) return;
    const text = this.data.reasonTemplates[Number(event.detail.value)];
    if (!text) return;
    const previous = this.data.form.reason.trim(), value = previous ? previous + '\n' + text : text;
    if (value.length > 500) { if (wx.showToast) wx.showToast({title:'说明已较长，请手动精简',icon:'none'}); return; }
    this.field({detail:{field:'reason',value}});
  },
  field(event) { const { field, value } = event.detail; if (!this.data.submitting && ['reason', 'resultSummary', 'name', 'intro'].includes(field)) this.setData({ ['form.' + field]: value, 'form.safetyConfirmed': false, detailError: '' }); },
  confirmSafety(event) { if (!this.data.submitting) this.setData({ 'form.safetyConfirmed': event.detail.value.includes('confirmed') }); },
  contribution(event) { if (!this.data.submitting) this.setData({ 'form.isValidContribution': event.detail.value === true, 'form.safetyConfirmed': false }); },
  changePermissions(event) { if (this.data.submitting) return; const permissions = review.PERMISSION_OPTIONS.map(item => item.value).filter(value => event.detail.value.includes(value)); this.setData({ 'form.permissions': permissions, permissionOptions: permissionOptions(permissions), 'form.safetyConfirmed': false }); },
  async previewPhoto(event) {
    if (this.data.previewing || this.data.submitting || !this.data.detail || !this.data.detail.hasPhoto) return;
    const detail = this.data.detail, generation = this._detailGeneration;
    const index = event && event.currentTarget ? Number(event.currentTarget.dataset.index || 0) : 0;
    if (!Number.isInteger(index) || index < 0 || index >= (detail.imageIndexes || [0]).length) return;
    this.setData({ previewing: true, detailError: '' });
    try {
      const contribution = detail.type === 'contributions';
      const image = await review.reviewImage(detail.type, detail.id, index, { withMetadata: contribution });
      const path = contribution ? image.path : image;
      if (this._alive && generation === this._detailGeneration && this.data.detail && this.data.detail.id === detail.id) {
        if (contribution) this._contributionProof = image.previewToken;
        this._privatePreviewShared = false;
        this._reviewedImages = Array.from(new Set((this._reviewedImages || []).concat(index)));
        this.setData({ privatePreviewPath: path, checkedImageCount: this._reviewedImages.length, imageOpened: this._reviewedImages.length === (detail.imageIndexes || [0]).length });
      } else if (privatePreview.remove) await privatePreview.remove(path);
    } catch (error) { if (this._alive && generation === this._detailGeneration) { this.setData({ detailError: errorText(error), errorDiagnostic: errorDetails(error) }); await this.permissionFailure(error); } }
    finally { if (this._alive) this.setData({ previewing: false }); }
  },
  closePrivatePreview() { const path=this.data.privatePreviewPath, shared=this._privatePreviewShared; this._privatePreviewShared=false; this.setData({ privatePreviewPath: '' }); if(!shared && privatePreview.remove)return privatePreview.remove(path); },
  checkedPhoto(event) { if(!this.data.detail || this.data.type === 'contributions')return; const index=Number(event.detail.index); if(!Number.isInteger(index)||!(this.data.detail.imageIndexes||[]).includes(index))return; this._reviewedImages=Array.from(new Set((this._reviewedImages||[]).concat(index))); this.setData({checkedImageCount:this._reviewedImages.length,imageOpened:this._reviewedImages.length===this.data.detail.imageIndexes.length}); },
  resetPhotos(event) {
    this._contributionProof = '';
    const index=event && event.detail && event.detail.index;
    this._reviewedImages=Number.isInteger(index) ? (this._reviewedImages||[]).filter(value=>value!==index) : [];
    const count=this.data.detail && this.data.detail.imageIndexes && this.data.detail.imageIndexes.length;
    const patch={checkedImageCount:this._reviewedImages.length,imageOpened:!!count && this._reviewedImages.length===count};
    if (this.data.type === 'contributions') patch['form.safetyConfirmed'] = false;
    if(this._privatePreviewShared && (!Number.isInteger(index) || index===this._sharedPreviewIndex)){this._privatePreviewShared=false;patch.privatePreviewPath='';}
    this.setData(patch);
  },
  async inlinePreview(event) {
    const cached=event.detail, detail=this.data.detail, generation=this._detailGeneration;
    if(this.data.previewing || this.data.submitting || !detail || !detail.hasPhoto || !(detail.imageIndexes||[]).includes(cached.index))return;
    if(!cached.previewToken || !privatePreview.available || !(cached.expiresAt>Date.now()))return this.previewPhoto({currentTarget:{dataset:{index:cached.index}}});
    this.setData({previewing:true,detailError:''});
    let reload=false;
    try {
      if(!await privatePreview.available(cached.path)){reload=true;return;}
      const result=await review.checkReviewImage(detail.type,detail.id,cached.index,cached.previewToken);
      if(!this._alive || !this._visible || generation!==this._detailGeneration)return;
      if(!result || result.valid!==true)throw new Error('照片核对状态需要重新读取');
      if(!(cached.expiresAt>Date.now()) || !await privatePreview.available(cached.path)){reload=true;return;}
      if(!this._alive || !this._visible || generation!==this._detailGeneration)return;
      this._privatePreviewShared=true;this._sharedPreviewIndex=cached.index;
      if (detail.type === 'contributions') {
        this._contributionProof = cached.previewToken;
        this._reviewedImages = [cached.index];
        this.setData({ checkedImageCount: 1, imageOpened: true });
      }
      this.setData({privatePreviewPath:cached.path});
    } catch(error) {
      if(this._alive && generation===this._detailGeneration){
        this.setData({detailError:errorText(error)});
        if(error.code==='IMAGE_CHANGED') { await this.loadDetail(detail.type,detail.id); this.setData({detailError:'记录或照片已变化，已重新读取，请再次核对。'}); }
        await this.permissionFailure(error);
      }
    } finally {
      if(this._alive && generation===this._detailGeneration)this.setData({previewing:false});
      if(reload && this._alive && this._visible && generation===this._detailGeneration)await this.previewPhoto({currentTarget:{dataset:{index:cached.index}}});
    }
  },
  inlineFailure(event) { return this.permissionFailure(event.detail); },
  openNewCatQueue() {
    if (!this.data.detail || this.data.detail.type !== 'photos' || this.data.submitting || this.data.previewing || !this.canUse('newCats')) return;
    return navigation.navigate(routes.volunteer_center + '?type=newCats', { replace: true });
  },
  openLinkedReport() {
    const detail = this.data.detail;
    if (!detail || !detail.newCatReportId || this.data.submitting || !this.canUse('newCats')) return;
    return navigation.navigate(routes.review_detail + '?type=newCats&id=' + encodeURIComponent(detail.newCatReportId), { replace: true });
  },
  async changeResolution(event) {
    if (this.data.submitting || !['created', 'merged'].includes(event.detail.value) || event.detail.value === this.data.form.resolution) return;
    const catsGeneration = ++this._catsGeneration;
    this.setData({ 'form.resolution': event.detail.value, 'form.catId': '', selectedCatLabel: '', catPickerIndex: 0, 'form.safetyConfirmed': false, catsLoading: false });
    if (event.detail.value !== 'merged') return;
    const generation = this._detailGeneration;
    this.setData({ catsLoading: true, detailError: '' });
    try { const cats = await catalog.listCats(); if (this._alive && generation === this._detailGeneration && catsGeneration === this._catsGeneration) { const items = cats.map(cat => ({id:cat._id || cat.id,name:cat.name || '未命名猫咪'})).filter(cat=>cat.id); this.setData({cats:items,catOptions:[{name:'请选择猫咪档案'}].concat(items)}); } }
    catch (error) { if (this._alive && generation === this._detailGeneration && catsGeneration === this._catsGeneration) this.setData({ detailError: errorText(error), errorDiagnostic: errorDetails(error) }); }
    finally { if (this._alive && generation === this._detailGeneration && catsGeneration === this._catsGeneration) this.setData({ catsLoading: false }); }
  },
  chooseCat(event) { if (this.data.submitting) return; const index = Number(event.detail.value) - 1, cat = this.data.cats[index]; this.setData({ catPickerIndex: cat ? index + 1 : 0, 'form.catId': cat ? cat.id : '', selectedCatLabel: cat ? cat.name : '', 'form.safetyConfirmed': false }); },
  async permissionFailure(error) {
    if (!PERMISSION_ERRORS.includes(error.code) || !this._alive) return;
    this._capGeneration += 1; this._detailGeneration += 1;
    this.setData({ allowed: false, detail: null, privatePreviewPath: '', form: {}, result: null, tabs: [], loading: false, loadingDetail: false, previewing: false, error: errorText(error) + '。请重新确认权限。', errorDiagnostic: errorDetails(error) });
    await privatePreview.cleanup();
  },
  _payload(decision) {
    const detail = this.data.detail, form = this.data.form;
    if (!detail || !detail.canAct || !this.canUse(detail.type)) throw new Error('记录已变更或无处理权限，请重新读取');
    if (!form.safetyConfirmed) throw new Error('请先核对详情，并勾选已完成核对');
    const payload = { id: detail.id, expectedVersion: detail.reviewVersion };
    if (detail.type === 'feedback') {
      if (!['processing', 'resolved', 'closed'].includes(decision)) throw new Error('请选择反馈处理结果');
      if (!form.resultSummary.trim()) throw new Error('请填写反馈处理说明');
      return { action: 'processFeedback', payload: Object.assign(payload, { status: decision, reason: form.resultSummary.trim(), resultSummary: form.resultSummary.trim(), safetyConfirmed: true }) };
    }
    if (detail.type === 'volunteers') {
      if (!form.reason.trim()) throw new Error('请填写权限变更说明');
      if (decision === 'revoke' && this.data.canRevoke) return { action: 'revokeVolunteer', payload: Object.assign(payload, { reason: form.reason.trim() }) };
      if (decision === 'permissions' && this.data.canAssign) return { action: 'assignPermission', payload: Object.assign(payload, { reason: form.reason.trim(), permissions: form.permissions.slice() }) };
      throw new Error('没有对应的志愿者管理权限');
    }
    if (!['approved', 'rejected'].includes(decision)) throw new Error('请选择审核结果');
    if (detail.type === 'contributions') {
      if (!this.data.imageOpened || !this._contributionProof) throw new Error('请先点开投稿照片，核对后再决定是否计榜');
      if (decision === 'rejected' && !form.reason.trim()) throw new Error('请填写不计榜的原因');
      return { action: 'reviewContribution', payload: Object.assign(payload, {
        decision, reason: form.reason.trim(), previewToken: this._contributionProof, safetyConfirmed: true
      }) };
    }
    if (decision === 'rejected' && !form.reason.trim()) throw new Error('未通过时请填写原因');
    Object.assign(payload, { decision, reason: form.reason.trim() });
    if (detail.type === 'applications') {
      if (this.data.role !== 'super_volunteer') throw new Error('需要超级志愿者权限');
      if (decision === 'approved') payload.permissions = form.permissions.slice();
      return { action: 'reviewApplication', payload };
    }
    if (decision === 'approved' && detail.hasPhoto && !this.data.imageOpened) throw new Error('请先打开并查看照片，再确认通过');
    payload.safetyConfirmed = true;
    if (detail.type === 'photos') {
      if (decision === 'approved' && detail.linkedNewCat) throw new Error('这张照片属于新猫线索，请从新猫审核中确认猫咪身份');
      payload.isValidContribution = decision === 'approved' && form.isValidContribution === true;
      return { action: 'reviewPhoto', payload };
    }
    if (detail.type === 'newCats') {
      payload.isValidContribution = decision === 'approved' && form.isValidContribution === true;
      if (decision === 'approved') {
        payload.resolution = form.resolution;
        if (form.resolution === 'merged') { if (!form.catId) throw new Error('请选择对应的已公开猫咪档案'); payload.catId = form.catId; }
        else { if (!form.name.trim()) throw new Error('请给正式猫咪档案填写名字'); payload.cat = { name: form.name.trim(), sex: ['male', 'female'].includes(detail.estimatedSex) ? detail.estimatedSex : 'unknown', coatColor: detail.coatColor || '未知', ageEstimate: '待观察', breed: '待观察', bodySize: 'unknown', neuterStatus: 'unknown', personalityTags: [], intro: form.intro.trim() }; }
      }
      return { action: 'reviewNewCat', payload };
    }
    return { action: 'reviewObservation', payload };
  },
  toggleContinuous(event) {
    if (!this.data.submitting && ['photos', 'newCats', 'observations'].includes(this.data.type)) {
      this.setData({ continuous: event.detail.value === true });
    }
  },
  async decide(event) {
    if (this.data.submitting) return;
    const decision = event.currentTarget.dataset.decision;
    let mutation;
    try { mutation = this._payload(decision); } catch (error) { this.setData({ detailError: errorText(error), errorDiagnostic: errorDetails(error) }); if (wx.pageScrollTo) wx.pageScrollTo({selector: /照片/.test(error.message) && !this.data.imageOpened ? '#review-photos' : '#review-decision', duration: 200}); return; }
    let continueAfterSave = false;
    const generation = this._detailGeneration;
    const fingerprint = Object.assign({ action: mutation.action }, mutation.payload);
    const payload = Object.assign({}, mutation.payload, { requestKey: review.mutationKey(this, fingerprint) });
    this.setData({ submitting: true, detailError: '', success: '' });
    try {
      if (decision === 'revoke') { const answer = await wx.showModal({ title: '撤销志愿者身份', content: '对方将恢复普通用户身份，已提交的记录保留。请确认已核对变更原因。', confirmText: '确认撤销', cancelText: '继续核对', confirmColor: '#994A38' }); if (!answer.confirm || !this._alive || generation !== this._detailGeneration) return; }
      const result = await review[mutation.action](payload);
      if (!result || typeof result !== 'object') throw new Error('服务未返回处理结果，请重新读取确认');
      if (mutation.action === 'reviewContribution' && (result.id !== payload.id || result.type !== 'contributions' ||
          result.status !== decision || result.isValidContribution !== (decision === 'approved'))) throw new Error('复核结果需要重新读取确认');
      if (!this._alive || generation !== this._detailGeneration) return;
      this._detailGeneration += 1;
      this._contributionProof = '';
      let success = decision === 'revoke' ? '已撤销志愿者身份。' : decision === 'permissions' ? '参与权限已更新。' : decision === 'approved' ? '审核结果已保存。' : decision === 'rejected' ? '未通过原因已保存。' : '反馈处理结果已保存。';
      if (result.contributionReviewStatus === 'pending') success = '照片已公开，待其他志愿者复核后计榜。';
      if (mutation.action === 'reviewContribution') success = result.isValidContribution ? '已按首次审核通过时间计入贡献榜。' : '已记录不计榜的原因，照片仍然公开。';
      this.setData({ result: { id: payload.id, type: this.data.type, decision }, detail: null, form: {}, privatePreviewPath: '', imageOpened: false, success });
      reviewReturn.record({ type: this.data.type, id: payload.id, message: this.data.success });
      if (this._exitGuard) this._exitGuard.clean();
      await privatePreview.cleanup();
      continueAfterSave = this.data.continuous && this._visible && this._detailGeneration === generation + 1;
      if (wx.pageScrollTo) wx.pageScrollTo({scrollTop: 0, duration: 0});
    } catch (error) { if (this._alive && generation === this._detailGeneration) { this.setData({ detailError: errorText(error), errorDiagnostic: errorDetails(error) }); await this.permissionFailure(error); } }
    finally { if (this._alive) { this.setData({ submitting: false }); if (this._resumeAfterSubmit && this._visible) { this._resumeAfterSubmit = false; await this.loadCapabilities(); } } }
    if (continueAfterSave && this._alive && this._visible) await this.nextRecord();
  },
  async nextRecord() {
    if (!this.canUse(this.data.type) || this.data.submitting || this.data.nextLoading || !this.data.result || this.data.type === 'volunteers') return;
    const generation = this._detailGeneration; this.setData({ nextLoading: true, error: '' });
    try {
      const result = await review.listQueue(this.data.type, null, { includeCatNames: false });
      if (!this._alive || generation !== this._detailGeneration) return;
      const next = result.items.find(row => row.id !== this.data.result.id);
      if (!next) { this.setData({ nextEmpty: true }); return; }
      return await navigation.navigate(routes.review_detail + '?type=' + this.data.type + '&id=' + encodeURIComponent(next.id) + (this.data.continuous ? '&continuous=1' : ''), { replace: true });
    } catch (error) { if (this._alive && generation === this._detailGeneration) { this.setData({ error: errorText(error) }); await this.permissionFailure(error); } }
    finally { if (this._alive) this.setData({ nextLoading: false }); }
  }
  };
}
module.exports = { createReviewDetailPage };
