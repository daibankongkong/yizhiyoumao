const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PNG } = require('../cloudfunctions/yzym_aiRecognize/node_modules/pngjs');
const jpeg = require('../cloudfunctions/yzym_aiRecognize/node_modules/jpeg-js');
const { demoRuntime } = require('../admin/lib/runtime');
const { createService } = require('../admin/lib/service');
const { ROOT } = require('../cloud-shared/storage-ledger');
const { DIMENSION, unit } = require('../admin/lib/qwen-images');
const { save, load } = require('../admin/lib/qwen-config');
function png(red = 90) {
  const p = new PNG({ width: 16, height: 16 });
  for (let i = 0; i < p.data.length; i += 4) { p.data[i] = red; p.data[i + 1] = 60; p.data[i + 2] = 30; p.data[i + 3] = 255; }
  return PNG.sync.write(p);
}
function vector(red) { const v = Array(DIMENSION).fill(0); v[0] = Math.cos(red / 255); v[1] = Math.sin(red / 255); return v; }
async function fixture(t, count = 6, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yzym-image-search-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = await demoRuntime(path.join(dir, 'demo.json')), photos = [], files = new Map(), calls = { embed: [], compare: [], download: [] };
  const cats = (await config.runtime.collection('cats').get()).data.filter(c => c.visibility === 'published');
  await config.runtime.db.runTransaction(async tx => {
    const collection = n => tx.collection(config.runtime.tableName(n));
    for (let i = cats.length; i < count; i++) { const c = { ...cats[0], _id: 'extra_cat_' + i, name: '示例新增猫' + i }; cats.push(c); await collection('cats').add({ data: c }); }
    for (let i = 0; i < count; i++) {
      const row = { _id: 'search_photo_' + String(i).padStart(3, '0'), catId: cats[i]._id, status: 'approved', deletedAt: null, reviewVersion: 1 };
      row.publicFileId = ROOT + 'yzym/public/cats/' + row.catId + '/' + row._id + '/' + 'a'.repeat(32) + '.png';
      photos.push(row); files.set(row.publicFileId, png(10 + i * 5)); await collection('cat_photos').add({ data: row });
    }
  });
  config.runtime.imageDeps = { download: async file => { calls.download.push(file); if (!files.has(file)) throw Error('synthetic missing'); return files.get(file); } };
  const deps = { folder: path.join(dir, 'index'), config: async () => ({ key: 'synthetic-test-secret-never-live', model: 'qwen3.8-max' }),
    embed: async payload => { calls.embed.push(payload.images.length); if (options.onEmbed) await options.onEmbed({ config, photos, calls }); return payload.images.map(s => vector(jpeg.decode(Buffer.from(s.split(',')[1], 'base64')).data[0])); },
    compare: async payload => { calls.compare.push(payload.images.length); return options.compared || { isCat: true, quality: 'clear', comparisons: payload.images.map((_, i) => ({ reference: 'R' + (i + 1), evidence: 'coat_only', similarities: ['可见毛色接近'], differences: ['需要人工核对花纹'] })) }; }, ...options.deps };
  config.imageSearchDeps = deps;
  const service = createService(config), data = png(20).toString('base64');
  const request = { data, requestKey: 'test_image_search_request_01', externalAiConsent: true };
  async function settle(job) {
    for (let i = 0; i < 1000; i++) { const value = await service.imageSearch.result(job.id); if (value.status !== 'running') return value; await new Promise(setImmediate); }
    throw Error('job did not settle');
  }
  return { config, service, calls, photos, files, deps, request, settle, dir, cats };
}

