// 表单参考资料使用短期展示，浏览页面使用下方的手动刷新会话。
const MAX_AGE = 30000;
const REFRESH_AFTER = 25000;
function createPublicView(onExpire, clock) {
  const now = clock && clock.now || Date.now;
  const schedule = clock && clock.schedule || setTimeout;
  const cancel = clock && clock.cancel || clearTimeout;
  let expiresAt = 0, timer = null;
  function clear() {
    if (timer !== null) cancel(timer);
    timer = null; expiresAt = 0;
  }
  return {
    fresh() { return expiresAt > now(); },
    accept(startedAt) {
      clear(); expiresAt = startedAt + MAX_AGE;
      if (expiresAt <= now()) { clear(); onExpire(); return false; }
      timer = schedule(() => { timer = null; expiresAt = 0; onExpire(); }, expiresAt - now());
      if (timer && typeof timer.unref === 'function') timer.unref();
      return true;
    },
    clear,
    dispose: clear
  };
}
// 浏览页面按当前会话保留公开内容，由用户主动刷新。
function createManualView() {
  let loaded = false;
  const clear = () => { loaded = false; };
  return {
    fresh: () => loaded,
    accept() { loaded = true; return true; },
    clear,
    dispose: clear
  };
}
module.exports = { createPublicView, createManualView, MAX_AGE, REFRESH_AFTER };
