const v = require('./validation');
const { checkNickname } = require('./nickname-safety');

function createProfile(runtime, helpers) {
  const { db, tableName, requirePermission, fault, policy } = runtime;
  const { config, document, txDocument, checkInTransaction, usableSession, consume, download, image } = helpers;
  const version = user => Number.isSafeInteger(user.profileVersion) && user.profileVersion >= 0 ? user.profileVersion : 0;
  const dto = user => ({ userId: user._id, nickname: user.nickname || '校园观察者', avatarFileId: user.avatarFileId || '',
    role: user.role, permissions: policy.effectivePermissions(user), status: user.status,
    profileVersion: version(user), rankingConsent: user.rankingConsent === true });
  async function current(auth) {
    const user = await document('users', auth.user._id);
    if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    requirePermission(user, 'self.read');
    return user;
  }
  function boundFile(user, session) {
    const prefix = 'cloud://' + config.environmentId + '.' + config.storageBucket + '/' + config.sealedPrefix + user._id + '/' + session._id + '/';
    if (typeof session.sealedFileId !== 'string' || !session.sealedFileId.startsWith(prefix) ||
        !/^[a-f0-9]{32}\.(jpg|png)$/.test(session.sealedFileId.slice(prefix.length)) ||
        !/^[a-f0-9]{64}$/.test(session.contentHash || '') || !['image/jpeg', 'image/png'].includes(session.mimeType) ||
        !Number.isInteger(session.sizeBytes) || session.sizeBytes < 1 || session.sizeBytes > config.maxSizeBytes) {
      throw fault('IMAGE_NOT_AVAILABLE', '头像资料需要重新核对，请重新选择头像');
    }
    return session.sealedFileId;
  }
  async function getProfile(event, auth) { return dto(await current(auth)); }
  async function checkProfileNickname(event, auth) {
    const user = await current(auth);
    await checkNickname(runtime, v.text(user.nickname || '校园观察者', '昵称', 1, 30), auth, null);
    await current(auth);
    return { approved: true, provider: 'wechat_msg_sec_check_v2', persisted: false };
  }
  async function saveProfile(event, auth) {
    const nickname = v.text(event.nickname, '昵称', 1, 30);
    if (/[\r\n\t]/.test(nickname)) throw v.invalid('昵称不能包含换行或制表符');
    const key = v.requestKey(event.requestKey);
    if (!Number.isSafeInteger(event.expectedVersion) || event.expectedVersion < 0) throw v.invalid('请重新读取个人资料后保存');
    const avatarSessionId = event.avatarUploadSessionId === undefined || event.avatarUploadSessionId === '' ? '' : v.identifier(event.avatarUploadSessionId, '头像上传会话');
    const removeAvatar = event.removeAvatar === undefined ? false : event.removeAvatar;
    if (typeof removeAvatar !== 'boolean' || (removeAvatar && avatarSessionId)) throw v.invalid('请选择一种头像操作');
    const fingerprint = v.fingerprint({ nickname, avatarSessionId, removeAvatar, expectedVersion: event.expectedVersion });
    const previous = await current(auth);
    if (previous.profileRequestKey === key) {
      if (previous.profileRequestFingerprint !== fingerprint) throw fault('REQUEST_KEY_REUSED', '资料已改变，请重新保存');
      return dto(previous);
    }
    if (version(previous) !== event.expectedVersion) throw fault('PROFILE_CHANGED', '个人资料已更新，请重新打开编辑窗口后保存');
    const nicknameSafety = await checkNickname(runtime, nickname, auth, previous);
    return db.runTransaction(async tx => {
      // 身份与权限在最终写入事务中重查，客户端只能改自己的昵称与头像。
      const user = await checkInTransaction(tx, auth, 'self.read');
      if (user.profileRequestKey === key) {
        if (user.profileRequestFingerprint !== fingerprint) throw fault('REQUEST_KEY_REUSED', '资料已改变，请重新保存');
        return dto(user);
      }
      if (version(user) !== event.expectedVersion) throw fault('PROFILE_CHANGED', '个人资料已更新，请重新打开编辑窗口后保存');
      if (version(user) === Number.MAX_SAFE_INTEGER) throw fault('PROFILE_CHANGED', '个人资料版本需要核对，请稍后重试');
      const patch = { nickname, nicknameSafety, profileVersion: version(user) + 1, profileRequestKey: key, profileRequestFingerprint: fingerprint,
        profileUpdatedAt: db.serverDate(), updatedAt: db.serverDate() };
      if (avatarSessionId) {
        if (!config.enabled || !config.authorityResponseVerified) throw fault('UPLOADS_NOT_READY', '头像上传暂未开放');
        const session = usableSession(await txDocument(tx, 'upload_sessions', avatarSessionId), auth, ['avatar'], false);
        const fileId = boundFile(user, session);
        if (runtime.storageLedger) await runtime.storageLedger.commit(tx, [fileId]);
        Object.assign(patch, { avatarFileId: fileId, avatarUploadSessionId: session._id, avatarContentHash: session.contentHash,
          avatarMimeType: session.mimeType, avatarSizeBytes: session.sizeBytes });
        await consume(tx, session, 'user_profile', user._id);
      } else if (removeAvatar) {
        Object.assign(patch, { avatarFileId: '', avatarUploadSessionId: '', avatarContentHash: '', avatarMimeType: '', avatarSizeBytes: 0 });
      }
      await tx.collection(tableName('users')).doc(user._id).update({ data: patch });
      return dto(Object.assign({}, user, patch));
    });
  }
  async function profileAvatar(event, auth) {
    const user = await current(auth);
    if (!user.avatarFileId) return null;
    if (event.expectedFileId && event.expectedFileId !== user.avatarFileId) throw fault('PROFILE_CHANGED', '头像已更新，请刷新个人资料');
    const session = await document('upload_sessions', user.avatarUploadSessionId || '');
    if (!session || session.ownerUserId !== user._id || session.deletedAt !== null || session.purpose !== 'avatar' ||
        session.status !== 'consumed' || session.consumedByType !== 'user_profile' || session.consumedById !== user._id ||
        boundFile(user, session) !== user.avatarFileId || session.contentHash !== user.avatarContentHash) {
      throw fault('IMAGE_NOT_AVAILABLE', '头像暂时无法显示，请重新选择头像');
    }
    const verified = image.normalize(await download(user.avatarFileId, config.maxSizeBytes), config);
    if (verified.sourceHash !== user.avatarContentHash) throw fault('IMAGE_NOT_AVAILABLE', '头像内容核验失败，请重新选择头像');
    const latest = await current(auth);
    if (latest.avatarFileId !== user.avatarFileId) throw fault('PROFILE_CHANGED', '头像已更新，请刷新个人资料');
    // 封存图仅向本人返回图片内容，避免公开头像或返回长期可传播的私有地址。
    return { imageBase64: verified.bytes.toString('base64'), mimeType: verified.mimeType, sizeBytes: verified.sizeBytes };
  }
  return { getProfile, saveProfile, profileAvatar, checkProfileNickname };
}
module.exports = { createProfile };
