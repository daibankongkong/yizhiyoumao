const crypto = require('crypto');

const ACTIONS = ['listApplications', 'getApplication', 'reviewApplication', 'listVolunteers', 'assignPermission', 'manageVolunteer'];
const DEFAULT_PERMISSIONS = ['photo.review', 'newCat.review', 'cat.edit', 'location.edit', 'timeline.edit', 'observation.review'];
const PAGE_SIZE = 20;

function createRoles(runtime) {
  const { db, collection, tableName, policy, fault, requirePermission, asIso } = runtime;
  const tc = (tx, name) => tx.collection(tableName(name));
  const invalid = message => fault('INVALID_ARGUMENT', message);
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  function identifier(value) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw invalid('记录编号不正确');
    return value;
  }
  function requestKey(value) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(value)) throw invalid('提交编号不正确');
    return value;
  }
  function text(value, required) {
    if (value === undefined && !required) return '';
    if (typeof value !== 'string') throw invalid('请填写操作理由');
    const result = value.trim();
    if (result.length < (required ? 1 : 0) || result.length > 500 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(result)) throw invalid('操作理由须为 1–500 字');
    return result;
  }
  function version(value) {
    if (!Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER) throw invalid('请使用当前记录版本');
    return value;
  }
  function storedVersion(value) {
    if (value === undefined) return 0; // 旧用户记录尚未包含 roleVersion。
    if (!Number.isSafeInteger(value) || value < 0) throw fault('INVALID_STATE', '记录版本需要核对');
    return value;
  }
  function nextVersion(value) {
    const current = storedVersion(value);
    if (current >= Number.MAX_SAFE_INTEGER) throw fault('INVALID_STATE', '记录版本需要核对');
    return current + 1;
  }
  function permissions(value, fallback) {
    if (value === undefined && fallback) return DEFAULT_PERMISSIONS.slice();
    if (!Array.isArray(value) || value.length > policy.VOLUNTEER.length || new Set(value).size !== value.length || value.some(p => typeof p !== 'string' || !policy.VOLUNTEER.includes(p))) throw invalid('请选择有效的志愿者权限');
    return policy.VOLUNTEER.filter(p => value.includes(p));
  }
  function offset(value) {
    if (value === undefined || value === null || value === '') return 0;
    if (typeof value !== 'string' || !/^offset_(0|[1-9][0-9]{0,5})$/.test(value)) throw invalid('翻页编号不正确');
    return Number(value.slice(7));
  }
  function actorId(auth) {
    if (!auth || !auth.identity || !auth.user || auth.identity.userId !== auth.user._id || typeof auth.identity.openid !== 'string' || !auth.identity.openid || typeof auth.identity.appid !== 'string' || !auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    return identifier(auth.identity.userId);
  }
  async function doc(tx, name, id) {
    try {
      const result = await tc(tx, name).doc(id).get();
      return Array.isArray(result.data) ? result.data[0] || null : result.data || null;
    } catch (error) {
      if (error && typeof error.errMsg === 'string' && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null;
      throw error;
    }
  }
  function checkActor(user, auth, permission) {
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (user._id !== auth.identity.userId || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    requirePermission(user, permission);
    return user;
  }
  async function reader(auth, permission) {
    const result = await collection('users').where({ _id: actorId(auth) }).limit(1).get();
    return checkActor(result.data[0], auth, permission);
  }
  async function reviewer(tx, auth, permission) {
    const actor = checkActor(await doc(tx, 'users', actorId(auth)), auth, permission);
    await tc(tx, 'users').doc(actor._id).update({ data: { lastReviewActionAt: db.serverDate() } });
    return actor;
  }
  function subject(user, actor) {
    if (!policy.validUser(user) || user.deletedAt !== null || typeof user._openid !== 'string' || !user._openid || user.appId !== actor.appId) throw fault('SUBJECT_UNAVAILABLE', '申请者或志愿者账号暂时无法操作');
    if (user._id === actor._id || (user._openid === actor._openid && user.appId === actor.appId)) throw fault('SELF_CHANGE_FORBIDDEN', '请由另一位有权限的超级志愿者处理');
    return user;
  }
  function appDto(record) {
    return {
      id: record._id, ownerUserId: record.ownerUserId, status: record.status, reviewVersion: storedVersion(record.reviewVersion),
      displayName: typeof record.displayName === 'string' ? record.displayName : '', collegeGrade: typeof record.collegeGrade === 'string' ? record.collegeGrade : '',
      availableTime: typeof record.availableTime === 'string' ? record.availableTime : '',
      directions: Array.isArray(record.directions) ? record.directions.filter(d => typeof d === 'string').slice(0, 6) : [],
      introduction: typeof record.introduction === 'string' ? record.introduction : '', reason: typeof record.reason === 'string' ? record.reason : '',
      submittedAt: asIso(record.submittedAt), reviewedAt: asIso(record.reviewedAt), reviewReason: record.reviewReason || ''
    };
  }
  function volunteerDto(user) {
    return { userId: user._id, nickname: typeof user.nickname === 'string' && user.nickname ? user.nickname.slice(0, 30) : '校园观察者', role: user.role,
      permissions: policy.effectivePermissions(user).filter(p => policy.VOLUNTEER.includes(p)), roleVersion: storedVersion(user.roleVersion) };
  }
  async function listApplications(event, auth) {
    await reader(auth, 'application.review');
    const skip = offset(event.cursor);
    const result = await collection('volunteer_applications').where({ status: 'pending', isCurrent: true, deletedAt: null }).orderBy('submittedAt', 'asc').orderBy('_id', 'asc').skip(skip).limit(PAGE_SIZE + 1).get();
    return { items: result.data.slice(0, PAGE_SIZE).map(appDto), nextCursor: result.data.length > PAGE_SIZE ? 'offset_' + (skip + PAGE_SIZE) : null };
  }
  async function getApplication(event, auth) {
    await reader(auth, 'application.review');
    const result = await collection('volunteer_applications').where({ _id: identifier(event.id), status: 'pending', isCurrent: true, deletedAt: null }).limit(1).get();
    return result.data[0] ? appDto(result.data[0]) : null;
  }
  async function listVolunteers(event, auth) {
    await reader(auth, 'volunteer.manage');
    const skip = offset(event.cursor);
    const result = await collection('users').where({ role: db.command.in(['volunteer', 'super_volunteer']), status: 'active', deletedAt: null }).orderBy('_id', 'asc').skip(skip).limit(PAGE_SIZE + 1).get();
    return { items: result.data.slice(0, PAGE_SIZE).map(volunteerDto), nextCursor: result.data.length > PAGE_SIZE ? 'offset_' + (skip + PAGE_SIZE) : null };
  }
  function request(action, auth, key, payload) {
    return { id: 'role_' + hash(actorId(auth) + ':' + action + ':' + key), key, fingerprint: hash(JSON.stringify(payload)) };
  }
  function retry(log, req, actor, action) {
    if (!log) return null;
    if (log.deletedAt !== null || log.operatorUserId !== actor._id || log.requestAction !== action || log.requestKey !== req.key || log.requestFingerprint !== req.fingerprint || !log.result) throw fault('REQUEST_KEY_REUSED', '内容已改变，请重新提交');
    return log.result;
  }
  async function audit(tx, req, actor, details, result) {
    await tc(tx, 'review_logs').add({ data: Object.assign({
      _id: req.id, schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null,
      operatorUserId: actor._id, operatorRole: actor.role, requestId: req.id, operatedAt: db.serverDate(),
      requestKey: req.key, requestFingerprint: req.fingerprint, result
    }, details) });
  }
  async function reviewApplication(event, auth) {
    const id = identifier(event.id), expectedVersion = version(event.expectedVersion), key = requestKey(event.requestKey);
    if (!['approved', 'rejected'].includes(event.decision)) throw invalid('审核结论不正确');
    const reason = text(event.reason, event.decision === 'rejected');
    const suppliedPermissions = permissions(event.permissions, true);
    const granted = event.decision === 'approved' ? suppliedPermissions : [];
    const payload = { id, expectedVersion, decision: event.decision, reason, permissions: granted };
    const req = request('reviewApplication', auth, key, payload);
    return db.runTransaction(async tx => {
      const actor = await reviewer(tx, auth, 'application.review');
      const previous = retry(await doc(tx, 'review_logs', req.id), req, actor, 'reviewApplication');
      if (previous) return previous;
      const application = await doc(tx, 'volunteer_applications', id);
      if (!application || application.deletedAt !== null) throw fault('NOT_FOUND', '申请不存在或不可访问');
      if (storedVersion(application.reviewVersion) !== expectedVersion) throw fault('VERSION_CONFLICT', '申请已更新，请刷新后再审核');
      if (application.status !== 'pending' || application.isCurrent !== true) throw fault('INVALID_STATE', '仅可处理当前待审核申请');
      const applicant = subject(await doc(tx, 'users', identifier(application.ownerUserId)), actor);
      if (applicant.role !== 'user' || applicant.currentVolunteerApplicationId !== id) throw fault('INVALID_STATE', '申请已变化，请核对申请者当前状态');
      const reviewVersion = nextVersion(expectedVersion);
      await tc(tx, 'volunteer_applications').doc(id).update({ data: { status: payload.decision, reviewVersion, reviewerUserId: actor._id,
        reviewedAt: db.serverDate(), reviewReason: reason, grantedPermissions: granted, updatedAt: db.serverDate() } });
      if (payload.decision === 'approved') await tc(tx, 'users').doc(applicant._id).update({ data: {
        role: 'volunteer', permissions: granted, roleVersion: nextVersion(applicant.roleVersion), roleUpdatedAt: db.serverDate(), roleUpdatedBy: actor._id, updatedAt: db.serverDate()
      } });
      const result = { id, status: payload.decision, reviewVersion, role: payload.decision === 'approved' ? 'volunteer' : 'user' };
      await audit(tx, req, actor, { requestAction: 'reviewApplication', targetType: 'application', targetId: id, ownerUserId: applicant._id,
        action: payload.decision === 'approved' ? 'approve' : 'reject', fromStatus: 'pending', toStatus: payload.decision, reason, version: reviewVersion,
        changedFields: payload.decision === 'approved' ? ['status', 'reviewVersion', 'role', 'permissions', 'roleVersion'] : ['status', 'reviewVersion'] }, result);
      return result;
    });
  }
  async function changeVolunteer(event, auth, action) {
    const id = identifier(event.id), expectedVersion = version(event.expectedVersion), key = requestKey(event.requestKey), reason = text(event.reason, true);
    if (action === 'manageVolunteer' && event.operation !== 'revoke') throw invalid('志愿者操作不正确');
    const granted = action === 'assignPermission' ? permissions(event.permissions, false) : [];
    const payload = { id, expectedVersion, reason, permissions: granted, operation: action === 'manageVolunteer' ? 'revoke' : 'assign' };
    const req = request(action, auth, key, payload);
    return db.runTransaction(async tx => {
      const actor = await reviewer(tx, auth, action === 'assignPermission' ? 'permission.assign' : 'volunteer.manage');
      const previous = retry(await doc(tx, 'review_logs', req.id), req, actor, action);
      if (previous) return previous;
      const target = subject(await doc(tx, 'users', id), actor);
      if (target.role !== 'volunteer') throw fault('INVALID_STATE', '仅可修改普通志愿者，超级志愿者需单独核对');
      if (storedVersion(target.roleVersion) !== expectedVersion) throw fault('VERSION_CONFLICT', '志愿者权限已更新，请刷新后重试');
      const role = action === 'manageVolunteer' ? 'user' : 'volunteer', roleVersion = nextVersion(expectedVersion);
      await tc(tx, 'users').doc(id).update({ data: { role, permissions: granted, roleVersion, roleUpdatedAt: db.serverDate(), roleUpdatedBy: actor._id, updatedAt: db.serverDate() } });
      const result = { id, role, permissions: granted, roleVersion };
      await audit(tx, req, actor, { requestAction: action, targetType: 'user', targetId: id, ownerUserId: id,
        action: action === 'manageVolunteer' ? 'assign_role' : 'assign_permission', fromStatus: 'volunteer', toStatus: role, reason, version: roleVersion,
        changedFields: action === 'manageVolunteer' ? ['role', 'permissions', 'roleVersion'] : ['permissions', 'roleVersion'] }, result);
      return result;
    });
  }
  async function handle(event, auth) {
    const handlers = { listApplications, getApplication, reviewApplication, listVolunteers,
      assignPermission: (e, a) => changeVolunteer(e, a, 'assignPermission'), manageVolunteer: (e, a) => changeVolunteer(e, a, 'manageVolunteer') };
    if (!event || !Object.prototype.hasOwnProperty.call(handlers, event.action)) throw fault('INVALID_ACTION', '不支持此操作');
    return handlers[event.action](event, auth);
  }
  return { handle, supports: action => ACTIONS.includes(action) };
}

module.exports = { createRoles, ACTIONS, DEFAULT_PERMISSIONS };
