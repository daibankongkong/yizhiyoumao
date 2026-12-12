const ID = 'submission_settings';
const PAUSED_MESSAGE = '投稿暂时关闭，请稍后再试。';

function createSubmissionSettings({ collection, db, tableName, policy, fault }) {
  async function transactionDocument(tx, name, id) {
    try {
      const { data } = await tx.collection(tableName(name)).doc(id).get();
      return (Array.isArray(data) ? data[0] : data) || null;
    } catch (error) {
      if (typeof error.errMsg === 'string' && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null;
      throw error;
    }
  }

  function settings(row) {
    if (!row) return { enabled: true, version: 0 };
    if (row.kind !== ID || row.status !== 'configuration' || row.deletedAt !== null ||
        typeof row.enabled !== 'boolean' || !Number.isSafeInteger(row.version) || row.version < 1) {
      throw fault('SUBMISSION_SETTINGS_INVALID', '投稿状态暂时无法确认，请稍后再试。');
    }
    return { enabled: row.enabled, version: row.version };
  }

  async function read() {
    const { data } = await collection('announcements').where({ _id: ID }).limit(1).get();
    return settings(data[0]);
  }

  function requireManager(user) {
    if (!policy.validUser(user) || user.deletedAt !== null || user.role !== 'super_volunteer') {
      throw fault('FORBIDDEN', '仅超级志愿者可管理投稿开关');
    }
  }

  async function editor(auth) {
    requireManager(auth.user);
    return read();
  }

  async function save(event, auth) {
    requireManager(auth.user);
    const { enabled, expectedVersion } = event;
    if (typeof enabled !== 'boolean' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      throw fault('INVALID_ARGUMENT', '投稿开关状态或版本无效');
    }
    return db.runTransaction(async tx => {
      const user = await transactionDocument(tx, 'users', auth.user._id);
      requireManager(user);
      if (!auth.identity || user._id !== auth.identity.userId || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) {
        throw fault('IDENTITY_MISMATCH', '身份核对失败');
      }
      const previous = settings(await transactionDocument(tx, 'announcements', ID));
      if (previous.version !== expectedVersion) throw fault('CONFLICT', '投稿开关已被更新');
      if (previous.enabled === enabled) return previous;
      const version = expectedVersion + 1;
      const now = new Date();
      await tx.collection(tableName('announcements')).doc(ID).set({ data: {
        kind: ID, status: 'configuration', deletedAt: null, enabled, version, updatedAt: now
      } });
      await tx.collection(tableName('review_logs')).doc(ID + '_' + version).set({ data: {
        action: 'submission_settings_update', actorUserId: user._id, enabled, version, status: 'committed', createdAt: now
      } });
      return { enabled, version };
    });
  }

  async function assertOpen(tx) {
    const state = tx ? settings(await transactionDocument(tx, 'announcements', ID)) : await read();
    if (!state.enabled) throw fault('SUBMISSIONS_PAUSED', PAUSED_MESSAGE);
  }

  return { read, editor, save, assertOpen };
}

module.exports = { createSubmissionSettings };
