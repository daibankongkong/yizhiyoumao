const cloud = require('./cloud');
const review = require('./review');
const PRIVATE_ERRORS = ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED', 'UNAUTHENTICATED', 'APP_NOT_ALLOWED', 'UNAUTHORIZED', 'USER_DISABLED'];
const REJECTED_ERRORS = PRIVATE_ERRORS.concat(['INVALID_ARGUMENT', 'INVALID_STATE', 'NOT_FOUND', 'VERSION_CONFLICT', 'ANNOUNCEMENT_WITHDRAWN', 'NO_CHANGE', 'REQUEST_KEY_REUSED', 'SAFETY_CONFIRMATION_REQUIRED', 'INVALID_PHOTO_SELECTION', 'UPLOAD_NOT_FOUND', 'UPLOAD_PURPOSE_MISMATCH', 'UPLOAD_ALREADY_USED', 'UPLOAD_NOT_READY', 'UPLOAD_EXPIRED', 'PUBLISH_CONFLICT', 'PHOTO_CLEANUP_PENDING']);
function pending(error) { return Object.assign(new Error('保存结果尚未核对成功，请点“核对保存结果”。草稿会保留。'), { code: 'SAVE_VERIFICATION_PENDING', requestId: error && error.requestId }); }
function valid(result, payload) {
  return result && result.id === payload.id && result.status === 'published' && result.publishVersion === payload.expectedVersion + 1 && typeof result.reviewLogId === 'string' && /^annm_[a-f0-9]{64}$/.test(result.reviewLogId);
}
async function confirm(payload, receipt) {
  await review.ensureProfile();
  try {
    const result = await cloud.call('volunteerGateway', Object.assign({}, payload, receipt ? { reviewLogId: receipt.reviewLogId } : {}, { action: 'confirmAnnouncementEdit' }));
    if (!valid(result, payload) || result.verified !== true || !Number.isInteger(result.latestVersion) || result.latestVersion < result.publishVersion || !['published', 'withdrawn'].includes(result.latestStatus)) throw Object.assign(new Error('核验回执不完整'), { code: 'SAVE_RECEIPT_MISMATCH' });
    return result;
  } catch (error) {
    if (PRIVATE_ERRORS.includes(error.code) || error.code === 'SAVE_NOT_CONFIRMED') throw error;
    throw pending(error);
  }
}
async function save(payload) {
  await review.ensureProfile(); let receipt;
  try { receipt = await cloud.call('volunteerGateway', Object.assign({}, payload, { action: 'editAnnouncement' })); }
  catch (error) { if (REJECTED_ERRORS.includes(error.code)) throw error; throw pending(error); }
  if (!valid(receipt, payload)) throw pending();
  return confirm(payload, receipt);
}
module.exports = { save, confirm };
