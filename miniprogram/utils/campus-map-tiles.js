const manifest = require('../config/campus-map-tiles.js');
const campus = require('../config/campus-map');
function atlasFor(map) { return campus.matchesAtlas(map) ? campus.atlasSrc : ''; }
// 切片边缘有一像素重叠。用中心点找低一级的垫图，不依赖文件名或下标。
const parents = new Map();
manifest.levels.slice(1).forEach((level, index) => {
  for (const tile of level.tiles) {
    const x = tile.x + tile.width / 2, y = tile.y + tile.height / 2;
    const parent = manifest.levels[index].tiles.find(item =>
      item.x <= x && x <= item.x + item.width && item.y <= y && y <= item.y + item.height);
    if (parent) parents.set(tile.id, parent);
  }
});
function parentTile(id) { return parents.get(id); }
function matches(map) {
  return !!(map && map.id === manifest.mapId && map.version === manifest.version &&
    (!map.campusId || map.campusId === campus.draft.campusId) &&
    [900, 1254].includes(map.widthPx) && map.widthPx === map.heightPx);
}
function visibleTiles(map, frame, board, pixelRatio) {
  if (!matches(map) || !frame || !board || board.width <= 0 || board.height <= 0) return [];
  const needed = board.width * Math.max(1, pixelRatio || 2);
  const level = manifest.levels.find(item => item.size >= needed) || manifest.levels[manifest.levels.length - 1];
  const x = board.left - frame.left, y = board.top - frame.top;
  return level.tiles.filter(tile => x + (tile.x + tile.width) * board.width >= -32 &&
    x + tile.x * board.width <= frame.width + 32 &&
    y + (tile.y + tile.height) * board.height >= -32 && y + tile.y * board.height <= frame.height + 32);
}
module.exports = { matches, visibleTiles, parentTile, atlasFor };
