// 只保存已看过照片的猫咪编号和时间，不保存照片、姓名或公开内容。
const KEY = 'cat-photo-seen-v1', MAX = 200;
let seenTimes;
function read() {
  if (seenTimes) return seenTimes;
  try {
    const rows = wx.getStorageSync(KEY);
    seenTimes = new Map();
    if (Array.isArray(rows)) {
      for (const row of rows.slice(-MAX)) {
        if (row && typeof row.id === 'string' && Number.isFinite(row.time)) seenTimes.set(row.id, row.time);
      }
    }
    return seenTimes;
  } catch (_) { return new Map(); }
}
function recentPhotoTime(cat, now = Date.now()) {
  const time = new Date(cat.latestPhotoApprovedAt || '').getTime();
  return Number.isFinite(time) && time <= now && now - time <= 7 * 86400000 ? time : 0;
}
function hasNew(cat, now = Date.now()) {
  const time = recentPhotoTime(cat, now);
  if (!time) return false;
  return (read().get(cat._id) || 0) < time;
}
function markSeen(cat) {
  const time = new Date(cat && cat.latestPhotoApprovedAt || '').getTime();
  if (!cat || !cat._id || !Number.isFinite(time)) return;
  const times = read();
  times.delete(cat._id);
  times.set(cat._id, time);
  if (times.size > MAX) times.delete(times.keys().next().value);
  try { wx.setStorageSync(KEY, Array.from(times, ([id, time]) => ({ id, time }))); } catch (_) { /* 缓存失败不阻塞看相册。 */ }
}
module.exports = { hasNew, markSeen, recentPhotoTime };
