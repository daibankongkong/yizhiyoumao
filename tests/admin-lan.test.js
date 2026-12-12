const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { deployment, privateIPv4 } = require('../admin/lib/deployment');
const { lanOrigin } = require('../admin/start-lan');
const { createServer } = require('../admin/server');
const { createAccounts, register } = require('../admin/lib/accounts');
const { demoRuntime } = require('../admin/lib/runtime');
const { createService } = require('../admin/lib/service');
const ORIGIN = 'http://192.168.50.245:4318';
const PASSWORD = 'Only-Test-Lan-Password-2026';
function request(server, url, { method = 'GET', headers = {}, body, peer = '192.168.50.10' } = {}) {
  return new Promise(resolve => {
    const input = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
    Object.assign(input, { method, url, headers: { host: new URL(ORIGIN).host, ...headers }, socket: { localPort: 4318, remoteAddress: peer } });
    const output = {};
    server.emit('request', input, { setHeader: (key, value) => output[key.toLowerCase()] = value,
      writeHead(status, values) { this.status = status; Object.assign(output, values); },
      end(data) { resolve({ status: this.status, headers: output, text: String(data || '') }); } });
  });
}
async function fixture(t, registered = true) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yzym-lan-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = await demoRuntime(path.join(dir, 'data.json')), accounts = createAccounts(path.join(dir, 'accounts.json'));
  if (registered) await register({ username: 'lan_owner', password: PASSWORD, actorId: config.actorId }, path.join(dir, 'accounts.json'));
  return createServer(createService(config), { deployment: { mode: 'lan', publicOrigin: ORIGIN }, accounts, serviceFor: actorId => createService({ ...config, actorId }) });
}
test('局域网仅绑定指定私有IPv4，拒绝公网、泛监听、域名和无效来源', () => {
  for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.50.245', '::ffff:192.168.50.10']) assert.equal(privateIPv4(ip), true);
  for (const ip of [undefined, '127.0.0.1', '8.8.8.8', '172.32.0.1', '169.254.1.2', '::1', '192.168.1.999']) assert.equal(privateIPv4(ip), false);
  assert.equal(deployment({ mode: 'lan', publicOrigin: ORIGIN }).bindHost, '192.168.50.245');
  for (const publicOrigin of ['http://0.0.0.0:4318', 'http://8.8.8.8:4318', 'http://localhost:4318', 'https://192.168.50.245:4318', ORIGIN + '/path', 'http://user:pass@192.168.50.245:4318']) assert.throws(() => deployment({ mode: 'lan', publicOrigin }));
  assert.throws(() => deployment({ mode: 'lan', publicOrigin: ORIGIN, bindHost: '0.0.0.0' }));
});
test('启动器从本机内网网卡生成网址，歧义或指定非本机地址时不启动', () => {
  const row = address => ({ address, family: 'IPv4', internal: false });
  assert.equal(lanOrigin({ en0: [row('192.168.50.245')] }, {}), ORIGIN);
  assert.equal(lanOrigin({ eth0: [row('10.0.0.5')] }, { ADMIN_PORT: '4319' }), 'http://10.0.0.5:4319');
  assert.throws(() => lanOrigin({ eth0: [row('10.0.0.5')], eth1: [row('192.168.2.3')] }, {}));
  assert.throws(() => lanOrigin({ en0: [row('192.168.50.245')] }, { ADMIN_LAN_IP: '192.168.50.99' }));
  assert.throws(() => lanOrigin({ en0: [row('8.8.8.8')] }, {}));
});
test('局域网没有账号时不提供页面、会话或档案，也拒绝公网来源', async t => {
  const server = await fixture(t, false);
  for (const url of ['/', '/api/session', '/api/cats']) assert.equal((await request(server, url)).status, 503);
  assert.equal((await request(server, '/', { peer: '8.8.8.8', headers: { 'x-forwarded-for': '192.168.50.10' } })).status, 403);
});
test('局域网使用独立账号登录，固定网址与CSRF校验有效，HTTP Cookie可用且不发送HSTS', async t => {
  const server = await fixture(t);
  const root = await request(server, '/'); assert.match(root.text, /登录档案后台/);
  assert.match(root.headers['set-cookie'], /^yzym_lan_4318=.*HttpOnly; SameSite=Strict; Path=\/$/);
  assert.equal(root.headers['strict-transport-security'], undefined);
  const cookie = root.headers['set-cookie'].split(';')[0];
  const csrf = JSON.parse((await request(server, '/api/login-state', { headers: { cookie } })).text).csrf;
  assert.equal((await request(server, '/api/cats', { headers: { cookie } })).status, 401);
  assert.equal((await request(server, '/', { headers: { host: 'evil.example', 'x-forwarded-host': new URL(ORIGIN).host } })).status, 403);
  const login = { method: 'POST', headers: { cookie, origin: ORIGIN, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: { username: 'lan_owner', password: PASSWORD } };
  assert.equal((await request(server, '/api/login', { ...login, headers: { ...login.headers, origin: 'http://evil.example' } })).status, 403);
  const logged = await request(server, '/api/login', login); assert.equal(logged.status, 200);
  const authenticated = logged.headers['set-cookie'].split(';')[0]; assert.notEqual(authenticated, cookie);
  assert.equal((await request(server, '/api/cats', { headers: { cookie: authenticated } })).status, 200);
  assert.equal((await request(server, '/api/session', { headers: { cookie } })).status, 401);
  assert.equal((await request(server, '/request-key.js')).status, 200);
});
test('不支持randomUUID的HTTP浏览器仍生成合规且不同的幂等键', async () => {
  const source = await fs.readFile('admin/public/request-key.js', 'utf8');
  const context = vm.createContext({ crypto: { getRandomValues: values => require('node:crypto').webcrypto.getRandomValues(values) }, Uint8Array });
  vm.runInContext(source, context);
  const first = vm.runInContext('newRequestKey()', context), second = vm.runInContext('newRequestKey()', context);
  assert.match(first, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/); assert.notEqual(first, second);
  const html = await fs.readFile('admin/public/index.html', 'utf8');
  assert.ok(html.indexOf('/request-key.js') < html.indexOf('/app.js'));
});
