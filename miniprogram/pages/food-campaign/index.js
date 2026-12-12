const { watchSubmissionAvailability } = require('../../utils/submission-availability');
const env = require('../../config/env');
const campaign = require('../../config/food-campaign');
const routes = require('../../config/routes');
const { navigate } = require('../../utils/navigation');
const preview = require('./preview');
const service = require('../../services/food-campaign');
const model = require('../../utils/food-campaign-data');

function developmentPreview(options) {
  if (env.mode === 'demo') return true;
  if (options.preview !== '1') return false;
  try { return wx.getAccountInfoSync().miniProgram.envVersion === 'develop'; }
  catch (_) { return false; }
}

Page(watchSubmissionAvailability({
  data: {
    campaign, preview: false, previewChoices: [], rulesOpen: false, loading:true, error:'',
    progress: preview.sample('preparing'),
    steps: [
      { title: '上传投稿', note: '照片或新猫线索' },
      { title: '审核通过', note: '确认领取资格' },
      { title: '到场领取', note: '出示本人投稿' }
    ]
  },
  onLoad(options = {}) {
    this._alive=true; this._visible=true; this._generation=0;
    if (developmentPreview(options)) {
      this.setData({ preview: true, previewChoices: preview.choices, progress: preview.sample(options.state), loading:false });
    }
  },
  onShow() { this._visible=true; if(!this.data.preview)return this.loadCampaign(); },
  onHide() { this._visible=false; this._generation++; },
  onUnload() { this._alive=false; this._visible=false; this._generation++; },
  async loadCampaign() {
    if(this.data.preview)return;
    const generation=++this._generation;
    this.setData({loading:true,error:''});
    try {
      const result=await service.read({fresh:true});
      if(!this._alive||!this._visible||generation!==this._generation)return;
      const content=model.present(result.content);
      this.setData({campaign:content,progress:model.progress(result.effectivePhase,content),error:''});
    }catch(error){if(this._alive&&this._visible&&generation===this._generation)this.setData({campaign,progress:preview.sample('error'),error:error.message||'活动暂时无法读取，请重试'});}
    finally{if(this._alive&&this._visible&&generation===this._generation)this.setData({loading:false});}
  },
  changePreviewState(event) {
    if (!this.data.preview) return;
    const state = event.currentTarget.dataset.state;
    if (preview.choices.some(choice => choice.value === state)) this.setData({ progress: preview.sample(state) });
  },
  toggleRules() { this.setData({ rulesOpen: !this.data.rulesOpen }); },
  openUploads() { return navigate(routes.my_uploads); },
  openDailyUpload() { return navigate(routes.submission_entry); },
  primaryAction() {
    const { progress, preview: isPreview } = this.data;
    if (progress.disabled || this.data.loading) return;
    if (progress.state === 'error' && !isPreview) return this.loadCampaign();
    if (progress.state === 'ready') {
      return wx.pageScrollTo({ selector: '#reward-ticket', duration: 0 });
    }
    if (progress.state === 'error' && isPreview) {
      this.setData({ progress: preview.sample('open') });
      return;
    }
    if (['open', 'rejected'].includes(progress.state)) {
      if (isPreview) return wx.showToast({ title: '演示状态，不会产生真实投稿或奖励', icon: 'none' });
      return this.openDailyUpload();
    }
    return this.openUploads();
  }
}));