test('以图找猫跨越20档案限制，完整索引、按猫去重、候选只映射真实档案', async t => {
  const f = await fixture(t, 26);
  const before = JSON.stringify((await f.config.runtime.collection('cat_photos').get()).data);
  const cap = await f.service.imageSearch.capabilities(); assert.equal(cap.referencePhotoCount, 26);
  const result = await f.settle(await f.service.imageSearch.start(f.request));
  assert.equal(result.status, 'succeeded'); assert.equal(result.done, 26);
  assert.equal(result.result.referencePhotoCount, 26); assert.equal(result.result.referenceCatCount, 26);
  assert.equal(result.result.candidates.length, 5); assert.equal(new Set(result.result.candidates.map(c => c.catId)).size, 5);
  assert.ok(result.result.candidates.every(c => f.cats.some(cat => cat._id === c.catId)));
  assert.equal(result.result.candidates[0].photoId, f.photos[2]._id);
  assert.ok(!JSON.stringify(result).includes('cloud://')); assert.ok(!JSON.stringify(result).includes('synthetic-test-secret'));
  assert.equal(JSON.stringify((await f.config.runtime.collection('cat_photos').get()).data), before);
  assert.equal(f.calls.compare[0], 5);
});

test('重复请求不重复调用，24小时内复用公开参考索引但不保存上传照片或密钥', async t => {
  const f = await fixture(t);
  const first = await f.service.imageSearch.start(f.request), same = await f.service.imageSearch.start(f.request);
  assert.equal(first.id, same.id); assert.equal((await f.settle(first)).status, 'succeeded');
  const calls = f.calls.embed.length;
  const second = await f.settle(await f.service.imageSearch.start({ ...f.request, requestKey: 'test_image_search_request_02' }));
  assert.equal(second.cached, 6); assert.equal(f.calls.embed.length, calls + 1);
  const indexFile = path.join(f.dir, 'index', (await fs.readdir(path.join(f.dir, 'index')))[0]);
  const index = await fs.readFile(indexFile, 'utf8');
  assert.ok(!index.includes(f.request.data)); assert.ok(!index.includes('synthetic-test-secret')); assert.ok(!index.includes('cloud://'));
  assert.equal((await fs.stat(indexFile)).mode & 0o077, 0);
  await assert.rejects(f.service.imageSearch.start({ ...f.request, data: png(40).toString('base64') }), { businessCode: 'REQUEST_KEY_REUSED' });
});

test('没有同意/没有配置/没有权限均不外发照片；不允许客户端伪造请求所属人', async t => {
  const f = await fixture(t);
  await assert.rejects(f.service.imageSearch.start({ ...f.request, externalAiConsent: false }), { businessCode: 'AI_CONSENT_REQUIRED' });
  const noConfig = createService({ ...f.config, imageSearchDeps: { ...f.deps, config: async () => null } });
  await assert.rejects(noConfig.imageSearch.start(f.request), { businessCode: 'AI_NOT_CONFIGURED' });
  assert.equal(f.calls.embed.length, 0); assert.equal(f.calls.download.length, 0);
  const other = 'u_' + 'd'.repeat(64);
  await f.config.runtime.db.runTransaction(tx => tx.collection(f.config.runtime.tableName('users')).add({ data: {
    _id: other, _openid: 'demo-search-other', appId: require('../cloud-shared/collections').EXPECTED_APP_ID, nickname: '示例编辑', role: 'volunteer', permissions: ['cat.edit'], deletedAt: null, status: 'active'
  } }));
  const denied = createService({ ...f.config, actorId: other });
  await assert.rejects(denied.imageSearch.start({ ...f.request, owner: f.config.actorId }), { businessCode: 'FORBIDDEN' });
  assert.equal(f.calls.embed.length, 0);
  await f.config.runtime.db.runTransaction(tx => tx.collection(f.config.runtime.tableName('users')).doc(other).update({ data: { permissions: ['cat.edit', 'photo.review'] } }));
  const job = await f.service.imageSearch.start(f.request); await f.settle(job);
  await assert.rejects(denied.imageSearch.result(job.id), { businessCode: 'AI_JOB_UNAVAILABLE' });
  await assert.rejects(denied.imageSearch.cancel(job.id), { businessCode: 'AI_JOB_UNAVAILABLE' });
});

