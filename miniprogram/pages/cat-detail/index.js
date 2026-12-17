const { watchSubmissionAvailability } = require('../../utils/submission-availability');
const config = require('../../config/env');
const catalog = require('../../services/catalog');
const { createManualView } = require('../../utils/public-view');
const routes = require('../../config/routes');
const { navigate, back } = require('../../utils/navigation');
const { previewPublicImage } = require('../../services/images');
const tabs = [{ label: '档案', value: 'profile' }, { label: '成长足迹', value: 'timeline' }, { label: '相册', value: 'album' }];
Page(watchSubmissionAvailability({
  data: {
    demo: config.mode === 'demo', cat: null, loading: true, error: '', imageFailed: false,
    activeTab: 'profile', tabs, factsOpen: false, navigationTop: 44, navigationHeight: 32, navigationBottom: 88,
    headerPinned: false, refreshing: false, archiveScrollTop: 0, coverHeight: 300, coverOffset: 286, coverFrameStyle: '',
    albumModes: [{ label: '按月份', value: 'timeline' }, { label: '全部照片', value: 'album' }]
  },
  onLoad(options) {
    this._visible = true;
    const windowInfo = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : { windowWidth: 375 };
    this._coverWidth = windowInfo.windowWidth || 375;
    const coverOffset = Math.round((windowInfo.screenHeight || windowInfo.windowHeight || 812) / 3);
    this.setData({ coverOffset, coverHeight: coverOffset + Math.round(this._coverWidth * 28 / 750) });
    if (typeof wx.getMenuButtonBoundingClientRect === 'function') {
      const menu = wx.getMenuButtonBoundingClientRect();
      if (menu && menu.top > 0 && menu.height > 0) {
        this.setData({ navigationTop: menu.top, navigationHeight: menu.height, navigationBottom: menu.bottom + 8 });
      }
    }
    this._headerThreshold = this.data.coverOffset - this.data.navigationBottom;
    this._view = createManualView();
    this._catId = options.id || '';
    if (options.tab === 'observations') {
      return navigate(routes.cat_notes + '?id=' + encodeURIComponent(this._catId), { replace: true });
    }
    const requestedTab = options.tab || 'profile';
    this.setData({ activeTab: tabs.some(tab => tab.value === requestedTab) ? requestedTab : 'profile' });
    return this.loadCat();
  },
  onShow() { this._visible = true; this.restoreTitle(); if (this._shown && !this._pending && !(this._view && this._view.fresh())) return this.loadCat(); this._shown = true; },
  scrollArchive(event) {
    this._archiveScrollTop = Math.max(0, event.detail.scrollTop);
    this.onPageScroll({ scrollTop: this._archiveScrollTop });
  },
  onPageScroll(event) {
    const headerPinned = event.scrollTop >= this._headerThreshold;
    if (headerPinned !== this.data.headerPinned) this.setData({ headerPinned });
  },
  clearCat() { this._loaded = false; this.setData({ cat: null }); },

  onHide() { this._visible = false; this._requestId = (this._requestId || 0) + 1; this._pending = false; if (this._view && !this._view.fresh()) this.clearCat(); },
  onUnload() { this._visible = false; if (this._view) this._view.dispose(); this._requestId = (this._requestId || 0) + 1; },

  async onPullDownRefresh() { try { await this.loadCat(); } finally { wx.stopPullDownRefresh(); } },
  async loadCat(quiet) {
    if (this._pending) return;
    const requestId = this._requestId = (this._requestId || 0) + 1;

    this._pending = true;
    this.setData({ loading: !this._loaded, error: '' });
    if (!this._catId) { this._pending = false; this.setData({ cat: null, loading: false }); return; }
    try {
      const cat = await catalog.getCat(this._catId);
      if (requestId !== this._requestId) return;
      if (this._view && !this._view.accept(Date.now())) throw new Error('expired');
      this._loaded = true;
      const sameCover = this.data.cat && cat && this.data.cat.coverFileId === cat.coverFileId;
      this.setData({ cat, imageFailed: false, coverFrameStyle: sameCover ? this.data.coverFrameStyle : '' });
      this.restoreTitle();
    } catch (error) { if (requestId === this._requestId) { if (!this._loaded) { if (this._view) this._view.clear(); this.setData({ cat: null, error: '档案暂时无法读取，请稍后再试。' }); } else if (quiet !== true && wx.showToast) wx.showToast({ title: '暂时没能更新，请稍后重试', icon: 'none' }); } }
    finally { if (requestId === this._requestId) { this._pending = false; this.setData({ loading: false }); } }
  },
  async refreshArchive() {
    if (this._pending || this.data.refreshing) return;
    this.setData({ refreshing: true });
    try {
      await this.loadCat(true);
      const records = this.selectComponent && this.selectComponent('#archive-records');
      const community = this.selectComponent && this.selectComponent('#archive-community');
      await Promise.all([records && records.reload(), community && community.loadMine()]);
    } finally { this.setData({ refreshing: false }); }
  },
  toggleFacts() { this.setData({ factsOpen: !this.data.factsOpen }); },
  selectSection(event) {
    const section = event.currentTarget.dataset.section;
    if (section === 'notes') return this.writeNoteWall();
    const value = section === 'profile' ? 'profile' : section === 'album' ? 'timeline' : '';
    if (!value || (value === 'profile' ? this.data.activeTab === 'profile' : this.data.activeTab !== 'profile')) return;
    this.changeTab({ detail: { value } });
    this.setData({ archiveScrollTop: this._archiveScrollTop || 0 }, () => {
      this.setData({ archiveScrollTop: this._headerThreshold });
    });
  },
  writeNote() { if (this.data.cat) return navigate(routes.cat_notes + '?id=' + encodeURIComponent(this.data.cat._id) + '&write=1'); },
  writeNoteWall() { if (this.data.cat) return navigate(routes.cat_notes + '?id=' + encodeURIComponent(this.data.cat._id)); },
  changeTab(event) { if (tabs.some(tab => tab.value === event.detail.value)) { this.setData({ activeTab: event.detail.value }); if (event.detail.value === 'album' && this.data.cat && this.data.cat.latestPhotoApprovedAt) require('../../utils/new-photos').markSeen(this.data.cat); } },
  restoreTitle() {
    if (!this._visible) return;
    if (typeof getCurrentPages === 'function') { const pages = getCurrentPages(); if (pages[pages.length - 1] !== this) return; }
    wx.setNavigationBarTitle({ title: this.data.cat ? this.data.cat.name + ' · 猫咪档案' : '猫咪档案' });
  },
  communitySummary(event) { if (this.data.cat) this.setData({ 'cat.community': event.detail.summary }); },
  onShareAppMessage() { this.restoreTitle(); return { title: this.data.cat ? this.data.cat.name + '的猫咪档案 · 一职有猫' : '一职有猫 · 猫咪档案', path: routes.cat_detail + '?id=' + encodeURIComponent(this._catId) }; },
  coverLoaded(event) {
    if (!this.data.cat || event.currentTarget.dataset.src !== this.data.cat.coverFileId) return;
    const { width, height } = event.detail;
    if (!(width > 0 && height > 0)) return;
    const scale = Math.max(this._coverWidth / width, this.data.coverHeight / height);
    const renderedWidth = Math.ceil(width * scale), renderedHeight = Math.ceil(height * scale);
    const left = Math.round((this._coverWidth - renderedWidth) / 2);
    const top = Math.round((this.data.coverHeight - renderedHeight) * .18);
    this.setData({ coverFrameStyle: 'width:' + renderedWidth + 'px;height:' + renderedHeight + 'px;left:' + left + 'px;top:' + top + 'px;' });
  },
  imageError(event) {
    if (this.data.cat && event.currentTarget.dataset.src === this.data.cat.coverFileId) this.setData({ imageFailed: true });
  },
  async previewCover() {
    if (!this.data.cat || !this.data.cat.coverFileId || this._previewing) return;
    if (this.data.imageFailed) return this.loadCat();
    const requestId = this._requestId; this._previewing = true;
    try { const cat = await catalog.getCat(this._catId); if (requestId !== this._requestId) return; this.setData({ cat }); if (cat && cat.coverFileId) await previewPublicImage(cat.coverFileId); }
    catch (_) { if (requestId === this._requestId) wx.showToast({ title: '封面暂时无法核对，请刷新', icon: 'none' }); } finally { this._previewing = false; }
  },
  upload() { if (this.data.cat) navigate(routes.upload + '?catId=' + encodeURIComponent(this.data.cat._id)); },
  backHome() { navigate(routes.home); },
  goBack() { return back(routes.home); }
}));
