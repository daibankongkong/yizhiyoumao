const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createPublicView } = require('../miniprogram/utils/public-view');

function harness(options = {}) {
  let definition, time = 1000, nextTimer = 0;
  const timers = new Map();
  const clock = {
    now: () => time,
    schedule(fn, delay) { const id = ++nextTimer; timers.set(id, { fn, at: time + delay }); return id; },
    cancel(id) { timers.delete(id); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/components/cat-card/index.js'), 'utf8'), {
    Component(value) { definition = value; }, Date: { now: clock.now },
    setTimeout: clock.schedule, clearTimeout: clock.cancel,
    require(name) {
      if (name === '../../utils/public-photo') return require('../miniprogram/utils/public-photo');
      if (name === '../../services/public-albums') return {
        async loadPage(id, cursor, needed) {
          if (!needed()) return null;
          return { result: await options.load(id, cursor), startedAt: clock.now() };
        }
      };
      if (name === '../../utils/public-view') return { createManualView: require('../miniprogram/utils/public-view').createManualView, createPublicView: fn => createPublicView(fn, clock), MAX_AGE: 30000, REFRESH_AFTER: 25000 };
      if (name === '../../utils/new-photos') return { hasNew: () => true, markSeen() {} };
      throw new Error('Unexpected dependency: ' + name);
    }
  });
  const cat = { _id: 'cat-one', name: '小橘', coverFileId: 'https://img.test/cover?sign=first', community: { overall: 4.2 } };
  const card = {
    ...definition.methods,
    data: { ...definition.data, cat, initialPhoto: options.initialPhoto || null }, patches: [],
    setData(patch) {
      this.patches.push(patch);
      for (const [key, value] of Object.entries(patch)) {
        const nested = /^slides\[(\d+)\]\.failed$/.exec(key);
        if (nested) this.data.slides[Number(nested[1])].failed = value;
        else this.data[key] = value;
      }
    }
  };
  definition.lifetimes.attached.call(card);
  return {
    card,
    sync(patch = {}) { card.data.cat = { ...card.data.cat, ...patch }; card.syncCat(card.data.cat); },
    dispose() { definition.lifetimes.detached.call(card); },
    advance(ms) { time += ms; for (const [id, timer] of [...timers]) if (timer.at <= time) { timers.delete(id); timer.fn(); } }
  };
}
function photos(count = 100) {
  return Array.from({ length: count }, (_, index) => ({ _id: 'photo-' + index, imageUrl: 'https://img.test/' + index + '?sign=first' }));
}

test('卡片合并首次同步，相同的百张相册核验不重复跨桥发送', t => {
  const h = harness(), card = h.card;
  assert.equal(card.patches.length, 1);
  assert.equal(card.data.ratingLabel, '猫友评分 4.2 星');
  card._rows = photos(); card.syncSlides();
  const slides = card.data.slides;
  card.patches = []; h.sync();
  assert.equal(card.patches.length, 0);
  assert.equal(card.data.slides, slides);
  h.sync({ community: { overall: 3 } });
  assert.equal(card.patches.length, 1);
  assert.equal(Object.hasOwn(card.patches[0], 'slides'), false);
  assert.equal(card.data.ratingStars.filter(Boolean).length, 3);
  t.diagnostic('只读基线：首次 4 次 setData、相同 100 张相册同步 3 次/约 7.2 KB；优化后首次 1 次、相同同步 0 次/0 B。');
  h.dispose();
});

test('签名完整更新，失败状态只沿用同一 URL，当前照片不会因签名更新跳动', () => {
  const h = harness(), card = h.card;
  card._rows = photos(3); card.syncSlides();
  card.data.current = 2; card.data.inView = true; card.data.albumLoaded = true;
  card.imageError({ currentTarget: { dataset: { id: 'photo-1', url: card.data.slides[2].url } } });
  card.patches = []; h.sync();
  assert.equal(card.patches.length, 0);
  assert.equal(card.data.slides[2].failed, true);
  card._rows[1] = { _id: 'photo-1', imageUrl: 'https://img.test/1?sign=renewed&expires=99' };
  card.patches = []; h.sync({ coverFileId: 'https://img.test/cover?sign=renewed&expires=99' });
  assert.equal(card.patches.length, 1);
  assert.equal(card.data.current, 2);
  assert.equal(card.data.slides[2].id, 'photo-1');
  assert.equal(card.data.slides[2].url, 'https://img.test/1?sign=renewed&expires=99');
  assert.equal(card.data.slides[2].failed, false);
  assert.equal(card.data.slides[0].url, 'https://img.test/cover?sign=renewed&expires=99');
  h.dispose();
});

test('初始选中照片只应用一次，刷新顺序变化后仍按照片身份保留当前位置', () => {
  const h = harness({ initialPhoto: { id: 'photo-2', url: 'https://img.test/2?sign=first' } }), card = h.card;
  card._rows = photos(3); card.syncSlides();
  assert.equal(card.data.slides[card.data.current].id, 'photo-2');
  card.change({ detail: { current: 1, source: 'touch' } });
  card._rows.reverse(); card.syncSlides();
  assert.equal(card.data.slides[card.data.current].id, 'photo-0');
  assert.equal(card.data.current, 3);
  card.patches = []; h.sync();
  assert.equal(card.patches.length, 0);
  h.dispose();
});

test('分页去重保留先收到的照片，长期停留保留相册直到手动刷新', async () => {
  const first = { _id: 'one', imageUrl: 'https://img.test/one?sign=first' };
  const h = harness({ load: async (_, cursor) => cursor
    ? { items: [{ _id: 'one', imageUrl: 'https://img.test/one?sign=duplicate' }, { _id: 'two', imageUrl: 'https://img.test/two' }] }
    : { items: [first, null, { imageUrl: 'https://img.test/no-id' }], nextCursor: 'next' } });
  const card = h.card;
  card.data.inView = true; await card.loadAlbum(false); await card.loadAlbum(true);
  assert.deepEqual(Array.from(card._rows, row => row._id), ['one', 'two']);
  assert.equal(card.data.slides[1].url, first.imageUrl);
  card.data.inView = false;
  h.advance(30000);
  assert.deepEqual(Array.from(card.data.slides, slide => slide.id), ['cover', 'one', 'two']);
  assert.equal(card.data.albumLoaded, true);
  h.dispose();
});
