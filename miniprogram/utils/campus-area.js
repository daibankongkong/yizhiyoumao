// 只关联已确认的地名与图鉴快捷区域，不根据坐标或投稿选点推断。
const areas = ['食堂', '图书馆', '操场'];
function areaForPlace(place) {
  const name = place && place.name;
  if (name === '主操场') return '操场';
  return areas.includes(name) ? name : '';
}

function matchesArea(cat, area) {
  if (!area) return true;
  const location = cat && cat.frequentLocationName;
  return areas.includes(area) && typeof location === 'string' && location.includes(area);
}

// switchTab 无法附带查询参数。只在本次跳转期间传递，首页取走后立即清空。
let pending = null;
function setPendingArea(area) {
  pending = areas.includes(area) ? { area, startedAt: Date.now() } : null;
}
function takePendingArea() {
  const request = pending;
  pending = null;
  if (!request) return '';
  const age = Date.now() - request.startedAt;
  return age >= 0 && age < 5000 ? request.area : '';
}

module.exports = { areas, areaForPlace, matchesArea, setPendingArea, takePendingArea };
