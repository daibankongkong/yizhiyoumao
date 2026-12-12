const { dateLabel } = require('./dates');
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

function presentFavorite(cat, now = Date.now()) {
  const updates = cat.photoUpdates;
  const known = !!(updates && updates.windowDays === 7 && Number.isSafeInteger(updates.recentCount) && updates.recentCount >= 0);
  const time = known ? updateTime(updates.latestApprovedAt, now) : '';
  const count = known ? updates.recentCount : 0;
  return Object.assign({}, cat, {
    photoUpdateLabel: known ? (time ? '最近照片更新：' + time : '暂无照片更新') : '照片更新时间待同步',
    photoCountLabel: known ? (count ? '近7天新增 ' + count + ' 张照片' : '近7天暂无新照片') : '照片更新统计待同步',
    hasRecentPhotos: count > 0,
    photoUpdateTime: time ? Date.parse(updates.latestApprovedAt) : 0
  });
}

function sortFavorites(cats, favoriteIds, now = Date.now()) {
  const order = new Map(favoriteIds.slice().reverse().map((id, index) => [id, index]));
  return cats.map(cat => presentFavorite(cat, now)).sort((a, b) =>
    Number(b.hasRecentPhotos) - Number(a.hasRecentPhotos) ||
    (a.hasRecentPhotos ? b.photoUpdateTime - a.photoUpdateTime : 0) ||
    order.get(a._id) - order.get(b._id));
}

module.exports = { presentFavorite, sortFavorites };
