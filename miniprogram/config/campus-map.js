module.exports = {
  draftEnabled: true,
  places: require('./campus-places'),
  draft: { id: 'example-campus-map', campusId: 'main-campus', name: '示例校园地图', version: 3,
    widthPx: 900, heightPx: 900, imageUrl: '/assets/maps/campus-confirmed.jpg' }
};
