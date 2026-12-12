const stages = { selecting: '正在打开相册…', checking: '正在检查上传条件…', preparing: '正在准备照片…', creating: '正在连接上传服务…', uploading: '正在上传照片', processing: '照片已传完，正在处理…', complete: '照片已上传，尚未公开' };
Component({
  properties: { journal: Boolean, path: String, busy: Boolean, uploaded: Boolean, optional: Boolean, error: String, stage: String, progress: Number },
  data: { statusText: '照片尚未上传', uploadStep: 0 },
  observers: {
    'busy, uploaded, stage, progress, error'(busy, uploaded, stage, progress, error) {
      const statusText = busy ? (stages[stage] || '正在提交审核…') + (stage === 'uploading' ? ' ' + Math.max(0, Math.min(100, Number(progress) || 0)) + '%' : '') : (error ? '照片上传未完成，请重新选择' : (uploaded ? '照片已上传，尚未公开' : '照片尚未上传'));
      const uploadStep = uploaded ? 3 : (stage === 'processing' || stage === 'complete') ? 2 : stage === 'uploading' ? 1 : 0;
      this.setData({ statusText, uploadStep });
    }
  },
  methods: {
    choose() { if (!this.data.busy) this.triggerEvent('choose'); },
    remove() { if (!this.data.busy) this.triggerEvent('remove'); },
    preview() { if (this.data.path) wx.previewImage({ current: this.data.path, urls: [this.data.path] }); }
  }
});
