const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createGateway } = require('../../cloudfunctions/yzym_submissions/lib/gateway');
const validation = require('../../cloudfunctions/yzym_submissions/lib/validation');
const { ROOT, createStorageLedger } = require('../../cloud-shared/storage-ledger');
const { EXPECTED_APP_ID } = require('../../cloud-shared/collections');
const { createNotifications } = require('../../cloud-shared/notification-queue');
const { createAi } = require('../../cloudfunctions/yzym_aiRecognize/lib/gateway');
const config = require('../../cloudfunctions/yzym_submissions/lib/upload-config');

const keyFile = path.join(__dirname, '../.local/qq-bridge.key');
const numeric = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const messageId = value => typeof value === 'string' && /^-?\d{1,20}$/.test(value);
const invalid = message => validation.invalid(message);
const kinds = { photos: ['cat_photos', '猫咪照片'], newCats: ['new_cat_reports', '新猫线索'], observations: ['observations', '观察记录'] };

function createBridge({ runtime, actorId }, deps = {}) {
  const one = async (table, id) => (await runtime.collection(table).where({ _id: id }).limit(1).get()).data[0];
  async function auth() {
    const user = await one('users', actorId);
    if (!runtime.policy.validUser(user) || user.deletedAt !== null || user.appId !== EXPECTED_APP_ID || !user._openid)
      throw runtime.fault('ACCOUNT_UNAVAILABLE', '后台操作账号不可用');
    runtime.requirePermission(user, 'cat.edit');
    return { user, identity: { openid: user._openid, appid: user.appId, userId: actorId } };
  }
  const notifications = createNotifications(runtime, deps.notificationConfig);
  // The cloud queue worker delivers WeChat notices separately.
  const rt = { ...runtime, currentUser: auth, storageLedger: createStorageLedger(runtime),
    notifications: { ...notifications, safeFlush: async () => {} } };
  const ongoing = new Set();
  async function handle(action, p) {
    const actor = await auth();
    if (action === 'events') return events(p);
    if (!['recognize', 'submit'].includes(action) || !numeric(p.group) || !numeric(p.sender) ||
        !numeric(p.author) || !messageId(p.command) || !messageId(p.quote) ||
        !Number.isInteger(p.index) || p.index < 1 || p.index > 100) throw invalid('QQ 消息标识无效');
    const key = 'qq_' + p.group + '_' + validation.hash(p.command);
    if (ongoing.has(key)) throw invalid('这条指令正在处理');
    ongoing.add(key);
    try {
      const cats = runtime.collection('cats');
      let cat, settings;
      if (action === 'submit') {
        if (!Array.isArray(p.admins) || !p.admins.includes(p.sender)) throw runtime.fault('FORBIDDEN', '仅模块设置里的管理 QQ 可以代投稿');
        const prior = await one('cat_photos', validation.id('p', actorId, key));
        if (prior) return { text: '这条指令已提交过，请在后台查看审核状态。' };
        const name = validation.text(p.name, '猫名', 1, 80);
        const matches = (await cats.where({ visibility: 'published', deletedAt: null, ...(p.catId ? { _id: validation.identifier(p.catId, '档案编号') } : {}), name }).limit(6).get()).data;
        if (!matches.length) throw invalid('未找到这个名字的公开档案，请核对猫名');
        if (matches.length > 1) return { text: '有同名档案，请重新引用原图并写「投稿给 ' + name + ' 编号 档案编号」。\n' +
          matches.map(c => [c._id, c.frequentLocationName].filter(Boolean).join(' · ')).join('\n') };
        cat = matches[0];
      } else {
        if (p.consent !== true) throw invalid('请先在模块设置里开启千问识猫授权');
        settings = await (deps.settings || require('./qwen-config').load)();
        if (!settings || settings.provider !== 'qwen-platform') throw invalid('请在 Mac 配置小程序同款千问接口');
      }
      if (typeof p.image !== 'string' || p.image.length > Math.ceil(config.maxSizeBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(p.image)) throw invalid('请使用 2 MB 以内的 JPEG 或 PNG 图片');
      const bytes = Buffer.from(p.image, 'base64');
      // Validate before opening a cloud session or writing untrusted file contents.
      const normalized = require('../../cloudfunctions/yzym_submissions/lib/image').normalize(bytes, config);
      let staged;
      const gateway = createGateway(rt, deps.uploadConfig, { normalize: () => normalized }, {
        async assertOwner(id, claimant) {
          if (id !== staged || claimant !== actor) throw invalid('本次上传来源不一致');
        }
      }, async id => {
        if (id !== staged) throw invalid('本次上传标识不一致');
        return bytes;
      });
      const upload = await gateway.handle({ action: 'createUpload', purpose: 'cat_photo', requestKey: key }, actor);
      if (upload.status === 'created') {
        staged = (await runtime.cloud.uploadFile({ cloudPath: upload.cloudPath, fileContent: bytes })).fileID;
        if (staged !== ROOT + upload.cloudPath) throw invalid('上传路径不一致');
        await gateway.handle({ action: 'confirmUpload', uploadSessionId: upload.uploadSessionId, fileId: staged }, actor);
      }
      const session = await one('upload_sessions', upload.uploadSessionId);
      if (session.sourceHash !== validation.hash(bytes)) throw invalid('这条指令的照片已变化，请重新发送指令');
      await runtime.collection('upload_sessions').doc(session._id).update({ data: { qqSource: {
        group: p.group, command: p.command, quote: p.quote, sender: p.sender, author: p.author, index: p.index
      } } });
      if (cat) {
        const time = Number(p.photoTime) * 1000;
        const discoveredAt = Number.isFinite(time) && time >= Date.UTC(2000, 0) && time <= Date.now() ? new Date(time) : session.createdAt;
        await gateway.handle({ action: 'submitPhoto', uploadSessionId: session._id, requestKey: key,
          catId: cat._id, discoveredAt: discoveredAt.toISOString(), discoveredLocation: p.location || '未注明',
          description: 'QQ群代投稿', confirmedByUser: true }, actor);
        return { text: cat.name + '的照片已提交，待审核。' };
      }
      const ai = createAi(rt, { ...deps.ai, env: { AI_ENABLED: 'true', DASHSCOPE_API_KEY: settings.key } });
      const result = await ai.handle({ action: 'analyze', externalAiConsent: true, uploadSessionId: session._id });
      const summaries = [], photos = [];
      for (const c of result.candidates) {
        const live = await one('cats', c.catId);
        if (live?.visibility !== 'published' || live.deletedAt !== null) continue;
        summaries.push([live.name, live.frequentLocationName, live.intro, ...c.reasons].filter(Boolean).join(' · ').slice(0, 420));
        if (live.coverPhotoId) {
          const cover = await one('cat_photos', live.coverPhotoId);
          if (cover && require('../../cloudfunctions/yzym_aiRecognize/lib/identity-catalog').validPhoto(cover, live._id)) {
            const url = (await rt.cloud.getTempFileURL({ fileList: [{ fileID: cover.publicFileId, maxAge: 120 }] })).fileList[0];
            if (url?.status === 0 && url.fileID === cover.publicFileId && url.tempFileURL?.startsWith('https://')) photos.push(url.tempFileURL);
          }
        }
      }
      return { text: summaries.length ? '可能是以下档案里的猫：\n' + summaries.join('\n') : '暂时没认出来，可能还没收录。', photos };
    } finally { ongoing.delete(key); }
  }
  // Read the existing transactional submission outbox, including items already delivered by WeChat.
  async function events(p) {
    if (!numeric(p.group)) throw invalid('提醒群号无效');
    if (!p.cursor) return { cursor: { time: Date.now(), id: '' }, items: [] };
    const { time, id } = p.cursor;
    if (!Number.isSafeInteger(time) || time < 0 || typeof id !== 'string' || (id && !/^nb_[a-f0-9]{64}$/.test(id))) throw invalid('通知游标无效');
    const jobs = runtime.collection('notification_jobs'), cmd = runtime.db.command, date = new Date(time);
    const same = (await jobs.where({ kind: 'broadcast', createdAt: date, _id: cmd.gt(id) }).orderBy('_id', 'asc').limit(20).get()).data;
    const later = same.length === 20 ? [] : (await jobs.where({ kind: 'broadcast', createdAt: cmd.gt(date) })
      .orderBy('createdAt', 'asc').orderBy('_id', 'asc').limit(20 - same.length).get()).data;
    const items = [];
    for (const job of [...same, ...later]) {
      const kind = kinds[job.recordType], rec = kind && await one(kind[0], job.recordId);
      let text = '';
      if (rec && rec.deletedAt === null && !rec.requestKey?.startsWith('qq_' + p.group + '_')) {
        const cat = rec.catId && await one('cats', rec.catId);
        const name = cat?.visibility === 'published' && cat.deletedAt === null ? cat.name : '';
        text = '收到新投稿：' + kind[1] + (name ? ' · ' + name : '') + '。请到小程序后台查看。';
      }
      items.push({ cursor: { time: new Date(job.createdAt).getTime(), id: job._id }, text });
    }
    return { items, cursor: p.cursor };
  }
  return { handle };
}

function createHttpHandler(bridge, pairingFile = keyFile) {
  const seen = new Map();
  return async function(req, reply, action) {
    if (req.method !== 'POST' || req.headers.origin || !['submit','recognize','events'].includes(action)) return reply(403, { message: '模块请求无效' });
    const stamp = req.headers['x-qq-time'], nonce = req.headers['x-qq-nonce'], sig = req.headers['x-qq-signature'];
    if (!/^\d{13}$/.test(stamp) || Math.abs(Date.now()-Number(stamp)) > 120000 || !/^[a-f0-9]{32}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(sig)) return reply(401, { message: '请检查配对密钥和两台电脑的时间' });
    let key;
    try { key = (await fs.readFile(pairingFile, 'utf8')).trim(); } catch (e) { if(e.code !== 'ENOENT') throw e; }
    if (!key || !/^[a-f0-9]{64}$/.test(key)) return reply(503, { message: '请先在 Mac 上运行机器人配对工具' });
    const chunks = []; let size = 0;
    for await (const part of req) { size += part.length; if(size > 3*1024*1024) return reply(413,{message:'图片过大'}); chunks.push(part); }
    const body = Buffer.concat(chunks);
    const expected = crypto.createHmac('sha256',key).update([action,stamp,nonce,''].join('\n')).update(body).digest();
    if (!crypto.timingSafeEqual(expected,Buffer.from(sig,'hex'))) return reply(401,{message:'配对密钥不匹配'});
    for(const [id,until] of seen) if(until < Date.now()) seen.delete(id);
    if(seen.has(nonce)) return reply(409,{message:'请求已处理'});
    seen.set(nonce, Number(stamp)+120000);
    let input; try { input=JSON.parse(body); } catch { throw invalid('消息格式无效'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('消息格式无效');
    return reply(200,await bridge.handle(action,input));
  };
}
module.exports = { createBridge, createHttpHandler, keyFile };
