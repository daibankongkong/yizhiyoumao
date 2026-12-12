const review = require('../../services/review');
const routes = require('../../config/routes');
const { navigate } = require('../../utils/navigation');
const { errorText } = require('../../utils/submission-draft');
const reviewReturn = require('../../utils/review-return');
const cloud = require('../../services/cloud');
const PRIVATE_ERRORS = ['FORBIDDEN', 'PERMISSION_DENIED', 'USER_DISABLED', 'UNAUTHORIZED', 'VOLUNTEER_REQUIRED', 'ACCOUNT_UNAVAILABLE', 'IDENTITY_MISMATCH', 'PROFILE_REQUIRED'];
const SETTINGS = {
  support: {
    label: '投喂罐头',
    read: { action: 'getSiteInformation', section: 'supportSettings' },
    write: enabled => ({ action: 'saveSiteInformation', section: 'supportSettings', content: { supportEnabled: enabled } }),
    enabled: result => result.content.supportEnabled === true
  },
  submission: {
    label: '投稿',
    read: { action: 'getSubmissionSettings' },
    write: enabled => ({ action: 'saveSubmissionSettings', enabled }),
    enabled: result => result.enabled
  }
};
function settingData(key, values) {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [key + name, value]));
}
const QUEUE_ICONS = {
  photos: 'me/upload.png', newCats: 'menu/reviews-v1.png', observations: 'menu/feedback-v1.png',
  feedback: 'me/feedback.png', applications: 'me/volunteer.png', volunteers: 'me/volunteer-heart.png'
};
const QUEUE_TITLES = { photos: '照片审核', newCats: '新猫线索', observations: '便利贴', feedback: '意见反馈', applications: '志愿者申请', volunteers: '志愿者名单' };
const TOOLS = [
  { key: 'foodCampaign', title: '活动管理', note: '投稿领猫粮 · 内容与展示', url: routes.food_campaign_manage, flag: 'canEditFoodCampaign', group: '公告与支持' },
  { key: 'cats', title: '档案维护', note: '资料与封面', url: routes.cat_maintain, flag: 'canEditCat', group: '资料与记录' },
  { key: 'locations', title: '区域维护', note: '地点与地图标记', url: routes.location_maintain, flag: 'canEditLocation', group: '资料与记录' },
  { key: 'timeline', title: '时间线维护', note: '补充客观事件', url: routes.timeline_maintain, flag: 'canEditTimeline', group: '资料与记录' },
  { key: 'content', title: '公开内容维护', note: '照片归属与记录撤回', url: routes.content_maintain, flag: 'canMaintainContent', group: '资料与记录' },
  { key: 'publish', title: '发布公告', note: '文字与照片', url: routes.announcement_publish, flag: 'canPublishAnnouncement', group: '公告与支持' },
  { key: 'announcements', title: '公告管理', note: '编辑与撤回', url: routes.announcement_manage, flag: 'canPublishAnnouncement', group: '公告与支持' },
  { key: 'storage', title: '存储维护', note: '登记文件核对', url: routes.storage_maintain, flag: 'canMaintainStorage', group: '公告与支持' }
];
function access(capability) {
  const p = capability.permissions, superVolunteer = capability.role === 'super_volunteer';
  return { canManageSupport: superVolunteer, canEditFoodCampaign: ['volunteer', 'super_volunteer'].includes(capability.role), canEditCat: p.includes('cat.edit'), canEditLocation: p.includes('location.edit'), canEditTimeline: p.includes('timeline.edit'), canMaintainContent: p.includes('photo.review') || p.includes('observation.review'), canPublishAnnouncement: superVolunteer && p.includes('announcement.publish'), canMaintainStorage: superVolunteer };
}
Page({
  data: { allowed: false, role: '', loading: true, section: 'review', workspaceTabs: [], tabs: [], type: '', queueTitle: '', records: [], nextCursor: '', loadingQueue: false, loadingMore: false, openingId: '', queueError: '', error: '', success: '', toolGroups: [], restoreNotice: '', canManageSupport: false, supportEnabled: false, supportReady: false, supportLoading: false, supportSaving: false, supportError: '', submissionEnabled: false, submissionReady: false, submissionLoading: false, submissionSaving: false, submissionError: '' },
  onLoad(options = {}) { this._alive = true; this._visible = true; this._capGeneration = 0; this._queueGeneration = 0; this._shown = false; this._loadedPages = 0; this._restoreDepth = 1; this._positions = {review: 0, tools: 0}; this._requestedType = options.type || ''; this._settingVersions = {}; this._settingRequests = {}; },
  onShow() { this._visible = true; const resume = this._shown; this._shown = true; const result = reviewReturn.take(); if (result) this.setData({ success: result.message }); return this.loadCapabilities({resume}); },
  onHide() { this._visible = false; this._capGeneration++; this._queueGeneration++; this._restoreDepth = Math.max(1, this._loadedPages || this._restoreDepth); this._queueLoaded = false; this.setData({ tabs: this.data.tabs.map(tab => Object.assign({}, tab, { countLabel: tab.value === 'volunteers' ? '' : '待更新' })), records: [], nextCursor: '', openingId: '', loadingQueue: false, loadingMore: false }); },
  onUnload() { this._alive = false; this._visible = false; this._capGeneration++; this._queueGeneration++; },
  onPageScroll(event) { if (this._visible && !this.data.loading && !this.data.loadingQueue) this._positions[this.data.section] = event.scrollTop || 0; },
  async onPullDownRefresh() { this._positions[this.data.section] = 0; this._restoreDepth = 1; try { await this.loadCapabilities(); } finally { wx.stopPullDownRefresh(); } },
  position(top) { const move = () => { if (this._alive && this._visible && wx.pageScrollTo) wx.pageScrollTo({scrollTop: top, duration: 0, fail() {}}); }; if (wx.nextTick) wx.nextTick(move); else move(); },
  deny(error) { this._queueGeneration++; this.setData({ allowed: false, loading: false, loadingQueue: false, loadingMore: false, records: [], nextCursor: '', tabs: [], workspaceTabs: [], toolGroups: [], openingId: '', error: errorText(error) }); },
  async loadCapabilities(options = {}) {
    const generation = ++this._capGeneration; this._queueGeneration++; this._queueLoaded = false; this.setData({ loading: true, allowed: false, error: '', queueError: '' });
    try {
      const capability = await review.capabilities();
      if (!this._alive || !this._visible || generation !== this._capGeneration) return;
      if (!['volunteer', 'super_volunteer'].includes(capability.role)) throw Object.assign(new Error('需要志愿者权限'), {code:'FORBIDDEN'});
      const tabs = review.allowedQueues(capability).map(tab => Object.assign({}, tab, { icon: '/assets/ip/' + QUEUE_ICONS[tab.value], countLabel: tab.value === 'volunteers' ? '' : '待更新' })), flags = access(capability);
      const toolGroups = ['资料与记录', '公告与支持'].map(title => ({title, items: TOOLS.filter(tool => tool.group === title && flags[tool.flag])})).filter(group => group.items.length);
      const workspaceTabs = []; if (tabs.length) workspaceTabs.push({value:'review',label:'审核待办'}); if (toolGroups.length) workspaceTabs.push({value:'tools',label:'维护工具'});
      const preferred = this.data.type || this._requestedType, type = tabs.some(tab => tab.value === preferred) ? preferred : tabs.length ? tabs[0].value : '';
      const section = workspaceTabs.some(tab => tab.value === this.data.section) ? this.data.section : workspaceTabs.length ? workspaceTabs[0].value : 'review';
      this.setData(Object.assign({ allowed: true, role: capability.role, tabs, type, queueTitle: QUEUE_TITLES[type] || '', toolGroups, workspaceTabs, section, records: [], nextCursor: '', loading: false }, flags));
      const countsReady = this.loadCounts(generation);
      if (flags.canManageSupport) {
        this.loadSetting('support', generation);
        this.loadSetting('submission', generation);
      }
      if (section === 'review' && type) {
        const queueReady = this.loadQueue(false, {depth: options.resume ? this._restoreDepth : 1, scroll: this._positions.review});
        if (!preferred) {
          const queueGeneration = this._queueGeneration;
          Promise.all([queueReady, countsReady]).then(() => {
            if (!this._alive || !this._visible || !this.data.allowed || this.data.section !== 'review' ||
                generation !== this._capGeneration || queueGeneration !== this._queueGeneration ||
                this.data.records.length || this.data.nextCursor || this.data.queueError) return;
            const pending = this.data.tabs.find(tab => tab.value !== type && Number(tab.countLabel) > 0);
            if (pending) return this.changeTab({ detail: { value: pending.value } });
          });
        }
        await queueReady;
      }
      else this.position(this._positions.tools);
    } catch (error) { if (this._alive && generation === this._capGeneration) this.deny(error); }
    finally { if (this._alive && generation === this._capGeneration) this.setData({loading:false}); }
  },
  async loadCounts(generation) {
    try {
      const counts = await review.queueCounts();
      if (!this._alive || !this._visible || generation !== this._capGeneration || !this.data.allowed) return;
      this.setData({ tabs: this.data.tabs.map(tab => Object.assign({}, tab, { countLabel: tab.value === 'volunteers' ? '' : Number.isSafeInteger(counts[tab.value]) && counts[tab.value] >= 0 ? String(counts[tab.value]) : '待更新' })) });
    } catch (error) {
      if (this._alive && this._visible && generation === this._capGeneration && PRIVATE_ERRORS.includes(error.code)) this.deny(error);
    }
  },
  canManageSettings(generation = this._capGeneration) {
    return this._alive && this._visible && generation === this._capGeneration && this.data.allowed && this.data.role === 'super_volunteer';
  },
  async loadSetting(key, generation = this._capGeneration) {
    if (!this.canManageSettings(generation)) return;
    const setting = SETTINGS[key];
    this.setData(settingData(key, { Loading: true, Ready: false, Error: '' }));
    try {
      if (this._settingRequests[key]) await this._settingRequests[key];
      if (!this.canManageSettings(generation)) return;
      const result = await cloud.call('volunteerGateway', setting.read);
      if (!this.canManageSettings(generation)) return;
      const enabled = setting.enabled(result);
      if (!Number.isSafeInteger(result.version) || typeof enabled !== 'boolean') throw new Error('开关状态暂时无法确认');
      this._settingVersions[key] = result.version;
      this.setData(settingData(key, { Enabled: enabled, Ready: true }));
    } catch (error) {
      if (this.canManageSettings(generation)) {
        if (PRIVATE_ERRORS.includes(error.code)) this.deny(error);
        else this.setData(settingData(key, { Error: error.message || '开关读取失败，请重试' }));
      }
    } finally {
      if (this._alive && generation === this._capGeneration) this.setData(settingData(key, { Loading: false }));
    }
  },
  async toggleSetting(key, event) {
    if (!this.canManageSettings() || !this.data[key + 'Ready'] || this.data[key + 'Loading'] || this.data[key + 'Saving']) return;
    const setting = SETTINGS[key];
    const enabled = event.detail.value === true;
    const generation = this._capGeneration;
    this.setData(settingData(key, { Saving: true, Error: '' }));
    try {
      const request = cloud.call('volunteerGateway', { ...setting.write(enabled), expectedVersion: this._settingVersions[key] });
      this._settingRequests[key] = request.catch(() => {});
      const result = await request;
      if (!this.canManageSettings(generation)) return;
      const saved = setting.enabled(result);
      if (!Number.isSafeInteger(result.version) || typeof saved !== 'boolean') throw new Error('开关状态暂时无法确认');
      this._settingVersions[key] = result.version;
      this.setData(settingData(key, { Enabled: saved }));
      wx.showToast({ title: setting.label + (saved ? '已开启' : '已关闭'), icon: 'success' });
    } catch (error) {
      if (this.canManageSettings(generation)) {
        if (PRIVATE_ERRORS.includes(error.code)) this.deny(error);
        else this.setData(settingData(key, { Enabled: this.data[key + 'Enabled'], Ready: false, Error: (error.message || '保存结果待确认') + '，请重新读取开关状态。' }));
      }
    } finally {
      delete this._settingRequests[key];
      if (this._alive) this.setData(settingData(key, { Saving: false }));
    }
  },
  toggleSupport(event) { return this.toggleSetting('support', event); },
  toggleSubmission(event) { return this.toggleSetting('submission', event); },
  retrySupport() { return this.loadSetting('support'); },
  retrySubmission() { return this.loadSetting('submission'); },
  editSupport() { if (this.data.allowed && this.data.canManageSupport) return navigate(routes.community_info + '?type=support'); },
  canUse(type) { return this.data.allowed && this.data.tabs.some(tab => tab.value === type); },
  async loadQueue(append, options = {}) {
    if (!this.canUse(this.data.type) || (append && (this.data.loadingQueue || this.data.loadingMore || !this.data.nextCursor))) return;
    const type = this.data.type, generation = ++this._queueGeneration, depth = append ? 1 : Math.min(Math.max(options.depth || 1, 1), 10);
    this.setData(append ? {loadingMore:true,queueError:''} : {loadingQueue:true,loadingMore:false,records:[],nextCursor:'',queueError:'',restoreNotice: options.depth > 10 ? '列表已更新，较早的记录可以继续加载查看。' : ''});
    try {
      let cursor = append ? this.data.nextCursor : '', records = append ? this.data.records.slice() : [], loaded = append ? this._loadedPages : 0;
      for (let page = 0; page < depth; page++) {
        const result = await review.listQueue(type, cursor || null);
        if (!this._alive || !this._visible || generation !== this._queueGeneration || type !== this.data.type) return;
        records = records.concat(result.items.filter(item => !records.some(row => row.id === item.id))); loaded++;
        const next = result.nextCursor || ''; this._loadedPages = loaded; this.setData({records,nextCursor:next});
        if (!next || next === cursor) { cursor = ''; break; } cursor = next;
      }
      this._loadedPages = loaded; this._restoreDepth = loaded; this._queueLoaded = true;
      this.setData({records,nextCursor:cursor});
    } catch (error) { if (this._alive && generation === this._queueGeneration) { if (PRIVATE_ERRORS.includes(error.code)) this.deny(error); else this.setData({queueError:errorText(error)}); } }
    finally { if (this._alive && generation === this._queueGeneration) { this.setData({loadingQueue:false,loadingMore:false}); if (!append && this.data.section === 'review') this.position(options.scroll || 0); } }
  },
  changeTab(event) {
    const type = event.detail && event.detail.value !== undefined ? event.detail.value : event.currentTarget.dataset.type;
    if (type === this.data.type || !this.canUse(type) || this.data.openingId) return;
    this._restoreDepth = 1; this._positions.review = 0; this._queueLoaded = false; this.setData({type,queueTitle:QUEUE_TITLES[type],success:''}); return this.loadQueue(false);
  },
  async changeSection(event) {
    const section = event.detail.value;
    if (section === this.data.section || !this.data.allowed || !this.data.workspaceTabs.some(tab => tab.value === section)) return;
    this.setData({section});
    if (section === 'review' && !this._queueLoaded && !this.data.loadingQueue) return this.loadQueue(false, {depth:this._restoreDepth,scroll:this._positions.review});
    this.position(this._positions[section]);
  },
  onReachBottom() {
    if (this._visible && this.data.section === 'review' && !this.data.queueError && !this.data.openingId) return this.more();
  },
  more() { return this.loadQueue(true); },
  refreshQueue() {
    if (!this.canUse(this.data.type) || this.data.loadingQueue || this.data.loadingMore || this.data.openingId) return;
    this.loadCounts(this._capGeneration);
    return this.loadQueue(false, { depth: this._restoreDepth, scroll: this._positions.review });
  },
  refresh() { return this.loadCapabilities({resume:true}); },
  retryQueue() { if (this.data.nextCursor) return this.more(); return this.loadQueue(false, {depth:this._restoreDepth,scroll:this._positions.review}); },
  async openReview(event) {
    const id = event.detail && event.detail.id;
    if (!this.canUse(this.data.type) || this.data.openingId || !this.data.records.some(row => row.id === id)) return;
    this.setData({openingId:id});
    try { return await navigate(routes.review_detail + '?type=' + this.data.type + '&id=' + encodeURIComponent(id)); }
    finally { if (this._alive) this.setData({openingId:''}); }
  },
  openTool(event) { const tool = TOOLS.find(item => item.key === event.currentTarget.dataset.key); if (this.data.allowed && tool && this.data[tool.flag]) return navigate(tool.url); },
  openGuide() { return navigate(routes.volunteer_guide); },
  backToMe() { return navigate(routes.me); }
});
