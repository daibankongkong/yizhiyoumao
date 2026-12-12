// 定位客户端校验错误；网络错误仍交给原来的重试流程。
function invalid(field, message) { return Object.assign(new Error(message), { field }); }
function scrollToField(host, selector) {
  if (!host || typeof host.createSelectorQuery !== 'function') return;
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const currentPage = pages[pages.length - 1];
  const query = host.createSelectorQuery();
  query.select(selector).boundingClientRect();
  query.selectViewport().scrollOffset();
  query.exec(result => {
    if (!result || !result[0] || !result[1] || host._alive === false || host._visible === false) return;
    if (currentPage && getCurrentPages().slice(-1)[0] !== currentPage) return;
    wx.pageScrollTo({ scrollTop: Math.max(0, result[1].scrollTop + result[0].top - 24), duration: 200 });
  });
}
function locate(page, error) {
  if (!error.field) return;
  const fields = page.selectComponent && page.selectComponent('#submission-fields');
  if (fields && ['location','description','date'].includes(error.field)) { fields.reveal(error.field, error.message); return; }
  page.setData({ invalidField: error.field, validationMessage: error.message }, () => scrollToField(page, '#validation-' + error.field));
}
module.exports = { invalid, locate, scrollToField };
