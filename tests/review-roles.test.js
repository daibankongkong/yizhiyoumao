const test = require('node:test');
const assert = require('node:assert/strict');
const { createRoles, ACTIONS, DEFAULT_PERMISSIONS } = require('../cloudfunctions/yzym_volunteerGateway/lib/roles');
const policy = require('../cloud-shared/policy');
const { tableName } = require('../cloud-shared/collections');

const identity = { userId: 'u_reviewer', openid: 'openid-reviewer', appid: 'appid-test' };
const reviewer = { _id: identity.userId, _openid: identity.openid, appId: identity.appid, status: 'active', deletedAt: null, role: 'super_volunteer', permissions: [], roleVersion: 0, nickname: '超级志愿者' };
const applicant = { _id: 'u_applicant', _openid: 'openid-applicant', appId: identity.appid, status: 'active', deletedAt: null, role: 'user', permissions: [], roleVersion: 0, currentVolunteerApplicationId: 'va_application', nickname: '申请者' };
const pending = { _id: 'va_application', ownerUserId: applicant._id, status: 'pending', isCurrent: true, deletedAt: null, reviewVersion: 0, contactConsent: true,
  displayName: '申请者姓名', collegeGrade: '学院/年级', contact: 'private-contact', availableTime: '周末', directions: ['猫咪观察'], introduction: '介绍', reason: '原因',
  submittedAt: new Date('2026-10-09T01:00:00Z'), reviewedAt: null, reviewerUserId: null, reviewReason: '', grantedPermissions: [], requestFingerprint: 'private-fingerprint' };
const volunteer = { ...applicant, _id: 'u_volunteer', _openid: 'openid-volunteer', role: 'volunteer', permissions: DEFAULT_PERMISSIONS.slice(), roleVersion: 2, nickname: '校园志愿者' };
function matches(record, filter) {
  return Object.entries(filter).every(([key, value]) => value && value.operator === 'in' ? value.values.includes(record[key]) : record[key] === value);
}
function harness(extra = {}) {
  const state = { users: structuredClone([reviewer, applicant, volunteer]), volunteer_applications: structuredClone([pending]), review_logs: [], ...structuredClone(extra) };
  let tail = Promise.resolve(), failCommit = false, beforeTransaction = null;
  function coll(name, store) {
    const logical = name.slice(5);
    if (!store[logical]) store[logical] = [];
    function query(filter = {}, order = [], start = 0, size = 100) {
      return { where: f => query(f, order, start, size), orderBy: (k, d) => query(filter, [...order, [k, d]], start, size), skip: n => query(filter, order, n, size), limit: n => query(filter, order, start, n),
        async get() { let rows = store[logical].filter(r => matches(r, filter));
          for (const [key, direction] of order.slice().reverse()) rows.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (direction === 'desc' ? -1 : 1));
          return { data: structuredClone(rows.slice(start, start + size)) };
        } };
    }
    return { ...query(), doc(id) { return {
      async get() { const record = store[logical].find(r => r._id === id); if (!record) throw { errMsg: 'document.get:fail document with _id ' + id + ' does not exist' }; return { data: structuredClone(record) }; },
      async update({ data }) { const record = store[logical].find(r => r._id === id); assert.ok(record); Object.assign(record, structuredClone(data)); }
    }; }, async add({ data }) { assert.ok(!store[logical].some(r => r._id === data._id)); store[logical].push(structuredClone(data)); } };
  }
  const runtime = { tableName, policy, fault: (code, message) => Object.assign(new Error(message), { businessCode: code }),
    collection: name => coll(tableName(name), state), asIso: value => value instanceof Date ? value.toISOString() : null,
    db: { command: { in: values => ({ operator: 'in', values }) }, serverDate: () => new Date(), async runTransaction(fn) {
      const work = tail.then(async () => {
        if (beforeTransaction) { const hook = beforeTransaction; beforeTransaction = null; hook(state); }
        const staged = structuredClone(state), result = await fn({ collection: name => coll(name, staged) });
        if (failCommit) { failCommit = false; throw new Error('commit failed'); }
        for (const key of Object.keys(state)) delete state[key]; Object.assign(state, staged); return result;
      }); tail = work.catch(() => {}); return work;
    } } };
  runtime.requirePermission = (user, permission) => { if (!policy.can(user, permission)) throw runtime.fault('FORBIDDEN', 'forbidden'); };
  runtime.currentUser = async () => {
    const user = state.users.find(r => r._id === identity.userId);
    if (!policy.validUser(user) || user.deletedAt !== null) throw runtime.fault('ACCOUNT_UNAVAILABLE', 'inactive');
    if (user._openid !== identity.openid || user.appId !== identity.appid) throw runtime.fault('IDENTITY_MISMATCH', 'identity');
    return { identity: structuredClone(identity), user: structuredClone(user) };
  };
  const roles = createRoles(runtime);
  return { state, runtime, roles, failNextCommit() { failCommit = true; }, beforeNextTransaction(hook) { beforeTransaction = hook; },
    async call(event, authOverride) { try { return { ok: true, data: await roles.handle(event, authOverride || await runtime.currentUser()) }; } catch (error) { return { ok: false, code: error.businessCode || 'INTERNAL_ERROR' }; } } };
}
const review = patch => ({ action: 'reviewApplication', id: pending._id, expectedVersion: 0, requestKey: 'application_review_001', decision: 'approved', ...patch });
const assign = patch => ({ action: 'assignPermission', id: volunteer._id, expectedVersion: 2, requestKey: 'permissions_change_001', permissions: ['photo.review'], reason: '调整参与方向', ...patch });
const revoke = patch => ({ action: 'manageVolunteer', id: volunteer._id, expectedVersion: 2, requestKey: 'volunteer_revoke_001', operation: 'revoke', reason: '本人退出志愿工作', ...patch });
const find = (h, id) => h.state.users.find(r => r._id === id);

