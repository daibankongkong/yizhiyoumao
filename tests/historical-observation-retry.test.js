const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const routes = require('../miniprogram/config/routes');
const observationRoute = require.resolve('../miniprogram/pages/observation-create/index.js');
const original = {
  id: 'returned-observation', status: 'rejected', catId: 'cat-existing', catState: 'resting',
  observedAt: '2026-10-31T08:50:28.345Z', locationName: '操场边',
  description: '记录原观察。'.repeat(55), reviewReason: '请确认观察细节', imageCount: 3
};

function harness(overrides = {}) {
  let page;
  const calls = { preview: [], upload: [], remove: [], submit: [], finish: [] };
  const submissions = {
    getRejected: async () => ({ ...original }),
    async previewMine(type, id, index) { calls.preview.push([type, id, index]); return '/preview-' + index; },
    async uploadSelectedPhoto(photo, purpose) {
      calls.upload.push([photo.filePath, purpose]);
      return { uploadSessionId: 'upload' + photo.filePath };
    },
    async submitObservation(payload) { calls.submit.push(JSON.parse(JSON.stringify(payload))); return { status: 'pending', id: 'replacement' }; },
    ...overrides
  };
  const dependencies = {
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../services/catalog': { listCats: async () => [], getCat: async id => ({ _id: id, name: '橘子' }) },
    '../../config/routes': routes,
    '../../services/submissions': submissions,
    '../../services/private-preview': { async remove(path) { calls.remove.push(path); } },
    '../../utils/navigation': { finish(url) { calls.finish.push(url); } },
    '../../utils/form-guard': require('../miniprogram/utils/form-guard'),
    '../../utils/form-validation': require('../miniprogram/utils/form-validation'),
    '../../utils/submission-draft': require('../miniprogram/utils/submission-draft')
  };
  vm.runInNewContext(fs.readFileSync(observationRoute, 'utf8'), {
    Page(definition) { page = definition; }, require(name) { assert.ok(dependencies[name], name); return dependencies[name]; }, wx: {}
  });
  page.setData = patch => Object.assign(page.data, patch);
  return { page, calls };
}

test('历史观察重投保留完整原时间、500字范围内的描述及三个原附图', async () => {
  const { page, calls } = harness();
  await page.onLoad({ retryId: original.id });
  assert.equal(page.data.description, original.description);
  assert.equal(page.data.location, original.locationName);
  assert.equal(page.data.time, '16:50');
  assert.equal(page.data.reviewReason, original.reviewReason);
  assert.equal(calls.preview.length, 0);
  await page.submit();
  assert.deepEqual(calls.preview, [0, 1, 2].map(index => ['observations', original.id, index]));
  assert.deepEqual(calls.remove, ['/preview-0', '/preview-1', '/preview-2']);
  assert.deepEqual(calls.submit[0], {
    entryKind: 'observation', catId: original.catId, observedAt: original.observedAt, locationName: original.locationName,
    catState: original.catState, description: original.description, uploadSessionIds: ['/preview-0', '/preview-1', '/preview-2'].map(path => 'upload' + path),
    requestKey: calls.submit[0].requestKey
  });
  assert.equal(page.data.success, true);
  page.viewSubmitted();
  assert.deepEqual(calls.finish, [routes.my_uploads + '?type=observations&id=replacement']);
});

test('附图上传中途失败不提交缺图记录，重试只重新处理剩余图片', async () => {
  const attempted = [];
  let broken = true;
  const { page, calls } = harness({ async uploadSelectedPhoto(photo) {
    attempted.push(photo.filePath);
    if (photo.filePath === '/preview-1' && broken) throw new Error('照片上传失败');
    return { uploadSessionId: 'session' + photo.filePath };
  } });
  await page.onLoad({ retryId: original.id });
  await page.submit();
  assert.equal(calls.submit.length, 0);
  assert.equal(page.data.attachments.length, 3);
  assert.match(page.data.error, /照片上传失败/);
  broken = false;
  await page.submit();
  assert.deepEqual(attempted, ['/preview-0', '/preview-1', '/preview-1', '/preview-2']);
  assert.equal(calls.submit[0].uploadSessionIds.length, 3);
});

test('旧稿读取前无法修改，响应丢失后只核对原请求', async () => {
  let resolve;
  let fail = true;
  const sent = [];
  const source = new Promise(value => { resolve = value; });
  const { page, calls } = harness({ getRejected: () => source, async submitObservation(payload) {
    sent.push(payload);
    if (fail) throw new Error('网络暂时没有连上');
    return { status: 'pending' };
  } });
  const loading = page.onLoad({ retryId: original.id });
  page.changeField({ detail: { field: 'description', value: '正在输入' } });
  await page.submit();
  assert.equal(page.data.description, '');
  resolve(original);
  await loading;
  page.changeField({ detail: { field: 'time', value: '16:45' } });
  assert.equal(page._exitGuard.dirty(), true);
  await page.submit();
  assert.equal(sent[0].observedAt, '2026-10-31T08:45:00.000Z');
  assert.equal(page.data.submissionUncertain, true);
  page.changeField({ detail: { field: 'description', value: '尝试覆盖' } });
  assert.equal(page.data.description, original.description);
  fail = false;
  await page.checkSubmission();
  assert.deepEqual(JSON.parse(JSON.stringify(sent[1])), JSON.parse(JSON.stringify(sent[0])));
  assert.equal(calls.upload.length, 3);
  assert.equal(page.data.success, true);
});

test('便利贴不能使用旧观察编辑器，读取失败时可以重新核对原稿', async () => {
  let source = { ...original, entryKind: 'sticky_note' };
  const { page, calls } = harness({ getRejected: async () => source });
  await page.onLoad({ retryId: original.id });
  assert.equal(page.data.retryReady, false);
  assert.match(page.data.error, /便利贴入口/);
  assert.equal(calls.preview.length, 0);
  source = { ...original, imageCount: 0 };
  await page.loadRetry();
  assert.equal(page.data.retryReady, true);
  assert.equal(page.data.attachments.length, 0);
  await page.submit();
  assert.deepEqual(calls.submit[0].uploadSessionIds, []);
});
