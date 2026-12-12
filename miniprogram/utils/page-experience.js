const { protectPage } = require('./form-guard');
const { withLocalDrafts } = require('./draft-page');
const { withSubmissionRetry } = require('./submission-retry');
const { withSubmissionAttempt } = require('./submission-attempt');
const pick = (data, fields) => fields.reduce((out, field) => { out[field] = data[field]; return out; }, {});
const photoFields = ['photoPath', 'uploadSessionId', 'location', 'discoveredPoint', 'description', 'date', 'time'];
const configs = {
  upload: {
    scope: data => !data.success && 'submission',
    snapshot: data => Object.assign(pick(data, photoFields), { catId: (data.cats && data.cats[data.catIndex] || {})._id || '', confirmed: data.confirmed }),
    edit: ['choosePhoto', 'removePhoto', 'changeField', 'selectCat', 'chooseAiCandidate', 'confirmCat']
  },
  'new-cat': {
    scope: data => !data.success && 'new-cat',
    snapshot: data => pick(data, photoFields.concat(['suggestedName', 'coatColor', 'sexIndex'])),
    edit: ['choosePhoto', 'changeField', 'selectColor', 'selectSex']
  },
  feedback: { scope: data => !data.submitted && 'feedback', snapshot: data => [data.form, data.categoryIndex], edit: ['field', 'category'] },
  leaderboard: { scope: data => data.profileLoaded && 'ranking', snapshot: data => data.profile, complete: data => data.profileSaved, busy: data => data.saving, edit: ['nickname', 'changeConsent'] },
  'volunteer-apply': { scope: data => data.role === 'user' && (!data.application || data.application.status === 'rejected') && 'application', snapshot: data => data.form, edit: ['field', 'directions', 'consent'] },
  me: {
    scope: data => data.profileOpen && data.profileReady && 'profile',
    snapshot: data => pick(data, ['profileNickname', 'profileAvatarPath', 'profileRemoveAvatar']),
    busy: data => data.savingProfile,
    edit: ['profileNicknameChange', 'chooseProfileAvatar', 'resetProfileAvatar'], discard: ['closeProfile'], reset: ['applyUser']
  },
  'cat-maintain': {
    scope: data => data.allowed && data.detail && data.detail.id,
    snapshot: data => data.form,
    edit: ['field', 'choose', 'chooseCover'], discard: ['close', 'refresh', 'open'], reset: ['loadDetail']
  },
  'location-maintain': {
    scope: data => data.allowed && data.selected && data.selected.id,
    snapshot: data => [data.form, data.point],
    edit: ['field', 'date', 'time', 'point', 'clearPoint'], discard: ['close', 'refresh', 'open'], reset: ['loadSelected']
  },
  'timeline-maintain': {
    scope: data => data.allowed && data.selected && data.editing && data.selected.id + ':' + (data.form.id || 'new'),
    snapshot: data => data.form,
    edit: ['field', 'date', 'time', 'type'], discard: ['close', 'refresh', 'open', 'cancelEntry', 'newEntry', 'editEntry'], reset: ['loadSelected']
  },
  'review-detail': {
    scope: data => data.allowed && data.detail && data.detail.type + ':' + data.detail.id,
    snapshot: data => data.form,
    discardOnHide: true,
    edit: ['field', 'addReason', 'confirmSafety', 'contribution', 'changePermissions', 'changeResolution', 'chooseCat'],
    discard: ['refresh', 'onPullDownRefresh'], reset: ['loadDetail']
  },
  'content-maintain': {
    scope: data => data.allowed && data.detail && data.detail.type + ':' + data.detail.id,
    snapshot: data => pick(data, ['reason', 'confirmed', 'operation', 'targetCatId']),
    discardOnHide: true,
    unchanged: (name, event, data) => name === 'changeType' && event.detail.value === data.type || name === 'changeStatus' && event.currentTarget.dataset.status === data.status,
    edit: ['reasonChanged', 'confirmSafety', 'changeOperation', 'chooseTarget'],
    discard: ['close', 'changeType', 'changeStatus', 'open', 'refresh', 'onPullDownRefresh']
  },
  'announcement-publish': {
    scope: data => data.allowed && !data.result && 'announcement',
    snapshot: data => [data.form, data.reason, data.photos.map(photo => [photo.id, photo.kind])],
    edit: ['field', 'reasonChanged', 'category', 'pinned', 'confirmed', 'choose', 'removePhoto'], reset: ['applySource', 'startNew']
  },
  'announcement-manage': {
    scope: data => data.allowed && data.detail && data.detail.id,
    snapshot: data => [data.reason, data.confirmed],
    discardOnHide: true,
    unchanged: (name, event, data) => name === 'tab' && event.currentTarget.dataset.status === data.status,
    edit: ['reasonChanged', 'confirm'], discard: ['close', 'tab', 'open', 'refresh', 'onPullDownRefresh']
  },
  'storage-maintain': {
    scope: data => data.allowed && (data.pending ? 'pending-cleanup' : data.selected && data.selected.fileKey),
    snapshot: data => data.confirmed,
    discardOnHide: true,
    edit: ['confirm'], discard: ['next', 'first', 'refresh', 'onPullDownRefresh', 'select']
  }
};
function enhancePage(name, definition, platform) {
  definition = withSubmissionRetry(name, definition);
  definition = withSubmissionAttempt(name, definition, platform);
  definition = withLocalDrafts(name, definition, platform);
  const guarded = configs[name] ? protectPage(definition, configs[name], platform) : definition;
  const detailField = ({ 'cat-maintain': 'detail', 'location-maintain': 'selected', 'timeline-maintain': 'selected', 'content-maintain': 'detail', 'announcement-manage': 'detail' })[name];
  if (!detailField) return guarded;
  const scroll = guarded.onPageScroll;
  guarded.onPageScroll = function(event) { this._experienceScroll = event.scrollTop || 0; if (scroll) return scroll.call(this, event); };
  function position(page, top) {
    const move = () => { if (page._alive !== false && platform.pageScrollTo) platform.pageScrollTo({ scrollTop: top, duration: 0, fail() {} }); };
    if (platform.nextTick) platform.nextTick(move); else move();
  }
  ['open', 'openReview', 'close', 'closeDetail', 'decide'].forEach(method => {
    const run = guarded[method]; if (!run) return;
    guarded[method] = function(...args) {
      const entering = method === 'open' || method === 'openReview';
      if (entering && !this.data[detailField]) this._experienceListScroll = this._experienceScroll || 0;
      const result = run.apply(this, args);
      const after = () => {
        if (entering && this.data[detailField]) position(this, 0);
        if (!entering && !this.data[detailField]) position(this, this._experienceListScroll || 0);
      };
      if (result && typeof result.then === 'function') return result.then(value => { after(); return value; });
      after(); return result;
    };
  });
  return guarded;
}
module.exports = { enhancePage };
