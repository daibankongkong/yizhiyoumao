const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createPublicView } = require('../miniprogram/utils/public-view');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const photo = (id, sign = 'one') => ({ _id: id, imageUrl: 'https://img.test/' + id + '?sign=' + sign });
function harness(loader = async () => ({ items: [photo('one')] }), recordPreview) {
  let definition, observer, time = 0, nextTimer = 0;
  const timers = new Map(), reads = [], patches = [];
  const clock = { now: () => time, schedule(fn, delay) { const id = ++nextTimer; timers.set(id, { fn, at: time + Math.max(0, delay || 0) }); return id; }, cancel(id) { timers.delete(id); } };
  vm.runInNewContext(fs.readFileSync(process.env.IDLE_CARD_SOURCE || require.resolve('../miniprogram/components/cat-card/index.js'), 'utf8'), {
    Component(value) { definition = value; }, Date: { now: clock.now }, setTimeout: clock.schedule, clearTimeout: clock.cancel,
    require(name) {
      if (name === '../../utils/public-photo') return require('../miniprogram/utils/public-photo');
      if (name === '../../utils/public-view') return { createManualView: require('../miniprogram/utils/public-view').createManualView, createPublicView: fn => createPublicView(fn, clock), MAX_AGE: 30000, REFRESH_AFTER: 25000 };
      if (name === '../../services/catalog') return { recordPreview };
      if (name === '../../utils/new-photos') return { hasNew: () => false, markSeen() {} };
      if (name === '../../services/public-albums') return { async loadPage(id, cursor, needed) {
        if (!needed()) return null;
        const startedAt = time; reads.push({ id, cursor, at: time });
        const result = await loader(reads.length, cursor);
        return needed() ? { result, startedAt } : null;
      } };
      throw new Error('Unexpected ' + name);
    }
  });
  const card = { ...definition.methods, data: structuredClone(definition.data), setData(patch) {
    patches.push(structuredClone(patch));
    for (const [key, value] of Object.entries(patch)) {
      const nested = /^slides\[(\d+)\]\.failed$/.exec(key);
      if (nested) this.data.slides[Number(nested[1])].failed = value;
      else this.data[key] = value;
    }
  }, createIntersectionObserver() { return { relativeToViewport() { return this; }, observe(selector, fn) { observer = fn; }, disconnect() {} }; }, triggerEvent() {} };
  card.data.cat = { _id: 'cat-one', name: '测试猫', coverFileId: 'https://img.test/cover?sign=one' };
  definition.lifetimes.attached.call(card); definition.lifetimes.ready.call(card);
  return { card, reads, patches, timers,
    intersect(visible) { observer({ intersectionRatio: visible ? 1 : 0 }); },
    hide() { definition.pageLifetimes.hide.call(card); },
    show() { definition.pageLifetimes.show.call(card); },
    dispose() { definition.lifetimes.detached.call(card); },
    event(id, url) { return { currentTarget: { dataset: { id, url } } }; },
    async advance(ms) {
      const end = time + ms; let guard = 0;
      while (true) {
        const due = [...timers].filter(([, task]) => task.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        assert.ok(++guard < 1000, '不得形成自动重复请求循环');
        const [id, task] = due; time = task.at; timers.delete(id); task.fn(); await tick();
      }
      time = end; await tick();
    }
  };
}

for (const duration of [22000,35000]) test('卡片慢请求 '+duration+' 毫秒后保留相册且不自动刷新',async()=>{
 const first=deferred();const h=harness(()=>first.promise);h.intersect(true);await tick();
 await h.advance(duration);first.resolve({items:[photo('one')]});await tick();await h.advance(600000);
 assert.equal(h.reads.length,1);assert.equal(h.card.data.slides.length,2);assert.equal(h.timers.size,0);h.dispose();
});
test('卡片切页或离屏不按时间清空，再次可见也不自动读取',async()=>{
 const h=harness();h.intersect(true);await tick();h.hide();await h.advance(600000);h.show();h.intersect(true);await tick();
 assert.equal(h.card.data.slides.length,2);assert.equal(h.reads.length,1);h.dispose();
});
test('卡片刷新失败保留照片，用户重试确认撤回后清空',async()=>{
 const h=harness(call=>call===1?Promise.resolve({items:[photo('one')]}):call===2?Promise.reject(Error('offline')):Promise.resolve({catAvailable:false,items:[]}));
 h.intersect(true);await tick();await h.card.refresh();assert.equal(h.reads.length,2);assert.equal(h.card.data.slides.length,2);
 await h.advance(600000);assert.equal(h.reads.length,2);await h.card.refresh();
 assert.equal(h.card.data.unavailable,true);assert.equal(h.card.data.slides.length,0);h.dispose();
});
test('已成功挂载的同一张照片签名续期不改src，资源变化与未加载照片使用完整新URL', async () => {
  const h = harness(); h.intersect(true); await tick();
  h.card.imageLoad(h.event('cover', h.card.data.slides[0].url));
  h.card.imageLoad(h.event('one', h.card.data.slides[1].url));
  const old = Array.from(h.card.data.slides, row => row.url); h.patches.length = 0;
  h.card.data.cat = { ...h.card.data.cat, coverFileId: 'https://img.test/cover?sign=two&expires=99' };
  h.card._rows = [photo('one', 'two')]; h.card.syncCat(h.card.data.cat);
  assert.deepEqual(Array.from(h.card.data.slides, row => row.url), old);
  assert.equal(h.patches.some(p => p.slides), false);
  h.card.data.cat = { ...h.card.data.cat, coverFileId: 'https://other.test/cover?sign=three' }; h.card.syncCat(h.card.data.cat);
  assert.equal(h.card.data.slides[0].url, 'https://other.test/cover?sign=three');
  h.card._rows = [photo('one', 'two'), photo('new', 'latest')]; h.card.syncSlides();
  assert.equal(h.card.data.slides[2].url, photo('new', 'latest').imageUrl);
  h.dispose();
});

test('当前图片加载失败先使用最新签名，迟到load/error事件不覆盖新图片状态', async () => {
  const h = harness(); h.intersect(true); await tick();
  const first = h.card.data.slides[1].url; h.card.imageLoad(h.event('one', first));
  h.card._rows = [photo('one', 'two')]; h.card.syncSlides();
  h.card.imageError(h.event('one', first));
  assert.equal(h.card.data.slides[1].url, photo('one', 'two').imageUrl); assert.equal(h.card.data.slides[1].failed, false);
  h.card.imageLoad(h.event('one', first)); h.card.imageError(h.event('one', first));
  assert.equal(h.card.data.slides[1].failed, false);
  h.card._rows = [photo('one', 'three')]; h.card.syncSlides();
  assert.equal(h.card.data.slides[1].url, photo('one', 'three').imageUrl, '迟到load不应把未成功加载的新图片登记为已加载');
  h.card.imageError(h.event('one', photo('one', 'three').imageUrl));
  assert.equal(h.card.data.slides[1].failed, true);
  h.dispose();
});

test('swiper离开current±1后不再保留旧签名，回滑用最新核验URL', async () => {
  const rows = Array.from({ length: 6 }, (_, index) => photo('p' + index));
  const h = harness(async () => ({ items: rows })); h.intersect(true); await tick();
  h.card.imageLoad(h.event('p0', h.card.data.slides[1].url));
  h.card.change({ detail: { current: 5, source: 'touch' } });
  h.card._rows = rows.map(row => ({ ...row, imageUrl: row.imageUrl.replace('sign=one', 'sign=two') })); h.card.syncSlides();
  h.card.change({ detail: { current: 1, source: 'touch' } });
  assert.equal(h.card.data.slides[1].url, photo('p0', 'two').imageUrl);
  h.dispose();
});

test('慢分页返回后保留照片，隐藏页面不会清空会话', async () => {
  const pending = deferred();
  const h = harness((call, cursor) => cursor ? pending.promise : Promise.resolve({ items: [photo('one')], nextCursor: 'next' }));
  h.intersect(true); await tick();
  const adding = h.card.loadAlbum(true); await tick(); await h.advance(35000);
  pending.resolve({ items: [photo('two')] }); await adding;
  assert.deepEqual(Array.from(h.card._rows, row => row._id), ['one', 'two']);
  h.hide(); assert.deepEqual(Array.from(h.card.data.slides, row => row.id), ['cover','one','two']);
  h.dispose();
});

test('显式重试使用最新完整签名重新挂载，即使原图片曾加载成功', async () => {
  let sign = 'one';
  const h = harness(async () => ({ items: [photo('one', sign)] }),
    async () => ({ available: true, imageUrls: [photo('one', sign).imageUrl] })); h.intersect(true); await tick();
  const old = h.card.data.slides[1].url; h.card.imageLoad(h.event('one', old));
  h.card.imageError(h.event('one', old));
  sign = 'two'; await h.card.retryImage({ currentTarget: { dataset: { kind: 'album', id: 'one' } } });
  assert.equal(h.card.data.slides[1].url, photo('one', 'two').imageUrl); assert.equal(h.card.data.slides[1].failed, false);
  h.dispose();
});
