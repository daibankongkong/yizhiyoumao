const fs = require('node:fs');
const vm = require('node:vm');
const { createPublicView } = require('../../miniprogram/utils/public-view');
const { orderCats } = require('../../miniprogram/utils/cat-order');

function homeHarness(records, source = require.resolve('../../miniprogram/pages/home/index.js')) {
  let page, time = 1000, reads = 0, detailReads = 0, timerId = 0;
  const timers = new Map(), changes = [];
  const clock = { now: () => time, schedule(fn, delay) { const id = ++timerId; timers.set(id, { fn, at: time + delay }); return id; }, cancel(id) { timers.delete(id); } };
  const deps = {
    ...require('./catalog-modules'),
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page },
    '../../config/env': { mode: 'cloud' }, '../../config/routes': {}, '../../utils/navigation': {},
    '../../services/catalog': { async listCats() { reads++; return structuredClone(records); }, async getCat(id) { detailReads++; return structuredClone(records.find(cat => cat._id === id) || null); } },
    '../../utils/new-photos': require('../../miniprogram/utils/new-photos'),
    '../../utils/cat-order': { orderCats: (cats, ids, shuffle) => orderCats(cats, ids, shuffle, () => 0.37) },
    '../../utils/public-view': { createManualView: require('../../miniprogram/utils/public-view').createManualView, createPublicView: fn => createPublicView(fn, clock), REFRESH_AFTER: 25000 }
  };
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
    Page(value) { page = value; }, require: name => deps[name], Date: { now: clock.now },
    setInterval() { return 1; }, clearInterval() {}, setTimeout: clock.schedule, clearTimeout: clock.cancel, wx: {}
  });
  page.data = structuredClone(page.data);
  page.setData = patch => { changes.push(structuredClone(patch)); Object.assign(page.data, patch); };
  return { page, records, changes, reads: () => reads, detailReads: () => detailReads, advance(ms) { time += ms; for (const [id, task] of [...timers]) if (task.at <= time) { timers.delete(id); task.fn(); } } };
}

module.exports = { homeHarness };
