// 图鉴和投稿核对共用。只读公开字段，别名和地点可以分别命中不同词。
const { areas } = require('./campus-area');
const fields = new WeakMap();
const coatHints = { 橘猫: '橘', 小橘猫: '橘', 小黑猫: '黑', 黑猫: '黑', 白猫: '白', 小白猫: '白', 黑白猫: '奶牛', 黑白: '奶牛', 奶牛猫: '奶牛' };

function searchFields(cat) {
  let cached = fields.get(cat);
  if (!cached) {
    const coat = cat.coatColor || '';
    const location = cat.frequentLocationName || '';
    const aliases = Array.isArray(cat.aliases) ? cat.aliases : [];
    const text = [cat.name, ...aliases, coat, location].filter(Boolean).join(' ').toLowerCase();
    cached = { text, coat, location };
    fields.set(cat, cached);
  }
  return cached;
}

function catMatcher(keyword) {
  const query = String(keyword || '').trim().toLowerCase();
  const terms = query.split(/[\s，,、·]+/).filter(Boolean);
  return cat => {
    const { text, coat, location } = searchFields(cat);
    if (text.includes(query)) return true;
    return terms.length > 0 && terms.every(term => {
      if (text.includes(term)) return true;
      // 允许“食堂橘白”“橘猫食堂”等连写，不把任意汉字拆开做模糊匹配。
      const area = areas.find(place =>
        location.includes(place) && (term.startsWith(place) || term.endsWith(place)));
      const color = area ? term.replace(area, '') : term;
      return !!color && (coat.includes(color) || (Object.prototype.hasOwnProperty.call(coatHints, color)
        && coat.includes(coatHints[color])) || (color === '黑白猫' && coat.includes('黑白')));
    });
  };
}

module.exports = { catMatcher };
