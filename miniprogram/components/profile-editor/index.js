Component({
  properties: { visible: Boolean, nickname: String, avatar: String, busy: Boolean, preparing: Boolean, ready: Boolean, error: String, rankingConsent: Boolean },
  methods: {
    hold() {},
    close() { if (!this.data.busy) this.triggerEvent('close'); },
    chooseAvatar(event) {
      if (!this.data.busy && !this.data.preparing && this.data.ready && event.detail.avatarUrl) this.triggerEvent('avatar', { filePath: event.detail.avatarUrl });
    },
    avatarError() { if (!this.data.busy) this.triggerEvent('avatarerror'); },
    input(event) { if (!this.data.busy && !this.data.preparing) this.triggerEvent('nickname', { value: event.detail.value }); },
    reset() { if (!this.data.busy && !this.data.preparing) this.triggerEvent('reset'); },
    submit(event) {
      if (!this.data.busy && !this.data.preparing && this.data.ready) this.triggerEvent('save', { nickname: event.detail.value.nickname });
    }
  }
});
