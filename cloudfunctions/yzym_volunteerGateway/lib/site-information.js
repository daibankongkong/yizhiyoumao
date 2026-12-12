const data = require('./site-information-data');
const TEAM = ['developers','maintainers','initialResearchers','sourceText','sourceUrl','releaseNotes','releaseItems'];
const SUPPORT = ['supportText','supportRecords','supportItems','supportLegacyLines','qrImage'];
const ID = 'site_information';
const TEXT = { developers: 2000, maintainers: 2000, initialResearchers: 2000, sourceText: 2000, sourceUrl: 500, supportText: 3000, supportRecords: 12000, releaseNotes: 16000 };
function createSiteInformation(runtime) {
  const { collection, db, tableName, policy, fault } = runtime;
  function fields(input) {
    const out = {};
    if (input.supportEnabled !== undefined && typeof input.supportEnabled !== 'boolean') throw fault('INVALID_ARGUMENT', '投喂开关格式不正确');
    out.supportEnabled = input.supportEnabled === true;
    Object.keys(TEXT).forEach(key => {
      const value = input[key] === undefined ? '' : input[key];
      if (typeof value !== 'string' || value.length > TEXT[key] || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw fault('INVALID_ARGUMENT', '内容过长或格式不正确');
      out[key] = value.trim();
    });
    if (out.sourceUrl) { let url; try { url = new URL(out.sourceUrl); } catch (_) { throw fault('INVALID_ARGUMENT', '开源地址须为HTTPS网址'); } if (url.protocol !== 'https:' || url.username || url.password) throw fault('INVALID_ARGUMENT', '开源地址须为HTTPS网址'); }
    const qr = input.qrImage === undefined ? '' : input.qrImage;
    if (typeof qr !== 'string' || qr.length > 210000) throw fault('INVALID_ARGUMENT', '收款码图片过大，请换一张小于150KB的图片');
    if (qr) {
      const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(qr);
      if (!match) throw fault('INVALID_ARGUMENT', '收款码仅支持PNG或JPG');
      const bytes = Buffer.from(match[2], 'base64');
      const valid = match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      if (!valid || bytes.length > 150 * 1024 || bytes.toString('base64') !== match[2]) throw fault('INVALID_ARGUMENT', '收款码图片无效或超过150KB');
    }
    out.qrImage = qr; data.arrays(input,out);
    if (out.releaseNotes.length > TEXT.releaseNotes || out.supportRecords.length > TEXT.supportRecords) throw fault('INVALID_ARGUMENT', '记录内容过多，请精简后保存');
    return out;
  }
  function project(content, version, section) {
    if (!section) return { content: fields(content), version };
    const keys = section === 'team' ? TEAM : section === 'support' ? SUPPORT.filter(key=>key!=='qrImage') : section === 'qr' ? ['qrImage'] : section === 'supportSettings' ? ['supportEnabled'] : null;
    if (!keys) throw fault('INVALID_ARGUMENT','页面类型无效');
    const result = {};
    keys.forEach(key=>{if(content[key] !== undefined)result[key]=content[key];else if(Object.prototype.hasOwnProperty.call(TEXT,key)||key==='qrImage')result[key]='';});
    if (['support', 'qr', 'supportSettings'].includes(section)) result.supportEnabled = content.supportEnabled === true;
    if (section === 'support') result.hasQr = !!content.qrImage;
    return {content:result,version};
  }
  async function read(section) {
    const result = await collection('announcements').where({ _id: ID, kind: 'site_information', deletedAt: null }).limit(1).get();
    const row = result.data[0];
    return project(row && row.content || {}, row && row.version || 0, section);
  }
  async function readPublic(section) {
    const result = await read();
    const content = result.content;
    if (!content.supportEnabled) {
      SUPPORT.forEach(key => { delete content[key]; });
    }
    return project(content, result.version, section);
  }
  async function editor(auth, section) {
    if (!policy.validUser(auth.user) || auth.user.deletedAt !== null || auth.user.role !== 'super_volunteer') throw fault('FORBIDDEN', '仅超级志愿者可编辑');
    return read(section);
  }
  async function doc(tx, table, id) {
    try { const r = await tx.collection(tableName(table)).doc(id).get(); return Array.isArray(r.data) ? r.data[0] || null : r.data || null; }
    catch (e) { if (typeof e.errMsg === 'string' && e.errMsg.includes('document with _id ' + id + ' does not exist')) return null; throw e; }
  }
  async function save(event, auth) {
    if (!Number.isSafeInteger(event.expectedVersion) || event.expectedVersion < 0) throw fault('INVALID_ARGUMENT', '版本无效，请重新打开编辑窗口');
    const section = event.section;
    if (section && !['team','support','supportSettings'].includes(section)) throw fault('INVALID_ARGUMENT','编辑页面类型无效');
    const allowed = section === 'team' ? TEAM : section === 'supportSettings' ? ['supportEnabled'] : SUPPORT;
    let patch = event.content || {};
    if (section) { const clean = {}; allowed.forEach(key=>{if(patch[key] !== undefined)clean[key]=patch[key];}); patch=clean; }
    if (section === 'supportSettings' && typeof patch.supportEnabled !== 'boolean') throw fault('INVALID_ARGUMENT', '请选择投喂开关状态');
    fields(patch);
    return db.runTransaction(async tx => {
      const user = await doc(tx, 'users', auth.user._id);
      if (!policy.validUser(user) || user.deletedAt !== null || user.role !== 'super_volunteer') throw fault('FORBIDDEN', '仅超级志愿者可编辑');
      if (!auth.identity || user._id !== auth.identity.userId || user._openid !== auth.identity.openid || user.appId !== auth.identity.appid) throw fault('IDENTITY_MISMATCH', '身份核对失败');
      const previous = await doc(tx, 'announcements', ID);
      if (previous && previous.kind !== 'site_information') throw fault('CONFLICT', '内容编号已占用');
      if ((previous && previous.version || 0) !== event.expectedVersion) throw fault('CONFLICT', '其他人已更新，请关闭后重新编辑');
      const previousContent = previous && previous.content || {};
      const merged = section ? Object.assign({}, previousContent, patch) : patch;
      const content = fields(Object.assign({ supportEnabled: previousContent.supportEnabled === true }, merged));
      const version = event.expectedVersion + 1, now = new Date();
      await tx.collection(tableName('announcements')).doc(ID).set({ data: { kind: 'site_information', status: 'configuration', deletedAt: null, content, version, updatedAt: now } });
      await tx.collection(tableName('review_logs')).doc('site_info_' + version).set({ data: { action: 'site_information_update', actorUserId: user._id, version, status: 'committed', createdAt: now } });
      return project(content, version, section);
    });
  }
  return { read, readPublic, editor, save, fields };
}
module.exports = { createSiteInformation };
