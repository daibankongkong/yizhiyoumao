const auth = require('../../services/auth');
const profile = require('../../services/profile');
const routes = require('../../config/routes');
const { navigate } = require('../../utils/navigation');

Component({
  options: { styleIsolation: 'apply-shared' },
  data: { visible: false },
  lifetimes: {
    attached() { this.checkProfile(); },
    detached() { this._check = null; }
  },
  pageLifetimes: {
    show() { this.checkProfile(); },
    hide() { this._check = null; this.setData({ visible: false }); }
  },
  methods: {
    async checkProfile() {
      const app = getApp();
      if (!app.globalData.cloudReady || this._check) return;
      const check = this._check = {};
      try {
        const user = app.globalData.user || await auth.login(app);
        if (this._check !== check || !user || !user.userId || user.avatarFileId || user.nickname !== '校园观察者') return;
        const key = 'yzym-profile-welcome-' + user.userId;
        if (this._dismissed === key || wx.getStorageSync(key)) return;
        const current = Number.isSafeInteger(user.profileVersion) ? user : await profile.getProfile();
        if (this._check !== check || current.userId !== user.userId || current.profileVersion !== 0 ||
            current.avatarFileId || current.nickname !== '校园观察者') return;
        this._key = key;
        this._userId = user.userId;
        this.setData({ visible: true });
      } catch (_) { /* 资料暂不可用时仍可浏览图鉴。 */ }
      finally { if (this._check === check) this._check = null; }
    },
    dismiss() {
      this._dismissed = this._key;
      try { wx.setStorageSync(this._key, true); } catch (_) { /* 当前首页仍记住选择。 */ }
      this.setData({ visible: false });
    },
    async setup() {
      if (!this.data.visible || this._opening) return;
      const state = getApp().globalData;
      if (!state.user || state.user.userId !== this._userId) return;
      this._opening = true;
      state.setupProfileFor = this._userId;
      try {
        if (await navigate(routes.me)) this.dismiss();
        else delete state.setupProfileFor;
      } finally { this._opening = false; }
    }
  }
});