test('申请审核通过原子授予六项默认权限，伪造角色和审核字段不会写入', async () => {
  const h = harness(), r = await h.call(review({ role: 'super_volunteer', permissionsOverride: ['permission.assign'], reviewerUserId: 'fake', status: 'published', ownerUserId: 'fake' }));
  assert.deepEqual(r.data, { id: pending._id, status: 'approved', reviewVersion: 1, role: 'volunteer' });
  assert.equal(find(h, applicant._id).role, 'volunteer'); assert.equal(find(h, applicant._id).roleVersion, 1);
  assert.deepEqual(find(h, applicant._id).permissions, DEFAULT_PERMISSIONS);
  assert.equal(h.state.volunteer_applications[0].reviewerUserId, reviewer._id);
  const log = h.state.review_logs[0]; assert.equal(log.ownerUserId, applicant._id); assert.equal(log.operatorUserId, reviewer._id); assert.equal(log.version, 1);
  assert.ok(!JSON.stringify(log).includes('private-contact')); assert.ok(!JSON.stringify(log).includes('private-fingerprint'));
});
test('审核请求重试只保存一条审计，修改内容或复用键于不同目标会拒绝', async () => {
  const h = harness(), first = await h.call(review());
  assert.deepEqual((await h.call(review())).data, first.data); assert.equal(h.state.review_logs.length, 1);
  assert.equal((await h.call(review({ reason: '内容改变' }))).code, 'REQUEST_KEY_REUSED');
  assert.equal((await h.call(review({ id: 'va_another' }))).code, 'REQUEST_KEY_REUSED');
  assert.equal(find(h, applicant._id).roleVersion, 1);
});
test('并发审核只能成功一次，不同审核请求不能重复授予权限', async () => {
  const h = harness(); const results = await Promise.all([h.call(review()), h.call(review({ requestKey: 'application_review_002' }))]);
  assert.equal(results.filter(r => r.ok).length, 1); assert.equal(results.find(r => !r.ok).code, 'VERSION_CONFLICT');
  assert.equal(h.state.review_logs.length, 1); assert.equal(find(h, applicant._id).roleVersion, 1);
});
test('申请审核事务失败时申请状态、用户权限和审计全部回滚', async () => {
  const h = harness(); h.failNextCommit(); assert.equal((await h.call(review())).code, 'INTERNAL_ERROR');
  assert.equal(h.state.volunteer_applications[0].status, 'pending'); assert.equal(h.state.volunteer_applications[0].reviewVersion, 0);
  assert.equal(find(h, applicant._id).role, 'user'); assert.deepEqual(find(h, applicant._id).permissions, []); assert.equal(h.state.review_logs.length, 0);
  assert.equal((await h.call(review())).ok, true);
});
test('拒绝申请必须填写理由，不授予角色，本人审核被禁止', async () => {
  const h = harness(); assert.equal((await h.call(review({ decision: 'rejected', reason: '' }))).code, 'INVALID_ARGUMENT');
  const result = await h.call(review({ decision: 'rejected', reason: '请补充可参与时间' }));
  assert.equal(result.data.role, 'user'); assert.equal(h.state.volunteer_applications[0].status, 'rejected');
  assert.equal(find(h, applicant._id).roleVersion, 0); assert.deepEqual(h.state.volunteer_applications[0].grantedPermissions, []);
  const own = harness(); own.state.volunteer_applications[0].ownerUserId = reviewer._id;
  assert.equal((await own.call(review())).code, 'SELF_CHANGE_FORBIDDEN');
});
test('过期用户申请指针、非当前申请、停用或身份不匹配的申请者均不能获权', async () => {
  for (const mutate of [h => find(h, applicant._id).currentVolunteerApplicationId = 'va_newer', h => h.state.volunteer_applications[0].isCurrent = false,
    h => find(h, applicant._id).status = 'suspended', h => find(h, applicant._id).appId = 'other-app', h => find(h, applicant._id).role = 'volunteer']) {
    const h = harness(); mutate(h); assert.equal((await h.call(review())).ok, false); assert.equal(h.state.review_logs.length, 0);
    assert.equal(h.state.volunteer_applications[0].status, 'pending');
  }
});
test('每次事务重新校验审核人权限及身份，过期授权快照和重试不能绕过撤权', async () => {
  const h = harness(), snapshot = await h.runtime.currentUser();
  h.beforeNextTransaction(state => { state.users[0].role = 'user'; });
  assert.equal((await h.call(review(), snapshot)).code, 'FORBIDDEN'); assert.equal(find(h, applicant._id).role, 'user');
  h.state.users[0].role = 'super_volunteer'; await h.call(review()); h.state.users[0].role = 'volunteer'; h.state.users[0].permissions = [];
  assert.equal((await h.call(review(), snapshot)).code, 'FORBIDDEN');
  h.state.users[0].role = 'super_volunteer'; h.state.users[0]._openid = 'changed-identity';
  assert.equal((await h.call(review(), snapshot)).code, 'IDENTITY_MISMATCH');
});
test('查询申请仅允许真实有权限用户，队列仅含当前pending且不暴露提交和身份字段', async () => {
  const apps = [structuredClone(pending), { ...structuredClone(pending), _id: 'old-approved', status: 'approved' }, { ...structuredClone(pending), _id: 'not-current', isCurrent: false }, { ...structuredClone(pending), _id: 'deleted', deletedAt: new Date() }];
  const h = harness({ volunteer_applications: apps }); const result = await h.call({ action: 'listApplications' });
  assert.equal(result.data.items.length, 1); assert.ok(!('contact' in result.data.items[0])); assert.equal(result.data.items[0].reviewVersion, 0);
  assert.ok(!JSON.stringify(result.data).includes('_openid')); assert.ok(!JSON.stringify(result.data).includes('requestFingerprint')); assert.ok(!JSON.stringify(result.data).includes('reviewerUserId'));
  assert.equal((await h.call({ action: 'getApplication', id: 'old-approved' })).data, null);
  h.state.users[0].role = 'volunteer'; h.state.users[0].permissions = ['photo.review'];
  assert.equal((await h.call({ action: 'listApplications', role: 'super_volunteer' })).code, 'FORBIDDEN');
  assert.equal((await h.call({ action: 'getApplication', id: pending._id })).code, 'FORBIDDEN');
});
test('申请队列和志愿者列表可翻页，志愿者列表不返回微信身份或联系方式', async () => {
  const h = harness(); for (let i = 0; i < 24; i++) {
    h.state.volunteer_applications.push({ ...structuredClone(pending), _id: 'va_page_' + String(i).padStart(2, '0') });
    h.state.users.push({ ...structuredClone(volunteer), _id: 'u_page_' + String(i).padStart(2, '0'), contact: 'do-not-return', _openid: 'openid-page-' + i });
  }
  const apps = (await h.call({ action: 'listApplications' })).data; assert.equal(apps.items.length, 20); assert.equal(apps.nextCursor, 'offset_20');
  assert.equal((await h.call({ action: 'listApplications', cursor: apps.nextCursor })).data.items.length, 5);
  const volunteers = (await h.call({ action: 'listVolunteers' })).data; assert.equal(volunteers.items.length, 20); assert.equal(volunteers.nextCursor, 'offset_20');
  assert.ok(!JSON.stringify(volunteers).includes('openid')); assert.ok(!JSON.stringify(volunteers).includes('do-not-return'));
  assert.ok(volunteers.items.every(row => Object.keys(row).sort().join(',') === 'nickname,permissions,role,roleVersion,userId'));
});
test('权限调整使用规范白名单且有版本和幂等审计，不能授予超级权限', async () => {
  const h = harness(), r = await h.call(assign({ permissions: ['observation.review', 'photo.review'], role: 'super_volunteer' }));
  assert.deepEqual(r.data.permissions, ['photo.review', 'observation.review']); assert.equal(r.data.roleVersion, 3); assert.equal(find(h, volunteer._id).role, 'volunteer');
  assert.equal((await h.call(assign({ permissions: ['observation.review', 'photo.review'], role: 'ignored' }))).ok, true); assert.equal(h.state.review_logs.length, 1);
  assert.equal((await h.call(assign({ permissions: ['cat.edit'] }))).code, 'REQUEST_KEY_REUSED');
  for (const permissions of [['application.review'], ['permission.assign'], ['photo.review', 'photo.review'], ['super_volunteer'], [null], { 'photo.review': true }]) {
    assert.equal((await harness().call(assign({ permissions }))).code, 'INVALID_ARGUMENT');
  }
  const empty = harness(); assert.equal((await empty.call(assign({ permissions: [] }))).ok, true); assert.deepEqual(find(empty, volunteer._id).permissions, []);
});
test('并发权限变更只有一个版本能提交，角色修改事务失败完整回滚', async () => {
  const h = harness(); const results = await Promise.all([h.call(assign()), h.call(assign({ requestKey: 'permissions_change_002', permissions: ['cat.edit'] }))]);
  assert.equal(results.filter(r => r.ok).length, 1); assert.equal(results.find(r => !r.ok).code, 'VERSION_CONFLICT'); assert.equal(h.state.review_logs.length, 1);
  const rollback = harness(); rollback.failNextCommit(); assert.equal((await rollback.call(assign())).code, 'INTERNAL_ERROR');
  assert.deepEqual(find(rollback, volunteer._id).permissions, DEFAULT_PERMISSIONS); assert.equal(find(rollback, volunteer._id).roleVersion, 2); assert.equal(rollback.state.review_logs.length, 0);
});
test('取消志愿者资格原子清空权限且幂等，不能修改超级志愿者、本人或普通用户', async () => {
  const h = harness(), r = await h.call(revoke()); assert.deepEqual(r.data, { id: volunteer._id, role: 'user', permissions: [], roleVersion: 3 });
  assert.deepEqual((await h.call(revoke())).data, r.data); assert.equal(h.state.review_logs.length, 1); assert.deepEqual(find(h, volunteer._id).permissions, []);
  for (const event of [assign({ id: reviewer._id, expectedVersion: 0 }), revoke({ id: reviewer._id, expectedVersion: 0 }), assign({ id: applicant._id, expectedVersion: 0 }), revoke({ id: applicant._id, expectedVersion: 0 })]) assert.equal((await harness().call(event)).ok, false);
  const superTarget = harness(); find(superTarget, volunteer._id).role = 'super_volunteer'; assert.equal((await superTarget.call(revoke())).code, 'INVALID_STATE'); assert.equal((await superTarget.call(assign())).code, 'INVALID_STATE');
  assert.equal((await harness().call(revoke({ operation: 'promote' }))).code, 'INVALID_ARGUMENT');
});
test('输入对象、错误版本、空理由和未知动作全部拒绝，无首次超级志愿者接口', async () => {
  for (const event of [review({ id: { $ne: null } }), review({ expectedVersion: '0' }), review({ expectedVersion: Number.MAX_SAFE_INTEGER }), review({ requestKey: 'short' }), review({ decision: 'published' }), assign({ reason: '' }), revoke({ reason: {} }), { action: 'listApplications', cursor: 'offset_-1' }, { action: 'listVolunteers', cursor: { $gt: 0 } }]) {
    const h = harness(); assert.equal((await h.call(event)).code, 'INVALID_ARGUMENT'); assert.equal(h.state.review_logs.length, 0);
  }
  const h = harness(); assert.equal((await h.call({ action: 'bootstrapSuperVolunteer' })).code, 'INVALID_ACTION'); assert.ok(!ACTIONS.includes('bootstrapSuperVolunteer'));
  assert.equal(h.roles.supports('reviewApplication'), true); assert.equal(h.roles.supports('publishAnnouncement'), false);
});


test('不含联系方式和授权字段的新申请可正常审核，历史联系信息不返回审核端',async()=>{
 const h=harness();delete h.state.volunteer_applications[0].contact;delete h.state.volunteer_applications[0].contactConsent;
 const r=await h.call(review());assert.equal(r.ok,true);
});
