// 仅预览公开档案返回的图片；不接收用户输入的任意云文件编号。
async function previewPublicImage(fileId) {
  if (!fileId) return;
  let url = fileId;
  try {
    if (fileId.indexOf('cloud://') === 0) {
      const result = await wx.cloud.getTempFileURL({ fileList: [fileId] });
      const item = result.fileList && result.fileList[0];
      if (!item || item.status !== 0 || !item.tempFileURL) throw new Error('图片暂时无法查看');
      url = item.tempFileURL;
    }
    wx.previewImage({ current: url, urls: [url], fail() { wx.showToast({ title: '图片暂时无法查看', icon: 'none' }); } });
  } catch (error) { wx.showToast({ title: '图片暂时无法查看，请稍后重试', icon: 'none' }); }
}
module.exports = { previewPublicImage };
