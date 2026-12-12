const config = require('../config/env');
const cloud = require('./cloud');
const auth = require('./auth');
const { requestKey } = require('../utils/submission-draft');
const PREFIX = 'yzym-profile-avatar-';
let cached = null;
let avatarGeneration = 0;
let pendingAvatar = null;
function invokeFile(manager, name, options) {
  return new Promise((resolve, reject) => manager[name](Object.assign({}, options, { success: resolve, fail: reject })));
}
async function invoke(action, payload) {
  if (config.mode !== 'cloud') throw new Error('演示模式暂不支持修改个人资料');
  if (!getApp().globalData.user) await auth.login();
  return cloud.call('submissions', Object.assign({}, payload, { action }));
}
async function getProfile() {
  const capabilities = await invoke('capabilities');
  if (!capabilities.profileEditingEnabled) throw new Error('个人资料修改暂未开放，请稍后重试');
  return invoke('getProfile');
}
async function saveProfile(payload) {
  const user = await invoke('saveProfile', payload);
  getApp().globalData.user = user;
  if (!user.avatarFileId) await clearAvatar();
  return user;
}
function uploadAvatar(filePath) {
  return require('./private-upload').upload({ filePath, purpose: 'avatar', requestKey: requestKey() });
}
async function clearAvatar() {
  const generation = ++avatarGeneration;
  pendingAvatar = null;
  cached = null;
  await clearFiles(() => generation === avatarGeneration);
}
async function clearFiles(isCurrent) {
  if (!wx.getFileSystemManager || !wx.env || !wx.env.USER_DATA_PATH) return;
  const manager = wx.getFileSystemManager();
  try {
    const result = await invokeFile(manager, 'readdir', { dirPath: wx.env.USER_DATA_PATH });
    if (!isCurrent()) return;
    await Promise.all((result.files || []).filter(n => /^yzym-profile-avatar-[a-zA-Z0-9_-]+\.(png|jpg)$/.test(n))
      .map(n => invokeFile(manager, 'unlink', { filePath: wx.env.USER_DATA_PATH + '/' + n }).catch(() => {})));
  } catch (_) { /* 只清理本模块的本地头像缓存。 */ }
}
function avatarPath(user) {
  if (!user || !user.avatarFileId) return Promise.resolve('');
  if (pendingAvatar && pendingAvatar.userId === user.userId && pendingAvatar.fileId === user.avatarFileId) return pendingAvatar.request;
  const entry = { userId: user.userId, fileId: user.avatarFileId };
  pendingAvatar = entry;
  entry.request = loadAvatar(user).finally(() => { if (pendingAvatar === entry) pendingAvatar = null; });
  return entry.request;
}
async function loadAvatar(user) {
  const generation = ++avatarGeneration;
  const isCurrent = () => { const latest = getApp().globalData.user; return generation === avatarGeneration && latest && latest.userId === user.userId && latest.avatarFileId === user.avatarFileId; };
  const manager = wx.getFileSystemManager();
  if (cached && cached.userId === user.userId && cached.fileId === user.avatarFileId) {
    const previous = cached;
    try { await invokeFile(manager, 'getFileInfo', { filePath: previous.path }); if (isCurrent()) return previous.path; throw new Error('个人资料已更新'); }
    catch (error) { if (!isCurrent()) throw error; cached = null; }
  }
  const image = await invoke('profileAvatar', { expectedFileId: user.avatarFileId });
  if (!image || !['image/jpeg', 'image/png'].includes(image.mimeType) || !Number.isInteger(image.sizeBytes) || image.sizeBytes < 1 || image.sizeBytes > 2 * 1024 * 1024 ||
      typeof image.imageBase64 !== 'string' || image.imageBase64.length !== Math.ceil(image.sizeBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.imageBase64)) throw new Error('头像暂时无法显示');
  if (!isCurrent()) throw new Error('个人资料已更新');
  cached = null;
  await clearFiles(isCurrent);
  if (!isCurrent()) throw new Error('个人资料已更新');
  const path = wx.env.USER_DATA_PATH + '/' + PREFIX + Date.now() + '-' + Math.random().toString(36).slice(2, 10) + (image.mimeType === 'image/png' ? '.png' : '.jpg');
  try {
    await invokeFile(manager, 'writeFile', { filePath: path, data: image.imageBase64, encoding: 'base64' });
    await new Promise((resolve, reject) => wx.getImageInfo({ src: path, success: resolve, fail: reject }));
    if (!isCurrent()) throw new Error('个人资料已更新');
    cached = { userId: user.userId, fileId: user.avatarFileId, path };
    return path;
  } catch (error) { await invokeFile(manager, 'unlink', { filePath: path }).catch(() => {}); throw error; }
}
module.exports = { getProfile, saveProfile, uploadAvatar, avatarPath, clearAvatar };
