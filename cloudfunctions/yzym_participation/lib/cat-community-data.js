const DIMENSIONS = [
  { key: 'manners', label: '猫德' }, { key: 'looks', label: '颜值' },
  { key: 'social', label: '社交' }, { key: 'appetite', label: '干饭' },
  { key: 'energy', label: '活力' }
];
const BADGES = [
  { key: 'campus_star', label: '校园明星', description: '一眼就能认出的小明星' },
  { key: 'friendly', label: '社交达人', description: '愿意和人保持友好距离' },
  { key: 'foodie', label: '干饭选手', description: '认真享受每一餐' },
  { key: 'sunshine', label: '晒太阳专家', description: '总能找到舒服的位置' }
];
const ADOPTION = [
  { value: 'unknown', label: '领养情况待确认' }, { value: 'not_adopted', label: '未领养' },
  { value: 'open', label: '寻找领养' }, { value: 'fostered', label: '寄养中' },
  { value: 'adopted', label: '已领养' }
];
const integer = value => Number.isSafeInteger(value) && value >= 0 && value <= 100000000 ? value : 0;
function publicCommunity(value) {
  const s = value && typeof value === 'object' ? value : {}, count = integer(s.ratingCount);
  const dimensions = DIMENSIONS.map(d => {
    const sum = integer(s.ratingSums && s.ratingSums[d.key]);
    return { key: d.key, label: d.label, value: count && sum >= count && sum <= count * 5 ? Number((sum / count).toFixed(1)) : null };
  });
  const complete = count && dimensions.every(d => d.value !== null);
  return { favoriteCount: integer(s.favoriteCount), ratingCount: count,
    overall: complete ? Number((dimensions.reduce((sum, d) => sum + d.value, 0) / dimensions.length).toFixed(1)) : null,
    dimensions, badges: BADGES.map(b => ({ key: b.key, label: b.label, description: b.description, count: integer(s.badgeCounts && s.badgeCounts[b.key]) })) };
}
module.exports = { DIMENSIONS, BADGES, ADOPTION, publicCommunity };
