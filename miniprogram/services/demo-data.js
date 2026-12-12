// 仅供本地演示，姓名、地点、记录均为虚构。不会导入云数据库。
const cats = [
  { _id: 'demo-orange', name: '橘子', sex: 'male', ageEstimate: '约 2 岁', coatColor: '橘白', breed: '中华田园猫', bodySize: 'medium', neuterStatus: 'yes', personalityTags: ['慢热', '爱晒太阳'], frequentLocationName: '第二食堂附近', intro: '喜欢在安静的台阶边休息。请保持距离，轻声观察。', coverFileId: '', firstRecordedAt: '2026-09-03T04:00:00.000Z', lastSeenAt: '2026-10-08T09:30:00.000Z', status: 'active' },
  { _id: 'demo-sesame', name: '芝麻', sex: 'female', ageEstimate: '年龄待记录', coatColor: '狸花', breed: '中华田园猫', bodySize: 'small', neuterStatus: 'unknown', personalityTags: ['机警', '独立'], frequentLocationName: '图书馆附近', intro: '经常在绿地边散步，尽量不要追逐或围住她。', coverFileId: '', firstRecordedAt: null, lastSeenAt: null, status: 'active' }
];
const locations = [
  { _id: 'demo-location-1', catId: 'demo-orange', campusId: 'main-campus', mapId: 'demo-map', areaName: '第二食堂附近', xRatio: .34, yRatio: .64, isCurrent: true },
  { _id: 'demo-location-2', catId: 'demo-sesame', campusId: 'main-campus', mapId: 'demo-map', areaName: '图书馆附近', xRatio: .72, yRatio: .28, isCurrent: true }
];
module.exports = { cats, locations };
