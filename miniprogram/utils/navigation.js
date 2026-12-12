const routes = require('../config/routes');
const tabRoutes = [routes.home, routes.map, routes.announcements, routes.me];
const taskRoutes = [routes.submission_entry, routes.upload, routes.new_cat, routes.observation_create];
const knownRoutes = Object.keys(routes).map(key => routes[key]);
let navigating = false;
function pages() { return typeof getCurrentPages === 'function' ? getCurrentPages() : []; }
function pathOf(page) { return page && page.route ? '/' + page.route.replace(/^\//, '') : ''; }
function target(url) {
  if (typeof url !== 'string') return null;
  const parts = url.split('?'), path = parts[0];
  if (!knownRoutes.includes(path) || parts.length > 2 || /[\r\n#]/.test(url)) return null;
  const query = {};
  try {
    (parts[1] || '').split('&').filter(Boolean).forEach(pair => {
      const at = pair.indexOf('=');
      query[decodeURIComponent(at < 0 ? pair : pair.slice(0, at))] = decodeURIComponent(at < 0 ? '' : pair.slice(at + 1));
    });
  } catch (_) { return null; }
  return { path, query, url };
}
function matches(page, destination) {
  if (pathOf(page) !== destination.path) return false;
  const actual = page.options || {}, keys = Object.keys(destination.query);
  return keys.length === Object.keys(actual).length && keys.every(key => String(actual[key]) === destination.query[key]);
}
function notify() { if (wx.showToast) wx.showToast({ title: '页面暂时打不开，请再试一次', icon: 'none' }); }
function invoke(method, options) {
  return new Promise(resolve => {
    let ended = false;
    const done = ok => { if (!ended) { ended = true; resolve(ok); } };
    try {
      const result = wx[method](Object.assign({}, options, { success: () => done(true), fail: () => done(false) }));
      if (result && typeof result.then === 'function') result.then(() => done(true), () => done(false));
    } catch (_) { done(false); }
  });
}
async function locked(action) {
  if (navigating) return false;
  navigating = true;
  try { const ok = await action(); if (!ok) notify(); return ok; }
  finally { navigating = false; }
}
async function canLeave(stack, mode, options) {
  const page = stack[stack.length - 1], guard = page && page._exitGuard;
  if (!guard || options.preserveDraft || (mode === 'navigateTo' && !guard.discardOnHide)) return true;
  return guard.confirmLeave();
}
function navigate(url, options = {}) {
  const destination = target(url);
  if (!destination) return Promise.resolve(false);
  return locked(async () => {
    const stack = pages(), top = stack[stack.length - 1];
    if (matches(top, destination)) return true;
    const mode = tabRoutes.includes(destination.path) ? 'switchTab' : options.replace ? 'redirectTo' : 'navigateTo';
    if (!await canLeave(stack, mode, options)) return true;
    return invoke(mode, { url: mode === 'switchTab' ? destination.path : destination.url });
  });
}
function back(fallback = routes.home, options = {}) {
  return locked(async () => {
    const stack = pages();
    if (!await canLeave(stack, 'navigateBack', {})) return true;
    let delta = 1;
    if (options.skipTasks) while (stack.length - delta > 0 && taskRoutes.includes(pathOf(stack[stack.length - delta - 1]))) delta++;
    if (stack.length > delta) return invoke('navigateBack', { delta });
    const destination = target(fallback) || target(routes.home);
    return invoke(tabRoutes.includes(destination.path) ? 'switchTab' : 'redirectTo', { url: destination.url });
  });
}
// 提交后收起当前任务页，保留最初的来源页。
function finish(url) {
  const destination = target(url);
  if (!destination) return Promise.resolve(false);
  return locked(async () => {
    const stack = pages();
    if (!await canLeave(stack, 'redirectTo', {})) return true;
    for (let i = stack.length - 2; i >= 0; i--) {
      if (matches(stack[i], destination)) return invoke('navigateBack', { delta: stack.length - 1 - i });
    }
    let count = 0;
    for (let i = stack.length - 1; i >= 0 && taskRoutes.includes(pathOf(stack[i])); i--) count++;
    if (count > 1 && !await invoke('navigateBack', { delta: count - 1 })) return false;
    return invoke(tabRoutes.includes(destination.path) ? 'switchTab' : 'redirectTo', { url: destination.url });
  });
}
module.exports = { navigate, back, finish };
