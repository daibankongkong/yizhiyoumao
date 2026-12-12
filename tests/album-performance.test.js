const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function harness() {
  let api, time = 1000, active = 0, peak = 0;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/public-albums'), 'utf8'), {
    module: { set exports(value) { api = value; } },
    require(name) {
      assert.equal(name, './catalog');
      return { listRecords(catId, type, cursor) {
        const wait = deferred();
        calls.push({ catId, type, cursor, wait });
        active++; peak = Math.max(peak, active);
        return wait.promise.finally(() => { active--; });
      } };
    },
    Date: { now: () => time }, Promise
  });
  return { api, calls, setTime(value) { time = value; }, get peak() { return peak; } };
}
const needed = () => true;

test('相同相册页共享运行和排队任务，其他猫咪/游标仍独立且最多并发两个', async () => {
  const h = harness();
  const one = h.api.loadPage('one', null, needed);
  const same = h.api.loadPage('one', null, needed);
  const secondPage = h.api.loadPage('one', 'offset_20', needed);
  const queued = h.api.loadPage('two', null, needed);
  const queuedSame = h.api.loadPage('two', null, needed);
  await tick();
  assert.deepEqual(h.calls.map(c => [c.catId, c.type, c.cursor]), [['one', 'album', null], ['one', 'album', 'offset_20']]);
  h.calls[0].wait.resolve({ items: ['first'] });
  const firstResults = await Promise.all([one, same]);
  assert.equal(firstResults[0].result, firstResults[1].result);
  await tick(); assert.equal(h.calls.length, 3); assert.equal(h.calls[2].catId, 'two');
  h.calls[1].wait.resolve({ items: ['later'] }); h.calls[2].wait.resolve({ items: ['other-cat'] });
  const [, a, b] = await Promise.all([secondPage, queued, queuedSame]);
  assert.equal(a.result, b.result); assert.equal(h.peak, 2);
});

test('同页一个消费者离开不取消另一个，运行结束不向已离开者返回照片', async () => {
  const h = harness(); let visible = true;
  const leaving = h.api.loadPage('cat', null, () => visible);
  const staying = h.api.loadPage('cat', null, needed);
  await tick(); visible = false;
  h.calls[0].wait.resolve({ items: ['approved-photo'] });
  assert.equal(await leaving, null);
  assert.deepEqual((await staying).result.items, ['approved-photo']);
  assert.equal(h.calls.length, 1);
});

test('运行中所有消费者均离开时丢弃结果，之后不会复用已完成的照片响应', async () => {
  const h = harness(); let visible = true;
  const one = h.api.loadPage('cat', null, () => visible);
  const two = h.api.loadPage('cat', null, () => visible);
  await tick(); visible = false; h.calls[0].wait.resolve({ items: ['discard'] });
  assert.equal(await one, null); assert.equal(await two, null);
  const retry = h.api.loadPage('cat', null, needed); await tick();
  assert.equal(h.calls.length, 2); h.calls[1].wait.resolve({ items: ['fresh'] });
  assert.deepEqual((await retry).result.items, ['fresh']);
});

test('共享排队任务的消费者全部离开后不发请求，随后再次进入可正常读取', async () => {
  const h = harness(); let visible = true;
  const a = h.api.loadPage('a', null, needed), b = h.api.loadPage('b', null, needed);
  const canceled = h.api.loadPage('cat', null, () => visible);
  const canceledAgain = h.api.loadPage('cat', null, () => visible);
  await tick(); visible = false;
  h.calls[0].wait.resolve({ items: [] }); await a; await tick();
  assert.equal(await canceled, null); assert.equal(await canceledAgain, null);
  assert.equal(h.calls.length, 2);
  const retry = h.api.loadPage('cat', null, needed); await tick();
  assert.equal(h.calls.length, 3); assert.equal(h.calls[2].catId, 'cat');
  h.calls[1].wait.resolve({ items: [] }); h.calls[2].wait.resolve({ items: [] });
  await Promise.all([b, retry]); assert.equal(h.peak, 2);
});

test('排队任务仅保留仍需要它的消费者，最初发起者离开不丢失后加入者', async () => {
  const h = harness(); let visible = true;
  const a = h.api.loadPage('a', null, needed), b = h.api.loadPage('b', null, needed);
  const leaving = h.api.loadPage('cat', null, () => visible);
  const staying = h.api.loadPage('cat', null, needed);
  await tick(); visible = false;
  h.calls[0].wait.resolve({ items: [] }); await a; await tick();
  assert.equal(await leaving, null); assert.equal(h.calls.length, 3);
  h.calls[1].wait.resolve({ items: [] }); h.calls[2].wait.resolve({ items: ['photo'] });
  await b; assert.deepEqual((await staying).result.items, ['photo']);
});

test('共享请求失败分别通知有效消费者，已离开者正常结束，随后重试重新读取', async () => {
  const h = harness(); let visible = true;
  const leaving = h.api.loadPage('cat', null, () => visible);
  const first = h.api.loadPage('cat', null, needed);
  const second = h.api.loadPage('cat', null, needed);
  const failure = new Error('offline');
  const firstRejected = assert.rejects(first, error => error === failure);
  const secondRejected = assert.rejects(second, error => error === failure);
  await tick(); visible = false; h.calls[0].wait.reject(failure);
  await Promise.all([firstRejected, secondRejected]); assert.equal(await leaving, null);
  const retry = h.api.loadPage('cat', null, needed); await tick();
  assert.equal(h.calls.length, 2);
  h.calls[1].wait.resolve({ items: ['fresh'] }); assert.deepEqual((await retry).result.items, ['fresh']);
});

test('所有消费者沿用请求真正开始的时间，晚加入不延长有效期，完成后不缓存结果', async () => {
  const h = harness();
  const a = h.api.loadPage('a', null, needed), b = h.api.loadPage('b', null, needed);
  await tick(); h.setTime(2000);
  const queued = h.api.loadPage('cat', null, needed);
  h.setTime(7000); h.calls[0].wait.resolve({ items: [] }); await a; await tick();
  h.setTime(8000); const late = h.api.loadPage('cat', null, needed);
  h.setTime(9000); const result = { items: ['current'] }; h.calls[2].wait.resolve(result);
  const [one, two] = await Promise.all([queued, late]);
  assert.equal(one.startedAt, 7000); assert.equal(two.startedAt, 7000);
  assert.equal(one.result, result); assert.equal(two.result, result);
  h.setTime(10000); const next = h.api.loadPage('cat', null, needed); await tick();
  assert.equal(h.calls.length, 4); h.calls[3].wait.resolve({ items: ['new'] });
  assert.equal((await next).startedAt, 10000);
  h.calls[1].wait.resolve({ items: [] }); await b;
});
