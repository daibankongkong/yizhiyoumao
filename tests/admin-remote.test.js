const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { spawnSync, execFileSync } = require('node:child_process');
const { createServer } = require('../admin/server');
const { demoRuntime } = require('../admin/lib/runtime');
const { createService } = require('../admin/lib/service');
const { createAccounts, register } = require('../admin/lib/accounts');
const { deployment } = require('../admin/lib/deployment');
const { sourceFiles, release } = require('../admin/deploy/release');
const ORIGIN = 'https://admin.example.test';
const PASSWORD = 'Only-Demo-Remote-Password-2026';
function req(server, url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise(resolve => {
    const input = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
    Object.assign(input, { method, url, headers: { host: 'admin.example.test', ...headers }, socket: { localPort: 4318 } });
    const output = {};
    server.emit('request', input, { setHeader: (k, v) => output[k.toLowerCase()] = v,
      writeHead(status, values) { this.status = status; Object.assign(output, values); },
      end(data) { resolve({ status: this.status, headers: output, text: String(data || '') }); } });
  });
}
async function fixture(t, { registered = true } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yzym-remote-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = await demoRuntime(path.join(dir, 'data.json')), file = path.join(dir, 'accounts.json');
  const service = createService(config), accounts = createAccounts(file);
  if (registered) await register({ username: 'remote_owner', password: PASSWORD, actorId: config.actorId }, file);
  const server = createServer(service, { deployment: { mode: 'remote', publicOrigin: ORIGIN }, accounts, serviceFor: actorId => createService({ ...config, actorId }) });
  async function anonymous() {
    const root = await req(server, '/'), cookie = root.headers['set-cookie']?.split(';')[0];
    const state = await req(server, '/api/login-state', { headers: { cookie } });
    return { root, cookie, csrf: JSON.parse(state.text).csrf };
  }
  async function login() {
    const a = await anonymous();
    const logged = await req(server, '/api/login', { method: 'POST', headers: { cookie: a.cookie, origin: ORIGIN, 'content-type': 'application/json', 'x-csrf-token': a.csrf }, body: { username: 'remote_owner', password: PASSWORD } });
    assert.equal(logged.status, 200);
    const cookie = logged.headers['set-cookie'].split(';')[0];
    const session = JSON.parse((await req(server, '/api/session', { headers: { cookie } })).text);
    return { cookie, csrf: session.csrf, logged, anonymousCookie: a.cookie };
  }
  return { dir, config, file, service, accounts, server, anonymous, login };
}

test('远程模式必须显式HTTPS域名，本机模式无法被监听地址变量偷偷扩成公网', () => {
  assert.equal(deployment().bindHost, '127.0.0.1');
  assert.throws(() => deployment({ mode: 'local', bindHost: '0.0.0.0' }));
  for (const publicOrigin of [undefined, 'http://admin.example.test', 'https://name:password@admin.example.test', 'https://admin.example.test/path', 'https://admin.example.test/?token=secret', 'https://127.0.0.1', 'https://localhost', 'https://foo.localhost']) {
    assert.throws(() => deployment({ mode: 'remote', publicOrigin }), { code: 'ADMIN_DEPLOYMENT_INVALID' });
  }
  const access = deployment({ mode: 'remote', publicOrigin: ORIGIN, bindHost: '0.0.0.0' });
  assert.equal(access.publicOrigin, ORIGIN); assert.equal(access.remote, true);
  assert.throws(() => createServer({}, { deployment: access }), { code: 'ADMIN_DEPLOYMENT_INVALID' });
});

test('未建立独立账号时，远程主页、业务与健康检查都关闭，不回退固定操作人', async t => {
  const { server } = await fixture(t, { registered: false });
  for (const url of ['/', '/healthz', '/api/catalog', '/api/session']) {
    const result = await req(server, url); assert.equal(result.status, 503); assert.equal(result.headers['set-cookie'], undefined);
  }
  const child = spawnSync(process.execPath, ['admin/server.js'], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, ADMIN_ACCESS: 'remote', ADMIN_PUBLIC_ORIGIN: ORIGIN, ADMIN_MODE: 'demo' } });
  assert.notEqual(child.status, 0); assert.match(child.stderr, /ADMIN_MODE=cloud/);
});

test('远程登录使用Secure的__Host Cookie、HSTS，登录前不提供业务数据', async t => {
  const { server, anonymous, login } = await fixture(t);
  const a = await anonymous(); assert.match(a.root.text, /登录档案后台/);
  assert.match(a.cookie, /^__Host-yzym_admin=/);
  assert.match(a.root.headers['set-cookie'], /HttpOnly; SameSite=Strict; Path=\/; Secure/);
  assert.ok(!a.root.headers['set-cookie'].includes('Domain='));
  assert.equal(a.root.headers['strict-transport-security'], 'max-age=31536000');
  assert.equal((await req(server, '/api/catalog', { headers: { cookie: a.cookie } })).status, 401);
  for (const privatePath of ['/admin/.local/cloud.json', '/.env.server', '/admin/.local/accounts.json']) assert.equal((await req(server, privatePath)).status, 404);
  assert.equal((await req(server, '/healthz')).status, 200);
  const active = await login(); assert.notEqual(active.anonymousCookie, active.cookie);
  assert.match(active.logged.headers['set-cookie'], /; Secure/);
  assert.equal((await req(server, '/api/catalog', { headers: { cookie: active.cookie } })).status, 200);
});

