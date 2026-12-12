const assert = require('node:assert/strict');
const policy = require('../../cloud-shared/policy');
const { tableName } = require('../../cloud-shared/collections');
function createStore(seed, identity) {
  const state = structuredClone(seed); let tail = Promise.resolve(), failCommit = false, before = null;
  function collection(name, store) {
    const records = store[name.slice(5)] || (store[name.slice(5)] = []);
    function query(filter = {}, order = [], offset = 0, limit = 100) {
      return { where: f => query(f, order, offset, limit), orderBy: (k, d) => query(filter, [...order, [k, d]], offset, limit), skip: n => query(filter, order, n, limit), limit: n => query(filter, order, offset, n),
        async get() { let rows = records.filter(r => Object.entries(filter).every(([k, value]) => r[k] === value));
          for (const [k, d] of order.slice().reverse()) rows.sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * (d === 'desc' ? -1 : 1));
          return { data: structuredClone(rows.slice(offset, offset + limit)) };
        } };
    }
    return { ...query(), doc(id) { return {
      async get() { const row = records.find(r => r._id === id); if (!row) throw { errMsg: 'document.get:fail document with _id ' + id + ' does not exist' }; return { data: structuredClone(row) }; },
      async update({ data }) { const row = records.find(r => r._id === id); assert.ok(row); Object.assign(row, structuredClone(data)); }
    }; }, async add({ data }) { assert.ok(!records.some(r => r._id === data._id)); records.push(structuredClone(data)); } };
  }
  const runtime = { asIso: value => value instanceof Date ? value.toISOString() : null, policy, tableName, collection: name => collection(tableName(name), state), fault: (code, message) => Object.assign(new Error(message), { businessCode: code }),
    requirePermission(user, permission) { if (!policy.can(user, permission)) throw this.fault('FORBIDDEN', 'denied'); },
    db: { serverDate: () => new Date(), async runTransaction(fn) {
      const work = tail.then(async () => {
        if (before) { const hook = before; before = null; hook(state); }
        const staged = structuredClone(state), result = await fn({ collection: name => collection(name, staged) });
        if (failCommit) { failCommit = false; throw new Error('transaction failed'); }
        Object.assign(state, staged); return result;
      }); tail = work.catch(() => {}); return work;
    } }
  };
  // requirePermission 在业务模块中被解构调用。
  runtime.requirePermission = (user, permission) => { if (!policy.can(user, permission)) throw runtime.fault('FORBIDDEN', 'denied'); };
  const auth = () => ({ identity: structuredClone(identity), user: structuredClone(state.users.find(u => u._id === identity.userId)) });
  return { state, runtime, auth, failNextCommit() { failCommit = true; }, beforeNextTransaction(hook) { before = hook; } };
}
module.exports = { createStore };
