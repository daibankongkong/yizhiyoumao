const test = require('node:test');
const assert = require('node:assert/strict');
const { withPhotoUpdates } = require('../cloudfunctions/yzym_publicData/lib/photo-updates');
const { Command } = require('../cloudfunctions/yzym_submissions/node_modules/@cloudbase/database/dist/commonjs/command');
const { QuerySerializer } = require('../cloudfunctions/yzym_submissions/node_modules/@cloudbase/database/dist/commonjs/serializer/query');
const now = new Date('2026-11-11T09:00:00Z'), week = 7 * 86400000;
function fixture(photos, cats, afterAggregate) {
  const calls = [];
  const scalar = v => v instanceof Date ? v.getTime() : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : v;
  function matches(row, query) {
    return Object.entries(QuerySerializer.encode(query)).every(([key, value]) => {
      if (value && typeof value === 'object' && !(value instanceof Date)) return Object.entries(value).every(([op, expected]) => {
        if (op === '$in') return expected.includes(row[key]);
        if (op === '$lte') return row[key] instanceof Date && scalar(row[key]) <= scalar(expected);
        throw Error(op);
      });
      return row[key] === value;
    });
  }
  function expr(value, row) {
    if (typeof value === 'string' && value.startsWith('$')) return row[value.slice(1)];
    if (value && typeof value === 'object' && value.$gte) return scalar(expr(value.$gte[0], row)) >= scalar(expr(value.$gte[1], row));
    if (value && typeof value === 'object' && value.$cond) return expr(value.$cond.if, row) ? expr(value.$cond.then, row) : expr(value.$cond.else, row);
    return value;
  }
  const collection = name => ({
    aggregate() {
      assert.equal(name, 'cat_photos'); const steps = [];
      const pipeline = { match(v) { steps.push(['match', v]); return this; }, group(v) { steps.push(['group', JSON.parse(JSON.stringify(v))]); return this; }, limit(v) { steps.push(['limit', v]); return this; }, async end() {
        calls.push({ kind: 'aggregate', steps }); let rows = photos.slice();
        for (const [kind, value] of steps) {
          if (kind === 'match') rows = rows.filter(row => matches(row, value));
          if (kind === 'limit') rows = rows.slice(0, value);
          if (kind === 'group') {
            const groups = new Map();
            for (const row of rows) {
              const id = expr(value._id, row), group = groups.get(id) || { _id: id };
              for (const [key, acc] of Object.entries(value)) {
                if (key === '_id') continue;
                if ('$sum' in acc) group[key] = (group[key] || 0) + expr(acc.$sum, row);
                else if ('$max' in acc) { const v = expr(acc.$max, row); if (!(key in group) || scalar(v) > scalar(group[key])) group[key] = v; }
                else throw Error('Unsupported accumulator');
              }
              groups.set(id, group);
            }
            rows = [...groups.values()];
          }
        }
        if (afterAggregate) afterAggregate();
        return { list: rows };
      } };
      return pipeline;
    },
    where(filter) { return { limit() { return this; }, async get() { calls.push({ kind: 'query', name, filter }); return { data: cats.filter(row => matches(row, filter)) }; } }; }
  });
  return { calls, runtime: { collection, db: { command: Command }, asIso: v => v instanceof Date ? v.toISOString() : null } };
}
const cat = { _id: 'one', visibility: 'published', deletedAt: null, coverFileId: 'checked-cover' };
const photo = (id, time, patch = {}) => ({ _id: id, catId: 'one', status: 'approved', deletedAt: null, approvedAt: new Date(time), ownerUserId: 'private-owner', ...patch });
test('收藏照片汇总按审核时间覆盖全部照片，七天边界准确，排除撤回/删除/未来及其他猫照片', async () => {
  const photos = Array.from({ length: 201 }, (_, i) => photo('p' + i, now.getTime() - 1000));
  photos.push(photo('boundary', now.getTime() - week), photo('old', now.getTime() - week - 1), photo('future', now.getTime() + 1), photo('pending', now, { status: 'pending' }), photo('withdrawn', now, { status: 'withdrawn' }), photo('deleted', now, { deletedAt: now }), photo('other', now, { catId: 'other' }), photo('discovery', now.getTime() - week - 1, { discoveredAt: now }));
  const h = fixture(photos, [cat]), rows = await withPhotoUpdates(h.runtime, [cat], now);
  assert.equal(rows[0].photoUpdates.recentCount, 202);
  assert.equal(rows[0].photoUpdates.latestApprovedAt, new Date(now.getTime() - 1000).toISOString());
  assert.equal(rows[0].photoUpdates.asOf, now.toISOString());
  assert.equal(rows[0].photoUpdates.windowDays, 7);
  assert.equal(JSON.stringify(rows).includes('private-owner'), false);
  assert.equal(h.calls.filter(c => c.kind === 'aggregate').length, 1);
});
test('多只收藏一次聚合，没有近期照片仍返回最近时间，聚合后撤回档案不再返回', async () => {
  const cats = [structuredClone(cat), { ...cat, _id: 'empty' }, { ...cat, _id: 'hidden' }];
  const h = fixture([photo('old', now.getTime() - week - 1), photo('hidden-photo', now, { catId: 'hidden' })], cats, () => { cats[2].visibility = 'hidden'; });
  const rows = await withPhotoUpdates(h.runtime, cats, now);
  assert.deepEqual(rows.map(c => c._id), ['one', 'empty']);
  assert.equal(rows[0].photoUpdates.recentCount, 0); assert.ok(rows[0].photoUpdates.latestApprovedAt);
  assert.deepEqual(rows[1].photoUpdates, { latestApprovedAt: null, recentCount: 0, asOf: now.toISOString(), windowDays: 7 });
  assert.equal(h.calls.filter(c => c.kind === 'aggregate').length, 1);
});
test('空收藏不查询，读取失败向上报告，不伪造零更新', async () => {
  assert.deepEqual(await withPhotoUpdates({}, [], now), []);
  await assert.rejects(withPhotoUpdates({ db: { command: Command }, collection() { throw Error('offline'); } }, [cat], now), /offline/);
});