test('远程严格校验Host、Origin和CSRF，不信任伪造的转发地址', async t => {
  const { server, anonymous, login } = await fixture(t);
  assert.equal((await req(server, '/', { headers: { host: 'evil.example', 'x-forwarded-host': 'admin.example.test', 'x-forwarded-proto': 'https' } })).status, 403);
  assert.equal((await req(server, '/', { headers: { origin: 'http://admin.example.test' } })).status, 403);
  assert.equal((await req(server, '/', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const navigation = await req(server, '/', { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
  assert.equal(navigation.status, 200); assert.match(navigation.text, /登录档案后台/);
  assert.equal((await req(server, 'https://evil.example/')).status, 403);
  const a = await anonymous();
  assert.equal((await req(server, '/api/login', { method: 'POST', headers: { cookie: a.cookie, origin: ORIGIN, 'content-type': 'application/json' }, body: { username: 'remote_owner', password: PASSWORD } })).status, 403);
  const logged = await login();
  assert.equal((await req(server, '/api/logout', { method: 'POST', headers: { cookie: logged.cookie, origin: 'https://evil.example', 'x-csrf-token': logged.csrf }, body: {} })).status, 403);
  const logout = await req(server, '/api/logout', { method: 'POST', headers: { cookie: logged.cookie, origin: ORIGIN, 'x-csrf-token': logged.csrf }, body: {} });
  assert.equal(logout.status, 200); assert.match(logout.headers['set-cookie'], /Max-Age=0.*; Secure/);
  assert.equal((await req(server, '/api/session', { headers: { cookie: logged.cookie } })).status, 401);
});

test('远程保存仍使用登录人身份和原维护事务，拒绝跨站、版本冲突和身份伪造', async t => {
  const { server, service, config, login } = await fixture(t);
  const logged = await login(), cat = (await service.list()).items[0];
  const body = { id: cat.id, expectedVersion: cat.profileVersion, cat: { ...cat, intro: '隔离远程保存验证' }, reason: '远程部署回归', requestKey: 'remote_save_test_001', actorId: 'u_' + 'f'.repeat(64) };
  const headers = { cookie: logged.cookie, origin: ORIGIN, 'content-type': 'application/json', 'x-csrf-token': logged.csrf };
  assert.equal((await req(server, '/api/save', { method: 'POST', headers: { ...headers, origin: 'https://evil.example' }, body })).status, 403);
  assert.equal((await req(server, '/api/save', { method: 'POST', headers, body })).status, 200);
  const logs = (await config.runtime.collection('review_logs').where({ targetType: 'cat' }).get()).data;
  assert.equal(logs[0].operatorUserId, config.actorId);
  assert.equal((await req(server, '/api/save', { method: 'POST', headers, body: { ...body, requestKey: 'remote_save_test_002' } })).status, 409);
});

test('账号配置被移除或损坏时，远程登录关闭且不泄露配置文件', async t => {
  const { server, file, login } = await fixture(t), active = await login();
  await fs.unlink(file); await fs.unlink(file + '.enabled');
  assert.equal((await req(server, '/api/session', { headers: { cookie: active.cookie } })).status, 503);
  assert.equal((await req(server, '/')).status, 503);
  await fs.writeFile(file, 'not-valid-json', { mode: 0o600 });
  const broken = await req(server, '/'); assert.equal(broken.status, 500); assert.ok(!broken.text.includes('not-valid-json'));
});

test('远程登录并发与总次数受限，不能用大量新用户名无限并发密码计算', async t => {
  const { server, accounts, anonymous, config } = await fixture(t);
  let release, entered=0, ready; const wait = new Promise(resolve => release = resolve), allEntered = new Promise(resolve => ready = resolve);
  accounts.verify = async () => { if(++entered===4)ready(); await wait; return { username: 'remote_owner', actorId: config.actorId, revision: 'synthetic' }; };
  const a = await anonymous(), headers = { cookie: a.cookie, origin: ORIGIN, 'content-type': 'application/json', 'x-csrf-token': a.csrf };
  const body = { username: 'remote_owner', password: PASSWORD };
  const pending = Array.from({ length: 4 }, () => req(server, '/api/login', { method: 'POST', headers, body }));
  await allEntered;
  assert.equal((await req(server, '/api/login', { method: 'POST', headers, body })).status, 429);
  release(); await Promise.all(pending);
  accounts.verify = async () => null;
  const fresh = await anonymous(), freshHeaders = { ...headers, cookie: fresh.cookie, 'x-csrf-token': fresh.csrf };
  for (let i = 0; i < 56; i++) assert.equal((await req(server, '/api/login', { method: 'POST', headers: freshHeaders, body: { ...body, username: 'random_' + i } })).status, 401);
  assert.equal((await req(server, '/api/login', { method: 'POST', headers: freshHeaders, body: { ...body, username: 'another_user' } })).status, 429);
});

test('上线包只包含运行源码和公开底图，不包含账号、密钥、备份或开发依赖', async t => {
  const files = await sourceFiles();
  for (const file of files) assert.ok(!/(^|\/)(\.local|node_modules|verification|\.git)(\/|$)/.test(file), file);
  assert.ok(!files.some(f => f.endsWith('/.env.server')));
  assert.ok(files.includes('miniprogram/assets/maps/campus-confirmed.jpg'));
  assert.ok(files.includes('miniprogram/config/campus-places.js'));
  assert.ok(files.includes('cloudfunctions/yzym_participation/lib/cat-community.js'));
  assert.ok(files.includes('admin/deploy/.env.server.example'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yzym-release-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const result = await release(dir), packed = execFileSync('tar', ['-tzf', result.archive], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(packed, files); assert.equal(result.checksum.length, 64);
});
