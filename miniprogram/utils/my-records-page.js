const { errorText } = require('./submission-draft');
const routes = require('../config/routes');
const validRecordId = /^[A-Za-z0-9_-]{1,100}$/;

function observationRetryPath(row) {
  if (!row || row.status !== 'rejected' || typeof row._id !== 'string' || !validRecordId.test(row._id)) return '';
  const id = encodeURIComponent(row._id);
  if (row.entryKind !== 'sticky_note') return routes.observation_create + '?retryId=' + id;
  if (typeof row.catId !== 'string' || !validRecordId.test(row.catId)) return '';
  return routes.cat_notes + '?id=' + encodeURIComponent(row.catId) + '&retryId=' + id;
}

const filters = [
  { label: '全部', value: 'all' },
  { label: '待审核', value: 'pending' },
  { label: '已通过', value: 'approved' },
  { label: '未通过', value: 'rejected' },
  { label: '已撤回', value: 'withdrawn' }
];

function myRecordsPage(submissions, recordType, definition, platform) {
  const filterable = recordType !== 'reviews';
  const page = {
    ...definition,
    data: {
      records: [], loading: false, loadingMore: false, error: '', nextCursor: '',
      ...(filterable ? { filters, activeFilter: 'all', visibleRecords: [] } : {}),
      ...definition.data
    },
    onLoad(options = {}) {
      this._alive = true;
      this._requestId = 0;
      if (definition.onLoad) definition.onLoad.call(this, options);
    },
    onShow() { return this.loadRecords(false); },
    onUnload() { this._alive = false; this._requestId += 1; },
    async onPullDownRefresh() {
      try { await this.loadRecords(false); }
      finally { platform.stopPullDownRefresh(); }
    },
    async loadRecords(append) {
      if (append && (this.data.loading || this.data.loadingMore || !this.data.nextCursor)) return;
      const requestId = ++this._requestId;
      const { kind = recordType, nextCursor, recordId, activeFilter } = this.data;
      const cursor = append ? nextCursor : null;
      const current = () => this._alive && requestId === this._requestId;
      const clear = filterable ? { visibleRecords: [] } : {};
      this.setData(append ? { loadingMore: true, error: '' } : {
        loading: true, loadingMore: false, records: [], nextCursor: '', error: '', ...clear
      });
      try {
        const result = recordId
          ? { items: [await submissions.getMine(kind, recordId)].filter(Boolean) }
          : await submissions.listMine(kind, cursor, activeFilter);
        if (!current()) return;
        const records = append ? this.data.records.slice() : [];
        const ids = new Set(records.map(record => record._id));
        for (const item of result.items || []) {
          const record = submissions.presentRecord(item, kind);
          if (ids.has(record._id)) continue;
          ids.add(record._id);
          records.push(record);
        }
        const patch = { records, nextCursor: result.nextCursor || '' };
        if (filterable) patch.visibleRecords = activeFilter === 'all' ? records : records.filter(record => record.status === activeFilter);
        this.setData(patch);
      } catch (error) {
        if (current()) this.setData({ error: errorText(error) });
      } finally {
        if (current()) this.setData({ loading: false, loadingMore: false });
      }
    },
    more() { return this.loadRecords(true); },
    refresh() { return this.loadRecords(false); }
  };
  if (filterable) page.changeFilter = function(event) {
    const { value } = event.detail;
    if (value === this.data.activeFilter || !filters.some(filter => filter.value === value)) return;
    this.setData({ activeFilter: value });
    return this.loadRecords(false);
  };
  return page;
}

module.exports = { myRecordsPage, observationRetryPath, validRecordId };
