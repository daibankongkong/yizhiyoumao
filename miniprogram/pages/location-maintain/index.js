const { enhancePage } = require('../../utils/page-experience');
const { createFieldPage } = require('../../utils/field-page');
const service = require('../../services/field-maintenance');
const { currentDiscovery, discoveryISO } = require('../../utils/submission-draft');
Page(enhancePage('location-maintain', Object.assign(createFieldPage('location', 'location.edit'), {
  async loadSelected(id) {
    const generation = ++this._detailGeneration; this._mutationKey = null; this._mutationPayload = null;
    this.setData({ loadingSelected: true, loadingMore: false, selected: null, form: {}, map: null, point: {}, error: '', success: '', conflict: false });
    try {
      const detail = await service.getLocation(id);
      if (!this._alive || generation !== this._detailGeneration) return;
      if (!detail) throw new Error('这只猫咪暂时不可维护，请返回列表重新读取');
      this.setData({ selected: detail, map: detail.map || null, point: detail.point || {}, form: Object.assign({ areaName: detail.areaName, reason: '' }, currentDiscovery()) });
    } catch (error) { if (this._alive && generation === this._detailGeneration) this.failure(error); }
    finally { if (this._alive && generation === this._detailGeneration) this.setData({ loadingSelected: false }); }
  },
  field(event) { if (!this.data.submitting && this.data.selected && ['areaName', 'reason'].includes(event.detail.field)) this.setData({ ['form.' + event.detail.field]: event.detail.value }); },
  date(event) { if (!this.data.submitting) this.setData({ 'form.date': event.detail.value }); },
  time(event) { if (!this.data.submitting) this.setData({ 'form.time': event.detail.value }); },
  point(event) { if (!this.data.submitting && this.data.map && event.detail.mapId === this.data.map.id) this.setData({ point: { xRatio: event.detail.xRatio, yRatio: event.detail.yRatio } }); },
  clearPoint() { if (!this.data.submitting) this.setData({ point: {} }); },
  mapError(event) { this.setData({ error: event.detail.message, conflict: true }); },
  async save() {
    if (!this.data.allowed || !this.data.selected || this.data.submitting || this.data.conflict) return;
    const form = this.data.form, point = this.data.point;
    if (!form.areaName.trim() || !form.reason.trim()) { this.setData({ error: '请填写常出没区域和变更说明。' }); return; }
    let eventAt;
    try { eventAt = discoveryISO(form.date, form.time); } catch (error) { this.failure(error); return; }
    const mapped = this.data.map && Number.isFinite(point.xRatio) && Number.isFinite(point.yRatio);
    const payload = { id: this.data.selected.id, expectedVersion: this.data.selected.locationVersion, expectedProfileVersion: this.data.selected.profileVersion, areaName: form.areaName, reason: form.reason, eventAt,
      mapId: mapped ? this.data.map.id : null, xRatio: mapped ? point.xRatio : null, yRatio: mapped ? point.yRatio : null };
    return this.confirmAndSave(payload, service.editLocation, '保存常出没区域', mapped ? '将更新档案地点与地图标记，并记录活动区域变化。位置只代表常出没区域。' : '仅更新档案地点文字并记录活动区域变化，不显示地图标记。');
  }
}), wx));
