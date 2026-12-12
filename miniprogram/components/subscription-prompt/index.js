const notifications = require('../../services/notifications');
const { requestKey, errorText } = require('../../utils/submission-draft');
Component({
  properties: {
    channel: { type: String, value: 'reviewResult' },
    switchMode: { type: Boolean, value: false },
    recordType: { type: String, value: '' },
    recordId: { type: String, value: '' }
  },
  data: { loading: true, enabled: false, subscribed: false, switchChecked: false, busy: false, templateId: '', title: '', note: '', error: '', retryGrant: false },
  observers: { 'channel,recordType,recordId': function() { if (this._alive) this.load(); } },
  lifetimes: {
    attached() { this._alive = true; this._generation = 0; this.load(); },
    detached() { this._alive = false; this._generation += 1; }
  },
  methods: {
    context() { return { channel: this.data.channel, recordType: this.data.recordType, recordId: this.data.recordId }; },
    async load() {
      const generation = ++this._generation, context = this.context(), queue = context.channel === 'reviewQueue';
      this._pendingGrant = null;
      this._pendingCancel = null;
      this.setData({ loading: true, busy: false, enabled: false, subscribed: false, switchChecked: false, retryGrant: false, error: '', title: queue ? '新投稿提醒' : '审核结果提醒',
        note: queue ? '每次授权可接收 1 条待审核提醒，仅提醒你有权限处理的记录。' : '自愿订阅本条记录的审核结果，通过或未通过都会提醒。每次授权可接收 1 条。' });
      if (!queue && !context.recordId) { this.setData({ loading: false, note: '可在“我的”查看审核进度。' }); return; }
      try {
        const result = await notifications.capabilities(context);
        if (!this._alive || generation !== this._generation) return;
        this.setData({ enabled: !!result.enabled, templateId: result.templateId || '', subscribed: !!result.subscribed, switchChecked: !!result.subscribed,
          note: !result.enabled ? (queue ? '消息提醒暂未开放，可在志愿者中心查看待审核记录。' : '消息提醒暂未开放，可在“我的”查看审核进度。') : this.data.note });
      } catch (_) {
        if (this._alive && generation === this._generation) this.setData({ error: '消息提醒暂时未连接，投稿和审核记录已保留。' });
      } finally { if (this._alive && generation === this._generation) this.setData({ loading: false }); }
    },
    // Keep the native thumb aligned with confirmed server state, including when
    // the user dismisses WeChat's authorization sheet or registration fails.
    syncSwitch(event) {
      this.setData({switchChecked:!!event.detail.value});
      this.setData({switchChecked:this.data.subscribed});
    },
    toggleSubscription() {
      if (this.data.loading || this.data.busy) return;
      if (!this.data.subscribed) return this.subscribe();
      return this.unsubscribe();
    },
    async unsubscribe() {
      if (this.data.channel !== 'reviewQueue' || this.data.busy || this.data.loading || !this.data.subscribed) return;
      const generation = this._generation;
      const payload = this._pendingCancel || {channel:'reviewQueue',requestKey:requestKey()};
      this._pendingCancel = payload;
      this.setData({busy:true,error:''});
      try {
        const result = await notifications.cancelQueueSubscription(payload);
        if (!result || result.cancelled !== true || typeof result.subscribed !== 'boolean') throw new Error('关闭结果尚未确认');
        if (!this._alive || generation !== this._generation) return;
        this._pendingCancel = null;
        this.setData({busy:false,subscribed:result.subscribed,switchChecked:result.subscribed,error:'',note:result.subscribed ? '订阅状态已更新，仍有未使用的提醒授权。' : '已关闭未发送的提醒。正在发送的消息可能仍会送达；再次开启需重新授权。'});
      } catch (_) {
        if (this._alive && generation === this._generation) this.setData({busy:false,switchChecked:this.data.subscribed,error:'关闭结果尚未确认，请再次点击开关核对原操作。'});
      }
    },
    subscribe() {
      if (this.data.loading || this.data.busy || !this.data.enabled || this.data.subscribed) return;
      const generation = this._generation;
      this.setData({ busy: true, error: '' });
      if (this._pendingGrant) return this.register(this._pendingGrant, generation);
      const payload = Object.assign({}, this.context(), { templateId: this.data.templateId, accepted: true, requestKey: requestKey() });
      // authorize 在这个点击事件中同步打开微信授权窗口。
      return notifications.authorize(payload.templateId).then(accepted => {
        if (!accepted) {
          if (this._alive && generation === this._generation) this.setData({ busy: false, switchChecked:false, note: '本次未订阅。你仍可在小程序中查看审核进度。' });
          return;
        }
        if (generation === this._generation) this._pendingGrant = payload;
        return this.register(payload, generation);
      }).catch(error => {
        if (this._alive && generation === this._generation) this.setData({ busy: false, error: errorText(error) });
      });
    },
    async register(payload, generation) {
      try {
        const result = await notifications.recordSubscription(payload);
        if (!result || result.accepted !== true) throw new Error('订阅登记尚未确认，请重试登记');
        if (!this._alive || generation !== this._generation) return;
        this._pendingGrant = null;
        const subscribed = typeof result.subscribed === 'boolean' ? result.subscribed : true;
        this.setData({ busy: false, subscribed, switchChecked:subscribed, retryGrant: false, error: '', note: !subscribed ? '授权已登记，当前没有未使用的提醒次数，可再次开启订阅。' : this.data.channel === 'reviewQueue' ? '已订阅一次。收到 1 条提醒后，需要再次开启订阅。' : '已记录本次授权，审核结果将通过微信服务通知提醒。' });
      } catch (_) {
        if (this._alive && generation === this._generation) this.setData({ busy: false, retryGrant: true, error: '微信授权已完成，登记结果尚未确认。请重试登记，无需重复授权。' });
      }
    }
  }
});
