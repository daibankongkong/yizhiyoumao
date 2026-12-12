const crypto = require('crypto');
const { root: ROOT } = require('./storage-config');
const GRACE_MS = 24 * 60 * 60 * 1000;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function fileKind(file, session) {
  if (!session || !/^u_[a-f0-9]{64}$/.test(session.ownerUserId || '') || !/^us_[a-f0-9]{64}$/.test(session._id || '') || typeof file !== 'string') return null;
  const own = session.ownerUserId + '/' + session._id + '/';
  if (file.startsWith(ROOT + 'yzym/sealed/' + own) && /^[a-f0-9]{32}\.(jpg|png)$/.test(file.slice((ROOT + 'yzym/sealed/' + own).length))) return 'sealed';
  const suffix = file.slice(ROOT.length);
  if (file.startsWith(ROOT) && /^yzym\/public\/cats\/[A-Za-z0-9_-]{1,100}\/[A-Za-z0-9_-]{1,100}\/[a-f0-9]{32}\.(jpg|png)$/.test(suffix)) return 'public_cat';
  if (file.startsWith(ROOT) && new RegExp('^yzym/public/announcements/[A-Za-z0-9_-]{1,100}/' + session._id + '/[a-f0-9]{32}\\.(jpg|png)$').test(suffix)) return 'public_announcement';
  return null;
}
async function txDoc(runtime, tx, name, id) {
  try { const r = await tx.collection(runtime.tableName(name)).doc(id).get(); return Array.isArray(r.data) ? r.data[0] || null : r.data || null; }
  catch (e) { if (typeof e.errMsg === 'string' && e.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw e; }
}
function createStorageLedger(runtime) {
  const tracked = new Map();
  async function track(sessionId, file) {
    await runtime.db.runTransaction(async tx => {
      const session = await txDoc(runtime, tx, 'upload_sessions', sessionId), kind = fileKind(file, session);
      if (!session || session.deletedAt !== null || !kind || !['created', 'uploaded', 'consumed'].includes(session.status)) throw runtime.fault('UPLOAD_NOT_READY', '上传会话已变更，请重新读取');
      const entries = Array.isArray(session.generatedFiles) ? session.generatedFiles : [];
      if (entries.length >= 100 || entries.some(e => e.fileId === file)) throw runtime.fault('STORAGE_LEDGER_FULL', '照片副本记录需要维护，请稍后重试');
      const now = new Date();
      await tx.collection(runtime.tableName('upload_sessions')).doc(sessionId).update({ data: { generatedFiles: entries.concat({ key: hash(file), fileId: file, kind, trackedAt: now, leaseUntil: new Date(now.getTime() + GRACE_MS), committed: false }), storageVersion: (session.storageVersion || 0) + 1, updatedAt: runtime.db.serverDate() } });
    });
    tracked.set(file, sessionId);
  }
  async function commit(tx, files) {
    const grouped = new Map();
    for (const file of files) { const id = tracked.get(file); if (!id) throw runtime.fault('STORAGE_REFERENCE_UNVERIFIED', '照片副本登记需要核对'); if (!grouped.has(id)) grouped.set(id, []); grouped.get(id).push(file); }
    for (const [id, ids] of grouped) {
      const session = await txDoc(runtime, tx, 'upload_sessions', id);
      if (!session || session.deletedAt !== null || !['created', 'uploaded', 'consumed'].includes(session.status)) throw runtime.fault('UPLOAD_NOT_READY', '照片会话已失效');
      const states = session.storageCleanupStates || {}, entries = session.generatedFiles || [];
      if (ids.some(file => !entries.some(e => e.fileId === file && fileKind(file, session)) || states[hash(file)])) throw runtime.fault('STORAGE_REFERENCE_UNVERIFIED', '照片副本正在维护，请重新上传');
      await tx.collection(runtime.tableName('upload_sessions')).doc(id).update({ data: { generatedFiles: entries.map(e => ids.includes(e.fileId) ? Object.assign({}, e, { committed: true }) : e), storageVersion: (session.storageVersion || 0) + 1, updatedAt: runtime.db.serverDate() } });
    }
  }
  return { track, commit };
}
module.exports = { ROOT, GRACE_MS, hash, fileKind, txDoc, createStorageLedger };
