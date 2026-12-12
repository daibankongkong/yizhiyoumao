const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { demoRuntime } = require('../admin/lib/runtime');
const { createService } = require('../admin/lib/service');
const { createAccounts, register } = require('../admin/lib/accounts');
const { createServer } = require('../admin/server');

const PASSWORD = 'Demo-Only-Password-2026';
async function fixture(t, { registered = true } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yzym-login-acceptance-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = await demoRuntime(path.join(dir, 'database.json'));
  const file = path.join(dir, 'accounts.json');
  const accounts = createAccounts(file);
  if (registered) await register({ username: 'owner', password: PASSWORD, actorId: config.actorId }, file);
  const service = createService(config);
  const server = createServer(service, { accounts, serviceFor: actorId => createService({ ...config, actorId }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(route, { cookie, csrf, body, headers = {} } = {}) {
    const response = await fetch(origin + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : {
        origin, 'content-type': 'application/json', 'x-csrf-token': csrf || ''
      }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0],
      headers: response.headers, text, data: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : null };
  }
  async function login(username = 'owner') {
    const root = await request('/');
    const state = await request('/api/login-state', { cookie: root.cookie });
    const logged = await request('/api/login', { cookie: root.cookie, csrf: state.data.csrf, body: { username, password: PASSWORD } });
    assert.equal(logged.status, 200);
    const session = await request('/api/session', { cookie: logged.cookie });
    assert.equal(session.status, 200);
    return { cookie: logged.cookie, csrf: session.data.csrf, session: session.data, previousCookie: root.cookie };
  }
  return { dir, config, file, service, accounts, request, login };
}

test('真实HTTP登录门禁：未登录隔离、CSRF/来源校验和无效登录数据', async t => {
  const { request } = await fixture(t);
  const root = await request('/');
  assert.match(root.text, /登录档案后台/);
  assert.match(root.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await request('/api/catalog', { cookie: root.cookie })).status, 401);
  const state = await request('/api/login-state', { cookie: root.cookie });
  const body = { username: 'owner', password: PASSWORD };
  assert.equal((await request('/api/login', { cookie: root.cookie, body })).status, 403);
  assert.equal((await request('/api/login', { cookie: root.cookie, csrf: state.data.csrf, body, headers: { origin: 'https://untrusted.example' } })).status, 403);
  for (const invalid of [null, [], 'text', { username: 'x'.repeat(33), password: PASSWORD }, { username: 'owner' }]) {
    assert.equal((await request('/api/login', { cookie: root.cookie, csrf: state.data.csrf, body: invalid })).status, 400);
  }
});

test('会话轮换与退出：退出一个独立会话不会撤销另一个，旧CSRF无效', async t => {
  const { request, login } = await fixture(t);
  const first = await login(), second = await login();
  assert.notEqual(first.cookie, first.previousCookie);
  assert.notEqual(first.cookie, second.cookie);
  assert.equal(first.session.username, 'owner');
  assert.equal((await request('/api/session', { cookie: first.previousCookie })).status, 401);
  assert.equal((await request('/api/logout', { cookie: first.cookie, csrf: second.csrf, body: {} })).status, 403);
  assert.equal((await request('/api/logout', { ...first, body: {} })).status, 200);
  assert.equal((await request('/api/catalog', { cookie: first.cookie })).status, 401);
  assert.equal((await request('/api/session', { cookie: second.cookie })).status, 200);
  assert.match((await request('/', { cookie: first.cookie })).text, /登录档案后台/);
});

test('空闲30分钟和持续使用8小时都使登录过期', async t => {
  const { request, login } = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const idle = await login();
  now += 30 * 60000 + 1;
  assert.equal((await request('/api/session', idle)).status, 401);
  const active = await login();
  for (let i = 0; i < 16; i++) {
    now += 29 * 60000;
    assert.equal((await request('/api/session', active)).status, 200);
  }
  now += 17 * 60000;
  assert.equal((await request('/api/session', active)).status, 401);
});

test('账号停用后直接刷新即可获得可用的登录引导，清空账号不能退回免登录', async t => {
  const { request, login, file } = await fixture(t);
  const active = await login();
  const rows = JSON.parse(await fs.readFile(file, 'utf8'));
  rows[0].disabled = true;
  await fs.writeFile(file, JSON.stringify(rows), { mode: 0o600 });
  const root = await request('/', active);
  assert.match(root.text, /登录档案后台/);
  assert.ok(root.cookie);
  assert.equal((await request('/api/login-state', { cookie: root.cookie })).status, 200);
  await fs.writeFile(file, '[]', { mode: 0o600 });
  assert.equal((await request('/api/catalog', active)).status, 401);
  assert.match((await request('/')).text, /登录档案后台/);
  await fs.unlink(file);
  assert.match((await request('/')).text, /登录档案后台/);
});

test('双账号实际写入分别署名，普通志愿者不能读全站审计，撤权后立即拒绝保存', async t => {
  const { request, login, config, file, service } = await fixture(t);
  const other = 'u_' + 'd'.repeat(64);
  await config.runtime.db.runTransaction(tx => tx.collection(config.runtime.tableName('users')).add({ data: {
    _id: other, _openid: 'demo-login-second', appId: require('../cloud-shared/collections').EXPECTED_APP_ID,
    nickname: '示例编辑乙', role: 'volunteer', permissions: ['cat.edit'], status: 'active', deletedAt: null
  } }));
  await register({ username: 'editor', password: PASSWORD, actorId: other }, file);
  const owner = await login(), editor = await login('editor');
  const cats = (await service.list()).items;
  async function save(auth, cat, key) {
    return request('/api/save', { ...auth, body: { id: cat.id, expectedVersion: cat.profileVersion,
      actorId: config.actorId, cat: { ...cat, intro: key }, reason: '隔离演示账号验收', requestKey: key } });
  }
  assert.equal((await save(owner, cats[0], 'login_owner_save_001')).status, 200);
  assert.equal((await save(editor, cats[1], 'login_editor_save_001')).status, 200);
  const logs = await request('/api/audit?q=' + encodeURIComponent('隔离演示账号验收'), owner);
  assert.equal(logs.status, 200);
  assert.equal(logs.data.total, 2);
  assert.deepEqual(new Set(logs.data.items.map(r => r.actorId)), new Set([config.actorId, other]));
  assert.ok(logs.data.items.some(r => r.actor === '示例编辑乙'));
  assert.equal((await request('/api/audit', editor)).status, 403);
  await config.runtime.db.runTransaction(tx => tx.collection(config.runtime.tableName('users')).doc(other).update({ data: { permissions: [] } }));
  const current = await service.get(cats[1].id);
  assert.equal((await save(editor, current, 'login_revoked_save_001')).status, 403);
  assert.equal((await service.get(cats[1].id)).profileVersion, current.profileVersion);
  assert.equal((await request('/api/session', owner)).status, 200);
});

test('首次设置账号立即关闭旧单操作人入口，登录错误5次后限制15分钟', async t => {
  const { request, file, config } = await fixture(t, { registered: false });
  const old = await request('/');
  assert.equal((await request('/api/session', { cookie: old.cookie })).data.independentLogin, false);
  await register({ username: 'owner', password: PASSWORD, actorId: config.actorId }, file);
  assert.equal((await request('/api/session', { cookie: old.cookie })).status, 401);
  const root = await request('/');
  const state = await request('/api/login-state', { cookie: root.cookie });
  const options = { cookie: root.cookie, csrf: state.data.csrf };
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (let i = 0; i < 5; i++) assert.equal((await request('/api/login', { ...options, body: { username: 'owner', password: 'wrong' } })).status, 401);
  assert.equal((await request('/api/login', { ...options, body: { username: 'owner', password: PASSWORD } })).status, 401);
  now += 15 * 60000 + 1;
  assert.equal((await request('/api/login', { ...options, body: { username: 'owner', password: PASSWORD } })).status, 200);
});
