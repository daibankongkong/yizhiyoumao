const { watchSubmissionAvailability } = require('../../utils/submission-availability');
const { enhancePage } = require('../../utils/page-experience');
const config = require('../../config/env');
const routes = require('../../config/routes');
const auth = require('../../services/auth');
const { navigate } = require('../../utils/navigation');
const roleLabels = { user: '普通用户', volunteer: '志愿者', super_volunteer: '超级志愿者' };
const mascotMotionKey = 'yzym-mascot-motion';
Page(watchSubmissionAvailability(enhancePage('me', {
  data: { catalogTotals: null, totalsError: false, clientVersion: config.clientVersion, demo: config.mode === 'demo', user: null, accountCode: '', roleLabel: '校园观察者', isVolunteer: false, loggingIn: false, authError: '', avatarFailed: false,
    mascotMotionEnabled: true, photoMotionEnabled: true, mascotPlaying: false, mascotGreeting: false, pendingReviewCount: 0,
    avatarPath: '', profileOpen: false, profilePreparing: false, profileReady: false, profileNickname: '', profileAvatarPath: '', profileRemoveAvatar: false,
    profileRankingConsent: false, profileVersion: 0, profileError: '', savingProfile: false, participation: [
    { title: '投稿领猫粮', icon: '/assets/ip/me/cat-food.png', url: routes.food_campaign },
    { title: '校园贡献榜', icon: '/assets/ip/me/leaderboard.png', url: routes.leaderboard },
    { title: '志愿者申请', icon: '/assets/ip/me/volunteer.png', url: routes.volunteer_apply },
    { title: '意见反馈', icon: '/assets/ip/me/feedback.png', url: routes.feedback },
    { title: '开发团队', icon: '/assets/ip/me/team.png', url: routes.community_info + '?type=team' },
    { title: '关于', icon: '/assets/ip/me/about.png', url: routes.about }
  ] },
  onLoad() {
    this._alive = true;
    this._profileGeneration = 0;
    this._avatarGeneration = 0;
    this._reviewCountGeneration = 0;
    try {
      if (wx.getStorageSync('yzym-album-motion') === false) this.setData({ photoMotionEnabled: false });
      if (wx.getStorageSync(mascotMotionKey) === false) this.setData({ mascotMotionEnabled: false });
    } catch (_) { /* 本机设置读取失败时使用默认值。 */ }
  },
  onShow() {
    this._visible = true;
    this.updateMascotPlaying();
    this.loadSupportEntry();
    this.loadCatalogTotals();
    if (this.data.profileOpen) { if (wx.hideTabBar) wx.hideTabBar({ animation: false }); return; }
    const user = getApp().globalData.user;
    this.applyUser(user);
    // 首次进入也自动连接；与启动中的请求合并，仍从云端核对权限变化。
    if (!this.data.demo && !this.data.loggingIn) return this.login();
  },
  async loadCatalogTotals() {
    const request = this._totalsRequest = {};
    this.setData({ totalsError: false });
    try {
      const totals = this.data.demo
        ? { photos: 0, notes: 0, cats: require('../../services/demo-data').cats.length }
        : await require('../../services/cloud').call('publicData', { action: 'catalogTotals' });
      if (!['photos', 'notes', 'cats'].every(key => Number.isSafeInteger(totals[key]) && totals[key] >= 0)) throw new Error('统计数据无效');
      if (this._alive && this._visible && request === this._totalsRequest) this.setData({ catalogTotals: totals });
    } catch (_) {
      if (this._alive && this._visible && request === this._totalsRequest) this.setData({ totalsError: true });
    }
  },
  async loadSupportEntry() {
    const generation = this._supportGeneration = (this._supportGeneration || 0) + 1;
    this.setData({ participation: this.data.participation.filter(item => item.key !== 'support') });
    try {
      const result = await require('../../services/cloud').call('publicData', { action: 'siteInformation', section: 'supportSettings' });
      if (!this._visible || this._alive === false || generation !== this._supportGeneration || result.content.supportEnabled !== true) return;
      const participation = this.data.participation.slice();
      participation.splice(participation.length - 1, 0, { key: 'support', title: '投喂罐头', icon: '/assets/ip/me/can.png', url: routes.community_info + '?type=support' });
      this.setData({ participation });
    } catch (_) { /* 读取失败时保持入口关闭，下次进入重新核对。 */ }
  },
  onReady() {
    if (typeof this.createIntersectionObserver !== 'function') return;
    this._mascotObserver = this.createIntersectionObserver({ thresholds: [0, .2], nativeMode: true });
    this._mascotObserver.relativeToViewport().observe('.mascot-trigger', entry => {
      this._mascotInView = entry.intersectionRatio > 0;
      this.updateMascotPlaying();
    });
  },
  onHide() {
    this._visible = false;
    this._supportGeneration = (this._supportGeneration || 0) + 1;
    this._reviewCountGeneration++;
    if (this.data.pendingReviewCount) this.setData({ pendingReviewCount: 0 });
    this.updateMascotPlaying();
  },
  onUnload() {
    this._alive = false;
    this._visible = false;
    this._profileGeneration++;
    this._avatarGeneration++;
    if (this._mascotTimer) clearTimeout(this._mascotTimer);
    if (this._mascotObserver) this._mascotObserver.disconnect();
    if (wx.showTabBar) wx.showTabBar({ animation: false });
  },
  updateMascotPlaying() {
    const mascotPlaying = !!(this._visible && this._mascotInView !== false && this.data.mascotMotionEnabled && !this.data.profileOpen);
    if (mascotPlaying !== this.data.mascotPlaying) this.setData({ mascotPlaying });
    if (!mascotPlaying) this.stopMascotGreeting();
  },
  stopMascotGreeting() {
    if (this._mascotTimer) clearTimeout(this._mascotTimer);
    this._mascotTimer = null;
    if (this.data.mascotGreeting) this.setData({ mascotGreeting: false });
  },
  togglePhotoMotion() {
    const photoMotionEnabled = !this.data.photoMotionEnabled;
    try {
      wx.setStorageSync('yzym-album-motion', photoMotionEnabled);
      this.setData({ photoMotionEnabled });
    } catch (_) { wx.showToast({ title: '设置未保存，请重试', icon: 'none' }); }
  },
  toggleMascotMotion() {
    const mascotMotionEnabled = !this.data.mascotMotionEnabled;
    this.setData({ mascotMotionEnabled });
    try { wx.setStorageSync(mascotMotionKey, mascotMotionEnabled); } catch (_) { /* 当前页面仍可控制动画。 */ }
    this.updateMascotPlaying();
  },
  greetMascot() {
    wx.showToast({ title: '喵，今天也见到你啦。', icon: 'none' });
    if (!this.data.mascotPlaying || this.data.mascotGreeting) return;
    this.setData({ mascotGreeting: true });
    this._mascotTimer = setTimeout(() => this.stopMascotGreeting(), 740);
  },
  applyUser(user) {
    const previous = this.data.user;
    const sameAccount = user && previous && user.userId === previous.userId;
    const sameAvatar = sameAccount && user.avatarFileId === previous.avatarFileId;
    const sameRole = sameAccount && user.role === previous.role;
    if (!sameRole) this._reviewCountGeneration++;
    this.setData({ user, accountCode: user && /^u_[a-f0-9]{64}$/.test(user.userId || '') ? user.userId.slice(-6) : '', roleLabel: user ? (roleLabels[user.role] || '普通用户') : '校园观察者', isVolunteer: !!user && (user.role === 'volunteer' || user.role === 'super_volunteer'), avatarFailed: false, avatarPath: sameAvatar ? this.data.avatarPath : '', pendingReviewCount: sameRole ? this.data.pendingReviewCount : 0 });
    this.loadAvatar(user);
  },
  async loadAvatar(user) {
    const generation = this._avatarGeneration = (this._avatarGeneration || 0) + 1;
    if (!user || !user.avatarFileId) { if (this._profileServiceUsed) require('../../services/profile').clearAvatar().catch(() => {}); return; }
    this._profileServiceUsed = true;
    try {
      const path = await require('../../services/profile').avatarPath(user);
      if (this._alive !== false && generation === this._avatarGeneration && this.data.user && this.data.user.avatarFileId === user.avatarFileId) this.setData({ avatarPath: path, avatarFailed: false });
    } catch (_) { if (this._alive !== false && generation === this._avatarGeneration) this.setData({ avatarPath: '', avatarFailed: true }); }
  },
  async login() {
    if (this.data.loggingIn) return;
    this.setData({ loggingIn: true, authError: '', isVolunteer: false, pendingReviewCount: 0 });
    try { const user = await auth.login(); if (this._alive !== false) this.applyUser(user); }
    catch (error) { if (this._alive !== false) { getApp().globalData.user = null; this.applyUser(null); this.setData({ authError: '微信身份暂时没有连上，请稍后重试。' }); } }
    finally { if (this._alive !== false) this.setData({ loggingIn: false }); }
    if (this._visible && this.data.isVolunteer && !this.data.demo) this.loadPendingReviews();
    const state = getApp().globalData;
    if (this._visible && state.setupProfileFor && this.data.user) {
      const requestedId = state.setupProfileFor;
      delete state.setupProfileFor;
      if (requestedId === this.data.user.userId && !this.data.profileOpen) return this.openProfile();
    }
  },
  async loadPendingReviews() {
    const generation = ++this._reviewCountGeneration;
    const userId = this.data.user.userId;
    try {
      const counts = await require('../../services/review').queueCounts();
      if (!this._visible || generation !== this._reviewCountGeneration || !this.data.isVolunteer || userId !== this.data.user.userId) return;
      const values = Object.values(counts);
      // null 代表某个有权限的队列读取失败，避免把部分待审数显示成总数。
      if (!values.every(count => Number.isSafeInteger(count) && count >= 0)) return;
      const total = values.reduce((sum, count) => sum + count, 0);
      if (Number.isSafeInteger(total)) this.setData({ pendingReviewCount: total });
    } catch (_) {
      // 待读数暂不可用时，中心入口仍可打开。
    }
  },
  async openProfile() {
    if (this.data.demo || this.data.loggingIn || this.data.savingProfile || !this.data.user) return;
    const generation = this._profileGeneration = (this._profileGeneration || 0) + 1;
    this._profileAvatarSessionId = ''; this._profilePayload = ''; this._profileRequestKey = '';
    this.setData({ profileOpen: true, profilePreparing: true, profileReady: false, profileNickname: this.data.user.nickname || '',
      profileAvatarPath: '', profileRemoveAvatar: false, profileError: '', profileRankingConsent: false });
    this.updateMascotPlaying();
    if (wx.hideTabBar) wx.hideTabBar({ animation: false });
    try {
      const user = await require('../../services/profile').getProfile();
      if (this._alive === false || generation !== this._profileGeneration || !this.data.profileOpen) return;
      getApp().globalData.user = user; this.applyUser(user);
      this.setData({ profileNickname: user.nickname, profileVersion: user.profileVersion, profileRankingConsent: user.rankingConsent === true, profileReady: true });
    } catch (error) { if (this._alive !== false && generation === this._profileGeneration) this.setData({ profileError: error.message || '个人资料暂时无法读取，请稍后重试' }); }
    finally { if (this._alive !== false && generation === this._profileGeneration) this.setData({ profilePreparing: false }); }
  },
  closeProfile() {
    if (this.data.savingProfile) return;
    this._profileGeneration = (this._profileGeneration || 0) + 1;
    this._profileAvatarSessionId = ''; this._profilePayload = ''; this._profileRequestKey = '';
    this.setData({ profileOpen: false, profileAvatarPath: '', profileError: '', profileReady: false, profilePreparing: false });
    this.updateMascotPlaying();
    if (wx.showTabBar) wx.showTabBar({ animation: false });
  },
  profileNicknameChange(event) { if (!this.data.savingProfile) this.setData({ profileNickname: event.detail.value }); },
  chooseProfileAvatar(event) {
    if (this.data.savingProfile || this.data.profilePreparing || !this.data.profileReady) return;
    if (typeof event.detail.filePath !== 'string' || !event.detail.filePath) return;
    this._profileAvatarSessionId = '';
    this.setData({ profileAvatarPath: event.detail.filePath, profileRemoveAvatar: false, profileError: '' });
  },
  profileAvatarError() { if (!this.data.savingProfile) this.setData({ profileError: '头像未选择成功，请重新选择或使用默认头像' }); },
  resetProfileAvatar() { if (!this.data.savingProfile) { this._profileAvatarSessionId = ''; this.setData({ profileAvatarPath: '', profileRemoveAvatar: true, profileError: '' }); } },
  async saveProfile(event) {
    if (this.data.savingProfile || this.data.profilePreparing || !this.data.profileReady || !this.data.profileOpen) return;
    const nickname = String(event && event.detail && event.detail.nickname !== undefined ? event.detail.nickname : this.data.profileNickname).trim();
    if (!nickname || nickname.length > 30 || /[\u0000-\u001f\u007f]/.test(nickname)) { this.setData({ profileError: '请填写 1–30 字昵称，不包含换行或控制字符' }); return; }
    const generation = this._profileGeneration;
    this.setData({ savingProfile: true, profileError: '', profileNickname: nickname });
    const service = require('../../services/profile'); this._profileServiceUsed = true;
    try {
      if (this.data.profileAvatarPath && !this._profileAvatarSessionId && !this.data.profileRemoveAvatar) {
        const uploaded = await service.uploadAvatar(this.data.profileAvatarPath);
        if (this._alive === false || generation !== this._profileGeneration) return;
        this._profileAvatarSessionId = uploaded.uploadSessionId;
      }
      const payload = { nickname, avatarUploadSessionId: this._profileAvatarSessionId, removeAvatar: this.data.profileRemoveAvatar, expectedVersion: this.data.profileVersion };
      const fingerprint = JSON.stringify(payload);
      if (fingerprint !== this._profilePayload) { this._profilePayload = fingerprint; this._profileRequestKey = require('../../utils/submission-draft').requestKey(); }
      const user = await service.saveProfile(Object.assign({}, payload, { requestKey: this._profileRequestKey }));
      if (this._alive === false || generation !== this._profileGeneration) return;
      this.applyUser(user);
      this.setData({ savingProfile: false }); this.closeProfile();
      if (wx.showToast) wx.showToast({ title: '资料已保存', icon: 'success' });
    } catch (error) {
      if (this._alive !== false && generation === this._profileGeneration) {
        if (['UPLOAD_EXPIRED', 'UPLOAD_ALREADY_USED', 'UPLOAD_NOT_READY'].includes(error.code)) this._profileAvatarSessionId = '';
        this.setData({ profileError: error.message || '保存失败，已保留本次填写，请重试' });
      }
    } finally { if (this._alive !== false && generation === this._profileGeneration) this.setData({ savingProfile: false }); }
  },
  avatarError() { this.setData({ avatarFailed: true }); },
  openSubmission() { return navigate(routes.submission_entry); },
  openFavorites() { return navigate(routes.my_favorites); },
  openRecord() { return navigate(routes.my_uploads); },
  openClub(event) {
    const url = event.currentTarget.dataset.url;
    if (this.data.participation.some(item => item.url === url)) navigate(url);
  },
  volunteerCenter() { if (this.data.isVolunteer && !this.data.loggingIn) navigate(routes.volunteer_center); }
}, wx)));
