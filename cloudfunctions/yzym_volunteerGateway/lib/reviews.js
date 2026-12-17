const validation = require('./validation');
const discoveryPoint = require('./discovery-point');
const { createImages, sealedFile } = require('./private-image');
const { imagePreview } = require('./image-preview');
const { validFile } = require('./photo-files');
const TYPES = Object.freeze({ photos: { table: 'cat_photos', target: 'photo', permission: 'photo.review' },
  newCats: { table: 'new_cat_reports', target: 'new_cat_report', permission: 'newCat.review' },
  contributions: { table: 'cat_photos', target: 'contribution' },
  observations: { table: 'observations', target: 'observation', permission: 'observation.review' },
  feedback: { table: 'feedback', target: 'feedback', permission: 'feedback.process' } });
function row(result) { return Array.isArray(result.data) ? result.data[0] || null : result.data || null; }
function createReviews(runtime, deps = {}) {
  const { db, collection, tableName, fault, policy, requirePermission, asIso } = runtime;
  const images = createImages(runtime, deps);
  const txCollection = (tx, name) => tx.collection(tableName(name));
  const base = () => ({ schemaVersion: 1, createdAt: db.serverDate(), updatedAt: db.serverDate(), deletedAt: null });
  const reviewVersion = record => record.reviewVersion === undefined ? 0 : record.reviewVersion;
  function selectedType(type) { return validation.choice(type, Object.keys(TYPES), '审核类型'); }
  function present(record) { if (!record || record.deletedAt !== null) throw fault('NOT_FOUND', '记录不存在或已撤回'); return record; }
  function photoReviewEntry(type, record) {
    if (type === 'photos' && record.newCatReportId !== undefined && record.newCatReportId !== null && record.newCatReportId !== '') throw fault('USE_NEW_CAT_REVIEW', '这份投稿属于新猫线索，请从新猫审核查看和处理附图');
    return record;
  }
  function imageIds(type, record) { return type === 'photos' || type === 'contributions' ? record.privateFileId ? [record.privateFileId] : [] : type === 'feedback' ? [] : record.privatePhotoFileIds || []; }
  async function document(name, id) { const result = await collection(name).where({ _id: id }).limit(1).get(); return result.data[0] || null; }
  async function txDocument(tx, name, id) {
    try { return row(await txCollection(tx, name).doc(id).get()); }
    catch (error) { if (error && typeof error.errMsg === 'string' && error.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw error; }
  }
  function identityMatches(trusted, auth) {
    if (!policy.validUser(trusted) || trusted.deletedAt !== null) throw fault('ACCOUNT_UNAVAILABLE', '当前账号暂时无法操作');
    if (!auth.identity || trusted._id !== auth.user._id || trusted._openid !== auth.identity.openid || trusted.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份记录需要核对');
  }
  async function trustedActor(auth, permission, tx) {
    const trusted = tx ? await txDocument(tx, 'users', auth.user._id) : await document('users', auth.user._id);
    identityMatches(trusted, auth); requirePermission(trusted, permission); return trusted;
  }
  function contributionSources(actor) {
    return ['photos', 'newCats'].filter(type => policy.can(actor, TYPES[type].permission));
  }
  async function reader(auth, type) {
    if (type !== 'contributions') return trustedActor(auth, TYPES[type].permission);
    const actor = await trustedActor(auth, 'browse');
    if (!contributionSources(actor).length) throw fault('FORBIDDEN', '需要照片或新猫审核权限');
    return actor;
  }
  function pendingContribution(photo, actor) {
    const source = photo.newCatReportId ? 'newCats' : 'photos';
    requirePermission(actor, TYPES[source].permission);
    if (actor._id === photo.ownerUserId || actor._id === photo.reviewerUserId) throw fault('SELF_REVIEW_FORBIDDEN', '本人投稿须由其他志愿者复核计榜');
    if (photo.status !== 'approved' || photo.contributionReviewStatus !== 'pending' || photo.contributionSource !== source ||
        photo.reviewerUserId !== photo.ownerUserId || photo.isValidContribution !== false || photo.duplicateOfPhotoId ||
        !validFile(photo.publicFileId, photo) || !/^[a-f0-9]{64}$/.test(photo.fileHash || '')) {
      throw fault('CONTRIBUTION_UNAVAILABLE', '照片已复核、已撤回或不符合计榜条件，请刷新列表');
    }
    return source;
  }
  function dto(type, record) {
    const fields = type === 'photos' || type === 'contributions' ? ['catId', 'newCatReportId', 'discoveredAt', 'discoveredLocation', 'description', 'width', 'height', 'isValidContribution', 'duplicateOfPhotoId'] :
      type === 'newCats' ? ['suggestedName', 'initialPhotoId', 'discoveredAt', 'discoveredLocation', 'coatColor', 'estimatedSex', 'description', 'resolvedCatId', 'resolutionType'] :
        type === 'observations' ? ['catId', 'observedAt', 'locationName', 'catState', 'description', 'entryKind', 'noteAuthorName'] : ['category', 'description', 'resultSummary', 'handledAt'];
    const result = { id: record._id, type, ownerUserId: record.ownerUserId, status: record.status, reviewVersion: reviewVersion(record),
      submittedAt: asIso(record.submittedAt), reviewedAt: asIso(record.reviewedAt), reviewReason: record.reviewReason || '',
      imageCount: imageIds(type, record).length, hasImage: imageIds(type, record).length > 0, hasPhoto: imageIds(type, record).length > 0 };
    for (const field of fields) result[field] = /At$/.test(field) ? asIso(record[field]) : record[field];
    if (type === 'contributions') {
      result.contributionReviewStatus = record.contributionReviewStatus;
      result.approvedAt = asIso(record.approvedAt);
    }
    if (type === 'photos' || type === 'newCats') result.discoveredPoint = discoveryPoint.present(record.discoveredPoint);
    return result;
  }
  async function withAuthors(type, records, auth) {
    const ids = Array.from(new Set(records.map(record => record.ownerUserId).filter(id => typeof id === 'string' && id)));
    const names = new Map();
    if (ids.length) {
      const users = await collection('users').where({ _id: db.command.in(ids), appId: auth.identity.appid, deletedAt: null }).limit(ids.length).get();
      for (const user of users.data) if (typeof user.nickname === 'string' && user.nickname.trim()) names.set(user._id, user.nickname.trim().slice(0, 30));
    }
    // 只从账号资料补充昵称，避免把联系方式或头像带入审核卡片。
    const actor = await reader(auth, type);
    if (type === 'contributions') records.forEach(photo => pendingContribution(photo, actor));
    return records.map(record => Object.assign(dto(type, record), { authorName: names.get(record.ownerUserId) || '校园观察者' }));
  }
  function queueFilter(type, actor) {
    if (type === 'contributions') return { status: 'approved', deletedAt: null, contributionReviewStatus: 'pending',
      contributionSource: db.command.in(contributionSources(actor)), ownerUserId: db.command.neq(actor._id) };
    const filter = { status: type === 'feedback' ? db.command.in(['pending', 'processing']) : 'pending', deletedAt: null };
    if (type === 'photos') filter.newCatReportId = db.command.or([db.command.eq(null), db.command.eq(''), db.command.exists(false)]);
    if (type === 'applications') filter.isCurrent = true;
    return filter;
  }
  async function queueCounts(event, auth) {
    const actor = await trustedActor(auth, 'browse');
    if (!policy.isVolunteer(actor)) throw fault('FORBIDDEN', '需要志愿者权限');
    const metas = Object.assign({}, TYPES, { applications: { table: 'volunteer_applications', permission: 'application.review' } });
    const allowed = Object.keys(metas).filter(type => type === 'contributions' ? contributionSources(actor).length : policy.can(actor, metas[type].permission));
    const counts = {};
    await Promise.all(allowed.map(async type => {
      try { const result = await collection(metas[type].table).where(queueFilter(type, actor)).count(); counts[type] = Number.isSafeInteger(result.total) && result.total >= 0 ? result.total : null; }
      catch (_) { counts[type] = null; }
    }));
    const latest = await trustedActor(auth, 'browse');
    if (!policy.isVolunteer(latest) || allowed.some(type => type !== 'contributions' && !policy.can(latest, metas[type].permission))) throw fault('FORBIDDEN', '处理权限已有变化，请刷新');
    return { counts };
  }
  async function listQueue(event, auth) {
    const type = selectedType(event.type), meta = TYPES[type], actor = await reader(auth, type);
    const skip = validation.offset(event.cursor), limit = 20;
    const filter = queueFilter(type, actor);
    const result = await collection(meta.table).where(filter).orderBy('submittedAt', 'desc').skip(skip).limit(limit + 1).get();
    return { items: await withAuthors(type, result.data.slice(0, limit), auth), nextCursor: result.data.length > limit ? 'offset_' + (skip + limit) : null };
  }
  async function getReview(event, auth) {
    const type = selectedType(event.type); await reader(auth, type);
    const record = photoReviewEntry(type, present(await document(TYPES[type].table, validation.identifier(event.id, '记录编号'))));
    return (await withAuthors(type, [record], auth))[0];
  }
  async function imageContext(event, type, actor) {
    const record = photoReviewEntry(type, present(await document(TYPES[type].table, validation.identifier(event.id, '记录编号'))));
    const index = event.imageIndex === undefined ? 0 : event.imageIndex;
    if (!Number.isInteger(index) || index < 0 || index > 2) throw validation.invalid('照片序号无效');
    let expectedHash, photo = null;
    if (type === 'contributions') pendingContribution(record, actor);
    if (type === 'photos' || type === 'contributions') expectedHash = record.fileHash;
    if (type === 'newCats') {
      photo = present(await document('cat_photos', record.initialPhotoId));
      linkedPhoto(record, photo); if (index === 0) expectedHash = photo.fileHash;
    }
    const fileId = sealedFile(imageIds(type, record)[index], record.ownerUserId, images.config);
    return { record, index, expectedHash, fileId, snapshot: recordSnapshot(type, record, photo) };
  }
  function imageProof(type, context, auth) {
    return validation.fingerprint({ kind: 'review_image_v1', actor: auth.user._id, recordId: context.record._id, type, index: context.index, snapshot: context.snapshot });
  }
  async function reviewImage(event, auth) {
    const started = Date.now(), timing = {};
    const type = selectedType(event.type), actor = await reader(auth, type);
    const context = await imageContext(event, type, actor);
    timing.authorizationMs = Date.now() - started;
    let preview;
    if (context.expectedHash) preview = await images.preview(context.fileId, context.record.ownerUserId, context.expectedHash, timing);
    else {
      const processing = Date.now();
      preview = imagePreview(await images.verified(context.fileId, context.record.ownerUserId));
      timing.readAndProcessingMs = Date.now() - processing; timing.mode = 'legacy_full_verification';
    }
    const recheck = Date.now();
    const latest = await imageContext(event, type, actor);
    // 返回字节前仍复核权限、关联照片和记录版本。
    const current = await reader(auth, type);
    if (type === 'contributions') pendingContribution(latest.record, current);
    if (latest.snapshot !== context.snapshot) throw fault('IMAGE_CHANGED', '记录已经变化，请重新读取照片');
    timing.recheckMs = Date.now() - recheck; timing.totalMs = Date.now() - started; timing.imageBytes = preview.sizeBytes;
    if (deps.onPerformance) { try { deps.onPerformance(Object.assign({ action: 'reviewImage' }, timing)); } catch (_) {} }
    return Object.assign({}, preview, { previewToken: imageProof(type, latest, auth) });
  }
  async function checkReviewImage(event, auth) {
    const type = selectedType(event.type), actor = await reader(auth, type);
    if (typeof event.previewToken !== 'string' || !/^[a-f0-9]{64}$/.test(event.previewToken)) throw validation.invalid('照片预览凭据无效，请重新加载');
    const context = await imageContext(event, type, actor);
    if (imageProof(type, context, auth) !== event.previewToken) throw fault('IMAGE_CHANGED', '记录已经变化，请重新加载照片');
    const current = await reader(auth, type);
    if (type === 'contributions') pendingContribution(context.record, current);
    return { valid: true };
  }
  function payload(event, type) {
    const normalized = { action: event.action, type, id: validation.identifier(event.id, '记录编号'),
      expectedVersion: validation.version(event.expectedVersion), requestKey: validation.requestKey(event.requestKey) };
    if (type === 'feedback') {
      normalized.decision = validation.choice(event.status === undefined ? event.decision : event.status, ['processing', 'resolved', 'closed'], '处理状态');
      normalized.reason = validation.text(event.reason, '处理理由', 1, 500);
      normalized.resultSummary = validation.text(event.resultSummary === undefined ? event.reason : event.resultSummary, '处理说明', 1, 500);
    } else {
      normalized.decision = validation.choice(event.decision, ['approved', 'rejected'], '审核结论');
      normalized.reason = validation.text(event.reason, '审核理由', normalized.decision === 'rejected' ? 1 : 0, 500);
      if (type === 'contributions') {
        if (typeof event.previewToken !== 'string' || !/^[a-f0-9]{64}$/.test(event.previewToken)) throw validation.invalid('请先打开照片核对，再提交计榜复核');
        normalized.previewToken = event.previewToken;
      }
      if (type === 'photos' || type === 'newCats') {
        normalized.isValidContribution = normalized.decision === 'approved' ? validation.boolean(event.isValidContribution, '有效照片贡献') : false;
        if (normalized.decision === 'rejected' && event.isValidContribution === true) throw validation.invalid('拒绝照片不能计入贡献');
      }
      if (type === 'newCats' && normalized.decision === 'approved') {
        normalized.resolution = validation.choice(event.resolution, ['created', 'merged'], '档案处理方式');
        if (normalized.resolution === 'created') normalized.cat = validation.cat(event.cat);
        else normalized.catId = validation.identifier(event.catId, '既有猫咪编号');
      }
    }
    if (event.safetyConfirmed !== true) throw fault('SAFETY_CONFIRMATION_REQUIRED', '请确认已经人工检查内容及照片');
    normalized.safetyConfirmed = true;
    return normalized;
  }
  function linkedPhoto(report, photo) {
    if (photo.newCatReportId !== report._id || photo.ownerUserId !== report.ownerUserId || report.initialPhotoId !== photo._id ||
      !Array.isArray(report.privatePhotoFileIds) || report.privatePhotoFileIds.length !== 1 || report.privatePhotoFileIds[0] !== photo.privateFileId) throw fault('LINKED_PHOTO_INVALID', '新猫报告与初始照片关联需要核对');
  }
  async function publishedCat(tx, id) {
    const cat = await txDocument(tx, 'cats', id);
    if (!cat || cat.deletedAt !== null || cat.visibility !== 'published') throw fault('CAT_NOT_AVAILABLE', '对应猫咪尚未公开或已撤回');
    return cat;
  }
  function validDate(value) {
    if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getTime() > Date.now() || value.getUTCFullYear() < 2000) throw fault('RECORD_NEEDS_CORRECTION', '发现时间需要核对，请先修正原记录');
    return value;
  }
  function recordSnapshot(type, record, photo) { return validation.fingerprint({ version: reviewVersion(record), status: record.status, owner: record.ownerUserId, newCatReportId: record.newCatReportId,
    files: imageIds(type, record), fileHash: record.fileHash, catId: record.catId, initialPhotoId: record.initialPhotoId,
    content: { discoveredPoint: discoveryPoint.present(record.discoveredPoint), description: record.description, discoveredAt: record.discoveredAt, discoveredLocation: record.discoveredLocation,
      observedAt: record.observedAt, locationName: record.locationName, catState: record.catState, coatColor: record.coatColor,
      estimatedSex: record.estimatedSex, suggestedName: record.suggestedName, width: record.width, height: record.height, mimeType: record.mimeType },
    photo: photo ? { id: photo._id, version: reviewVersion(photo), owner: photo.ownerUserId, file: photo.privateFileId, hash: photo.fileHash,
      discoveredPoint: discoveryPoint.present(photo.discoveredPoint), description: photo.description, discoveredAt: photo.discoveredAt, discoveredLocation: photo.discoveredLocation } : null }); }
  async function preflight(tx, p, auth, logId, fingerprint, snapshot) {
    const meta = TYPES[p.type], actor = await trustedActor(auth, meta.permission, tx);
    // 与角色撤销写同一用户文档，避免快照隔离下并发撤权仍提交审核。
    await txCollection(tx, 'users').doc(actor._id).update({ data: { lastReviewActionAt: db.serverDate() } });
    const oldLog = await txDocument(tx, 'review_logs', logId);
    if (oldLog) {
      if (oldLog.operatorUserId !== actor._id || oldLog.requestFingerprint !== fingerprint || oldLog.targetId !== p.id || oldLog.targetType !== meta.target) throw fault('REQUEST_KEY_REUSED', '操作编号已用于其他内容，请重新开始');
      return { done: true, result: oldLog.result };
    }
    const record = present(await txDocument(tx, meta.table, p.id));
    if (p.type === 'feedback' && record.ownerUserId === actor._id) throw fault('SELF_REVIEW_FORBIDDEN', '请由另一位有权限的志愿者处理本人反馈');
    if (reviewVersion(record) !== p.expectedVersion) throw fault('REVIEW_CONFLICT', '记录已被处理，请刷新后查看最新结果');
    if (p.type === 'feedback') {
      if (!['pending', 'processing'].includes(record.status) || record.status === p.decision) throw fault('ALREADY_REVIEWED', '这条反馈已处理，请刷新记录');
    } else if (record.status !== 'pending') throw fault('ALREADY_REVIEWED', '记录已审核，请刷新查看结果');
    let photo = null, cat = null;
    photoReviewEntry(p.type, record);
    if (p.type === 'newCats') {
      photo = present(await txDocument(tx, 'cat_photos', validation.identifier(record.initialPhotoId, '初始照片')));
      linkedPhoto(record, photo);
      if (photo.status !== 'pending') throw fault('LINKED_PHOTO_INVALID', '初始照片已被处理，请核对关联记录');
      validation.version(reviewVersion(photo));
    }
    if (p.decision === 'approved') {
      if (p.type === 'photos' || p.type === 'observations') cat = await publishedCat(tx, validation.identifier(record.catId, '猫咪编号'));
      if (p.type === 'newCats' && p.resolution === 'merged') cat = await publishedCat(tx, p.catId);
      if (p.type === 'newCats' && p.resolution === 'created' && await txDocument(tx, 'cats', 'cat_' + validation.hash(p.id))) throw fault('CAT_ALREADY_EXISTS', '此报告的正式档案已建立，请刷新记录');
      if (p.type !== 'feedback') validDate(p.type === 'observations' ? record.observedAt : record.discoveredAt);
    }
    const currentSnapshot = recordSnapshot(p.type, record, photo);
    if (snapshot && snapshot !== currentSnapshot) throw fault('REVIEW_CONFLICT', '记录内容已变化，请刷新后重新核验');
    return { done: false, actor, record, photo, cat, snapshot: currentSnapshot };
  }
  async function timeline(tx, sourceType, sourceId, eventType, catId, eventAt, title, description, photoIds, actorId) {
    const id = 'tl_' + validation.hash(sourceType + ':' + sourceId + ':' + eventType);
    if (await txDocument(tx, 'cat_timeline', id)) throw fault('REVIEW_CONFLICT', '来源事件已经存在，请刷新记录');
    await txCollection(tx, 'cat_timeline').add({ data: Object.assign(base(), { _id: id, catId, eventType, eventAt, title, description,
      photoIds, sourceType, sourceId, visibility: 'published', createdBy: actorId, updatedBy: actorId }) });
  }
  async function updateLastSeen(tx, cat, seenAt, actorId) {
    if (!(cat.lastSeenAt instanceof Date) || seenAt.getTime() > cat.lastSeenAt.getTime()) await txCollection(tx, 'cats').doc(cat._id).update({ data: { lastSeenAt: seenAt, updatedAt: db.serverDate(), updatedBy: actorId } });
  }
  async function contribution(tx, photo, requested, logId, actor) {
    if (!/^[a-f0-9]{64}$/.test(photo.fileHash)) throw fault('IMAGE_CHANGED', '照片内容指纹需要核对');
    const claimId = 'hash_' + validation.hash(photo.fileHash), claim = await txDocument(tx, 'contribution_events', claimId);
    if (claim) return { isValidContribution: false, duplicateOfPhotoId: claim.photoId };
    const pending = requested && actor._id === photo.ownerUserId;
    const review = pending ? { contributionReviewStatus: 'pending', contributionSource: photo.newCatReportId ? 'newCats' : 'photos' } : {};
    const eligible = requested && !pending;
    // 每份已通过照片字节只产生一个哈希凭据；首次通过即使不计贡献，也阻止后续重复照片刷榜。
    await txCollection(tx, 'contribution_events').add({ data: Object.assign(base(), review, { _id: claimId, photoId: photo._id,
      ownerUserId: photo.ownerUserId, fileHash: photo.fileHash, approvedAt: db.serverDate(), eligible,
      revokedAt: null, revokeReason: '', reviewLogId: logId }) });
    return Object.assign({ isValidContribution: eligible, duplicateOfPhotoId: null }, review);
  }
  // 计榜复核只修改原始照片与唯一贡献凭据，不重新发布、不发第二次审核通知。
  async function reviewContribution(event, auth) {
    const p = payload(event, 'contributions'), logId = validation.id('rv', auth.user._id, p.requestKey);
    const fingerprint = validation.fingerprint(p);
    return db.runTransaction(async tx => {
      const actor = await trustedActor(auth, 'browse', tx);
      if (!contributionSources(actor).length) throw fault('FORBIDDEN', '需要照片或新猫审核权限');
      const photo = present(await txDocument(tx, 'cat_photos', p.id));
      requirePermission(actor, TYPES[photo.newCatReportId ? 'newCats' : 'photos'].permission);
      const old = await txDocument(tx, 'review_logs', logId);
      if (old) {
        if (old.deletedAt !== null || old.operatorUserId !== actor._id || old.targetType !== 'contribution' ||
            old.targetId !== p.id || old.requestFingerprint !== fingerprint) throw fault('REQUEST_KEY_REUSED', '操作编号已用于其他内容');
        return old.result;
      }
      const source = pendingContribution(photo, actor);
      if (reviewVersion(photo) !== p.expectedVersion) throw fault('REVIEW_CONFLICT', '记录已变化，请刷新后重新核对');
      const context = { record: photo, index: 0, snapshot: recordSnapshot(p.type, photo, null) };
      if (imageProof(p.type, context, auth) !== p.previewToken) throw fault('IMAGE_CHANGED', '核对凭据与当前照片不符，请重新打开照片');
      const claimId = 'hash_' + validation.hash(photo.fileHash);
      const claim = present(await txDocument(tx, 'contribution_events', claimId));
      if (claim.photoId !== p.id || claim.ownerUserId !== photo.ownerUserId || claim.fileHash !== photo.fileHash ||
          claim.contributionReviewStatus !== 'pending' || claim.contributionSource !== source ||
          claim.revokedAt !== null || claim.eligible !== false || !(claim.approvedAt instanceof Date)) {
        throw fault('CONTRIBUTION_UNAVAILABLE', '贡献凭据已变化，请刷新后核对');
      }
      const original = present(await txDocument(tx, 'review_logs', validation.identifier(claim.reviewLogId)));
      if (original.targetType !== TYPES[source].target || original.targetId !== (photo.newCatReportId || p.id) ||
          original.ownerUserId !== photo.ownerUserId || original.operatorUserId !== photo.reviewerUserId ||
          original.action !== 'approve' || original.toStatus !== 'approved' || !original.result ||
          original.result.contributionReviewStatus !== 'pending') throw fault('CONTRIBUTION_UNAVAILABLE', '原审核记录与照片不符');
      if (source === 'newCats') {
        const report = present(await txDocument(tx, 'new_cat_reports', photo.newCatReportId));
        linkedPhoto(report, photo);
        if (report.status !== 'approved' || report.reviewerUserId !== photo.ownerUserId ||
            (report.photoReassignedToCatId || report.resolvedCatId) !== photo.catId)
          throw fault('LINKED_PHOTO_INVALID', '新猫线索关联已变化，请刷新后核对');
      }
      // 内容版本仍属于原审核/归属调整回执。复核只允许从 pending 原子地转出一次。
      const eligible = p.decision === 'approved', version = p.expectedVersion;
      const review = { contributionReviewStatus: p.decision, contributionReviewerUserId: actor._id,
        contributionReviewedAt: db.serverDate(), contributionReviewLogId: logId, updatedAt: db.serverDate() };
      // 复核和并发撤权、撤回、归属调整争用同一文档，事务重试后必须重新验权、验图。
      await txCollection(tx, 'users').doc(actor._id).update({ data: { lastReviewActionAt: db.serverDate() } });
      await txCollection(tx, 'contribution_events').doc(claimId).update({ data: { ...review, eligible } });
      const changes = { ...review, isValidContribution: eligible };
      await txCollection(tx, 'cat_photos').doc(p.id).update({ data: changes });
      const result = { id: p.id, type: p.type, status: p.decision, reviewVersion: version, reviewLogId: logId, isValidContribution: eligible };
      await txCollection(tx, 'review_logs').add({ data: Object.assign(base(), { _id: logId, targetType: 'contribution', targetId: p.id,
        ownerUserId: photo.ownerUserId, action: eligible ? 'confirm_contribution' : 'decline_contribution', fromStatus: 'pending', toStatus: p.decision,
        operatorUserId: actor._id, operatorRole: actor.role, reason: p.reason, changedFields: Object.keys(changes).concat('eligible'),
        originalReviewLogId: claim.reviewLogId, requestId: logId, operatedAt: db.serverDate(), version,
        requestKey: p.requestKey, requestFingerprint: fingerprint, result }) });
      return result;
    });
  }
  function reviewChanges(record, p, actorId) { return { status: p.decision, reviewerUserId: actorId, reviewedAt: db.serverDate(),
    reviewReason: p.reason, reviewVersion: reviewVersion(record) + 1, safetyStatus: p.decision === 'rejected' ? 'blocked' : 'passed', updatedAt: db.serverDate() }; }
  async function reconcileFailure(type, id, logId, fingerprint, createdIds) {
    // 提交回执也可能因网络故障丢失。再次查证后才删除无引用副本，避免把已提交的公开图误删。
    const log = await document('review_logs', logId), record = await document(TYPES[type].table, id);
    let referenced = record ? type === 'photos' ? [record.publicFileId] : type === 'observations' ? record.publicPhotoFileIds || [] : [] : [];
    if (type === 'newCats' && record && record.initialPhotoId) {
      const linked = await document('cat_photos', record.initialPhotoId); if (linked) referenced = [linked.publicFileId];
    }
    await images.cleanup(createdIds.filter(fileId => !referenced.includes(fileId)));
    return log && log.requestFingerprint === fingerprint ? log.result : null;
  }
  async function mutate(event, auth, type) {
    const p = payload(event, type), logId = validation.id('rv', auth.user._id, p.requestKey), fingerprint = validation.fingerprint(p);
    async function notified(result) {
      if (runtime.notifications && type !== 'feedback') await runtime.notifications.safeFlush(runtime.notifications.resultId(type, p.id, result.reviewVersion));
      return result;
    }
    const first = await db.runTransaction(tx => preflight(tx, p, auth, logId, fingerprint));
    if (first.done) return notified(first.result);
    const createdIds = [], publicFiles = [];
    const catId = type === 'newCats' ? p.resolution === 'created' ? 'cat_' + validation.hash(p.id) : p.catId : first.record.catId;
    let committed = false;
    try {
      if (p.decision === 'approved') {
        const ids = imageIds(type, first.record);
        if ((type === 'photos' || type === 'newCats') && ids.length !== 1) throw fault('IMAGE_NOT_AVAILABLE', '请先核对初始照片');
        if (ids.length > 3 || new Set(ids).size !== ids.length) throw fault('IMAGE_NOT_AVAILABLE', '观察照片需要核对');
        for (let index = 0; index < ids.length; index++) {
          const sourcePhoto = type === 'photos' ? first.record : type === 'newCats' ? first.photo : null;
          const verified = await images.verified(ids[index], first.record.ownerUserId, sourcePhoto ? sourcePhoto.fileHash : undefined);
          publicFiles.push(await images.publish(verified, catId, sourcePhoto ? sourcePhoto._id : first.record._id, createdIds));
        }
      }
      const result = await db.runTransaction(async tx => {
        const state = await preflight(tx, p, auth, logId, fingerprint, first.snapshot);
        if (state.done) return { alreadyCommitted: true, value: state.result };
        await images.commit(tx, publicFiles);
        const { record, actor } = state, changes = reviewChanges(record, p, actor._id);
        const changedFields = Object.keys(changes);
        let contributionResult;
        if (type === 'photos') {
          if (p.decision === 'approved') {
            contributionResult = await contribution(tx, record, p.isValidContribution, logId, actor);
            Object.assign(changes, { publicFileId: publicFiles[0], thumbnailFileId: publicFiles[0], approvedAt: db.serverDate() }, contributionResult);
            await timeline(tx, 'photo', record._id, 'new_photo', record.catId, record.discoveredAt, '新增审核照片', record.description || '', [record._id], actor._id);
            await updateLastSeen(tx, state.cat, record.discoveredAt, actor._id);
            await txCollection(tx, 'cats').doc(record.catId).update({ data: { latestApprovedPhotoId: record._id, latestPhotoApprovedAt: db.serverDate() } });
          } else Object.assign(changes, { publicFileId: '', thumbnailFileId: '', isValidContribution: false });
        }
        if (type === 'newCats') {
          const photoChanges = reviewChanges(state.photo, p, actor._id);
          if (p.decision === 'approved') {
            Object.assign(changes, { resolvedCatId: catId, resolutionType: p.resolution });
            contributionResult = await contribution(tx, state.photo, p.isValidContribution, logId, actor);
            Object.assign(photoChanges, { catId, publicFileId: publicFiles[0], thumbnailFileId: publicFiles[0], approvedAt: db.serverDate() }, contributionResult);
            if (p.resolution === 'created') {
              await txCollection(tx, 'cats').add({ data: Object.assign(base(), p.cat, { _id: catId, birthDateEstimate: null, coatPatterns: [],
                frequentLocationName: record.discoveredLocation, currentLocationId: null, coverPhotoId: state.photo._id, coverFileId: publicFiles[0],
                firstRecordedAt: record.discoveredAt, lastSeenAt: record.discoveredAt, status: 'active', visibility: 'published',
                sourceReportId: record._id, createdBy: actor._id, updatedBy: actor._id }) });
              await timeline(tx, 'new_cat_report', record._id, 'first_found', catId, record.discoveredAt, '首次记录', record.description || '', [state.photo._id], actor._id);
            } else await updateLastSeen(tx, state.cat, record.discoveredAt, actor._id);
            await txCollection(tx, 'cats').doc(catId).update({ data: { latestApprovedPhotoId: state.photo._id, latestPhotoApprovedAt: db.serverDate() } });
            await timeline(tx, 'photo', state.photo._id, 'new_photo', catId, record.discoveredAt, '新增审核照片', state.photo.description || '', [state.photo._id], actor._id);
          } else { Object.assign(changes, { resolvedCatId: null, resolutionType: 'rejected' }); Object.assign(photoChanges, { publicFileId: '', thumbnailFileId: '', isValidContribution: false }); }
          await txCollection(tx, 'cat_photos').doc(state.photo._id).update({ data: photoChanges });
          changedFields.push('linkedPhoto');
        }
        if (type === 'observations') {
          changes.publicPhotoFileIds = p.decision === 'approved' ? publicFiles : [];
          if (p.decision === 'approved' && record.entryKind !== 'sticky_note') {
            await updateLastSeen(tx, state.cat, record.observedAt, actor._id);
            await timeline(tx, 'observation', record._id, 'health_observation', record.catId, record.observedAt, '新增观察记录', record.description, [], actor._id);
          }
        }
        if (type === 'feedback') Object.assign(changes, { handlerUserId: actor._id, handledAt: db.serverDate(), resultSummary: p.resultSummary });
        await txCollection(tx, TYPES[type].table).doc(record._id).update({ data: changes });
        const result = { id: record._id, type, status: p.decision, reviewVersion: changes.reviewVersion, reviewLogId: logId };
        if ((type === 'photos' || type === 'newCats' || type === 'observations') && p.decision === 'approved') result.catId = catId;
        if (type === 'photos') { result.isValidContribution = changes.isValidContribution; result.duplicateOfPhotoId = changes.duplicateOfPhotoId || null; }
        if (contributionResult && contributionResult.contributionReviewStatus === 'pending') result.contributionReviewStatus = 'pending';
        await txCollection(tx, 'review_logs').add({ data: Object.assign(base(), { _id: logId, targetType: TYPES[type].target, targetId: record._id,
          ownerUserId: record.ownerUserId, action: type === 'feedback' ? 'process_feedback' : p.decision === 'approved' ? 'approve' : 'reject',
          fromStatus: record.status, toStatus: p.decision, operatorUserId: actor._id, operatorRole: actor.role,
          reason: p.reason, changedFields: Array.from(new Set(changedFields.concat(Object.keys(changes)))), requestId: logId,
          operatedAt: db.serverDate(), version: changes.reviewVersion, requestKey: p.requestKey, requestFingerprint: fingerprint, result }) });
        if (runtime.notifications) await runtime.notifications.enqueueResult(tx, type, record, changes, logId);
        return { alreadyCommitted: false, value: result };
      });
      committed = !result.alreadyCommitted;
      if (result.alreadyCommitted) await images.cleanup(createdIds);
      return notified(result.value);
    } catch (error) {
      if (!committed) {
        let reconciled;
        try { reconciled = await reconcileFailure(type, p.id, logId, fingerprint, createdIds); }
        catch (_) { /* 无法确认提交状态时保留副本，后续核对引用后再清理；绝不冒险删除已经公开的图。 */ }
        if (reconciled) return notified(reconciled);
      }
      throw error;
    }
  }
  async function handle(event, auth) {
    const reads = { queueCounts, listQueue, getReview, reviewImage, checkReviewImage };
    if (Object.prototype.hasOwnProperty.call(reads, event.action)) return reads[event.action](event, auth);
    if (event.action === 'reviewContribution') return reviewContribution(event, auth);
    const mutations = { reviewPhoto: 'photos', reviewNewCat: 'newCats', reviewObservation: 'observations', processFeedback: 'feedback' };
    if (!Object.prototype.hasOwnProperty.call(mutations, event.action)) throw fault('INVALID_ACTION', '不支持此审核操作');
    return mutate(event, auth, mutations[event.action]);
  }
  return { handle };
}
module.exports = { createReviews, TYPES };
