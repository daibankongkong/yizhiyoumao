const { dateLabel } = require('./dates');
const { thumbnailUrl } = require('./public-photo');
const DAY = 86400000, TZ = 8 * 60 * 60 * 1000;

function updateTime(value, now) {
  const time = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || time > now) return '';
  const label = dateLabel(value, true);
  const days = Math.floor((now + TZ) / DAY) - Math.floor((time + TZ) / DAY);
  if (days === 0) return '今天 ' + label.slice(11);
  if (days === 1) return '昨天 ' + label.slice(11);
  return label.slice(0, 4) === dateLabel(new Date(now)).slice(0, 4) ? label.slice(5) : label;
}

function photoUpdateLabel(approvedAt, now = Date.now()) {
  const time = updateTime(approvedAt, now);
  return time ? '最近照片更新：' + time : (approvedAt ? '照片更新时间待同步' : '暂无照片更新');
}

function presentFavorite(cat, now = Date.now()) {
  const updates = cat.photoUpdates;
  const approvedAt = updates && updates.latestApprovedAt;
  const time = approvedAt ? Date.parse(approvedAt) : NaN;
  const known = !!(updates && updates.windowDays === 7 && Number.isSafeInteger(updates.recentCount) && updates.recentCount >= 0 &&
    (!updates.recentCount || (time <= now && now - time <= 7 * DAY)));
  const count = known ? updates.recentCount : 0;
  return Object.assign({}, cat, {
    coverThumbnail: thumbnailUrl(cat.coverFileId, 320) || '',
    photoStatsKnown: known,
    photoUpdateLabel: known ? photoUpdateLabel(approvedAt, now) : '照片更新时间待同步',
    photoCountLabel: known ? (count ? '近7天新增 ' + count + ' 张照片' : '近7天暂无新照片') : '照片更新统计待同步',
    hasRecentPhotos: count > 0,
    photoUpdateTime: known && time <= now ? time : 0
  });
}

// 公开相册按审核时间倒序。只使用与摘要对应的首图，不拿旧照或封面补位。
function recentPhoto(cat, result) {
  const row = result && result.catAvailable === true && Array.isArray(result.items) && result.items[0];
  if (!row || !row._id || row.catId !== cat._id || row.deletedAt != null || (row.status !== undefined && row.status !== 'approved') ||
      Date.parse(row.approvedAt) !== cat.photoUpdateTime) {
    return { error: '照片有变动', refresh: true };
  }
  if (typeof row.imageUrl !== 'string' || !/^https:\/\/[^/\s@?#]+\//i.test(row.imageUrl)) return { error: '新照片暂不可用' };
  return { src: thumbnailUrl(row.imageUrl, 320) };
}

function sortFavorites(cats, favoriteIds, now = Date.now()) {
  const order = new Map(favoriteIds.slice().reverse().map((id, index) => [id, index]));
  return cats.map(cat => presentFavorite(cat, now)).sort((a, b) =>
    Number(b.hasRecentPhotos) - Number(a.hasRecentPhotos) ||
    (a.hasRecentPhotos ? b.photoUpdateTime - a.photoUpdateTime : 0) ||
    order.get(a._id) - order.get(b._id));
}

module.exports = { presentFavorite, sortFavorites, photoUpdateLabel, recentPhoto };
