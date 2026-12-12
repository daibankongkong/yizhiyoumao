const manifest = require('../config/campus-map-tiles.js');
function matches(map) {
  return !!(map && map.id === manifest.mapId && map.version === manifest.version && map.widthPx === map.heightPx);
}
function visibleTiles(map, frame, board, pixelRatio) {
  if (!matches(map) || !frame || !board || board.width <= 0 || board.height <= 0) return [];
  const needed = board.width * Math.min(3, Math.max(1, pixelRatio || 2));
  const level = manifest.levels.find(item => item.size >= needed) || manifest.levels[manifest.levels.length - 1];
  const x = board.left - frame.left, y = board.top - frame.top;
  return level.tiles.filter(tile => x + (tile.x + tile.width) * board.width >= -32 &&
    x + tile.x * board.width <= frame.width + 32 &&
    y + (tile.y + tile.height) * board.height >= -32 && y + tile.y * board.height <= frame.height + 32);
}
module.exports = { matches, visibleTiles };
