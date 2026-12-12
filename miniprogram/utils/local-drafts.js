// Only this account's unfinished forms are kept on this device, for seven days.
// Public records, roles and private review photos are never cached here.
const config = require('../config/env');
const TTL = 7 * 24 * 60 * 60 * 1000;
const PREFIX = 'yzym-form-draft-';
function owner() {
  try { return getApp().globalData.user.userId || ''; } catch (_) { return ''; }
}
function createStore(platform, userId) {
  const key = 'yzym-form-drafts-v1:' + config.cloudEnvId + ':' + userId;
  const managed = path => platform.env && typeof path === 'string' && path.startsWith(platform.env.USER_DATA_PATH + '/' + PREFIX) && /^[\w.-]+$/.test(path.slice((platform.env.USER_DATA_PATH + '/').length));
  const removePhoto = path => { if (managed(path)) try { platform.getFileSystemManager().unlink({ filePath: path, fail() {} }); } catch (_) {} };
  function all() {
    if (!userId || !platform.getStorageSync) return {};
    const value = platform.getStorageSync(key);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }
  function write(rows) { platform.setStorageSync(key, rows); }
  function read(id) {
    const rows = all(), row = rows[id];
    if (!row) return null;
    if (!row.updatedAt || Date.now() - row.updatedAt > TTL) { remove(id); return null; }
    return JSON.parse(JSON.stringify(row));
  }
  function remove(id, options = {}) { const rows = all(); if (rows[id] && !options.keepPhoto) removePhoto(rows[id].photoPath); delete rows[id]; write(rows); }
  function save(id, value) {
    const rows = all(), previous = rows[id];
    rows[id] = Object.assign({}, value, { updatedAt: Date.now() });
    for (const [name, row] of Object.entries(rows)) if (Date.now() - row.updatedAt > TTL) { removePhoto(row.photoPath); delete rows[name]; }
    const oldest = Object.keys(rows).sort((a, b) => rows[a].updatedAt - rows[b].updatedAt);
    while (oldest.length > 8) { const name = oldest.shift(); removePhoto(rows[name].photoPath); delete rows[name]; }
    write(rows);
    if (previous && previous.photoPath !== value.photoPath) removePhoto(previous.photoPath);
  }
  async function copyPhoto(source) {
    if (!source) return '';
    if (managed(source)) return source;
    const prepared = await require('../services/private-upload').prepare(source);
    const path = platform.env.USER_DATA_PATH + '/' + PREFIX + Date.now() + '-' + Math.random().toString(36).slice(2, 10) + '.jpg';
    const manager = platform.getFileSystemManager();
    await new Promise((resolve, reject) => manager.copyFile({ srcPath: prepared.filePath, destPath: path, success: resolve, fail: reject }));
    return path;
  }
  async function available(path) {
    if (!managed(path)) return false;
    try { await new Promise((resolve, reject) => platform.getFileSystemManager().access({ path, success: resolve, fail: reject })); return true; } catch (_) { return false; }
  }
  return { read, save, remove, copyPhoto, available, removePhoto };
}
module.exports = { owner, createStore, TTL };
