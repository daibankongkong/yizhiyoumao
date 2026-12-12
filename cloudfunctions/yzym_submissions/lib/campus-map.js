const tiles = require('./campus-map-tiles');
const CAMPUS_ID = 'main-campus';
const PREFIX = require('./storage-config').root + 'yzym/public/maps/';
function validMap(row) {
  if (!row || typeof row._id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(row._id) || row.campusId !== CAMPUS_ID || row.deletedAt !== null || row.visibility !== 'published' || row.isCurrent !== true) return false;
  if (!Number.isInteger(row.version) || row.version < 1 || !Number.isInteger(row.widthPx) || !Number.isInteger(row.heightPx) || row.widthPx < 16 || row.heightPx < 16 || row.widthPx > 8192 || row.heightPx > 8192 || row.widthPx * row.heightPx > 32000000) return false;
  const prefix = PREFIX + row._id + '/';
  return typeof row.fileId === 'string' && row.fileId.startsWith(prefix) && !row.fileId.includes('..') && /^[A-Za-z0-9_./-]+\.(jpg|png)$/.test(row.fileId.slice(prefix.length));
}
async function currentMap(runtime) {
  const result = await runtime.collection('campus_maps').where({ campusId: CAMPUS_ID, isCurrent: true, visibility: 'published', deletedAt: null }).limit(2).get();
  if (!result.data.length) return null;
  if (result.data.length !== 1 || !validMap(result.data[0])) throw runtime.fault('MAP_CONFIGURATION_INVALID', '校园底图配置需要核对');
  return result.data[0];
}
async function mapDto(runtime, row) {
  if (!row) return null;
  const response = await runtime.cloud.getTempFileURL({ fileList: [{ fileID: row.fileId, maxAge: 600 }] });
  const file = (response.fileList || []).find(item => item.fileID === row.fileId && item.status === 0);
  try {
    const url = new URL(file && file.tempFileURL);
    if (url.protocol === 'https:' && !url.username && !url.password) return Object.assign(await tileDto(runtime, row), { id: row._id, campusId: row.campusId, name: row.name || '校园手绘地图', version: row.version, widthPx: row.widthPx, heightPx: row.heightPx, imageUrl: url.href });
  } catch (_) { /* 失败时不返回原始文件ID或替代链接。 */ }
  throw runtime.fault('MAP_IMAGE_UNAVAILABLE', '校园底图暂时无法显示，请重新读取');
}
// Only sign the committed enhancement for this exact map and geometry.
async function tileDto(runtime, row) {
  if (row._id !== tiles.mapId || row.version !== tiles.version || row.widthPx !== 1254 || row.heightPx !== 1254) return {};
  try {
    const all = tiles.levels.flatMap(level => level.tiles);
    const response = await runtime.cloud.getTempFileURL({ fileList: all.map(tile => ({ fileID: tile.fileId, maxAge: 600 })) });
    const byFile = new Map(all.map(tile => [tile.fileId, tile.id]));
    const tileUrls = {};
    for (const file of response.fileList || []) {
      if (file.status !== 0 || !byFile.has(file.fileID)) continue;
      const url = new URL(file.tempFileURL);
      if (url.protocol === 'https:' && !url.username && !url.password) tileUrls[byFile.get(file.fileID)] = url.href;
    }
    return { tileUrls };
  } catch (_) { return {}; } // The existing base map remains available on tile failure.
}
module.exports = { CAMPUS_ID, validMap, currentMap, mapDto };
