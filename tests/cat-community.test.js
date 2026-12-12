const test = require('node:test'), assert = require('node:assert/strict');
const { createStore } = require('./helpers/transaction-store');
const { createCatCommunity } = require('../cloudfunctions/yzym_participation/lib/cat-community');
const { publicCommunity, DIMENSIONS } = require('../cloud-shared/cat-community-data');
const identity = { userId: 'u_one', openid: 'openid-one', appid: 'test-app' };
const user = { _id: identity.userId, _openid: identity.openid, appId: identity.appid, role: 'user', status: 'active', deletedAt: null };
const cat = { _id: 'cat_one', visibility: 'published', deletedAt: null };
function harness() {
  const h = createStore({ users: [user], cats: [cat] }, identity), api = createCatCommunity(h.runtime);
  h.call = (event, auth = h.auth()) => api.handle(event, auth);
  h.save = (kind, value, extra = {}) => h.call({ action: 'setCatInteraction', catId: 'cat_one', expectedVersion: h.state.users[0].catInteractions?.[0]?.version || 0, requestKey: 'request_' + Math.random().toString(36).slice(2), kind, value, ...extra });
  return h;
}
const rating = score => Object.fromEntries(DIMENSIONS.map(d => [d.key, score]));
test('收藏只关联可信本人，显式设值重试不重复计数，取消后统计归零', async () => {
  const h = harness(); const p = { action: 'setCatInteraction', catId: 'cat_one', kind: 'favorite', value: true, expectedVersion: 0, requestKey: 'favorite_001', ownerUserId: 'other', communityStats: { favoriteCount: 9999 } };
  await Promise.all([h.call(p), h.call(p)]);
  assert.equal(h.state.cats[0].communityStats.favoriteCount, 1); assert.equal(h.state.users[0].catInteractions[0].version, 1);
  assert.deepEqual((await h.call({ action: 'getFavorites', userId: 'other' })).catIds, ['cat_one']);
  await h.save('favorite', false); assert.equal(h.state.cats[0].communityStats.favoriteCount, 0);
  assert.deepEqual((await h.call({ action: 'getFavorites' })).catIds, []);
  assert.equal(h.state.users[0].role, 'user');
});
test('评分每人一份，修改和移除会减去旧分，不接受客户端综合分', async () => {
  const h = harness(); await h.save('rating', rating(5));
  assert.equal(publicCommunity(h.state.cats[0].communityStats).overall, 5);
  await h.save('rating', { ...rating(3), energy: 4 });
  assert.equal(h.state.cats[0].communityStats.ratingCount, 1);
  assert.equal(publicCommunity(h.state.cats[0].communityStats).overall, 3.2);
  assert.equal(h.state.cats[0].communityStats.ratingSums.manners, 3);
  await assert.rejects(h.save('rating', { ...rating(5), overall: 5 }), { businessCode: 'INVALID_ARGUMENT' });
  await h.save('rating', null); assert.equal(publicCommunity(h.state.cats[0].communityStats).overall, null);
  assert.equal(h.state.cats[0].communityStats.ratingCount, 0);
  assert.ok(Object.values(h.state.cats[0].communityStats.ratingSums).every(n => n === 0));
});
test('两位用户的平均分按真实人数计算，个人读取不含其他账号', async () => {
  const h = harness(); await h.save('rating', rating(5));
  const two = { userId: 'u_two', openid: 'openid-two', appid: identity.appid };
  h.state.users.push({ ...user, _id: two.userId, _openid: two.openid });
  await h.call({ action: 'setCatInteraction', catId: 'cat_one', kind: 'rating', value: rating(3), expectedVersion: 0, requestKey: 'two_rating_001' }, { identity: two });
  const summary = publicCommunity(h.state.cats[0].communityStats);
  assert.equal(summary.ratingCount, 2); assert.equal(summary.overall, 4);
  assert.ok(!JSON.stringify(summary).includes('openid')); assert.ok(!JSON.stringify(summary).includes('u_one'));
  const mine = await h.call({ action: 'getCatInteraction', catId: 'cat_one' });
  assert.deepEqual(mine.mine.rating, rating(5)); assert.ok(!JSON.stringify(mine).includes('u_two'));
});
test('徽章每人一枚，改赠、重复设值和撤回不刷数量', async () => {
  const h = harness(); await h.save('badge', 'foodie'); await h.save('badge', 'foodie');
  await h.save('badge', 'friendly');
  let counts = h.state.cats[0].communityStats.badgeCounts; assert.equal(counts.foodie, 0); assert.equal(counts.friendly, 1);
  await h.save('badge', ''); counts = h.state.cats[0].communityStats.badgeCounts;
  assert.ok(Object.values(counts).every(n => n === 0));
});
test('版本冲突与请求键复用不会覆盖其他窗口的评分或收藏', async () => {
  const h = harness(); const p = { action: 'setCatInteraction', catId: 'cat_one', kind: 'favorite', value: true, expectedVersion: 0, requestKey: 'favorite_001' };
  await h.call(p); await assert.rejects(h.call({ ...p, value: false }), { businessCode: 'REQUEST_KEY_REUSED' });
  await assert.rejects(h.call({ ...p, kind: 'rating', value: rating(1), requestKey: 'rating_stale' }), { businessCode: 'VERSION_CONFLICT' });
  assert.equal(h.state.cats[0].communityStats.favoriteCount, 1); assert.equal(h.state.cats[0].communityStats.ratingCount, 0);
});
test('事务失败、封禁与身份不匹配不会留下统计或私有记录', async () => {
  const h = harness(); h.failNextCommit(); await assert.rejects(h.save('rating', rating(5)));
  assert.equal(h.state.users[0].catInteractions, undefined); assert.equal(h.state.cats[0].communityStats, undefined);
  h.beforeNextTransaction(s => { s.users[0].status = 'suspended'; });
  await assert.rejects(h.save('favorite', true), { businessCode: 'ACCOUNT_UNAVAILABLE' });
  h.state.users[0].status = 'active'; h.state.users[0]._openid = 'changed';
  await assert.rejects(h.save('badge', 'friendly'), { businessCode: 'IDENTITY_MISMATCH' });
});
test('未公开、撤回档案不能互动；输入范围与未知徽章严格校验', async () => {
  const h = harness(); h.state.cats[0].visibility = 'draft';
  assert.equal((await h.call({ action: 'getCatInteraction', catId: 'cat_one' })).available, false);
  await assert.rejects(h.save('favorite', true), { businessCode: 'CAT_NOT_AVAILABLE' });
  h.state.cats[0].visibility = 'published';
  for (const [kind,value] of [['favorite','true'],['rating',rating(0)],['rating',rating(6)],['rating',{}],['rating',[]],['badge','untrusted']]) await assert.rejects(h.save(kind,value), { businessCode: 'INVALID_ARGUMENT' });
  await assert.rejects(h.save('favorite',true,{catId:{$ne:null}}), { businessCode:'INVALID_ARGUMENT' });
});
test('公开空统计显示待评分，不虚构默认五星且不暴露内部字段', () => {
  const empty = publicCommunity(null); assert.equal(empty.overall,null); assert.equal(empty.ratingCount,0); assert.ok(empty.badges.every(b=>b.count===0));
  assert.equal(publicCommunity({ratingCount:10,ratingSums:{manners:9999}}).overall,null);
  assert.equal(publicCommunity({favoriteCount:-1,ownerUserId:'secret'}).favoriteCount,0);
  assert.ok(!JSON.stringify(publicCommunity({ownerUserId:'secret'})).includes('secret'));
});
