const crypto = require('crypto');
const { DIMENSIONS, BADGES, publicCommunity } = require('./cat-community-data');
const ACTIONS = ['getCatInteraction', 'setCatInteraction', 'getFavorites'];
function createCatCommunity(runtime) {
  const { db, collection, tableName, policy, requirePermission, fault } = runtime;
  function id(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw fault('INVALID_ARGUMENT', '猫咪编号无效'); return value; }
  const visible = cat => cat && cat.deletedAt === null && cat.visibility === 'published';
  async function doc(tx, name, key) {
    try { const r = await tx.collection(tableName(name)).doc(key).get(); return Array.isArray(r.data) ? r.data[0] : r.data; }
    catch (e) { if (e && typeof e.errMsg === 'string' && e.errMsg.includes('document with _id ' + key + ' does not exist')) return null; throw e; }
  }
  function check(user, auth) {
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (user._id !== auth.identity.userId || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    requirePermission(user, 'self.read'); return user;
  }
  function entries(user) {
    const rows = user.catInteractions === undefined ? [] : user.catInteractions;
    if (!Array.isArray(rows) || rows.length > 200 || new Set(rows.map(r => r.catId)).size !== rows.length) throw fault('INVALID_STATE', '互动记录需要重新核对');
    return rows;
  }
  function mine(row, catId) { return { catId, version: row ? row.version : 0, favorite: !!(row && row.favorite), rating: row && row.rating || null, badge: row && row.badge || '' }; }
  async function freshUser(auth) {
    const r = await collection('users').where({ _id: auth.identity.userId }).limit(1).get(); return check(r.data[0], auth);
  }
  async function getCatInteraction(event, auth) {
    const catId = id(event.catId), user = await freshUser(auth);
    const r = await collection('cats').where({ _id: catId, visibility: 'published', deletedAt: null }).limit(1).get();
    if (!r.data[0]) return { available: false };
    return { available: true, mine: mine(entries(user).find(r => r.catId === catId), catId) };
  }
  async function getFavorites(event, auth) {
    const user = await freshUser(auth);
    return { catIds: entries(user).filter(r => r.favorite === true).map(r => r.catId) };
  }
  function payload(event) {
    const catId = id(event.catId), { kind, value, expectedVersion, requestKey } = event;
    if (!['favorite', 'rating', 'badge'].includes(kind) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= 1000000 || typeof requestKey !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(requestKey)) throw fault('INVALID_ARGUMENT', '互动操作无效，请重新读取');
    if (kind === 'favorite' && typeof value !== 'boolean') throw fault('INVALID_ARGUMENT', '请选择收藏状态');
    if (kind === 'badge' && value !== '' && !BADGES.some(b => b.key === value)) throw fault('INVALID_ARGUMENT', '徽章类型无效');
    if (kind === 'rating' && value !== null && (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== DIMENSIONS.length || DIMENSIONS.some(d => !Number.isInteger(value[d.key]) || value[d.key] < 1 || value[d.key] > 5))) throw fault('INVALID_ARGUMENT', '请为每项选择 1–5 颗星');
    return { catId, kind, value: kind === 'rating' && value !== null ? Object.fromEntries(DIMENSIONS.map(d => [d.key, value[d.key]])) : value, expectedVersion, requestKey };
  }
  async function setCatInteraction(event, auth) {
    const p = payload(event), fingerprint = crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex');
    return db.runTransaction(async tx => {
      // 同一事务内串行读写，并用用户文档与封禁/撤权操作争用。
      const user = check(await doc(tx, 'users', auth.identity.userId), auth);
      const cat = await doc(tx, 'cats', p.catId);
      if (!visible(cat)) throw fault('CAT_NOT_AVAILABLE', '这份档案暂未公开，请返回图鉴');
      const rows = entries(user), position = rows.findIndex(r => r.catId === p.catId);
      const old = position >= 0 ? rows[position] : { catId: p.catId, version: 0, favorite: false, rating: null, badge: '' };
      if (old.lastRequestKey === p.requestKey) {
        if (old.lastFingerprint !== fingerprint) throw fault('REQUEST_KEY_REUSED', '提交内容已改变，请重新提交');
        return { mine: mine(old, p.catId), summary: publicCommunity(cat.communityStats) };
      }
      if (!Number.isSafeInteger(old.version) || old.version !== p.expectedVersion) throw fault('VERSION_CONFLICT', '互动记录已更新，请重新读取后再操作');
      if (position < 0 && rows.length >= 200) throw fault('INTERACTION_LIMIT', '暂时无法为更多猫咪新增互动，请联系管理员');
      const s = cat.communityStats || {}, count = n => {
        if (n === undefined) return 0;
        if (!Number.isSafeInteger(n) || n < 0 || n > 100000000) throw fault('INVALID_STATE', '互动统计需要核对'); return n;
      };
      const stats = { favoriteCount: count(s.favoriteCount), ratingCount: count(s.ratingCount), ratingSums: {}, badgeCounts: {} };
      DIMENSIONS.forEach(d => { stats.ratingSums[d.key] = count(s.ratingSums && s.ratingSums[d.key]); });
      BADGES.forEach(b => { stats.badgeCounts[b.key] = count(s.badgeCounts && s.badgeCounts[b.key]); });
      const next = { ...old, [p.kind]: p.value, version: old.version + 1, lastRequestKey: p.requestKey, lastFingerprint: fingerprint };
      if (p.kind === 'favorite') stats.favoriteCount += Number(p.value) - Number(old.favorite === true);
      if (p.kind === 'rating') {
        stats.ratingCount += Number(p.value !== null) - Number(!!old.rating);
        DIMENSIONS.forEach(d => { stats.ratingSums[d.key] += (p.value ? p.value[d.key] : 0) - (old.rating ? old.rating[d.key] : 0); });
      }
      if (p.kind === 'badge') {
        if (old.badge && BADGES.some(b => b.key === old.badge)) stats.badgeCounts[old.badge]--;
        if (p.value) stats.badgeCounts[p.value]++;
      }
      [stats.favoriteCount, stats.ratingCount, ...Object.values(stats.ratingSums), ...Object.values(stats.badgeCounts)].forEach(count);
      if (position >= 0) rows[position] = next; else rows.push(next);
      await tx.collection(tableName('users')).doc(user._id).update({ data: { catInteractions: rows } });
      await tx.collection(tableName('cats')).doc(cat._id).update({ data: { communityStats: stats } });
      return { mine: mine(next, p.catId), summary: publicCommunity(stats) };
    });
  }
  return { supports: action => ACTIONS.includes(action), handle(event, auth) {
    const actions = { getCatInteraction, setCatInteraction, getFavorites };
    if (!Object.prototype.hasOwnProperty.call(actions, event.action)) throw fault('INVALID_ACTION', '不支持此互动操作');
    return actions[event.action](event, auth);
  } };
}
module.exports = { createCatCommunity, ACTIONS };