test('公开状态变化阻止结果与后续外发；旧结果不会继续展示', async t => {
  const f = await fixture(t, 6, { onEmbed: async ({ config, photos, calls }) => {
    if (calls.embed.length === 1) await config.runtime.db.runTransaction(tx => tx.collection(config.runtime.tableName('cat_photos')).doc(photos[0]._id).update({ data: { status: 'withdrawn' } }));
  } });
  const failed = await f.settle(await f.service.imageSearch.start(f.request));
  assert.equal(failed.status, 'failed'); assert.equal(failed.error.code, 'AI_REFERENCE_CHANGED'); assert.equal(f.calls.compare.length, 0);
  const good = await fixture(t);
  const job = await good.service.imageSearch.start(good.request); await good.settle(job);
  await good.config.runtime.db.runTransaction(tx => tx.collection(good.config.runtime.tableName('cats')).doc(good.cats[0]._id).update({ data: { visibility: 'private' } }));
  await assert.rejects(good.service.imageSearch.result(job.id), { businessCode: 'AI_REFERENCE_CHANGED' });
});

test('只索引审核通过且档案公开的照片，缺文件不声称完整，超过500张启动前拒绝', async t => {
  const f = await fixture(t);
  await f.config.runtime.db.runTransaction(async tx => {
    const c = n => tx.collection(f.config.runtime.tableName(n));
    await c('cat_photos').doc(f.photos[0]._id).update({ data: { status: 'pending' } });
    await c('cats').doc(f.cats[1]._id).update({ data: { visibility: 'private' } });
  });
  assert.equal((await f.service.imageSearch.capabilities()).referencePhotoCount, 4);
  f.files.delete(f.photos[2].publicFileId);
  const failed = await f.settle(await f.service.imageSearch.start(f.request));
  assert.equal(failed.status, 'failed'); assert.equal(failed.result, undefined); assert.equal(f.calls.embed.length, 0);
  const many = await fixture(t, 1);
  await many.config.runtime.db.runTransaction(async tx => {
    for (let i = 0; i < 500; i++) {
      const p = { ...many.photos[0], _id: 'limit_photo_' + i }; p.publicFileId = ROOT + 'yzym/public/cats/' + p.catId + '/' + p._id + '/' + 'b'.repeat(32) + '.jpg';
      await tx.collection(many.config.runtime.tableName('cat_photos')).add({ data: p });
    }
  });
  await assert.rejects(many.service.imageSearch.start(many.request), { businessCode: 'AI_REFERENCE_LIMIT' }); assert.equal(many.calls.embed.length, 0);
});

test('多猫、非猫与模糊图不输出假匹配，模型编造编号/标记/HTML不能进入结果', async t => {
  for (const compared of [{ isCat: true, quality: 'multiple', comparisons: [] }, { isCat: false, quality: 'clear', comparisons: [] }, { isCat: null, quality: 'unclear', comparisons: [] }]) {
    const f = await fixture(t, 1, { compared });
    assert.equal((await f.settle(await f.service.imageSearch.start(f.request))).result.candidates.length, 0);
  }
  const f = await fixture(t, 1, { compared: { isCat: true, quality: 'clear', comparisons: [{ reference: 'R999', evidence: 'distinctive', similarities: ['伪造参考'] }, { reference: 'R1', evidence: 'invented', similarities: ['<script>bad</script>', '可见白斑相近'], differences: ['cloud://private'] }] } });
  const candidate = (await f.settle(await f.service.imageSearch.start(f.request))).result.candidates[0];
  assert.equal(candidate.evidence, 'insufficient'); assert.deepEqual(candidate.similarities, ['可见白斑相近']); assert.deepEqual(candidate.differences, []);
});

