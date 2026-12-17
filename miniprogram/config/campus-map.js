// 登记的是完整方图的坐标系。新矢量图只负责显示，原 JPG 和切片仍可整套回退。
const draft = { id: 'example-campus-map', campusId: 'main-campus', name: '示例校园地图', version: 3,
  widthPx: 900, heightPx: 900, imageUrl: '/assets/maps/campus-confirmed.jpg' };
function matchesAtlas(map) {
  return !!map && map.id === draft.id && map.campusId === draft.campusId && map.version === draft.version &&
    map.widthPx === map.heightPx && [draft.widthPx, 1254].includes(map.widthPx);
}
module.exports = {
  draftEnabled: true,
  places: require('./campus-places'),
  draft, matchesAtlas,
  atlasSrc: '/assets/maps/campus-atlas.svg'
};
