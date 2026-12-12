const { enhancePage } = require('../../utils/page-experience');
const { createFieldPage } = require('../../utils/field-page');
const service = require('../../services/field-maintenance');
const { currentDiscovery, discoveryISO } = require('../../utils/submission-draft');
const { dateLabel } = require('../../utils/dates');
const TYPES = [{ value: 'neutered', label: '绝育记录' }, { value: 'health_observation', label: '健康观察' }, { value: 'rescue_status', label: '救助状态' }];
function form(entry) {
  const when = entry ? dateLabel(entry.eventAt, true).replace(/\./g, '-').split(' ') : [];
  return Object.assign({ operation: entry ? 'update' : 'create', id: entry ? entry.id : null, expectedVersion: entry ? entry.eventVersion : null, originalEventAt: entry ? entry.eventAt : null,
    eventType: entry ? entry.eventType : 'health_observation', title: entry ? entry.title : '', description: entry ? entry.description : '', reason: '' },
    when.length === 2 ? { date: when[0], time: when[1] } : currentDiscovery());
}
function label(type) { return (TYPES.find(t => t.value === type) || {}).label || ({ first_found: '首次记录', new_photo: '新照片', area_changed: '活动区域变化' })[type] || '校园观察'; }
Page(enhancePage('timeline-maintain', Object.assign(createFieldPage('timeline', 'timeline.edit'), {
  async loadSelected(id) {
    const generation = ++this._detailGeneration; this._mutationKey = null; this._mutationPayload = null;
    this.setData({ loadingSelected: true, loadingMore: false, selected: null, records: [], recordCursor: '', form: {}, error: '', success: '', conflict: false });
    try {
      const result = await service.listTimeline(id, null);
      if (!this._alive || generation !== this._detailGeneration) return;
      this.setData({ selected: { id: result.catId, name: result.name }, records: this.present(result.items), recordCursor: result.nextCursor || '', form: form(), typeOptions: TYPES, typeLabel: '健康观察', editing: false });
    } catch (error) { if (this._alive && generation === this._detailGeneration) this.failure(error); }
    finally { if (this._alive && generation === this._detailGeneration) this.setData({ loadingSelected: false }); }
  },
  present(items) { return items.map(item => Object.assign({}, item, { timeLabel: dateLabel(item.eventAt, true), typeLabel: label(item.eventType) })); },
  async moreRecords() {
    if (!this.data.selected || !this.data.recordCursor || this.data.loadingRecords || this.data.submitting) return;
    const generation = this._detailGeneration, id = this.data.selected.id; this.setData({ loadingRecords: true });
    try {
      const result = await service.listTimeline(id, this.data.recordCursor);
      if (!this._alive || generation !== this._detailGeneration) return;
      this.setData({ records: this.data.records.concat(this.present(result.items).filter(item => !this.data.records.some(old => old.id === item.id))), recordCursor: result.nextCursor || '' });
    } catch (error) { if (this._alive && generation === this._detailGeneration) this.failure(error); }
    finally { if (this._alive && generation === this._detailGeneration) this.setData({ loadingRecords: false }); }
  },
  newEntry() { if (!this.data.submitting) this.setData({ form: form(), editing: true, typeLabel: '健康观察', conflict: false, error: '' }); },
  editEntry(event) {
    if (this.data.submitting) return;
    const entry = this.data.records.find(item => item.id === event.currentTarget.dataset.id && item.editable);
    if (entry) this.setData({ form: form(entry), editing: true, typeLabel: label(entry.eventType), conflict: false, error: '' });
  },
  cancelEntry() { if (!this.data.submitting) this.setData({ editing: false, form: form(), conflict: false, error: '' }); },
  field(event) { if (!this.data.submitting && this.data.selected && ['title', 'description', 'reason'].includes(event.detail.field)) this.setData({ ['form.' + event.detail.field]: event.detail.value }); },
  date(event) { if (!this.data.submitting) this.setData({ 'form.date': event.detail.value, 'form.originalEventAt': null }); },
  time(event) { if (!this.data.submitting) this.setData({ 'form.time': event.detail.value, 'form.originalEventAt': null }); },
  type(event) { const item = TYPES[Number(event.detail.value)]; if (item && !this.data.submitting) this.setData({ 'form.eventType': item.value, typeLabel: item.label }); },
  async save() {
    if (!this.data.allowed || !this.data.selected || !this.data.editing || this.data.submitting || this.data.conflict) return;
    const f = this.data.form;
    if (!f.title.trim() || !f.description.trim() || !f.reason.trim()) { this.setData({ error: '请填写标题、事实描述和维护说明。' }); return; }
    let eventAt;
    try { eventAt = f.originalEventAt || discoveryISO(f.date, f.time); } catch (error) { this.failure(error); return; }
    const payload = { operation: f.operation, catId: this.data.selected.id, id: f.id, expectedVersion: f.expectedVersion,
      eventType: f.eventType, eventAt, title: f.title, description: f.description, reason: f.reason };
    return this.confirmAndSave(payload, service.editTimeline, '保存公开时间线', '标题与事实描述将立即公开显示。请确认不包含私人联系方式，健康观察只记录看到的事实。');
  }
}), wx));
