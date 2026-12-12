// 首次打开、点击首页和主动刷新时随机；静默核验保持已有顺序。
function shuffled(items, random = Math.random) {
  const result = items.slice();
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}
function orderCats(cats, previousIds = [], reshuffle = false, random = Math.random) {
  if (reshuffle || !previousIds.length) {
    const result = shuffled(cats, random);
    // 少量猫咪时容易抽到相同排列，主动换序至少改变一个位置。
    if (reshuffle && result.length > 1 && result.length === previousIds.length &&
        result.every((cat, index) => cat._id === previousIds[index])) {
      result.push(result.shift());
    }
    return result;
  }
  const byId = new Map(cats.map(cat => [cat._id, cat]));
  const known = previousIds.filter(id => byId.has(id)).map(id => byId.get(id));
  const previous = new Set(previousIds);
  return known.concat(shuffled(cats.filter(cat => !previous.has(cat._id)), random));
}
module.exports = { shuffled, orderCats };
