const submissions = require('../services/submissions');
const { errorText, requestKey } = require('./submission-draft');
function withSubmissionRetry(name, page) {
  const types = { upload:'photos', 'new-cat':'newCats' };
  const type = types[name]; if (!type) return page;
  Object.assign(page.data, { retrySourceId:'', retryHasPhoto:false, retryReason:'', loadingRetry:false });
  const load = page.onLoad;
  page.onLoad = function(options = {}) {
    const result = load.call(this, options);
    if (!options.retryId) return result;
    this.setData({loadingRetry:true});
    return Promise.resolve(result).then(async () => {
      try {
        const row = await submissions.getRejected(type, options.retryId);
        if (!this._alive) return;
        if (row.entryKind === 'sticky_note') throw new Error('请从便利贴入口修改这条留言');
        const stamp = new Date(new Date(row.discoveredAt || row.observedAt).getTime() + 8 * 3600000);
        const iso = Number.isFinite(stamp.getTime()) ? stamp.toISOString() : '';
        const catIndex = (this.data.cats || []).findIndex(cat => cat._id === row.catId);
        const patch = { retrySourceId:row.id || options.retryId, retryHasPhoto:row.hasImage === true || row.imageCount > 0, retryReason:row.reviewReason || '', location:row.discoveredLocation || row.locationName || '', description:row.description || '', discoveredPoint:row.discoveredPoint || null, confirmed:false };
        if (iso) Object.assign(patch, {date:iso.slice(0,10),time:iso.slice(11,16)});
        if (this.data.cats) Object.assign(patch, {catIndex, selectedCatId:catIndex >= 0 ? row.catId : '', selectedCatName:catIndex >= 0 ? this.data.cats[catIndex].name : ''});
        if (name === 'new-cat') Object.assign(patch, {suggestedName:row.suggestedName || '',coatColor:row.coatColor || '', colorIndex:this.data.colors.indexOf(row.coatColor), sexIndex:this.data.sexes.findIndex(item => item.value === row.estimatedSex) < 0 ? 0 : this.data.sexes.findIndex(item => item.value === row.estimatedSex)});
        this._requestKey = requestKey(); this.setData(patch);
      } catch (error) { if (this._alive) this.setData({error:errorText(error)}); }
      finally { if (this._alive) this.setData({loadingRetry:false}); }
    });
  };
  page.reuseOriginalPhoto = async function() {
    if (!this.data.retrySourceId || !this.data.retryHasPhoto || this.data.uploading || this.data.choosingPhoto || this.data.submitting) return;
    this.setData({uploading:true,photoError:'',uploadStage:'checking',uploadProgress:0});
    let path = '';
    try {
      await submissions.getRejected(type, this.data.retrySourceId);
      if (!this._alive) return;
      path = await submissions.previewMine(type, this.data.retrySourceId);
      if (!this._alive) return;
      this.setData({photoPath:path,uploadSessionId:'',confirmed:false}); this._requestKey = requestKey();
      const result = await submissions.uploadSelectedPhoto({filePath:path}, type === 'photos' ? 'cat_photo' : 'new_cat', {
        onStage:stage => {if (this._alive) this.setData({uploadStage:stage});}, onProgress:progress => {if (this._alive) this.setData({uploadProgress:progress});}
      });
      if (this._alive) this.setData({uploadSessionId:result.uploadSessionId});
    } catch (error) { if (this._alive) this.setData({photoError:errorText(error)}); }
    finally { if (this._alive) this.setData({uploading:false,uploadStage:''}); }
  };
  page.retryPhotoUpload = async function() {
    if (!this.data.photoPath || this.data.uploading || this.data.choosingPhoto || this.data.submitting || this.data.submissionUncertain) return;
    this.setData({uploading:true,uploadStage:'checking',uploadProgress:0,photoError:'',error:'',uploadSessionId:''});
    this._requestKey = requestKey();
    try {
      const result = await submissions.uploadSelectedPhoto({filePath:this.data.photoPath}, type === 'photos' ? 'cat_photo' : 'new_cat', {
        onStage:stage => {if(this._alive) this.setData({uploadStage:stage});},onProgress:progress => {if(this._alive) this.setData({uploadProgress:progress});}
      });
      if(this._alive) this.setData({uploadSessionId:result.uploadSessionId});
    } catch(error) {if(this._alive) this.setData({photoError:errorText(error)});}
    finally {if(this._alive) this.setData({uploading:false,uploadStage:''});}
  };
  return page;
}
module.exports = { withSubmissionRetry };
