const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.resolve(__dirname, '..');
const user = { userId: 'u_test', nickname: '校园观察者', avatarFileId: '', role: 'user', permissions: [], status: 'active', profileVersion: 0, rankingConsent: false };
function pageHarness(overrides = {}, review = {}, storage = new Map()) {
  let page, keys = 0, uploads = 0; const saves = [], app = { globalData: { user: { ...user } } };
  const service = { async getProfile() { return { ...user }; }, async uploadAvatar() { uploads++; return { uploadSessionId: 'us_avatar' }; },
    async saveProfile(payload) { saves.push(payload); const next = { ...user, nickname: payload.nickname, profileVersion: 1 }; app.globalData.user = next; return next; },
    async clearAvatar() {}, async avatarPath() { return '/local/avatar.jpg'; }, ...overrides };
  const wx = { async showModal() { return {confirm:true}; }, hideTabBar() { this.hidden = true; }, showTabBar() { this.hidden = false; }, showToast(options) { this.toast = options.title; },
    getStorageSync(key) { return storage.get(key); }, setStorageSync(key, value) { storage.set(key, value); } };
  const cloud = { call: async () => ({ content: { supportEnabled: false } }) };
  const deps = {
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../services/cloud': cloud, '../../config/env': { mode: 'cloud' }, '../../config/routes': require('../miniprogram/config/routes'), '../../services/auth': { login: async () => app.globalData.user },
    '../../utils/navigation': { navigate() {} }, '../../services/profile': service, '../../services/review': review, '../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft': { requestKey: () => 'save_key_' + (++keys) } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/pages/me/index.js'), 'utf8'), { Page: p => { page = p; }, require: n => { assert.ok(n in deps, n); return deps[n]; }, getApp: () => app, wx, setTimeout, clearTimeout });
  page.data = { ...page.data }; page.setData = patch => Object.assign(page.data, patch); page.onLoad(); page.applyUser(app.globalData.user);
  return { page, service, wx, app, cloud, saves, uploadCount: () => uploads };
}
test('我的页 IP 离屏、编辑资料或离开页面时停止动画，用户关闭后保持关闭', async () => {
  const { page } = pageHarness();
  let observe, disconnected = false;
  page.createIntersectionObserver = () => ({ relativeToViewport() { return this; }, observe(selector, callback) { observe = callback; }, disconnect() { disconnected = true; } });
  await page.onShow();
  page.onReady();
  assert.equal(page.data.mascotPlaying, true);
  observe({ intersectionRatio: 0 });
  assert.equal(page.data.mascotPlaying, false);
  observe({ intersectionRatio: 1 });
  page.greetMascot();
  assert.equal(page.data.mascotGreeting, true);
  await page.openProfile();
  assert.equal(page.data.mascotGreeting, false);
  assert.equal(page.data.mascotPlaying, false);
  await page.closeProfile();
  assert.equal(page.data.mascotPlaying, true);
  page.toggleMascotMotion();
  page.onHide();
  await page.onShow();
  assert.equal(page.data.mascotPlaying, false);
  page.onUnload();
  assert.equal(disconnected, true);
});
test('关闭角色动画后重新打开小程序，仍读取本机设置', async () => {
  const storage = new Map();
  const first = pageHarness({}, {}, storage).page;
  await first.onShow();
  first.toggleMascotMotion();
  first.onUnload();
  const reopened = pageHarness({}, {}, storage).page;
  await reopened.onShow();
  assert.equal(reopened.data.mascotMotionEnabled, false);
  assert.equal(reopened.data.mascotPlaying, false);
  reopened.toggleMascotMotion();
  reopened.onUnload();
  assert.equal(pageHarness({}, {}, storage).page.data.mascotMotionEnabled, true);
});
test('我的页待审角标只汇总有权限的完整统计，返回时刷新并丢弃离页前的请求', async () => {
  let calls = 0, response = { photos: 5, observations: 3 };
  const review = { async queueCounts() { calls++; return response; } };
  const { page, app } = pageHarness({}, review);
  const enter = async () => { await page.onShow(); await new Promise(done => setImmediate(done)); };
  await enter();
  assert.equal(calls, 0);
  app.globalData.user = { ...user, role: 'volunteer' };
  await enter();
  assert.equal(page.data.pendingReviewCount, 8);
  page.onHide();
  assert.equal(page.data.pendingReviewCount, 0);
  response = { photos: 4, observations: null };
  await enter();
  assert.equal(page.data.pendingReviewCount, 0);
  page.onHide();
  let resolve;
  response = new Promise(done => { resolve = done; });
  await enter();
  page.onHide();
  response = { photos: 2 };
  await enter();
  resolve({ photos: 10 });
  await new Promise(done => setImmediate(done));
  assert.equal(page.data.pendingReviewCount, 2);
  page.applyUser(user);
  assert.equal(page.data.pendingReviewCount, 0);
  assert.equal(page.data.isVolunteer, false);
});
test('编辑窗口读取云端资料，取消不保存并恢复底部导航', async () => {
  const h = pageHarness({ getProfile: async () => ({ ...user, nickname: '云端昵称', profileVersion: 3, rankingConsent: true }) });
  await h.page.openProfile(); assert.equal(h.page.data.profileNickname, '云端昵称'); assert.equal(h.page.data.profileVersion, 3);
  assert.equal(h.page.data.profileReady, true); assert.equal(h.wx.hidden, true);
  h.page.profileNicknameChange({ detail: { value: '本地草稿' } }); await h.page.closeProfile();
  assert.equal(h.app.globalData.user.nickname, '云端昵称'); assert.equal(h.saves.length, 0); assert.equal(h.wx.hidden, false);
});
test('旧云函数读取失败时禁止保存，迟到的读取不会打开已关闭窗口', async () => {
  const unavailable = pageHarness({ getProfile: async () => { throw new Error('个人资料修改暂未开放'); } });
  await unavailable.page.openProfile(); await unavailable.page.saveProfile({ detail: { nickname: '猫咪' } });
  assert.equal(unavailable.page.data.profileReady, false); assert.match(unavailable.page.data.profileError, /暂未开放/); assert.equal(unavailable.saves.length, 0);
  let resolve; const h = pageHarness({ getProfile: () => new Promise(r => { resolve = r; }) });
  const pending = h.page.openProfile(); h.page.closeProfile(); resolve({ ...user, nickname: '过时结果' }); await pending;
  assert.equal(h.page.data.profileOpen, false); assert.equal(h.app.globalData.user.nickname, user.nickname);
});
test('表单提交使用最终昵称，空昵称不上传，保存失败保留头像会话及幂等键供重试', async () => {
  let fail = true; const attempts = [];
  const h = pageHarness({ async saveProfile(payload) { attempts.push({ ...payload }); if (fail) throw new Error('网络中断'); return { ...user, nickname: payload.nickname, profileVersion: 1 }; } });
  await h.page.openProfile(); h.page.chooseProfileAvatar({ detail: { filePath: '/temp/avatar.jpg' } });
  await h.page.saveProfile({ detail: { nickname: '  ' } }); assert.equal(h.uploadCount(), 0);
  await h.page.saveProfile({ detail: { nickname: ' 最终昵称 ' } });
  assert.equal(h.page.data.profileOpen, true); assert.equal(h.page.data.profileAvatarPath, '/temp/avatar.jpg');
  assert.equal(h.page.data.user.nickname, user.nickname); assert.equal(h.uploadCount(), 1);
  fail = false; await h.page.saveProfile({ detail: { nickname: '最终昵称' } });
  assert.equal(h.uploadCount(), 1); assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(h.page.data.profileOpen, false); assert.equal(h.page.data.user.nickname, '最终昵称'); assert.equal(h.wx.toast, '资料已保存');
});
test('保存中忽略重复点击和关闭，页面销毁后不继续提交上传结果', async () => {
  let resolve; const h = pageHarness({ uploadAvatar: () => new Promise(r => { resolve = r; }) });
  await h.page.openProfile(); h.page.chooseProfileAvatar({ detail: { filePath: '/temp/avatar.jpg' } });
  const pending = h.page.saveProfile({ detail: { nickname: '猫猫' } });
  h.page.closeProfile(); assert.equal(h.page.data.profileOpen, true); await h.page.saveProfile();
  h.page.onUnload(); resolve({ uploadSessionId: 'us_avatar' }); await pending;
  assert.equal(h.saves.length, 0); assert.equal(h.wx.hidden, false);
});
test('恢复默认头像清空临时头像，传递真实默认操作而非任意 fileID', async () => {
  const h = pageHarness(); await h.page.openProfile(); h.page.chooseProfileAvatar({ detail: { filePath: '/temp/avatar.jpg' } }); h.page.resetProfileAvatar();
  await h.page.saveProfile({ detail: { nickname: '校园观察者' } });
  assert.equal(h.uploadCount(), 0); assert.equal(h.saves[0].removeAvatar, true); assert.equal(h.saves[0].avatarUploadSessionId, '');
});
function serviceHarness(call) {
  const files = new Map(), requests = [], app = { globalData: { user: { ...user, avatarFileId: 'cloud://avatar-a' } } };
  const manager = { readdir(o) { o.success({ files: [...files.keys()].map(p => p.split('/').pop()) }); }, unlink(o) { files.delete(o.filePath); o.success({}); },
    writeFile(o) { files.set(o.filePath, o.data); o.success({}); }, getFileInfo(o) { files.has(o.filePath) ? o.success({ size: 3 }) : o.fail(new Error('missing')); } };
  const wx = { env: { USER_DATA_PATH: '/local' }, getFileSystemManager: () => manager, getImageInfo(o) { o.success({ width: 1, height: 1 }); } };
  const cloud = { call: async () => ({ content: { supportEnabled: false } }) };
  const deps = { '../../services/cloud': cloud, '../config/env': { mode: 'cloud' }, './cloud': { async call(name, payload) { requests.push(payload); return call(payload); } }, './auth': { async login() {} }, '../utils/submission-draft': { requestKey: () => 'upload_key_001' } };
  const context = { module: { exports: {} }, require: n => deps[n], getApp: () => app, wx };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/services/profile.js'), 'utf8'), context);
  return { service: context.module.exports, app, files, requests, manager };
}
const image = { imageBase64: 'YWJj', mimeType: 'image/png', sizeBytes: 3 };
test('头像私有内容仅落本人本地缓存，再次读取复用；清理不碰其他照片文件', async () => {
  const h = serviceHarness(async () => image); h.files.set('/local/other-photo.png', 'other');
  const first = await h.service.avatarPath(h.app.globalData.user); const second = await h.service.avatarPath(h.app.globalData.user);
  assert.equal(first, second); assert.equal(h.requests.length, 1); assert.equal(h.requests[0].action, 'profileAvatar');
  await h.service.clearAvatar(); assert.equal(h.files.has(first), false); assert.equal(h.files.has('/local/other-photo.png'), true);
});
test('较慢的旧头像不能覆盖已更新头像，清理期间到达的旧结果不会生成缓存', async () => {
  const pending = []; const h = serviceHarness(() => new Promise(r => pending.push(r)));
  const old = h.service.avatarPath({ ...h.app.globalData.user }); const rejected = assert.rejects(old, /资料已更新/);
  h.app.globalData.user = { ...user, avatarFileId: 'cloud://avatar-b' };
  const latest = h.service.avatarPath(h.app.globalData.user); pending[1](image); const current = await latest;
  pending[0](image); await rejected; assert.equal(h.files.has(current), true); assert.equal(h.files.size, 1);
  const waiting = h.service.avatarPath({ ...h.app.globalData.user, avatarFileId: 'cloud://avatar-c' }); const cancelled = assert.rejects(waiting, /资料已更新/);
  await h.service.clearAvatar(); pending[2](image); await cancelled; assert.equal(h.files.size, 0);
});
test('异常或超限头像响应不能写入本地文件', async () => {
  for (const invalid of [{ ...image, mimeType: 'image/svg+xml' }, { ...image, sizeBytes: 3 * 1024 * 1024 }, { ...image, imageBase64: 'https://image.test' }]) {
    const h = serviceHarness(async () => invalid); await assert.rejects(h.service.avatarPath(h.app.globalData.user), /无法显示/); assert.equal(h.files.size, 0);
  }
});
test('过时的缓存目录读取不会删除新头像', async () => {
  const h = serviceHarness(async () => image), directories = [];
  h.manager.readdir = options => directories.push(options);
  const old = h.service.avatarPath({ ...h.app.globalData.user }); const rejected = assert.rejects(old, /资料已更新/);
  await new Promise(setImmediate);
  h.app.globalData.user = { ...user, avatarFileId: 'cloud://avatar-b' };
  const latest = h.service.avatarPath(h.app.globalData.user); await new Promise(setImmediate);
  directories[1].success({ files: [] }); const current = await latest;
  directories[0].success({ files: [current.split('/').pop()] }); await rejected;
  assert.equal(h.files.has(current), true);
});


test('我的页按云端投喂开关显示入口，重新进入关闭或读取失败时隐藏', async () => {
  const h = pageHarness();
  const visible = () => h.page.data.participation.some(item => item.key === 'support');
  assert.equal(visible(), false);
  h.cloud.call = async () => ({content:{supportEnabled:true}});
  await h.page.onShow(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(visible(), true);
  h.page.onHide(); h.cloud.call = async () => ({content:{supportEnabled:false}});
  await h.page.onShow(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(visible(), false);
  h.cloud.call = async () => { throw Error('断网'); };
  await h.page.loadSupportEntry(); assert.equal(visible(), false);
});

test('个人页并发读取同一账号的同一头像时共用下载', async () => {
  const h = serviceHarness(async () => image);
  const current = h.app.globalData.user;
  const paths = await Promise.all([h.service.avatarPath(current), h.service.avatarPath(current)]);
  assert.equal(paths[0], paths[1]);
  assert.equal(h.requests.length, 1);
});
