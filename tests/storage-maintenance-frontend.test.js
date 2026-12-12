const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
function harness() {
  let page, confirm = true; const writes = [], row = { sessionId: 'us_' + 'a'.repeat(64), fileKey: 'b'.repeat(64), planFingerprint: 'c'.repeat(64), kind: 'sealed', expiresAt: new Date().toISOString() };
  const receipt = { sessionId: row.sessionId, fileKey: row.fileKey, reviewLogId: 'sc_' + 'd'.repeat(64), status: 'complete', verified: true };
  const cap = { capabilities: async () => ({ role: 'super_volunteer', permissions: [] }) };
  const service = { PRIVATE_ERRORS: ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE'], preview: async () => ({ items: [row], counts: { candidate: 1 }, scannedSessions: 1 }), execute: async p => { writes.push(structuredClone(p)); return receipt; }, result: async () => receipt };
  const modules = { '../../services/review': cap, '../../services/storage-maintenance': service, '../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft': require('../miniprogram/utils/submission-draft'), '../../utils/dates': require('../miniprogram/utils/dates') };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/storage-maintain/index.js'), 'utf8'), { Page: p => page = p, require: p => modules[p], wx: { showModal: async () => ({ confirm }), stopPullDownRefresh() {} } });
  page.data = structuredClone(page.data); page.setData = function(patch) { Object.assign(this.data, patch); }; page.onLoad();
  return { page, row, cap, service, receipt, writes, cancel() { confirm = false; } };
}
async function prepared() { const h = harness(); await h.page.onShow(); h.page.select({ currentTarget: { dataset: { key: h.row.fileKey, session: h.row.sessionId } } }); h.page.confirm({ detail: { value: ['delete'] } }); return h; }
const error = code => Object.assign(new Error(code), { code });
test('存储维护拒绝普通角色，进入预览不自动删除', async () => { const h = harness(); h.cap.capabilities = async () => ({ role: 'volunteer' }); await h.page.onShow(); assert.equal(h.page.data.allowed, false); assert.equal(h.writes.length, 0); });
test('清理必须选择文件、勾选且二次确认，取消不提交，双击只执行一次', async () => {
  const h = await prepared(); h.page.setData({ confirmed: false }); await h.page.execute(); assert.equal(h.writes.length, 0); h.page.setData({ confirmed: true }); h.cancel(); await h.page.execute(); assert.equal(h.writes.length, 0);
  const yes = await prepared(); await Promise.all([yes.page.execute(), yes.page.execute()]); assert.equal(yes.writes.length, 1); assert.equal(yes.page.data.receipt.status, 'complete'); assert.match(yes.writes[0].requestKey, /^clean_[a-z0-9]+_[a-f0-9]{64}$/);
});
test('结果不明锁住新操作，只读核验不触发清理，同内容重试沿用原请求', async () => {
  const h = await prepared(); h.service.execute = async p => { h.writes.push(structuredClone(p)); throw error('SAVE_VERIFICATION_PENDING'); }; await h.page.execute(); assert.equal(h.page.data.pending, true); assert.equal(h.page.data.receipt, null); const key = h.writes[0].requestKey;
  h.page.select({ currentTarget: { dataset: { key: 'new' } } }); let reads = 0; h.service.result = async () => { reads++; return { ...h.receipt, status: 'pending' }; }; await h.page.verify(); assert.equal(reads, 1); assert.equal(h.writes.length, 1); await h.page.execute(); assert.equal(h.writes[1].requestKey, key);
});
test('待核验时撤权清除计划与回执，隐藏后迟到结果不会回填', async () => {
  const h = await prepared(); h.service.execute = async () => { throw error('SAVE_VERIFICATION_PENDING'); }; await h.page.execute(); h.service.result = async () => { throw error('FORBIDDEN'); }; await h.page.verify(); assert.equal(h.page.data.allowed, false); assert.equal(h.page._payload, null); assert.equal(h.page.data.pending, false);
  const late = await prepared(); let resolve; late.service.preview = () => new Promise(r => resolve = r); const job = late.page.refresh(); await new Promise(setImmediate); late.page.onHide(); resolve({ items: [late.row], counts: {}, scannedSessions: 1 }); await job; assert.equal(late.page.data.items.length, 0);
});
test('失败或已出现新引用不显示完成，重新进入保留原清理请求以供核对', async () => {
  const h = await prepared(); h.service.execute = async () => ({ ...h.receipt, status: 'pending' }); await h.page.execute(); assert.equal(h.page.data.pending, true); const p = h.page._payload; h.page.onHide(); await h.page.onShow(); assert.equal(h.page._payload, p); assert.equal(h.page.data.pending, true);
  const changed = await prepared(); changed.service.execute = async () => { throw error('STORAGE_PLAN_CHANGED'); }; await changed.page.execute(); assert.equal(changed.page.data.receipt, null); assert.equal(changed.page._payload, null);
});
function serviceHarness(call) { const module = { exports: {} }; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/services/storage-maintenance.js'), 'utf8'), { module, require: p => p === './cloud' ? { call } : { ensureProfile: async () => {} } }); return module.exports; }
test('服务必须独立核对清理审计，错误回执与网络超时不显示成功', async () => {
  const h = harness(), p = { sessionId: h.row.sessionId, fileKey: h.row.fileKey }, actions = []; const api = serviceHarness(async (_, event) => { actions.push(event.action); return h.receipt; }); await api.execute(p); assert.deepEqual(actions, ['storageCleanupExecute', 'storageCleanupResult']);
  for (const bad of [{ ...h.receipt, verified: false }, { ...h.receipt, fileKey: 'other' }, null]) await assert.rejects(serviceHarness(async () => bad).execute(p), e => e.code === 'SAVE_VERIFICATION_PENDING');
  await assert.rejects(serviceHarness(async () => { throw error('FORBIDDEN'); }).execute(p), e => e.code === 'FORBIDDEN'); await assert.rejects(serviceHarness(async () => { throw new Error('timeout'); }).execute(p), e => e.code === 'SAVE_VERIFICATION_PENDING');
});
test('清理提交中离开页面保留待核验状态，返回后只读核对迟到提交', async () => {
  const h = await prepared(); let resolve; h.service.execute = () => new Promise(r => resolve = r); const job = h.page.execute(); await new Promise(setImmediate); assert.equal(h.page.data.pending, true); h.page.onHide(); resolve(h.receipt); await job; assert.equal(h.page.data.receipt, null); assert.equal(h.page.data.pending, true); await h.page.onShow(); let reads = 0; h.service.result = async () => { reads++; return h.receipt; }; await h.page.verify(); assert.equal(reads, 1); assert.equal(h.page.data.receipt.status, 'complete'); assert.equal(h.page.data.pending, false);
});
