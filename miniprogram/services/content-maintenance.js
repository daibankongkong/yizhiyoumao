const cloud = require('./cloud');
const review = require('./review');
const PRIVATE_ERRORS = ['FORBIDDEN', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED', 'UNAUTHENTICATED', 'APP_NOT_ALLOWED', 'UNAUTHORIZED', 'USER_DISABLED'];
const REJECTED = PRIVATE_ERRORS.concat(['INVALID_ARGUMENT', 'CONTENT_UNAVAILABLE', 'CONTENT_ALREADY_WITHDRAWN', 'VERSION_CONFLICT', 'REQUEST_KEY_REUSED', 'INVALID_PUBLIC_REFERENCE', 'LINKED_EVENT_INVALID', 'SAFETY_CONFIRMATION_REQUIRED', 'CAT_NOT_AVAILABLE', 'IMAGE_CHANGED', 'IMAGE_NOT_AVAILABLE', 'STORAGE_LEDGER_FULL']);
const pending = error => Object.assign(new Error('撤回结果尚未核对，请点“核对撤回结果”。'), { code: 'SAVE_VERIFICATION_PENDING', requestId: error && error.requestId });
async function invoke(action, payload) { await review.ensureProfile(); return cloud.call('volunteerGateway', Object.assign({}, payload, { action })); }
function valid(result, payload) { return result && result.id === payload.id && result.type === payload.type && result.status === 'withdrawn' && result.reviewVersion === payload.expectedVersion + 1 && /^cw_[a-f0-9]{64}$/.test(result.reviewLogId || ''); }
async function confirm(payload) {
  try { const result = await invoke('confirmContentWithdrawal', payload); if (!valid(result, payload) || result.verified !== true) throw new Error('撤回回执不完整'); return result; }
  catch (error) { if (PRIVATE_ERRORS.includes(error.code) || error.code === 'SAVE_NOT_CONFIRMED') throw error; throw pending(error); }
}
async function withdraw(payload) {
  let result;
  try { result = await invoke('withdrawPublishedContent', payload); } catch (error) { if (REJECTED.includes(error.code)) throw error; throw pending(error); }
  if (!valid(result, payload)) throw pending();
  return confirm(payload);
}
const movePending = error => Object.assign(new Error('移动结果尚未核对，请点“核对处理结果”。'), { code:'SAVE_VERIFICATION_PENDING', requestId:error && error.requestId });
function validMove(result, payload) { return result && result.id === payload.id && result.type === 'photos' && result.status === 'approved' && result.catId === payload.targetCatId && result.reviewVersion === payload.expectedVersion + 1 && /^pm_[a-f0-9]{64}$/.test(result.reviewLogId || ''); }
async function confirmReassignment(payload) {
  try { const result=await invoke('confirmPhotoReassignment',payload);if(!validMove(result,payload) || result.verified!==true)throw new Error('移动回执不完整');return result; }
  catch(error){if(PRIVATE_ERRORS.includes(error.code) || ['SAVE_NOT_CONFIRMED','SAVE_RECEIPT_MISMATCH'].includes(error.code))throw error;throw movePending(error);}
}
async function reassign(payload) {
  let result;
  try {result=await invoke('reassignPhoto',payload);}catch(error){if(REJECTED.includes(error.code))throw error;throw movePending(error);}
  if(!validMove(result,payload))throw movePending();return confirmReassignment(payload);
}
module.exports = { list: payload => invoke('listPublishedContent', payload), get: payload => invoke('getPublishedContent', payload), cleanup: payload => invoke('cleanupWithdrawnContent', payload), cleanupReassignment: payload => invoke('cleanupReassignedPhoto', payload), withdraw, confirm, reassign, confirmReassignment, PRIVATE_ERRORS };
