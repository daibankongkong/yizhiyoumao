const { navigate } = require('../../utils/navigation');
const { enhancePage } = require('../../utils/page-experience');
const maintenance = require('../../services/maintenance');
const review = require('../../services/review');
const catalog = require('../../services/catalog');
const { errorText } = require('../../utils/submission-draft');
const OPTIONS = {
  adoptionStatus: require('../../utils/cat-community-data').ADOPTION,
  sex: [{ value: 'unknown', label: '未知' }, { value: 'male', label: '公' }, { value: 'female', label: '母' }],
  bodySize: [{ value: 'unknown', label: '未知' }, { value: 'small', label: '偏小' }, { value: 'medium', label: '中等' }, { value: 'large', label: '偏大' }],
  neuterStatus: [{ value: 'unknown', label: '未知' }, { value: 'yes', label: '已绝育' }, { value: 'no', label: '未绝育' }],
  status: [{ value: 'active', label: '正常活动' }, { value: 'under_observation', label: '持续观察' }, { value: 'rescued', label: '救助中' }, { value: 'adopted', label: '已领养' }, { value: 'missing', label: '暂未出现' }, { value: 'deceased', label: '已离世' }, { value: 'archived', label: '归档记录' }]
};
const PRIVATE_ERRORS = ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED', 'UNAUTHENTICATED', 'APP_NOT_ALLOWED'];
function initialForm(cat) {
  return { name: cat.name, sex: cat.sex || 'unknown', ageEstimate: cat.ageEstimate || '', coatColor: cat.coatColor,
    breed: cat.breed || '未知', bodySize: cat.bodySize || 'unknown', neuterStatus: cat.neuterStatus || 'unknown',
    tagsText: (cat.personalityTags || []).join('、'), frequentLocationName: cat.frequentLocationName || '', intro: cat.intro || '',
    aliasesText: (cat.aliases || []).join('、'), birthMonth: cat.birthMonth || '', interactionGuide: cat.interactionGuide || '', adoptionStatus: cat.adoptionStatus || 'unknown',
    status: cat.status || 'active', reason: '', coverPhotoId: null };
}
function labels(form) { const result = {}; for (const key of Object.keys(OPTIONS)) result[key] = (OPTIONS[key].find(o => o.value === form[key]) || OPTIONS[key][0]).label; return result; }
const FIELD_NAMES = { name:'名字', sex:'性别', ageEstimate:'年龄估计', coatColor:'毛色', breed:'品种', bodySize:'体型', neuterStatus:'绝育情况', tagsText:'性格标签', frequentLocationName:'常出没地点', intro:'简介', aliasesText:'别名', birthMonth:'出生月份', interactionGuide:'相处指南', adoptionStatus:'领养情况', status:'状态', coverPhotoId:'封面照片' };
function formChanges(cat, form) {
  const before = initialForm(cat);
  const display = (key, value) => OPTIONS[key] ? (OPTIONS[key].find(o => o.value === value) || OPTIONS[key][0]).label : key === 'coverPhotoId' ? value ? '新选择的已审核照片' : '现有封面' : String(value || '未填写');
  return Object.keys(FIELD_NAMES).filter(key => before[key] !== form[key]).map(key => ({ key, label:FIELD_NAMES[key], before:display(key, before[key]), after:display(key, form[key]) }));
}
Page(enhancePage('cat-maintain', {
  data: { allowed: false, loading: true, loadingMore: false, loadingDetail: false, submitting: false, cats: [], nextCursor: '', detail: null,
    form: {}, labels: {}, options: OPTIONS, photos: [], photoCursor: '', loadingPhotos: false, photoError: '', error: '', success: '', conflict: false, savedId: '', catQuery: '', changePreview: [], adoptionMismatch: false },
  onLoad() { this._alive = true; this._generation = 0; this._photoGeneration = 0; this._started = false; },
  onShow() { if (!this._started) { this._started = true; return this.loadList(false); } },
  onUnload() { this._alive = false; this._generation += 1; this._photoGeneration += 1; this._mutationKey = null; this._mutationPayload = null; },
  failure(error) {
    const patch = { error: errorText(error) };
    if (PRIVATE_ERRORS.includes(error.code)) { this._photoGeneration += 1; Object.assign(patch, { allowed: false, cats: [], detail: null, form: {}, photos: [], photoCursor: '', nextCursor: '' }); }
    this.setData(patch);
  },
  async loadList(append) {
    if (this.data.submitting || this.data.loadingMore || (append && !this.data.nextCursor)) return;
    const generation = ++this._generation;
    if (!append) { this._photoGeneration += 1; this.setData({ loading: true, cats: [], detail: null, form: {}, photos: [], error: '', photoError: '', nextCursor: '', photoCursor: '' }); }
    else this.setData({ loadingMore: true, error: '' });
    try {
      const capability = await review.capabilities();
      if (!capability.permissions.includes('cat.edit')) throw Object.assign(new Error('当前账号没有档案维护权限'), { code: 'FORBIDDEN' });
      const result = await maintenance.listCats(append ? this.data.nextCursor : null);
      if (!this._alive || generation !== this._generation) return;
      const cats = append ? this.data.cats.concat(result.items.filter(c => !this.data.cats.some(old => old.id === c.id))) : result.items;
      this.setData({ allowed: true, cats, nextCursor: result.nextCursor || '' });
    } catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive && generation === this._generation) this.setData({ loading: false, loadingMore: false }); }
  },
  more() { return this.loadList(true); },
  refresh() { return this.loadList(false); },
  searchCats(event) { this.setData({ catQuery: event.detail.value }); },
  open(event) { const id = event.detail && event.detail.id || event.currentTarget && event.currentTarget.dataset.id; if (!this.data.submitting && !this.data.loadingDetail && this.data.allowed && this.data.cats.some(cat => cat.id === id)) return this.loadDetail(id); },
  async loadDetail(id) {
    const generation = ++this._generation; this._photoGeneration += 1;
    this._mutationPayload = null; this._mutationKey = null;
    this.setData({ loadingDetail: true, loadingMore: false, loadingPhotos: false, detail: null, form: {}, photos: [], photoCursor: '', error: '', photoError: '', success: '', conflict: false });
    try {
      const cat = await maintenance.getCat(id);
      if (!this._alive || generation !== this._generation) return;
      if (!cat) throw new Error('该档案暂时不可维护，请返回列表重新读取');
      const form = initialForm(cat);
      this.setData({ detail: cat, form, labels: labels(form), changePreview: [], adoptionMismatch: (form.status === 'adopted') !== (form.adoptionStatus === 'adopted') });
      await this.loadPhotos(false);
    } catch (error) { if (this._alive && generation === this._generation) this.failure(error); }
    finally { if (this._alive && generation === this._generation) this.setData({ loadingDetail: false }); }
  },
  close() { if (this.data.submitting) return; this._generation += 1; this._photoGeneration += 1; this.setData({ detail: null, form: {}, photos: [], error: '', loadingDetail: false, loadingPhotos: false }); },
  updateFormLabels() { this.setData({ labels: labels(this.data.form), changePreview: this.data.detail ? formChanges(this.data.detail, this.data.form) : [], adoptionMismatch: (this.data.form.status === 'adopted') !== (this.data.form.adoptionStatus === 'adopted') }); },
  formatDraftReference(form) { return formChanges(this.data.detail,form).map(row=>row.label+'：'+row.after).join('\n') + '\n变更说明：' + (form.reason || '未填写'); },
  field(event) { if (this.data.submitting || !this.data.detail) return; const key = event.detail.field; if (!['name', 'coatColor', 'ageEstimate', 'breed', 'tagsText', 'frequentLocationName', 'intro', 'reason', 'aliasesText', 'birthMonth', 'interactionGuide'].includes(key)) return; this.setData({ ['form.' + key]: event.detail.value }); this.updateFormLabels(); },
  async choose(event) {
    if (this.data.submitting || !this.data.detail) return;
    const key = event.currentTarget.dataset.field, option = OPTIONS[key] && OPTIONS[key][Number(event.detail.value)];
    if (!option) return;
    this.setData({ ['form.' + key]: option.value, ['labels.' + key]: option.label }); this.updateFormLabels();
    const other = key === 'status' ? 'adoptionStatus' : key === 'adoptionStatus' ? 'status' : '';
    if (!other || option.value !== 'adopted' || this.data.form[other] === 'adopted') return;
    const id = this.data.detail.id;
    const answer = await wx.showModal({ title: '同步已领养信息', content: '是否把“' + (other === 'status' ? '状态' : '领养情况') + '”也设为“已领养”？确认后仍需保存档案才会生效。', confirmText: '一起更新', cancelText: '暂不同步' });
    if (answer.confirm && this._alive && this.data.detail && this.data.detail.id === id && this.data.form[key] === 'adopted' && !this.data.submitting) { this.setData({ ['form.' + other]: 'adopted' }); this.updateFormLabels(); }
  },
  chooseCover(event) {
    if (this.data.submitting || !this.data.detail) return;
    const id = event.currentTarget.dataset.id;
    if (id === 'keep') this.setData({ 'form.coverPhotoId': null });
    else if (this.data.photos.some(p => p._id === id && p.imageUrl)) this.setData({ 'form.coverPhotoId': id });
    this.updateFormLabels();
  },
  async loadPhotos(append) {
    if (!this.data.detail || this.data.loadingPhotos || (append && !this.data.photoCursor)) return;
    const id = this.data.detail.id, generation = ++this._photoGeneration;
    this.setData({ loadingPhotos: true, photoError: '' });
    try {
      const result = await catalog.listRecords(id, 'album', append ? this.data.photoCursor : null);
      if (!this._alive || generation !== this._photoGeneration || !this.data.detail || this.data.detail.id !== id) return;
      if (!result.catAvailable) throw new Error('档案已停止公开，请返回列表');
      const items = result.items.filter(p => p.imageUrl);
      const photos = append ? this.data.photos.concat(items.filter(p => !this.data.photos.some(old => old._id === p._id))) : items;
      this.setData({ photos, photoCursor: result.nextCursor || '' });
    } catch (error) { if (this._alive && generation === this._photoGeneration) { this.setData({ photoError: errorText(error) }); if (PRIVATE_ERRORS.includes(error.code)) this.failure(error); } }
    finally { if (this._alive && generation === this._photoGeneration) this.setData({ loadingPhotos: false }); }
  },
  morePhotos() { return this.loadPhotos(true); },
  retryPhotos() { return this.loadPhotos(false); },
  async reloadDetail() {
    if (!this.data.detail || this.data.submitting) return;
    const id = this.data.detail.id;
    const result = await wx.showModal({ title: '重新读取档案', content: '未保存的修改会被清除。请重新读取最新资料后再编辑。', confirmText: '重新读取' });
    if (result.confirm && this._alive && !this.data.submitting && this.data.detail && this.data.detail.id === id) return this.loadDetail(id);
  },
  async save() {
    if (!this.data.allowed || !this.data.detail || this.data.submitting || this.data.conflict) return;
    const f = this.data.form, tags = f.tagsText.split(/[、，,]/).map(s => s.trim()).filter(Boolean);
    if (!f.name.trim() || !f.coatColor.trim() || !f.frequentLocationName.trim() || !f.breed.trim() || !f.reason.trim()) { this.setData({ error: '请填写名字、毛色、品种、常出没地点和变更说明。' }); return; }
    if (tags.length > 6 || new Set(tags).size !== tags.length || tags.some(t => t.length > 12)) { this.setData({ error: '性格标签最多 6 个，每个不超过 12 字，不能重复。' }); return; }
    const aliases = f.aliasesText.split(/[、，,]/).map(s => s.trim()).filter(Boolean);
    if (aliases.length > 8 || aliases.some(a => a.length > 20) || new Set(aliases).size !== aliases.length) { this.setData({ error: '别名最多 8 个，每个不超过 20 字，不能重复。' }); return; }
    const payload = { id: this.data.detail.id, expectedVersion: this.data.detail.profileVersion, reason: f.reason,
      coverPhotoId: f.coverPhotoId, cat: { name: f.name, sex: f.sex, ageEstimate: f.ageEstimate, coatColor: f.coatColor, breed: f.breed,
        bodySize: f.bodySize, neuterStatus: f.neuterStatus, personalityTags: tags, frequentLocationName: f.frequentLocationName, intro: f.intro, status: f.status, aliases, birthMonth: f.birthMonth, interactionGuide: f.interactionGuide, adoptionStatus: f.adoptionStatus } };
    const generation = this._generation;
    this.setData({ submitting: true, error: '' });
    let saved = false;
    try {
      this.updateFormLabels();
      const changes = this.data.changePreview.map(row => row.label + '：' + row.before + ' → ' + row.after).join('\n');
      const confirm = await wx.showModal({ title: '确认本次档案修改', content: (changes || '资料未变化，将记录本次维护说明。') + (this.data.adoptionMismatch ? '\n\n注意：状态与领养情况的已领养信息不一致，请确认是否符合实际。' : '') + '\n\n修改会立即公开，请确认资料客观准确。', confirmText: '确认保存' });
      if (!confirm.confirm || !this._alive || generation !== this._generation) return;
      payload.requestKey = review.mutationKey(this, payload);
      const result = await maintenance.editCat(payload);
      if (!this._alive || generation !== this._generation) return;
      saved = true; this.setData({ savedId: result.id, success: '档案已保存，变更已记录。', detail: null, form: {}, photos: [] });
    } catch (error) { if (this._alive && generation === this._generation) { this.failure(error); if (error.code === 'VERSION_CONFLICT') this.setData({ conflict: true }); } }
    finally { if (this._alive && generation === this._generation) this.setData({ submitting: false }); }
    if (saved && this._alive) await this.loadList(false);
  },
  viewSaved() { if (this.data.savedId) navigate('/pages/cat-detail/index?id=' + encodeURIComponent(this.data.savedId)); }
}, wx));
