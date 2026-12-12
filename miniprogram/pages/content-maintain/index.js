const { enhancePage } = require('../../utils/page-experience');
const review = require('../../services/review');
const service = require('../../services/content-maintenance');
const privatePreview = require('../../services/private-preview');
const catalog = require('../../services/catalog');
const { errorText } = require('../../utils/submission-draft');
const { dateLabel } = require('../../utils/dates');
const types = [{ value: 'photos', label: '猫咪照片', permission: 'photo.review' }, { value: 'observations', label: '便利贴', permission: 'observation.review' }];
const present = row => Object.assign({}, row, { originLabel: row.type === 'photos' ? (row.newCatReportId ? '新猫审核 · 投稿附图' : '照片审核 · 已有猫照片') : row.entryKind === 'sticky_note' ? '便利贴审核' : '便利贴审核', timeLabel: dateLabel(row.submittedAt || row.observedAt, true), withdrawnLabel: dateLabel(row.withdrawnAt, true), imageIndexes: Array.from({ length: row.imageCount || 0 }, (_, index) => index) });
Page(enhancePage('content-maintain', {
  data: { loading: true, restoring: false, detailRoute: false, allowed: false, tabs: [], type: 'photos', status: 'approved', items: [], cursor: '', detail: null, reason: '', confirmed: false, busy: false, pending: false, error: '', success: '', result: null, privatePreviewPath: '', operation:'withdraw', targetCats:[], targetOptions:[], targetIndex:0, targetCatId:'', targetCatName:'', catsLoading:false },
  onLoad(options = {}) { this._alive = true; this._generation = 0; this._detailRoute = !!options.id; this.setData({ detailRoute: this._detailRoute }); this._initialId = options.id || ''; this._routeId = options.id || ''; if (types.some(t=>t.value===options.type)) this.setData({type:options.type}); if (['approved','withdrawn'].includes(options.status)) this.setData({status:options.status}); },
  onPageScroll(event) { if (this._visible && !this._restoringScroll && !this._detailRoute && !this.data.detail) this._listScroll = event.scrollTop || 0; },
  async onShow() { this._visible = true; const id = this._resumeId || this._initialId; this._resumeId = ''; this._initialId = '';  await this.refresh(id); },
  onHide() { this._resumeId = this.data.detail && this.data.detail.id || ''; this._visible = false; this._generation += 1; this.setData({ restoring: false, items: [], detail: null, reason: '', confirmed: false, privatePreviewPath: '' }); privatePreview.cleanup(); },
  onUnload() { this._alive = false; this._generation += 1; this._pendingPayload = null; privatePreview.cleanup(); },
  async onPullDownRefresh() { try { await this.refresh(); } finally { wx.stopPullDownRefresh(); } },
  failure(error) {
    const patch = { error: errorText(error) };
    if (service.PRIVATE_ERRORS.includes(error.code)) { this._restoringScroll = false; this._generation += 1; this._pendingPayload = null; Object.assign(patch, { allowed: false, items: [], detail: null, reason: '', confirmed: false, pending: false, result: null, success: '', privatePreviewPath: '', loading: false, restoring: false }); privatePreview.cleanup(); }
    this.setData(patch);
  },
  async refresh(detailId) {
    if (this._returning) return;
    if (this.data.busy) { this._refreshAfterBusy = true; return; }
    const targetId = typeof detailId === 'string' && detailId || this._routeId || '';
    this._restoringScroll = !targetId;
    const scrollTop = this._listScroll || 0;
    const generation = ++this._generation; this.setData({ loading: true, restoring: false, items: [], detail: null, reason: '', confirmed: false, error: '', privatePreviewPath: '' });
    try {
      const cap = await review.capabilities(), tabs = types.filter(item => cap.permissions.includes(item.permission));
      if (!this._alive || generation !== this._generation) return;
      if (!['volunteer', 'super_volunteer'].includes(cap.role) || !tabs.length) throw Object.assign(new Error('需要照片审核或便利贴处理权限'), { code: 'FORBIDDEN' });
      const type = tabs.some(t => t.value === this.data.type) ? this.data.type : tabs[0].value;
      if (this._pendingPayload && !tabs.some(t => t.value === this._pendingPayload.type)) throw Object.assign(new Error('原操作权限已撤销'), { code: 'FORBIDDEN' });
      if (targetId && !tabs.some(t => t.value === this.data.type)) throw Object.assign(new Error('原记录的处理权限已撤销'), { code: 'FORBIDDEN' });
      this.setData({ allowed: true, tabs, type });
      // 独立详情只核验权限与目标记录，不等待一份不会展示的列表。
      if (targetId) {
        this.setData({ loading: false });
        if (!this.data.pending) await this.open({ currentTarget: { dataset: { id: targetId } } });
        return;
      }
      const status = this.data.status, depth = Math.min(this._loadedPages || 1, 10);
      let result = await service.list({ type, status });
      if (!this._alive || generation !== this._generation) return;
      let pages = 1, items = result.items.map(present);
      this._loadedPages = pages;
      this.setData({ items, cursor: result.nextCursor || '', loading: false, restoring: pages < depth && !!result.nextCursor });
      while (pages < depth && result.nextCursor) {
        result = await service.list({ type, status, cursor: result.nextCursor });
        if (!this._alive || generation !== this._generation) return;
        const seen = new Set(items.map(item => item.id));
        items = items.concat(result.items.filter(item => !seen.has(item.id)).map(present));
        this._loadedPages = ++pages;
        this.setData({ items, cursor: result.nextCursor || '', restoring: pages < depth && !!result.nextCursor });
      }
    } catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive && generation === this._generation) { this.setData({ loading: false, restoring: false }); if (!targetId) { const restore = () => { if (!this._alive || generation !== this._generation) return; this._restoringScroll = false; if (this._visible && wx.pageScrollTo) wx.pageScrollTo({ scrollTop, duration: 0 }); }; if (wx.nextTick) wx.nextTick(restore); else restore(); } } }
  },
  changeType(event) { const type = event.detail.value; if (!this._detailRoute && !this.data.busy && !this.data.pending && this.data.tabs.some(t => t.value === type)) { this._loadedPages = 1; this._listScroll = 0; this.setData({ type, success: '', result: null }); return this.refresh(); } },
  changeStatus(event) { const status = event.currentTarget.dataset.status; if (!this._detailRoute && !this.data.busy && !this.data.pending && ['approved', 'withdrawn'].includes(status)) { this._loadedPages = 1; this._listScroll = 0; this.setData({ status, success: '', result: null }); return this.refresh(); } },
  async more() {
    if (this.data.busy || this.data.restoring || this.data.loading || !this.data.cursor) return; const generation = this._generation; this.setData({ busy: true, error: '' });
    try { const r = await service.list({ type: this.data.type, status: this.data.status, cursor: this.data.cursor }); if (this._alive && generation === this._generation) { this._loadedPages = (this._loadedPages || 1) + 1; this.setData({ items: this.data.items.concat(r.items.map(present)), cursor: r.nextCursor || '' }); } }
    catch (error) { if (this._alive && generation === this._generation) this.failure(error); } finally { this.finishBusy(); }
  },
  async open(event) {
    if (this.data.busy || this.data.pending) return;
    if (!this._detailRoute && typeof wx.navigateTo === 'function') { return wx.navigateTo({url:'/pages/content-maintain/index?id='+encodeURIComponent(event.currentTarget.dataset.id)+'&type='+this.data.type+'&status='+this.data.status,fail:()=>this.setData({error:'详情暂时无法打开，请重试。'})}); }
    const generation = ++this._generation; this.setData({ busy: true, restoring: false, detail: null, reason: '', confirmed: false, error: '', success: '', result: null, operation:'withdraw',targetCatId:'',targetCatName:'',targetIndex:0,targetCats:[],targetOptions:[] }); this._mutationKey = null; this._mutationPayload = null; this._pendingOperation='withdraw';
    try { const row = await service.get({ type: this.data.type, id: event.currentTarget.dataset.id }); if (this._alive && generation === this._generation) this.setData({ detail: present(row) }); }
    catch (error) { if (this._alive && generation === this._generation) this.failure(error); } finally { this.finishBusy(); }
  },
  close() { if (!this.data.busy && !this.data.pending) { if(this._detailRoute && wx.navigateBack) { this._returning=true; return wx.navigateBack({delta:1}); } this._generation += 1; this.setData({ detail: null, reason: '', confirmed: false, privatePreviewPath: '' }); privatePreview.cleanup(); } },
  reasonChanged(event) { if (!this.data.busy && !this.data.pending) this.setData({ reason: event.detail.value, confirmed: false }); },
  confirmSafety(event) { if (!this.data.busy && !this.data.pending) this.setData({ confirmed: event.detail.value.includes('withdraw') }); },
  async changeOperation(event) {
    const operation=event.currentTarget.dataset.operation;
    if(this.data.busy || this.data.pending || !this.data.detail || !['move','withdraw'].includes(operation))return;
    if(operation==='move' && (this.data.detail.type!=='photos' || this.data.detail.status!=='approved'))return;
    this.setData({operation,confirmed:false,error:''});if(operation!=='move')return;
    const generation=this._generation;this.setData({catsLoading:true});
    try{const cats=await catalog.listCats();if(this._alive && generation===this._generation){const targetCats=cats.filter(cat=>cat._id!==this.data.detail.catId);this.setData({targetCats,targetOptions:[{name:'请选择目标猫咪'}].concat(targetCats),targetCatId:'',targetCatName:'',targetIndex:0});}}
    catch(error){if(this._alive && generation===this._generation)this.failure(error);}
    finally{if(this._alive && generation===this._generation)this.setData({catsLoading:false});}
  },
  chooseTarget(event) {if(this.data.busy || this.data.pending)return;const index=Number(event.detail.value),cat=this.data.targetCats[index-1];this.setData({targetIndex:cat?index:0,targetCatId:cat?cat._id:'',targetCatName:cat?cat.name:'',confirmed:false});},
  inlinePreview(event) {return this.preview({currentTarget:{dataset:{index:event.detail.index}}});},
  inlineFailure(event) {if(service.PRIVATE_ERRORS.includes(event.detail.code))this.failure(event.detail);},
  async preview(event) {
    if (this.data.busy || !this.data.detail) return;
    const generation = this._generation, row = this.data.detail; this.setData({ busy: true });
    try { const path = await review.reviewImage(row.newCatReportId ? 'newCats' : row.type, row.newCatReportId || row.id, Number(event.currentTarget.dataset.index)); if (this._alive && generation === this._generation) this.setData({ privatePreviewPath: path }); else if(privatePreview.remove) await privatePreview.remove(path); }
    catch (error) { if (this._alive && generation === this._generation) this.failure(error); } finally { this.finishBusy(); }
  },
  closePreview() { const path=this.data.privatePreviewPath;this.setData({ privatePreviewPath: '' }); if(privatePreview.remove)privatePreview.remove(path); },
  finishBusy() { if (this._alive) { this.setData({ busy: false }); if (this._refreshAfterBusy && this._visible) { this._refreshAfterBusy = false; return this.refresh(); } } },
  accepted(result) { const moved=this._pendingOperation==='move';this._pendingPayload = null; this.setData({ pending: false, detail: null, reason: '', confirmed: false, result, success: moved ? '照片移动已核验。有效贡献保留，原封面如引用此照片则已清空。'+(result.photoCleanupPending?'旧公开副本待清理。':'') : result.photoCleanupPending ? '撤回已核验，公开照片待清理。' : '撤回已核验，当前没有待清理公开副本。' }); privatePreview.cleanup(); if(this._detailRoute && wx.navigateBack){this._returning=true;if(wx.showToast)wx.showToast({title:'处理结果已核验',icon:'none'});wx.navigateBack({delta:1});} },
  async move() {
    const row=this.data.detail;
    if(this.data.busy || this.data.pending || !row || row.type!=='photos' || row.status!=='approved' || this.data.operation!=='move')return;
    if(!this.data.targetCatId || this.data.targetCatId===row.catId || !this.data.reason.trim() || !this.data.confirmed){this.setData({error:'请选择另一只猫咪、填写调整原因，并勾选确认。'});return;}
    const generation=this._generation;this.setData({busy:true,error:''});
    try{
      const answer=await wx.showModal({title:'移动照片归属',content:'照片将移到“'+this.data.targetCatName+'”的相册。原封面如引用此照片则清空，目标封面保持原样；有效贡献和审核历史保留。',confirmText:'确认移动',confirmColor:'#275340'});
      if(!answer.confirm || !this._alive || generation!==this._generation)return;
      const p={type:'photos',id:row.id,targetCatId:this.data.targetCatId,expectedVersion:row.reviewVersion,reason:this.data.reason.trim(),safetyConfirmed:true};p.requestKey=review.mutationKey(this,p);
      this._pendingPayload=p;this._pendingOperation='move';this.setData({pending:true});const result=await service.reassign(p);
      if(this._alive && generation===this._generation)this.accepted(result);
    }catch(error){if(this._alive && generation===this._generation){this.failure(error);if(error.code!=='SAVE_VERIFICATION_PENDING'){this._pendingPayload=null;this.setData({pending:false});}if(['VERSION_CONFLICT','CONTENT_UNAVAILABLE','CAT_NOT_AVAILABLE','SAVE_RECEIPT_MISMATCH'].includes(error.code))this.setData({detail:null,confirmed:false});}}
    finally{this.finishBusy();}
    if(this._alive && this.data.result && !this.data.pending)return this.refresh();
  },
  async withdraw() {
    const row = this.data.detail;
    if (this.data.busy || this.data.pending || !row || row.status !== 'approved') return;
    if (!this.data.reason.trim() || !this.data.confirmed) { this.setData({ error: '请填写撤回原因，并勾选确认。' }); return; }
    const generation = this._generation; this.setData({ busy: true, error: '' });
    try {
      const answer = await wx.showModal({ title: '撤回这条公开记录', content: '记录将从公开页面隐藏，关联自动时间线一并隐藏；照片贡献将取消，若它是封面则清空封面。审核历史和正式猫咪档案保留。本版不支持恢复。', confirmText: '确认撤回', confirmColor: '#A64332' });
      if (!answer.confirm || !this._alive || generation !== this._generation) return;
      const p = { type: row.type, id: row.id, expectedVersion: row.reviewVersion, reason: this.data.reason.trim(), safetyConfirmed: true }; p.requestKey = review.mutationKey(this, p);
      this._pendingPayload = p; this._pendingOperation='withdraw'; this.setData({ pending: true }); const result = await service.withdraw(p);
      if (this._alive && generation === this._generation) this.accepted(result);
    } catch (error) {
      if (this._alive && generation === this._generation) {
        this.failure(error);
        if (error.code !== 'SAVE_VERIFICATION_PENDING') { this._pendingPayload = null; this.setData({ pending: false }); }
        if (['VERSION_CONFLICT', 'CONTENT_ALREADY_WITHDRAWN', 'CONTENT_UNAVAILABLE'].includes(error.code)) this.setData({ detail: null, reason: '', confirmed: false });
      }
    } finally { this.finishBusy(); }
    if (this._alive && this.data.result && !this.data.pending) return this.refresh();
  },
  async verify() {
    if (this.data.busy || !this._pendingPayload) return; const generation = this._generation; this.setData({ busy: true, error: '' });
    try { const result = await (this._pendingOperation==='move'?service.confirmReassignment:service.confirm)(this._pendingPayload); if (this._alive && generation === this._generation) this.accepted(result); }
    catch (error) { if (this._alive && generation === this._generation) { this.failure(error); if (['SAVE_NOT_CONFIRMED','SAVE_RECEIPT_MISMATCH'].includes(error.code)) { this._pendingPayload = null; this.setData({ pending: false }); if(error.code==='SAVE_RECEIPT_MISMATCH')this.setData({detail:null,confirmed:false,error:'这条记录已有后续调整，请重新读取记录后处理。'}); } } }
    finally { this.finishBusy(); }
    if (this._alive && this.data.result && !this.data.pending) return this.refresh();
  },
  async cleanup() {
    if (this.data.busy || !this.data.detail || !this.data.detail.photoCleanupPending) return;
    const generation = this._generation; this.setData({ busy: true, error: '' });
    try { const r = await (this.data.detail.status==='approved'?service.cleanupReassignment:service.cleanup)({ type: this.data.detail.type, id: this.data.detail.id }); if (this._alive && generation === this._generation) this.setData({ 'detail.photoCleanupPending': r.photoCleanupPending, success: r.photoCleanupPending ? '仍有公开副本待清理，请稍后重试。' : '当前待清理公开副本已清理。' }); }
    catch (error) { if (this._alive && generation === this._generation) this.failure(error); } finally { this.finishBusy(); }
  }
}, wx));
