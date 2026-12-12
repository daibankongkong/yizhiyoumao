// Keep the exact request when a response is lost. Retrying must never silently
// create a new post or attach the same upload to a different request.
const submissions = require('../services/submissions');
const { errorText, errorDetails, updateDraft } = require('./submission-draft');
async function submitAttempt(page, method, payload, api = submissions) {
  if (page._pendingSubmission) throw new Error('上次提交结果尚未确认，请先点击“核对上次提交”');
  page._pendingSubmission = {method,payload:JSON.parse(JSON.stringify(payload))};
  page._submissionApi = api;
  page.setData({submissionUncertain:true});
  if (page._draftPersistence) await page._draftPersistence.save();
  try {
    const result = await api[method](payload);
    if (!result || !['pending','approved','rejected','withdrawn'].includes(result.status)) throw new Error('提交结果暂未确认');
    page._pendingSubmission = null; if(page._alive !== false) page.setData({submissionUncertain:false}); return result;
  } catch(error) {
    // Domain rejections mean the transaction did not accept this request.
    // Transport/unknown errors retain the exact original request for retry.
    if (error.code && !['CLOUD_ERROR','INTERNAL_ERROR','NETWORK_ERROR','TIMEOUT','BAD_RESPONSE'].includes(error.code) && !/^-?\d+$/.test(error.code)) { page._pendingSubmission = null; if(page._alive !== false) page.setData({submissionUncertain:false}); }
    if (page._draftPersistence) await page._draftPersistence.save();
    throw error;
  }
}
function withSubmissionAttempt(name, page, platform) {
  if (!['upload','new-cat'].includes(name)) return page;
  Object.assign(page.data,{submissionUncertain:false});
  const submit = page.submit;
  page.submit = function(...args) { if (this.data.submissionUncertain && this._pendingSubmission) return this.checkSubmissionAttempt(); return submit.apply(this,args); };
  for (const key of ['choosePhoto','removePhoto','changeField','selectCat','selectColor','selectSex','confirmCat','chooseAiCandidate','reportNewCat','reuseOriginalPhoto','retryPhotoUpload','recognizePhoto']) {
    const run = page[key]; if (!run) continue;
    page[key] = function(...args) { if (this.data.submissionUncertain) { if(platform.showToast) platform.showToast({title:'请先核对上次提交结果',icon:'none'}); return; } return run.apply(this,args); };
  }
  page.checkSubmissionAttempt = async function() {
    const pending = this._pendingSubmission;
    if (!pending || this.data.submitting) return;
    this.setData({submitting:true,error:''});
    this._pendingSubmission = null;
    try {
      const result = await submitAttempt(this,pending.method,pending.payload,this._submissionApi || submissions);
      if (name === 'new-cat' && this._draftId) updateDraft(this._draftId,{submitted:true,submittedRecordId:result.id || ''});
      if (this._alive) this.setData({success:true,submittedRecordId:result.id || '',successText:'记录已提交，可在“我的记录”查看当前审核状态。'});
    } catch(error) { if(this._alive) this.setData({error:errorText(error),errorDiagnostic:errorDetails(error)}); }
    finally { if(this._alive) this.setData({submitting:false}); }
  };
  return page;
}
module.exports = {submitAttempt,withSubmissionAttempt};
