const crypto = require('crypto');
const discoveryPoint = require('./discovery-point');
const validation = require('./validation');
const defaultConfig = require('./upload-config');
const defaultImage = require('./image');
const { createStorageAuthority } = require('./storage-authority');
const { downloadBounded } = require('./download');
const { createProfile } = require('./profile');
const { createSubmissionSettings } = require('./submission-settings');

const TYPES = { photos: 'cat_photos', newCats: 'new_cat_reports', observations: 'observations', reviews: 'review_logs' };
const PURPOSE_PERMISSION = { cat_photo: 'photo.submit', new_cat: 'newCat.submit', observation: 'observation.submit', announcement: 'announcement.publish', avatar: 'self.read' };
const SUBMISSION_PURPOSES = ['cat_photo', 'new_cat', 'observation'];
const CAT_STATES = ['normal', 'eating', 'resting', 'needs_attention', 'not_seen', 'other'];
function row(result) { return Array.isArray(result.data) ? result.data[0] || null : result.data || null; }

function createGateway(runtime, overrides, imageCodec, authorityOverride, downloadOverride) {
  const config = Object.assign({}, defaultConfig, overrides || {});
  const image = imageCodec || defaultImage;
  const authority = authorityOverride || createStorageAuthority(config);
  const download = downloadOverride || ((fileId, maximum) => downloadBounded(runtime.cloud, fileId, maximum));
  const { cloud, db, collection, tableName, fault, policy, requirePermission, asIso } = runtime;
  const submissionSettings = createSubmissionSettings(runtime);
  const txCollection = (tx, name) => tx.collection(tableName(name));
  const base = () => ({ schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null });
  const review = () => ({ status: 'pending', reviewerUserId: null, reviewedAt: null, reviewReason: '', reviewVersion: 0, safetyStatus: 'manual_required' });
  function enabled() { if (!config.enabled || !config.authorityResponseVerified) throw fault('UPLOADS_NOT_READY', '照片上传正在准备中，请稍后再试'); }
  function owns(record, auth) {
    if (!record || record.ownerUserId !== auth.user._id || record.deletedAt !== null) throw fault('NOT_FOUND', '记录不存在或不可访问');
    return record;
  }
  function usableSession(session, auth, purposes, allowConsumed) {
    owns(session, auth);
    if (!purposes.includes(session.purpose)) throw fault('UPLOAD_PURPOSE_MISMATCH', '此照片不适用于当前提交');
    if (!allowConsumed && session.status === 'consumed') throw fault('UPLOAD_ALREADY_USED', '这张照片已用于其他记录，请重新选择照片');
    if (!(session.expiresAt instanceof Date) || session.expiresAt.getTime() <= Date.now()) throw fault('UPLOAD_EXPIRED', '照片上传会话已过期，请重新选择照片');
    if (session.status !== 'uploaded' || !session.sealedFileId || !session.contentHash) throw fault('UPLOAD_NOT_READY', '请先完成照片上传');
    return session;
  }
  async function document(name, id) {
    const result = await collection(name).where({ _id: id }).limit(1).get();
    return result.data[0] || null;
  }
  async function txDocument(tx, name, id) {
    try { return row(await txCollection(tx, name).doc(id).get()); }
    catch (error) {
      // wx-server-sdk 3.0.1 的 doc.get 缺失时抛出这个精确错误。其他读取故障必须传播。
      if (error && typeof error.errMsg === 'string' && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null;
      throw error;
    }
  }
  async function checkInTransaction(tx, auth, permission) {
    const trusted = await txDocument(tx, 'users', auth.user._id);
    if (!policy.validUser(trusted) || trusted.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (trusted._openid !== auth.identity.openid || trusted.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    requirePermission(trusted, permission);
    if (permission === 'announcement.publish') {
      if (trusted.role !== 'super_volunteer') throw fault('FORBIDDEN', '公告仅由超级志愿者发布');
      await txCollection(tx, 'users').doc(trusted._id).update({ data: { lastAnnouncementUploadAt: db.serverDate() } });
    }
    return trusted;
  }
  async function publishedCat(tx, catId) {
    const cat = await txDocument(tx, 'cats', catId);
    if (!cat || cat.visibility !== 'published' || cat.deletedAt !== null) throw fault('CAT_NOT_AVAILABLE', '这只猫咪暂时无法记录，请重新选择');
  }
  function resultRecord(type, record) {
    if (type === 'reviews') return { id: record._id, type, targetType: record.targetType, targetId: record.targetId,
      action: record.action, status: record.toStatus, reviewReason: record.reason || '', reviewedAt: asIso(record.operatedAt), submittedAt: asIso(record.operatedAt), hasImage: false, imageCount: 0 };
    const fields = type === 'photos' ? ['catId', 'newCatReportId', 'discoveredAt', 'discoveredLocation', 'description', 'width', 'height'] :
      type === 'newCats' ? ['suggestedName', 'discoveredAt', 'discoveredLocation', 'coatColor', 'estimatedSex', 'description', 'resolvedCatId', 'resolutionType'] :
        ['catId', 'observedAt', 'locationName', 'catState', 'description', 'entryKind'];
    const dto = { id: record._id, type, status: record.status, reviewReason: record.reviewReason || '', reviewedAt: asIso(record.reviewedAt), submittedAt: asIso(record.submittedAt) };
    for (const field of fields) dto[field] = /At$/.test(field) ? asIso(record[field]) : record[field];
    if (type === 'photos' || type === 'newCats') dto.discoveredPoint = discoveryPoint.present(record.discoveredPoint);
    const ids = fileIds(type, record);
    dto.imageCount = ids.length; dto.hasImage = ids.length > 0;
    return dto;
  }
  function fileIds(type, record) {
    if (type === 'photos') return record.privateFileId ? [record.privateFileId] : [];
    if (type === 'newCats') return record.privatePhotoFileIds || [];
    if (type === 'observations') return record.privatePhotoFileIds || [];
    return [];
  }
  function sessionDto(session) {
    return { uploadSessionId: session._id, status: session.status, purpose: session.purpose, cloudPath: session.cloudPath,
      maxSizeBytes: session.maxSizeBytes, maxPixels: config.maxPixels, maxDimension: config.maxDimension,
      expiresAt: asIso(session.expiresAt), allowedMimeTypes: ['image/jpeg', 'image/png'],
      image: session.status === 'uploaded' || session.status === 'consumed' ? { width: session.width, height: session.height, mimeType: session.mimeType, sizeBytes: session.sizeBytes } : null };
  }
  function sameRequest(existing, auth, fingerprint) {
    owns(existing, auth);
    if (existing.requestFingerprint !== fingerprint) throw fault('REQUEST_KEY_REUSED', '提交内容已改变，请重新开始本次提交');
    return existing;
  }
  async function consume(tx, session, targetType, targetId) {
    await txCollection(tx, 'upload_sessions').doc(session._id).update({ data: { status: 'consumed', consumedByType: targetType, consumedById: targetId, updatedAt: db.serverDate() } });
  }
  async function createUpload(event, auth) {
    enabled();
    const purpose = validation.choice(event.purpose, Object.keys(PURPOSE_PERMISSION), '上传用途');
    requirePermission(auth.user, PURPOSE_PERMISSION[purpose]);
    if (SUBMISSION_PURPOSES.includes(purpose)) await submissionSettings.assertOpen();
    const key = validation.requestKey(event.requestKey);
    const sessionId = validation.id('us', auth.user._id, key);
    const existing = await document('upload_sessions', sessionId);
    if (existing && purpose !== 'announcement') {
      owns(existing, auth);
      if (existing.purpose !== purpose) throw fault('REQUEST_KEY_REUSED', '上传用途已改变，请重新选择照片');
      if (!(existing.expiresAt instanceof Date) || existing.expiresAt.getTime() <= Date.now()) throw fault('UPLOAD_EXPIRED', '照片上传会话已过期，请重新选择照片');
      return sessionDto(existing);
    }
    const session = Object.assign(base(), { _id: sessionId, ownerUserId: auth.user._id, _openid: auth.identity.openid,
      purpose, cloudPath: config.pendingPrefix + auth.user._id + '/' + sessionId + '/' + crypto.randomBytes(16).toString('hex') + '.upload',
      privateFileId: '', sealedFileId: '', status: 'created', maxSizeBytes: config.maxSizeBytes, contentHash: '',
      consumedByType: null, consumedById: null, expiresAt: new Date(Date.now() + config.sessionLifetimeMs), requestKey: key,
      verificationToken: '', verificationLeaseUntil: null, mimeType: '', sizeBytes: 0, width: 0, height: 0, sourceHash: '' });
    if (purpose === 'announcement') return db.runTransaction(async tx => {
      await checkInTransaction(tx, auth, PURPOSE_PERMISSION[purpose]);
      const previous = await txDocument(tx, 'upload_sessions', sessionId);
      if (previous) {
        owns(previous, auth);
        if (previous.purpose !== purpose) throw fault('REQUEST_KEY_REUSED', '上传用途已改变，请重新选择照片');
        if (!(previous.expiresAt instanceof Date) || previous.expiresAt.getTime() <= Date.now()) throw fault('UPLOAD_EXPIRED', '照片上传会话已过期，请重新选择照片');
        return sessionDto(previous);
      }
      await txCollection(tx, 'upload_sessions').add({ data: session }); return sessionDto(session);
    });
    try { await collection('upload_sessions').add({ data: session }); return sessionDto(session); }
    catch (error) {
      const concurrent = await document('upload_sessions', sessionId);
      if (!concurrent) throw error;
      owns(concurrent, auth);
      if (concurrent.purpose !== purpose) throw fault('REQUEST_KEY_REUSED', '上传用途已改变，请重新选择照片');
      return sessionDto(concurrent);
    }
  }
  async function deleteOwnSealed(fileId) {
    if (!fileId) return;
    try { await cloud.deleteFile({ fileList: [fileId] }); } catch (_) { /* 仅删除本次核验创建的无引用副本；清理故障不改变提交结果。 */ }
  }
  async function confirmUpload(event, auth) {
    enabled();
    const sessionId = validation.identifier(event.uploadSessionId, '上传会话');
    const initial = owns(await document('upload_sessions', sessionId), auth);
    if (!PURPOSE_PERMISSION[initial.purpose]) throw fault('UPLOAD_PURPOSE_MISMATCH', '上传用途需要核对');
    validation.uploadFileId(event.fileId, initial, config);
    const token = crypto.randomBytes(16).toString('hex');
    const lease = await db.runTransaction(async tx => {
      await checkInTransaction(tx, auth, PURPOSE_PERMISSION[initial.purpose]);
      const session = owns(await txDocument(tx, 'upload_sessions', sessionId), auth);
      if (session.status === 'uploaded' || session.status === 'consumed') return { done: true, session };
      if (SUBMISSION_PURPOSES.includes(session.purpose)) await submissionSettings.assertOpen(tx);
      if (session.status !== 'created' || !(session.expiresAt instanceof Date) || session.expiresAt.getTime() <= Date.now()) throw fault('UPLOAD_EXPIRED', '照片上传会话已过期，请重新选择照片');
      if (session.verificationToken && session.verificationLeaseUntil instanceof Date && session.verificationLeaseUntil.getTime() > Date.now()) throw fault('UPLOAD_BUSY', '照片正在核验，请稍后重试');
      await txCollection(tx, 'upload_sessions').doc(sessionId).update({ data: { verificationToken: token, verificationLeaseUntil: new Date(Date.now() + config.verificationLeaseMs), updatedAt: db.serverDate() } });
      return { done: false, session };
    });
    if (lease.done) return sessionDto(lease.session);
    let sealedFileId = '';
    try {
      await authority.assertOwner(event.fileId, auth);
      const bytes = await download(event.fileId, config.maxSizeBytes);
      const verified = image.normalize(bytes, config);
      const sealedPath = config.sealedPrefix + auth.user._id + '/' + sessionId + '/' + token + '.' + verified.extension;
      const expectedSealed = 'cloud://' + config.environmentId + '.' + config.storageBucket + '/' + sealedPath;
      if (runtime.storageLedger) await runtime.storageLedger.track(sessionId, expectedSealed);
      const uploaded = await cloud.uploadFile({ cloudPath: sealedPath, fileContent: verified.bytes });
      sealedFileId = uploaded.fileID;
      validation.uploadFileId(sealedFileId, { cloudPath: sealedPath }, config);
      const final = await db.runTransaction(async tx => {
        await checkInTransaction(tx, auth, PURPOSE_PERMISSION[initial.purpose]);
        const session = owns(await txDocument(tx, 'upload_sessions', sessionId), auth);
        if (SUBMISSION_PURPOSES.includes(session.purpose)) await submissionSettings.assertOpen(tx);
        if (session.verificationToken !== token || session.status !== 'created') throw fault('UPLOAD_BUSY', '照片核验状态已更新，请重试');
        if (!(session.expiresAt instanceof Date) || session.expiresAt.getTime() <= Date.now()) throw fault('UPLOAD_EXPIRED', '照片上传会话已过期，请重新选择照片');
        if (runtime.storageLedger) await runtime.storageLedger.commit(tx, [sealedFileId]);
        const changes = { privateFileId: event.fileId, sealedFileId, status: 'uploaded', contentHash: verified.contentHash,
          sourceHash: verified.sourceHash, mimeType: verified.mimeType, sizeBytes: verified.sizeBytes, width: verified.width,
          height: verified.height, verificationToken: '', verificationLeaseUntil: null, updatedAt: db.serverDate() };
        await txCollection(tx, 'upload_sessions').doc(sessionId).update({ data: changes });
        return Object.assign({}, session, changes);
      });
      return sessionDto(final);
    } catch (error) {
      if (sealedFileId) {
        try {
          const persisted = await document('upload_sessions', sessionId);
          // 仅在仍为本次未提交租约时清理。回应丢失或读取失败时不删除可能被引用的封存图。
          if (persisted && persisted.status === 'created' && persisted.verificationToken === token) await deleteOwnSealed(sealedFileId);
        } catch (_) { /* 结果不明时保留，重试读取已完成会话。 */ }
      }
      try {
        await db.runTransaction(async tx => {
          const session = await txDocument(tx, 'upload_sessions', sessionId);
          if (session && session.ownerUserId === auth.user._id && session.verificationToken === token && session.status === 'created') {
            await txCollection(tx, 'upload_sessions').doc(sessionId).update({ data: { verificationToken: '', verificationLeaseUntil: null, updatedAt: db.serverDate() } });
          }
        });
      } catch (_) { /* 未能释放的租约在 90 秒后允许重试。 */ }
      throw error;
    }
  }
  function photoRecord(auth, session, payload, id, key, fingerprint) {
    return Object.assign(base(), review(), { _id: id, ownerUserId: auth.user._id, catId: payload.catId || null,
      newCatReportId: payload.newCatReportId || null, uploadSessionId: session._id, privateFileId: session.sealedFileId,
      publicFileId: '', thumbnailFileId: '', fileHash: session.contentHash, mimeType: session.mimeType,
      sizeBytes: session.sizeBytes, width: session.width, height: session.height, discoveredAt: payload.discoveredAt,
      discoveredLocation: payload.discoveredLocation, discoveredPoint: payload.discoveredPoint || null, description: payload.description || '', aiResultId: null,
      confirmedByUser: true, submittedAt: db.serverDate(), approvedAt: null, isValidContribution: false,
      duplicateOfPhotoId: null, requestKey: key, requestFingerprint: fingerprint });
  }
  async function submitPhoto(event, auth) {
    enabled(); requirePermission(auth.user, 'photo.submit');
    const key = validation.requestKey(event.requestKey);
    const payload = { uploadSessionId: validation.identifier(event.uploadSessionId, '上传会话'), catId: validation.identifier(event.catId, '猫咪编号'),
      discoveredAt: validation.date(event.discoveredAt, '发现时间'), discoveredLocation: validation.text(event.discoveredLocation, '发现地点', 1, 80),
      description: validation.text(event.description, '照片说明', 0, 300), confirmedByUser: event.confirmedByUser === true };
    const point = discoveryPoint.parse(event.discoveredPoint, fault);
    if (point) payload.discoveredPoint = point;
    if (!payload.confirmedByUser) throw fault('CONFIRMATION_REQUIRED', '请手动确认照片对应的猫咪');
    const fingerprint = validation.fingerprint(payload), recordId = validation.id('p', auth.user._id, key);
    const record = await db.runTransaction(async tx => {
      await checkInTransaction(tx, auth, 'photo.submit');
      const existing = await txDocument(tx, 'cat_photos', recordId);
      if (existing) return sameRequest(existing, auth, fingerprint);
      await submissionSettings.assertOpen(tx);
      await discoveryPoint.verifyCurrent(Object.assign({}, runtime, { collection: name => txCollection(tx, name) }), payload.discoveredPoint);
      await publishedCat(tx, payload.catId);
      const session = usableSession(await txDocument(tx, 'upload_sessions', payload.uploadSessionId), auth, ['cat_photo'], false);
      const record = photoRecord(auth, session, payload, recordId, key, fingerprint);
      await txCollection(tx, 'cat_photos').add({ data: record });
      await consume(tx, session, 'photo', recordId);
      if (runtime.notifications) await runtime.notifications.enqueueSubmission(tx, 'photos', record);
      return record;
    });
    if (runtime.notifications) await runtime.notifications.safeFlush(runtime.notifications.submissionId('photos', record._id));
    return resultRecord('photos', record);
  }
  async function submitNewCat(event, auth) {
    enabled(); requirePermission(auth.user, 'newCat.submit');
    const key = validation.requestKey(event.requestKey);
    const payload = { uploadSessionId: validation.identifier(event.uploadSessionId, '上传会话'),
      discoveredAt: validation.date(event.discoveredAt, '发现时间'), discoveredLocation: validation.text(event.discoveredLocation, '发现地点', 1, 80),
      coatColor: validation.text(event.coatColor, '毛色', 1, 30), estimatedSex: validation.choice(event.estimatedSex, ['male', 'female', 'unknown'], '大概性别'),
      description: validation.text(event.description, '简单描述', 1, 500) };
    const point = discoveryPoint.parse(event.discoveredPoint, fault);
    if (point) payload.discoveredPoint = point;
    const suggestedName = validation.text(event.suggestedName, '猫咪建议名字', 0, 30);
    if(/[\r\n\t]/.test(suggestedName))throw validation.invalid('猫咪建议名字请使用单行文字');
    // 留空与老版本请求保持同一指纹，升级中重试仍可核对原提交。
    if(suggestedName)payload.suggestedName=suggestedName;
    const fingerprint = validation.fingerprint(payload), reportId = validation.id('nc', auth.user._id, key), photoId = validation.id('p', auth.user._id, key + ':initialPhoto');
    const record = await db.runTransaction(async tx => {
      await checkInTransaction(tx, auth, 'newCat.submit');
      const existing = await txDocument(tx, 'new_cat_reports', reportId);
      if (existing) return sameRequest(existing, auth, fingerprint);
      await submissionSettings.assertOpen(tx);
      await discoveryPoint.verifyCurrent(Object.assign({}, runtime, { collection: name => txCollection(tx, name) }), payload.discoveredPoint);
      const session = usableSession(await txDocument(tx, 'upload_sessions', payload.uploadSessionId), auth, ['cat_photo', 'new_cat'], false);
      const report = Object.assign(base(), review(), payload, { suggestedName, _id: reportId, ownerUserId: auth.user._id, initialPhotoId: photoId,
        privatePhotoFileIds: [session.sealedFileId], possibleExistingCatIds: [], resolvedCatId: null, resolutionType: null,
        submittedAt: db.serverDate(), requestKey: key, requestFingerprint: fingerprint });
      const photo = photoRecord(auth, session, Object.assign({}, payload, { newCatReportId: reportId }), photoId, key + ':initialPhoto', fingerprint);
      await txCollection(tx, 'new_cat_reports').add({ data: report });
      await txCollection(tx, 'cat_photos').add({ data: photo });
      await consume(tx, session, 'new_cat_report', reportId);
      if (runtime.notifications) await runtime.notifications.enqueueSubmission(tx, 'newCats', report);
      return report;
    });
    if (runtime.notifications) await runtime.notifications.safeFlush(runtime.notifications.submissionId('newCats', record._id));
    return resultRecord('newCats', record);
  }
  async function submitObservation(event, auth) {
    requirePermission(auth.user, 'observation.submit');
    const key = validation.requestKey(event.requestKey);
    const isNote = event.entryKind === 'sticky_note';
    if (event.entryKind !== undefined && !['observation', 'sticky_note'].includes(event.entryKind)) throw validation.invalid('记录类型无效');
    if (isNote && typeof event.noteNameConsent !== 'boolean') throw validation.invalid('请选择留言署名方式');
    const ids = event.uploadSessionIds === undefined ? [] : event.uploadSessionIds;
    if (!Array.isArray(ids) || ids.length > 3 || new Set(ids).size !== ids.length) throw validation.invalid('观察照片最多 3 张，且不能重复');
    if (isNote && ids.length) throw validation.invalid('便利贴仅支持文字');
    if (ids.length) enabled();
    const payload = { catId: validation.identifier(event.catId, '猫咪编号'), observedAt: validation.date(event.observedAt, '发现时间'),
      locationName: validation.text(event.locationName, '发现地点', 1, 80), catState: validation.choice(event.catState, CAT_STATES, '猫咪状态'),
      description: validation.text(event.description, '简单描述', 1, 500), uploadSessionIds: ids.map(id => validation.identifier(id, '上传会话')) };
    if (isNote) {
      payload.description = validation.text(event.description, '便利贴内容', 1, 300);
      payload.entryKind = 'sticky_note'; payload.noteNameConsent = event.noteNameConsent;
    }
    const fingerprint = validation.fingerprint(payload), recordId = validation.id('o', auth.user._id, key);
    const record = await db.runTransaction(async tx => {
      const author = await checkInTransaction(tx, auth, 'observation.submit');
      const existing = await txDocument(tx, 'observations', recordId);
      if (existing) return sameRequest(existing, auth, fingerprint);
      await submissionSettings.assertOpen(tx);
      await publishedCat(tx, payload.catId);
      if (isNote && author.lastCatNoteAt instanceof Date && Date.now() - author.lastCatNoteAt.getTime() < 60000) throw fault('TOO_FREQUENT', '请等一分钟再写下一张便利贴');
      const sessions = [];
      for (const id of payload.uploadSessionIds) sessions.push(usableSession(await txDocument(tx, 'upload_sessions', id), auth, ['observation'], false));
      const record = Object.assign(base(), review(), { _id: recordId, ownerUserId: auth.user._id, catId: payload.catId,
        observedAt: payload.observedAt, locationName: payload.locationName, catState: payload.catState, description: payload.description,
        uploadSessionIds: payload.uploadSessionIds, privatePhotoFileIds: sessions.map(s => s.sealedFileId), publicPhotoFileIds: [],
        submittedAt: db.serverDate(), requestKey: key, requestFingerprint: fingerprint });
      if (isNote) Object.assign(record, { entryKind: 'sticky_note', noteNameConsent: payload.noteNameConsent, noteAuthorName: payload.noteNameConsent && require('./nickname-safety').approvedNickname(author) ? author.nickname : '校园猫友' });
      await txCollection(tx, 'observations').add({ data: record });
      if (isNote) await txCollection(tx, 'users').doc(author._id).update({ data: { lastCatNoteAt: db.serverDate() } });
      for (const session of sessions) await consume(tx, session, 'observation', recordId);
      if (runtime.notifications) await runtime.notifications.enqueueSubmission(tx, 'observations', record);
      return record;
    });
    if (runtime.notifications) await runtime.notifications.safeFlush(runtime.notifications.submissionId('observations', record._id));
    return resultRecord('observations', record);
  }
  function type(value) { return validation.choice(value, Object.keys(TYPES), '记录类型'); }
  function offset(cursor) {
    if (cursor === undefined || cursor === null || cursor === '') return 0;
    if (typeof cursor !== 'string' || !/^offset_[0-9]{1,5}$/.test(cursor)) throw validation.invalid('分页编号无效');
    const value = Number(cursor.slice(7));
    if (value < 0 || value > 10000) throw validation.invalid('分页编号无效');
    return value;
  }
  async function listMine(event, auth) {
    requirePermission(auth.user, 'self.read');
    const selected = type(event.type), skip = offset(event.cursor), limit = 20;
    const timeField = selected === 'reviews' ? 'operatedAt' : 'submittedAt';
    const filter = { ownerUserId: auth.user._id, deletedAt: null };
    if (event.status !== undefined && event.status !== 'all') {
      if (selected === 'reviews' || !['pending', 'approved', 'rejected', 'withdrawn'].includes(event.status)) throw validation.invalid('记录状态无效');
      filter.status = event.status;
    }
    if (selected === 'photos') filter.newCatReportId = db.command.or([db.command.eq(null), db.command.eq(''), db.command.exists(false)]);
    const result = await collection(TYPES[selected]).where(filter).orderBy(timeField, 'desc').skip(skip).limit(limit + 1).get();
    return { items: result.data.slice(0, limit).map(record => resultRecord(selected, record)), nextCursor: result.data.length > limit ? 'offset_' + (skip + limit) : null };
  }
  async function getMine(event, auth) {
    requirePermission(auth.user, 'self.read');
    const selected = type(event.type), id = validation.identifier(event.id, '记录编号');
    return resultRecord(selected, owns(await document(TYPES[selected], id), auth));
  }
  async function privateImage(event, auth) {
    requirePermission(auth.user, 'self.read'); enabled();
    const selected = type(event.type), id = validation.identifier(event.id, '记录编号');
    const record = owns(await document(TYPES[selected], id), auth);
    const index = event.imageIndex === undefined ? 0 : event.imageIndex;
    if (!Number.isInteger(index) || index < 0 || index > 2) throw validation.invalid('照片序号无效');
    const fileId = fileIds(selected, record)[index];
    const ownPrefix = 'cloud://' + config.environmentId + '.' + config.storageBucket + '/' + config.sealedPrefix + auth.user._id + '/';
    if (!fileId || !fileId.startsWith(ownPrefix) || /[?#%\\]/.test(fileId.slice(ownPrefix.length))) throw fault('IMAGE_NOT_AVAILABLE', '这条记录暂无可查看照片');
    // CloudBase 的实际链接时效可能长于请求值。链接仅在云函数内部使用，不返回给客户端。
    const bytes = await download(fileId, config.maxSizeBytes);
    const verified = image.normalize(bytes, config);
    const preview = require('./image-preview').imagePreview(verified);
    // 本人预览同样必须遵守小程序响应限制，并在返回前重读当前身份。
    const trusted = await document('users', auth.user._id);
    if (!policy.validUser(trusted) || trusted.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法查看照片');
    if (trusted._openid !== auth.identity.openid || trusted.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
    requirePermission(trusted, 'self.read');
    if (fileIds(selected, owns(await document(TYPES[selected], id), auth))[index] !== fileId) throw fault('IMAGE_CHANGED', '照片已变化，请重新读取');
    return preview;
  }
  const profile = createProfile(runtime, { config, document, txDocument, checkInTransaction, usableSession, consume, download, image });
  async function handle(event, auth) {
    if (event.action === 'capabilities') return { uploadsEnabled: config.enabled && config.authorityResponseVerified, submissionsEnabled: true,
      profileEditingEnabled: true,
      maxSizeBytes: config.maxSizeBytes, maxPixels: config.maxPixels, maxDimension: config.maxDimension,
      allowedMimeTypes: ['image/jpeg', 'image/png'], maxObservationPhotos: 3, requiresReview: true, aiStatus: 'not_configured' };
    const actions = Object.assign({ createUpload, confirmUpload, submitPhoto, submitNewCat, submitObservation, listMine, getMine, privateImage }, profile);
    if (!Object.prototype.hasOwnProperty.call(actions, event.action)) throw fault('INVALID_ACTION', '不支持此提交操作');
    return actions[event.action](event, auth);
  }
  return { handle };
}
module.exports = { createGateway };
