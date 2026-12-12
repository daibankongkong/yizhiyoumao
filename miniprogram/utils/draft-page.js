const local = require('./local-drafts');
const { requestKey } = require('./submission-draft');
const FIELDS = ['location', 'discoveredPoint', 'description', 'date', 'time', 'suggestedName', 'coatColor', 'colorIndex', 'sexIndex', 'retrySourceId', 'retryHasPhoto', 'retryReason'];
function withLocalDrafts(name, definition, platform) {
  if (!['upload', 'new-cat', 'cat-maintain'].includes(name) || !platform.getStorageSync || !platform.setStorageSync) return definition;
  definition.data = Object.assign({ draftNotice: '', draftAvailable: false, draftSaved: false, savingDraft: false }, definition.data);
  const load = definition.onLoad, show = definition.onShow, hide = definition.onHide, unload = definition.onUnload;
  function scope(page) { return name === 'cat-maintain' ? page.data.detail && 'cat:' + page.data.detail.id : name + (page._draftRouteId ? ':retry:' + page._draftRouteId : ''); }
  function store(page) {
    const id = local.owner();
    if (!id || page.data.demo) return null;
    if (page._draftOwner && page._draftOwner !== id) return null;
    page._draftOwner = id;
    return page._draftStore || (page._draftStore = local.createStore(platform, id));
  }
  function value(page) {
    const result = { requestKey: page._requestKey || '', photoPath: page._draftSource === page.data.photoPath ? page._draftPhoto || '' : '', uploadSessionId: page.data.uploadSessionId || '', pendingSubmission: page._pendingSubmission || null };
    if (name === 'cat-maintain') return { form: page.data.form, version: page.data.detail.profileVersion };
    FIELDS.forEach(key => { if (page.data[key] !== undefined) result[key] = page.data[key]; });
    result.catId = page.data.selectedCatId || (page.data.cats && page.data.cats[page.data.catIndex] || {})._id || '';
    return result;
  }
  function meaningful(page) { return name === 'cat-maintain' ? page._exitGuard && page._exitGuard.dirty() : !!(page.data.photoPath || page.data.uploadSessionId || page.data.location || page.data.description || page.data.suggestedName); }
  function notice(page, patch) { if (page._alive !== false) page._draftSetData(patch); }
  function clear(page, keepPhoto = false) {
    clearTimeout(page._draftTimer); page._draftEpoch = (page._draftEpoch || 0) + 1;
    const s = store(page), id = scope(page) || page._draftScope;
    if (s && id) try { s.remove(id, {keepPhoto}); } catch (_) {}
    if (keepPhoto && page._draftPhoto) page._unsavedDraftPhoto = page._draftPhoto;
    page._draftPhoto = ''; page._draftSource = ''; page._draftReady = false;
    notice(page, { draftSaved: false, draftAvailable: false, draftNotice: '', draftReference: '' });
  }
  async function save(page, explicit) {
    const s = store(page), id = scope(page);
    if (!s || !id || (!page._draftReady && !explicit) || page._draftRestoring || page.data.success || page.data.draftAvailable || !meaningful(page)) {
      if (explicit && platform.showToast) platform.showToast({title:!s ? '身份连接后才能保存草稿' : page.data.draftAvailable ? '请先选择继续或删除旧草稿' : '填写内容后再保存草稿',icon:'none'});
      return false;
    }
    page._draftScope = id;
    const epoch = page._draftEpoch || 0, source = page.data.photoPath;
    let copying = false, textSaved = false;
    try {
      // Persist text synchronously before copying the bounded local photo.
      s.save(id, value(page));
      textSaved = true;
      notice(page, { draftSaved: true, draftNotice: '草稿已保存在本机，保留 7 天。' });
      if (source && source !== page._draftSource && platform.env && !page.data.uploading && !page.data.choosingPhoto && !page._draftCopying) {
        page._draftCopying = true;
        copying = true;
        notice(page, { savingDraft: true });
        const path = await s.copyPhoto(source);
        if ((page._draftEpoch || 0) !== epoch || page.data.success || local.owner() !== page._draftOwner) { s.removePhoto(path); return false; }
        if (source !== page.data.photoPath) { s.removePhoto(path); return false; }
        page._draftPhoto = path; page._draftSource = source;
        // Never restore metadata into a different cat's draft after navigation.
        if (scope(page) === id || page._alive === false) s.save(id, value(page));
        else s.removePhoto(path);
      }
      if (explicit && platform.showToast) platform.showToast({ title: '草稿已保存', icon: 'none' });
      return true;
    } catch (_) { notice(page, { draftNotice: textSaved ? '文字已保存，照片未能留存。请保留原照片，下次可重新选择。' : '草稿未能保存，请保留当前页面并稍后重试。', draftSaved: textSaved }); return false; }
    finally { if (copying) page._draftCopying = false; notice(page, { savingDraft: !!page._draftCopying }); }
  }
  function offer(page) {
    const s = store(page), id = scope(page);
    if (!s || !id || page._draftChecked === id || page.data.success) return;
    page._draftChecked = id; page._draftScope = id;
    try {
      const row = s.read(id);
      notice(page, { draftAvailable: !!row, draftSaved:false, draftReference:'', draftNotice: row ? '有一份未完成的草稿，是否继续填写？' : '' });
      page._draftReady = true;
    } catch (_) { notice(page, { draftNotice: '本机草稿暂时无法读取，可继续填写。' }); }
  }
  definition.onLoad = function(...args) {
    this._draftEpoch = 0;
    this._draftRouteId = args[0] && args[0].retryId || '';
    const raw = this.setData; this._draftSetData = patch => raw.call(this, patch);
    this.setData = function(patch, cb) {
      const result = raw.call(this, patch, cb);
      if (patch.success === true) clear(this);
      else if (this._draftReady && !this._draftRestoring && meaningful(this)) {
        clearTimeout(this._draftTimer);
        this._draftTimer = setTimeout(() => save(this, false), 650);
      }
      return result;
    };
    this._draftPersistence = { save: () => save(this, false) };
    const result = load && load.apply(this, args);
    return Promise.resolve(result).then(async value => {
      if (this._alive !== false && name !== 'cat-maintain') {
        offer(this);
        if (['upload', 'new-cat'].includes(name) && args[0] && args[0].resumeDraft === '1' && this.data.draftAvailable) await this.resumeLocalDraft();
      }
      return value;
    });
  };
  definition.onShow = function(...args) { const result = show && show.apply(this, args); if (name !== 'cat-maintain') Promise.resolve(result).then(() => { if (this._alive !== false) offer(this); }); return result; };
  definition.onHide = function(...args) { clearTimeout(this._draftTimer); save(this, false); return hide && hide.apply(this, args); };
  definition.onUnload = function(...args) { clearTimeout(this._draftTimer); save(this, false); if(this._unsavedDraftPhoto && this._draftStore) {const row=this._draftStore.read(scope(this)); if(!row || row.photoPath!==this._unsavedDraftPhoto)this._draftStore.removePhoto(this._unsavedDraftPhoto);} const result = unload && unload.apply(this, args); return result; };
  if (name === 'cat-maintain') {
    const detail = definition.loadDetail, close = definition.close, originalSave = definition.save;
    definition.loadDetail = async function(...args) { this._draftReady = false; this._draftChecked = ''; await detail.apply(this, args); if (this.data.detail) offer(this); };
    definition.close = function(...args) { save(this, false); return close.apply(this, args); };
    definition.save = async function(...args) { const id = scope(this); await originalSave.apply(this, args); if (id && this.data.savedId === id.slice(4) && !this.data.detail) { this._draftScope = id; clear(this); } };
  }
  definition.saveLocalDraft = function() { return save(this, true); };
  definition.resumeLocalDraft = async function() {
    if (this.data.submitting || this.data.uploading || this.data.choosingPhoto) return;
    const s = store(this), id = scope(this), row = s && s.read(id);
    if (!row) { notice(this, { draftAvailable: false, draftNotice: '草稿已过期，可重新填写。' }); return; }
    this._draftRestoring = true;
    if (this._exitGuard) this._exitGuard.begin();
    try {
      if (name === 'cat-maintain') {
        if (!row.form || typeof row.form !== 'object') throw new Error('invalid draft');
        if (row.version !== this.data.detail.profileVersion) { notice(this, { draftNotice: '档案已有更新。请查看保存的草稿，核对后手动填写，避免覆盖他人的修改。', draftReference: this.formatDraftReference ? this.formatDraftReference(row.form) : '请核对最新资料后再填写。' }); return; }
        this.setData({ form: row.form });
        if (this.updateFormLabels) this.updateFormLabels();
      } else {
        const patch = {}; FIELDS.forEach(key => { if (row[key] !== undefined) patch[key] = row[key]; });
        const catIndex = (this.data.cats || []).findIndex(cat => cat._id === row.catId);
        if (this.data.cats) Object.assign(patch, { catIndex, selectedCatId: catIndex >= 0 ? row.catId : '', selectedCatName: catIndex >= 0 ? this.data.cats[catIndex].name : '' });
        const exists = await s.available(row.photoPath);
        if (this._alive === false || local.owner() !== this._draftOwner) return;
        Object.assign(patch, { photoPath: exists ? row.photoPath : '', uploadSessionId: row.uploadSessionId || '', confirmed: false });
        this._requestKey = row.requestKey || requestKey(); this._draftPhoto = exists ? row.photoPath : ''; this._draftSource = this._draftPhoto;
        const expected = name === 'upload' ? 'submitPhoto' : 'submitNewCat';
        const pending = row.pendingSubmission;
        this._pendingSubmission = pending && pending.method === expected && pending.payload && typeof pending.payload.requestKey === 'string' ? pending : null; patch.submissionUncertain = !!this._pendingSubmission;
        if (!exists && !this._pendingSubmission) { patch.uploadSessionId = ''; patch.photoError = row.uploadSessionId ? '本机草稿照片已失效，文字已保留。请重新选择照片。' : ''; }
        this.setData(patch);
      }
      if (this._exitGuard) this._exitGuard.begin();
      notice(this, { draftAvailable: false, draftSaved: true, draftNotice: '已恢复草稿。请核对猫咪、发现时间和照片后再提交。' });
    } catch (_) { notice(this,{draftNotice:'草稿内容暂时无法恢复，请保留原照片，删除本机草稿后重新填写。'}); }
    finally { this._draftRestoring = false; }
  };
  definition.discardLocalDraft = async function() {
    if (this.data.submitting || this.data.uploading || this.data.submissionUncertain) return;
    const answer = await platform.showModal({ title: '删除本机草稿', content: '仅删除本机保存的这份草稿，已提交的投稿和公开档案会保留。当前表单仍可继续填写。', confirmText: '删除草稿', cancelText: '保留草稿' });
    if (answer.confirm && this._alive !== false) { clear(this, true); this._draftReady = false; }
  };
  for(const method of ['field','choose','chooseCover','changeField','selectCat','selectColor','selectSex','choosePhoto','removePhoto','confirmCat']) {
    const run=definition[method]; if(!run)continue;
    definition[method]=function(...args){if(!this.data.draftAvailable)this._draftReady=true;return run.apply(this,args);};
  }
  return definition;
}
module.exports = { withLocalDrafts };
