const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { scan } = require('./operations');
const { normalize, DEFAULT_CONFIG, downloadBounded } = require('../../cloudfunctions/yzym_volunteerGateway/lib/private-image');
const { validFile } = require('../../cloudfunctions/yzym_volunteerGateway/lib/photo-files');
const { thumbnail } = require('../../cloudfunctions/yzym_aiRecognize/lib/thumbnail');
const qwen = require('./qwen-images');
const configurations = require('./qwen-config');
const managers = new WeakMap();
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const MAX_PHOTOS = 500, LIFETIME = 15 * 60000;
const clean = list => Array.isArray(list) ? list.filter(s => typeof s === 'string' && s.trim() && s.length <= 60 && !/[<>\u0000-\u001f]|https?:|cloud:/.test(s)).slice(0, 3).map(s => s.trim()) : [];

function createImageSearch(runtime, auth, deps = {}) {
  if (!managers.has(runtime)) managers.set(runtime, { jobs: new Map(), active: null, attempts: new Map() });
  const state = managers.get(runtime), now = deps.now || Date.now;
  const config = deps.config || configurations.load;
  const embed = deps.embed || qwen.embed, compare = deps.compare || qwen.compare;
  const folder = deps.folder || path.join(__dirname, '../.local/image-index');
  const indexFileFor = provider => path.join(folder, hash((runtime.environmentId || 'demo') + ':' + (provider || 'aliyun-beijing') + ':qwen3-vl-embedding:768:thumbnail768-v1') + '.json');
  const fault = runtime.fault;
  async function authorize() { const a = await auth(); runtime.requirePermission(a.user, 'photo.review'); return a; }
  async function snapshot() {
    const cats = (await scan(runtime, 'cats')).filter(c => c.visibility === 'published' && c.deletedAt === null).sort((a, b) => a._id.localeCompare(b._id));
    const byId = new Map(cats.map(c => [c._id, c]));
    const photos = (await scan(runtime, 'cat_photos')).filter(p => p.deletedAt === null && p.status === 'approved' && byId.has(p.catId) && validFile(p.publicFileId, p)).sort((a, b) => a._id.localeCompare(b._id));
    const fingerprint = hash(JSON.stringify([cats.map(c => [c._id, c.profileVersion, c.name]), photos.map(p => [p._id, p.catId, p.publicFileId, p.reviewVersion])]));
    return { cats, byId, photos, fingerprint };
  }
  async function capabilities() {
    await authorize(); const settings = await config(), refs = await snapshot(); await authorize();
    return { configured: !!settings, provider: 'qwen', endpointHost: settings ? configurations.profile(settings.provider).host : null, model: settings?.model || 'qwen3.8-max', embeddingModel: 'qwen3-vl-embedding',
      publicCatCount: refs.cats.length, referenceCatCount: new Set(refs.photos.map(p => p.catId)).size, referencePhotoCount: refs.photos.length, maxPhotos: MAX_PHOTOS,
      requiresHumanConfirmation: true, setupInstruction: '请在本机双击“配置千问识图.command”，选择密钥所属的千问平台或百炼北京，再输入对应密钥。' };
  }
  async function readIndex(provider) {
    try {
      const indexFile = indexFileFor(provider);
      const stat = await fs.lstat(indexFile);
      if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 16 * 1024 * 1024) throw Error('invalid index');
      const data = JSON.parse(await fs.readFile(indexFile, 'utf8'));
      if (data.version !== 1 || !data.entries || typeof data.entries !== 'object') throw Error('invalid index');
      return data.entries;
    } catch (e) { if (e.code === 'ENOENT') return {}; throw fault('AI_INDEX_INVALID', '本机图片索引无法读取，请核对私有索引文件权限'); }
  }
  async function writeIndex(entries, provider) {
    const indexFile = indexFileFor(provider);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fault('AI_INDEX_INVALID', '本机图片索引目录需要核对');
    await fs.chmod(folder, 0o700);
    const temporary = indexFile + '.' + crypto.randomBytes(8).toString('hex');
    await fs.writeFile(temporary, JSON.stringify({ version: 1, entries }), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, indexFile);
  }
  const entryKey = p => hash(JSON.stringify([p._id, p.catId, p.publicFileId, p.reviewVersion || 0]));
  async function image(p) {
    const bytes = await (runtime.imageDeps?.download || ((id, max) => downloadBounded(runtime.cloud, id, max)))(p.publicFileId, DEFAULT_CONFIG.maxSizeBytes);
    return thumbnail(normalize(bytes, DEFAULT_CONFIG).bytes, 768);
  }
  async function check(job, original) {
    await authorize();
    if (job.cancelled) throw fault('AI_CANCELLED', '已停止检索，已发生的千问调用不能撤回');
    if (now() - job.created > 10 * 60000) throw fault('AI_TIMEOUT', '本次索引准备超过10分钟，未生成不完整结果；已完成的公开照片索引可供重试使用');
    if ((await snapshot()).fingerprint !== original) throw fault('AI_REFERENCE_CHANGED', '档案或公开照片已变化，请重新检索');
  }
  function present(job) {
    return { id: job.id, status: job.status, phase: job.phase, done: job.done, total: job.total, cached: job.cached, error: job.error || null,
      ...(job.status === 'succeeded' ? { result: job.result } : {}) };
  }
  async function run(job, target, settings, refs) {
    try {
      const existing = await readIndex(settings.provider), entries = {}, missing = [];
      for (const p of refs.photos) {
        const key = entryKey(p), cached = existing[key];
        if (cached && Number.isFinite(cached.at) && now() - cached.at < 86400000 && now() >= cached.at) {
          try { entries[key] = { at: cached.at, vector: qwen.unit(cached.vector) }; continue; } catch { /* Rebuild invalid vectors. */ }
        }
        missing.push(p);
      }
      job.cached = Object.keys(entries).length; job.done = job.cached; job.phase = 'indexing';
      for (let i = 0; i < missing.length; i += 4) {
        await check(job, refs.fingerprint);
        const group = missing.slice(i, i + 4), images = [];
        for (const p of group) images.push(await image(p));
        await check(job, refs.fingerprint);
        const vectors = await embed({ key: settings.key, provider: settings.provider, images });
        if (!Array.isArray(vectors) || vectors.length !== group.length) throw fault('AI_BAD_RESPONSE', '图片索引结果不完整');
        group.forEach((p, n) => { entries[entryKey(p)] = { at: now(), vector: qwen.unit(vectors[n]) }; });
        await check(job, refs.fingerprint); await writeIndex(entries, settings.provider); job.done += group.length;
      }
      await check(job, refs.fingerprint); job.phase = 'searching';
      const targetImage = thumbnail(target.bytes, 768), [query] = await embed({ key: settings.key, provider: settings.provider, images: [targetImage] });
      const vector = qwen.unit(query), ranked = refs.photos.map(p => ({ photo: p, score: entries[entryKey(p)].vector.reduce((sum, x, i) => sum + x * vector[i], 0) })).sort((a, b) => b.score - a.score || a.photo._id.localeCompare(b.photo._id));
      const best = new Map();
      for (const row of ranked) if (!best.has(row.photo.catId)) best.set(row.photo.catId, row);
      const candidates = [...best.values()].slice(0, 5), inputs = [];
      job.phase = 'comparing';
      for (const row of candidates) inputs.push(await image(row.photo));
      await check(job, refs.fingerprint);
      const compared = await compare({ key: settings.key, provider: settings.provider, model: settings.model, target: targetImage, images: inputs });
      if (!compared || ![true, false, null].includes(compared.isCat) || !['clear', 'unclear', 'multiple'].includes(compared.quality) || !Array.isArray(compared.comparisons)) throw fault('AI_BAD_RESPONSE', '千问比对结果无效');
      await check(job, refs.fingerprint);
      const visible = compared.isCat === true && compared.quality === 'clear';
      job.result = { provider: 'qwen', model: settings.model, embeddingModel: 'qwen3-vl-embedding', isCat: compared.isCat, quality: compared.quality,
        referencePhotoCount: refs.photos.length, referenceCatCount: best.size, publicCatCount: refs.cats.length, requiresHumanConfirmation: true,
        candidates: visible ? candidates.map((row, i) => {
          const evidence = compared.comparisons.find(c => c?.reference === 'R' + (i + 1)), cat = refs.byId.get(row.photo.catId);
          return { catId: cat._id, name: cat.name, photoId: row.photo._id, location: cat.frequentLocationName || '',
            evidence: ['distinctive', 'coat_only', 'insufficient'].includes(evidence?.evidence) ? evidence.evidence : 'insufficient', similarities: clean(evidence?.similarities), differences: clean(evidence?.differences) };
        }) : [] };
      job.status = 'succeeded'; job.phase = 'complete';
    } catch (e) {
      job.status = job.cancelled ? 'cancelled' : 'failed';
      job.error = { code: e.businessCode || 'AI_UNAVAILABLE', message: e.businessCode ? e.message : '检索未完成，请检查网络或配置后重试；没有生成不完整结果' };
    } finally { target.bytes.fill(0); if (state.active === job.id) state.active = null; }
  }
  async function start(payload) {
    const actor = await authorize();
    if (payload.externalAiConsent !== true) throw fault('AI_CONSENT_REQUIRED', '请先同意将本次照片及公开参考照片发送到千问');
    if (typeof payload.requestKey !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(payload.requestKey)) throw fault('INVALID_ARGUMENT', '检索请求编号无效');
    if (typeof payload.data !== 'string' || payload.data.length > 3 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.data)) throw fault('AI_IMAGE_INVALID', '请重新选择JPEG或PNG照片');
    const source = hash(payload.data);
    for (const [id, job] of state.jobs) {
      if (job.status !== 'running' && now() - job.created > LIFETIME) state.jobs.delete(id);
      else if (job.owner === actor.user._id && job.requestKey === payload.requestKey) {
        if (job.source !== source) throw fault('REQUEST_KEY_REUSED', '同一个检索请求的照片已变化，请重新选择');
        return present(job);
      }
    }
    if (state.active) throw fault('AI_BUSY', '本机已有图片检索任务，请等待完成或停止后再试');
    const day = new Date(now()).toISOString().slice(0, 10), quotaKey = actor.user._id + ':' + day;
    if ((state.attempts.get(quotaKey) || 0) >= 20) throw fault('AI_DAILY_LIMIT', '本机该账号今日检索已达20次');
    state.active = 'preparing';
    let target;
    try {
      const settings = await config(); if (!settings) throw fault('AI_NOT_CONFIGURED', '请先在本机运行“配置千问识图.command”，选择密钥所属平台并配置对应密钥');
      target = normalize(Buffer.from(payload.data, 'base64'), DEFAULT_CONFIG);
      const refs = await snapshot(); await authorize();
      if (!refs.photos.length) throw fault('AI_NO_REFERENCES', '当前没有可检索的已公开档案照片');
      if (refs.photos.length > MAX_PHOTOS) throw fault('AI_REFERENCE_LIMIT', '公开参考照片超过500张，未发送照片或生成部分检索结果；请先扩容索引流程');
      const job = { id: 'search_' + crypto.randomBytes(16).toString('hex'), owner: actor.user._id, requestKey: payload.requestKey, source, fingerprint: refs.fingerprint,
        created: now(), status: 'running', phase: 'preparing', done: 0, cached: 0, total: refs.photos.length, cancelled: false };
      state.jobs.set(job.id, job); state.active = job.id; state.attempts.set(quotaKey, (state.attempts.get(quotaKey) || 0) + 1);
      while (state.jobs.size > 20) { const stale = [...state.jobs.values()].find(j => j.status !== 'running'); if (!stale) break; state.jobs.delete(stale.id); }
      // The target stays in memory only and is erased when processing settles.
      job.work = run(job, target, settings, refs); target = null;
      return present(job);
    } catch (e) { if (target) target.bytes.fill(0); state.active = null; throw e; }
  }
  async function result(id) {
    const actor = await authorize(), job = state.jobs.get(id);
    if (!job || job.owner !== actor.user._id || (job.status !== 'running' && now() - job.created > LIFETIME)) throw fault('AI_JOB_UNAVAILABLE', '检索任务不存在或已过期，请重新选择照片');
    if (job.status === 'succeeded' && (await snapshot()).fingerprint !== job.fingerprint) throw fault('AI_REFERENCE_CHANGED', '档案照片已变化，旧检索结果停止展示，请重新检索');
    return present(job);
  }
  async function cancel(id) {
    const actor = await authorize(), job = state.jobs.get(id);
    if (!job || job.owner !== actor.user._id) throw fault('AI_JOB_UNAVAILABLE', '检索任务不存在');
    job.cancelled = true; return { cancelled: true, status: job.status };
  }
  return { capabilities, start, result, cancel };
}
module.exports = { createImageSearch, MAX_PHOTOS };
