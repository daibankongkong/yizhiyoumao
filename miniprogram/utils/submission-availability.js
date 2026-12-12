const config = require('../config/env');
const cloud = require('../services/cloud');

function watchSubmissionAvailability(page) {
  return {
    ...page,
    data: { ...page.data, submissionPaused: false, submissionStatusReady: config.mode !== 'cloud', submissionStatusLoading: false, submissionStatusError: '' },
    onShow(...args) {
      const result = page.onShow && page.onShow.apply(this, args);
      this.refreshSubmissionAvailability();
      return result;
    },
    onHide(...args) {
      this._submissionStatusRequest = null;
      if (page.onHide) return page.onHide.apply(this, args);
    },
    onUnload(...args) {
      this._submissionStatusRequest = null;
      if (page.onUnload) return page.onUnload.apply(this, args);
    },
    async refreshSubmissionAvailability() {
      if (config.mode !== 'cloud' || this._submissionStatusRequest) return;
      const request = {};
      this._submissionStatusRequest = request;
      this.setData({ submissionStatusReady: false, submissionStatusLoading: true, submissionStatusError: '' });
      try {
        const result = await cloud.call('publicData', { action: 'submissionAvailability' });
        if (!result || typeof result.enabled !== 'boolean') throw new Error('投稿状态无效');
        if (this._submissionStatusRequest === request) this.setData({ submissionPaused: !result.enabled, submissionStatusReady: true });
      } catch (_) {
        if (this._submissionStatusRequest === request) this.setData({ submissionStatusError: '状态读取失败，请重试。' });
      } finally {
        if (this._submissionStatusRequest === request) {
          this._submissionStatusRequest = null;
          this.setData({ submissionStatusLoading: false });
        }
      }
    }
  };
}

module.exports = { watchSubmissionAvailability };
