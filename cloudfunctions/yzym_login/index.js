const { db, collection, policy, fault, wxIdentity, findUser, safeUser, endpoint } = require('./lib/runtime');
exports.main = endpoint('login', async () => {
  // 不接受 event.role、event.openid、event.permissions。角色来源只有数据库。
  const identity = wxIdentity();
  let user = await findUser(identity.userId);
  if (!user) {
    const newUser = { _id: identity.userId, _openid: identity.openid, appId: identity.appid,
      nickname: '校园观察者', avatarFileId: '', role: 'user', permissions: [], status: 'active',
      rankingConsent: false, publicContributorId: '', schemaVersion: 1,
      createdAt: db.serverDate(), updatedAt: db.serverDate(), lastActiveAt: db.serverDate(), deletedAt: null };
    try { await collection('users').add({ data: newUser }); user = newUser; }
    catch (error) {
      // 并发首次登录采用确定 _id，只允许一次创建；不 set 覆盖已存在的角色。
      user = await findUser(identity.userId);
      if (!user) throw error;
    }
  }
  if (!policy.validUser(user) || user.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
  if (user._openid !== identity.openid || user.appId !== identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
  await collection('users').doc(user._id).update({ data: { lastActiveAt: db.serverDate() } });
  return { ...safeUser(user), profileVersion: Number.isSafeInteger(user.profileVersion) && user.profileVersion >= 0 ? user.profileVersion : 0 };
});
