const { currentMap } = require('./campus-map');
function valid(value) {
  return !!value && !Array.isArray(value) && typeof value === 'object' &&
    typeof value.mapId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value.mapId) &&
    Number.isInteger(value.mapVersion) && value.mapVersion > 0 &&
    [value.xRatio, value.yRatio].every(n => Number.isFinite(n) && n >= 0 && n <= 1);
}
function present(value) {
  return valid(value) ? { mapId: value.mapId, mapVersion: value.mapVersion, xRatio: value.xRatio, yRatio: value.yRatio } : null;
}
function parse(value, fault) {
  if (value === undefined || value === null) return null;
  if (!valid(value)) throw fault('INVALID_ARGUMENT', '地图标记无效，请重新选择，或取消标记后提交');
  return present(value);
}
async function verifyCurrent(runtime, value) {
  if (!value) return;
  const map = await currentMap(runtime);
  if (!map || map._id !== value.mapId || map.version !== value.mapVersion) {
    throw runtime.fault('MAP_CHANGED', '校园底图已更新或暂不可用，请重新标记，或取消标记后提交');
  }
}
module.exports = { parse, present, verifyCurrent };
