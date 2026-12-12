const config = require('../../config/env');
const routes = require('../../config/routes');
const local = require('../../utils/local-drafts');
const { navigate } = require('../../utils/navigation');

const { watchSubmissionAvailability } = require('../../utils/submission-availability');

Page(watchSubmissionAvailability({
  data: { photoDraftAvailable: false, newCatDraftAvailable: false },
  onShow() {
    if (typeof wx.setNavigationBarTitle === 'function') wx.setNavigationBarTitle({ title: '我要投稿' });
    let photoDraftAvailable = false, newCatDraftAvailable = false;
    try {
      const owner = local.owner();
      if (owner && config.mode !== 'demo' && wx.getStorageSync && wx.setStorageSync) {
        const store = local.createStore(wx, owner);
        photoDraftAvailable = !!store.read('upload');
        newCatDraftAvailable = !!store.read('new-cat');
      }
    } catch (_) { /* 草稿读取失败不阻断新投稿。 */ }
    this.setData({ photoDraftAvailable, newCatDraftAvailable });
  },
  openExisting() { if (!this.data.submissionPaused) return navigate(routes.upload); },
  openNewCat() { if (!this.data.submissionPaused) return navigate(routes.new_cat); },
  browseCatalog() { return navigate(routes.home); },
  resumePhoto() { if (!this.data.submissionPaused) return navigate(routes.upload + '?resumeDraft=1'); },
  resumeNewCat() { if (!this.data.submissionPaused) return navigate(routes.new_cat + '?resumeDraft=1'); }
}));
