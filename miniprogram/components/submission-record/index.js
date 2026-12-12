const { navigate } = require('../../utils/navigation');
const routes = require('../../config/routes');

Component({ properties: { record: Object, allowRetry: Boolean }, methods: {
  preview() { if (this.data.record && this.data.record.hasImage) this.triggerEvent('preview', { id: this.data.record._id, type: this.data.record.recordType }); },
  retry() { if (this.data.record && this.data.record.canRetry) this.triggerEvent('retry', {id:this.data.record._id}); },
  openResult() {
    const record = this.data.record;
    if (!record || record.status !== 'approved' || !record.resultCatId) return;
    const route = record.recordType === 'observations' ? routes.cat_notes : routes.cat_detail;
    return navigate(route + '?id=' + encodeURIComponent(record.resultCatId));
  }
} });
