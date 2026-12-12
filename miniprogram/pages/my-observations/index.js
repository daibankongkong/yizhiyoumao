const { watchSubmissionAvailability } = require('../../utils/submission-availability');
const { navigate } = require('../../utils/navigation');
const config = require('../../config/env');
const submissions = require('../../services/submissions');
const { myRecordsPage, observationRetryPath, validRecordId } = require('../../utils/my-records-page');
const { errorText } = require('../../utils/submission-draft');
Page(watchSubmissionAvailability(myRecordsPage(submissions, 'observations', {
  data: { demo: config.mode === 'demo', recordId: '', privatePreviewPath: '', emptyTitle: "还没有便利贴", emptyNote: "在猫咪档案的便利贴墙写下相遇。", subtitle: "把平常的发现，好好收起来。" },
  onLoad(options) {
    if (typeof options.id === 'string' && validRecordId.test(options.id)) this.setData({ recordId: options.id });
  },
  showAll() { this.setData({ recordId: '', activeFilter: 'all' }); return this.loadRecords(false); },
  retrySubmission(event) {
    const path = observationRetryPath(this.data.records.find(item => item._id === event.detail.id));
    if (path) return navigate(path);
  },
  async previewPhoto(event) { if (this._previewing) return; this._previewing = true; try { const path = await submissions.previewMine(event.detail.type, event.detail.id); if (this._alive) this.setData({ privatePreviewPath: path }); } catch (error) { if (this._alive) this.setData({ error: errorText(error) }); } finally { this._previewing = false; } },
  closePrivatePreview() { this.setData({ privatePreviewPath: '' }); return require('../../services/private-preview').cleanup(); }
}, wx)));
