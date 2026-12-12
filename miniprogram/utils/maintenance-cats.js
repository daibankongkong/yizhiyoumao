const { presentCat } = require('./labels');

// 维护资格和名字以已验权的列表为准；公开资料只补充辨认信息。
function maintenanceCats(records, publicCats, query, failedImages = {}) {
  const keyword = String(query || '').trim().toLocaleLowerCase();
  return (records || []).filter(cat => String(cat.name || '').toLocaleLowerCase().includes(keyword)).map(cat => {
    const publicCat = publicCats[cat.id], known = Object.prototype.hasOwnProperty.call(publicCats, cat.id);
    const unavailable = known && publicCat === null;
    const meta = publicCat ? [publicCat.sexLabel, publicCat.coatColor].filter(Boolean).join(' · ') : '';
    return {
      id: cat.id, name: cat.name || '名字待补充', statusLabel: presentCat({ status: cat.status || publicCat && publicCat.status }).statusLabel,
      cover: publicCat && !failedImages[cat.id] ? publicCat.coverFileId || '' : '',
      photoNote: failedImages[cat.id] ? '照片加载失败' : publicCat ? '暂无封面' : '封面待加载',
      meta: unavailable ? '公开资料已变化，请刷新列表' : meta || '进入后核对详细资料',
      location: publicCat ? publicCat.locationName || publicCat.frequentLocationName || '地点待补充' : '',
      unavailable
    };
  });
}

module.exports = { maintenanceCats };