test('停止任务释放处理锁，模型错误和非法向量不回传敏感原始报错', async t => {
  let release; const waiting = new Promise(resolve => release = resolve);
  const f = await fixture(t, 1, { onEmbed: async () => waiting });
  const job = await f.service.imageSearch.start(f.request);
  await assert.rejects(f.service.imageSearch.start({ ...f.request, requestKey: 'test_image_search_second_key' }), { businessCode: 'AI_BUSY' });
  await f.service.imageSearch.cancel(job.id); release(); assert.equal((await f.settle(job)).status, 'cancelled');
  const bad = createService({ ...f.config, imageSearchDeps: { ...f.deps, embed: async () => [[NaN]] } });
  const malformed = await bad.imageSearch.start({ ...f.request, requestKey: 'test_image_search_bad_vector' });
  const result = await f.settle(malformed); assert.equal(result.status, 'failed'); assert.equal(result.error.code, 'AI_BAD_RESPONSE');
  assert.throws(() => unit(Array(DIMENSION).fill(0)), { businessCode: 'AI_BAD_RESPONSE' });
});

test('高清图片接口重新核对照片与公开档案，保留文件尺寸并去除元数据', async t => {
  const f = await fixture(t, 1), photo = f.photos[0];
  const image = await f.service.tools.photoImage(photo._id, true);
  assert.equal(image.width, 16); assert.equal(image.height, 16); assert.equal(image.mimeType, 'image/png');
  assert.ok(Buffer.from(image.imageBase64, 'base64').length > 24);
  await f.config.runtime.db.runTransaction(tx => tx.collection(f.config.runtime.tableName('cats')).doc(photo.catId).update({ data: { visibility: 'private' } }));
  await assert.rejects(f.service.tools.photoImage(photo._id, true), { businessCode: 'NOT_FOUND' });
});

test('千问配置只读私有本机文件，拒绝宽松权限，不把云端管理密钥当作模型密钥', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yzym-qwen-config-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'qwen.json');
  assert.equal(await load({ DASHSCOPE_API_KEY: 'unrelated-cloud-value', CLOUDBASE_APIKEY: 'other' }, file), null);
  await save({ key: 'synthetic-only-qwen-key', model: 'qwen3.8-max' }, file);
  assert.equal((await load({}, file)).model, 'qwen3.8-max'); assert.equal((await fs.stat(file)).mode & 0o077, 0);
  await fs.chmod(file, 0o644); await assert.rejects(load({}, file));
});

test('保存和加载保持接口来源，旧配置保留百炼北京，不接受任意转发地址', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yzym-qwen-profile-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'qwen.json');
  await save({ key: 'synthetic-platform-key-only', model: 'qwen3.8-flash', provider: 'qwen-platform' }, file);
  assert.equal((await load({}, file)).provider, 'qwen-platform');
  assert.equal((await load({ ADMIN_QWEN_API_KEY: 'synthetic-env-key-only', ADMIN_QWEN_PROVIDER: 'qwen-platform' }, file)).provider, 'qwen-platform');
  await fs.writeFile(file, JSON.stringify({ key: 'synthetic-legacy-key-only', model: 'qwen3.8-max' }), { mode: 0o600 });
  assert.equal((await load({}, file)).provider, 'aliyun-beijing');
  await assert.rejects(save({ key: 'synthetic-platform-key-only', model: 'qwen3.8-max', provider: 'https://untrusted.example' }, file));
});

test('实际检索向量和视觉均传递所选来源，跨平台索引不会混用', async t => {
  const f = await fixture(t);
  assert.equal((await f.settle(await f.service.imageSearch.start(f.request))).status, 'succeeded');
  const providers = [];
  const service = createService({ ...f.config, imageSearchDeps: { ...f.deps,
    config: async () => ({ key: 'synthetic-platform-key-only', model: 'qwen3.8-flash', provider: 'qwen-platform' }),
    embed: async input => { providers.push(input.provider); return f.deps.embed(input); },
    compare: async input => { providers.push(input.provider); return f.deps.compare(input); }
  } });
  const result = await f.settle(await service.imageSearch.start({ ...f.request, requestKey: 'platform_selected_search_001' }));
  assert.equal(result.status, 'succeeded'); assert.equal(result.cached, 0);
  assert.ok(providers.length >= 3); assert.ok(providers.every(p => p === 'qwen-platform'));
  assert.equal((await service.imageSearch.capabilities()).endpointHost, 'maas.qianwenaiapi.com');
  assert.equal((await fs.readdir(path.join(f.dir, 'index'))).length, 2);
});
