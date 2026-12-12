const { watchSubmissionAvailability } = require('../../utils/submission-availability');
const { navigate } = require('../../utils/navigation');
const routes = require('../../config/routes');
const config = require('../../config/env');
const submissions = require('../../services/submissions');
const { myRecordsPage, observationRetryPath, validRecordId } = require('../../utils/my-records-page');
const { errorText } = require('../../utils/submission-draft');
Page(watchSubmissionAvailability(myRecordsPage(submissions, 'photos', {
  data: {
    demo: config.mode === 'demo', kind: 'photos', recordId: '', privatePreviewPath: '',
    tabs: [
      { label: '猫咪照片', value: 'photos' },
      { label: '新猫线索', value: 'newCats' },
      { label: '便利贴', value: 'observations' },
      { label: '审核历史', value: 'reviews' }
    ],
    emptyStates: {
      photos: { title: '还没有照片投稿', description: '可以从首页或猫咪档案投稿。' },
      newCats: { title: '还没有新猫线索', description: '遇到图鉴里没有的猫，可以从首页投稿。' },
      observations: { title: '还没有便利贴', description: '可以在猫咪档案的便利贴墙留言。' },
      reviews: { title: '还没有审核历史', description: '审核完成后，处理记录会显示在这里。' }
    }
  },
  onLoad(options = {}) {
    const validType = this.data.tabs.some(tab => tab.value === options.type);
    const recordId = validType && options.type !== 'reviews' && typeof options.id === 'string' && validRecordId.test(options.id) ? options.id : '';
    this.setData({ kind: validType ? options.type : this.data.kind, recordId });
  },
  showAllUploads() { this.setData({ recordId: '', activeFilter: 'all' }); return this.loadRecords(false); },
  changeTab(event) { const kind = event.detail.value; if (this.data.tabs.some(tab => tab.value === kind) && kind !== this.data.kind) { this.setData({ kind, activeFilter: 'all' }); return this.loadRecords(false); } },
  retrySubmission(event) {
    const row = this.data.records.find(item => item._id === event.detail.id);
    if (!row || row.status !== 'rejected' || row.newCatReportId || this.data.kind === 'reviews') return;
    if (this.data.kind === 'observations') {
      const path = observationRetryPath(row);
      if (path) return navigate(path);
      return;
    }
    const route = this.data.kind === 'newCats' ? routes.new_cat : routes.upload;
    return navigate(route + '?retryId=' + encodeURIComponent(row._id));
  },
  async previewPhoto(event) { if (this._previewing) return; this._previewing = true; try { const path = await submissions.previewMine(event.detail.type, event.detail.id); if (this._alive) this.setData({ privatePreviewPath: path }); } catch (error) { if (this._alive) this.setData({ error: errorText(error) }); } finally { this._previewing = false; } },
  closePrivatePreview() { this.setData({ privatePreviewPath: '' }); return require('../../services/private-preview').cleanup(); }
}, wx)));
