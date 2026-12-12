const cloud = require('./cloud');
const review = require('./review');
const PRIVATE_ERRORS = ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED', 'UNAUTHENTICATED', 'APP_NOT_ALLOWED'];
async function invoke(action, payload) { await review.ensureProfile(); return cloud.call('volunteerGateway', Object.assign({}, payload, { action })); }
const valid = (r, p) => r && r.verified === true && r.sessionId === p.sessionId && r.fileKey === p.fileKey && /^sc_[a-f0-9]{64}$/.test(r.reviewLogId || '') && ['complete', 'pending', 'blocked'].includes(r.status);
async function result(payload) { const r = await invoke('storageCleanupResult', payload); if (!valid(r, payload)) throw Object.assign(new Error('清理回执需要核对'), { code: 'BAD_RESPONSE' }); return r; }
async function execute(payload) {
  try { const r = await invoke('storageCleanupExecute', payload); if (!valid(r, payload)) throw new Error('缺失清理回执'); return await result(payload); }
  catch (e) { if (PRIVATE_ERRORS.includes(e.code) || ['STORAGE_PLAN_CHANGED', 'STORAGE_CLEANUP_BUSY', 'STORAGE_SCAN_LIMIT', 'INVALID_ARGUMENT', 'SAFETY_CONFIRMATION_REQUIRED', 'REQUEST_KEY_REUSED'].includes(e.code)) throw e; throw Object.assign(new Error('清理结果暂时未核对，请核对原操作结果。'), { code: 'SAVE_VERIFICATION_PENDING', requestId: e.requestId }); }
}
module.exports = { preview: payload => invoke('storageCleanupPreview', payload), execute, result, PRIVATE_ERRORS };
