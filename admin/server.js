const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { demoRuntime, cloudRuntime } = require('./lib/runtime');
const { createService } = require('./lib/service');
const { loadCloudConfig } = require('./lib/cloud-config');
const deployment = require('./lib/deployment');

function createServer(defaultService, options = {}) {
  const access = deployment.deployment(options.deployment);
  if (access.networked && (!options.accounts || typeof options.serviceFor !== 'function')) throw deployment.invalid('远程模式必须配置独立账号与每人独立的操作身份');
  const sessions=new Map();
  let activeLogins = 0, recentLogins = [];
  async function verifyAccount(username, password) {
    if (!access.networked) return options.accounts.verify(username, password);
    const now = Date.now(); recentLogins = recentLogins.filter(at => now - at < 5 * 60000);
    if (activeLogins >= 4 || recentLogins.length >= 60) throw Object.assign(new Error('登录请求过多，请稍后重试'), { businessCode: 'LOGIN_RATE_LIMIT' });
    activeLogins++; recentLogins.push(now);
    try { return await options.accounts.verify(username, password); } finally { activeLogins--; }
  }
  const session = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(32).toString('hex');
  const files = { '/relationship-graph.js':['relationship-graph.js','text/javascript; charset=utf-8'], '/relationships.css':['relationships.css','text/css; charset=utf-8'], '/drafts.js':['drafts.js','text/javascript; charset=utf-8'], '/today.js':['today.js','text/javascript; charset=utf-8'], '/humanized.css':['humanized.css','text/css; charset=utf-8'], '/request-key.js':['request-key.js','text/javascript; charset=utf-8'], '/photo-viewer.js':['photo-viewer.js','text/javascript; charset=utf-8'], '/image-search.js':['image-search.js','text/javascript; charset=utf-8'], '/tokens.css':['tokens.css','text/css; charset=utf-8'], '/base.css':['base.css','text/css; charset=utf-8'], '/shell.js':['shell.js','text/javascript; charset=utf-8'], '/login.js':['login.js','text/javascript; charset=utf-8'], '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'], '/features.js': ['features.js', 'text/javascript; charset=utf-8'], '/map.js': ['map.js', 'text/javascript; charset=utf-8'], '/management.js': ['management.js', 'text/javascript; charset=utf-8'], '/relationships.js': ['relationships.js', 'text/javascript; charset=utf-8'], '/operations.js':['operations.js','text/javascript; charset=utf-8'] };
  const server = http.createServer(async (req, res) => {
    let service=defaultService, requestCsrf=csrf;
    const expectedHost = access.networked ? new URL(access.publicOrigin).host : '127.0.0.1:' + req.socket.localPort;
    const origin = access.networked ? access.publicOrigin : 'http://' + expectedHost;
    const cookieName = access.remote ? '__Host-yzym_admin' : (access.mode === 'lan' ? 'yzym_lan_' : 'yzym_admin_') + req.socket.localPort;
    const cookieAttributes = '; HttpOnly; SameSite=Strict; Path=/' + (access.remote ? '; Secure' : '');
    const reply = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (access.remote) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      if (access.mode === 'lan' && !deployment.privateIPv4(req.socket.remoteAddress)) return reply(403, { message: '局域网后台只接受内网连接' });
      if (req.headers.host !== expectedHost || (req.headers.origin && req.headers.origin !== origin)) return reply(403, { message: access.networked ? '请从指定的后台网址打开' : '请从本机后台地址打开' });
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return reply(403, { message: '请求地址不匹配' });
      const documentNavigation = req.method === 'GET' && url.pathname === '/' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
      if (access.networked && req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']) && !documentNavigation) return reply(403, { message: '请从后台页面操作' });
      const accountsEnabled=options.accounts&&await options.accounts.enabled();
      if (access.networked && !accountsEnabled) return reply(503, { message: '独立登录尚未配置或暂不可用，请联系后台维护者' });
      if (req.method === 'GET' && url.pathname === '/healthz') {
        // Let the local desktop launcher distinguish other project copies.
        // This is an identifier, never an authentication or authorization token.
        if (access.mode === 'local') res.setHeader('X-Yzym-Instance', crypto.createHash('sha256').update(__dirname).digest('hex'));
        return reply(200, { ok: true });
      }
      if (access.mode === 'lan' && req.method === 'GET' && url.pathname === '/downloads/yizhi-campus-cats.zip') {
        const archive = await fs.readFile(path.join(__dirname, '../output/yizhi-campus-cats.zip'));
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="yizhi-campus-cats.zip"' });
        res.end(archive);
        return;
      }
      if (access.mode === 'lan' && options.qqBridge && url.pathname.startsWith('/api/qq/')) {
        return await options.qqBridge(req, reply, url.pathname.slice('/api/qq/'.length));
      }
      let authSession=null;
      if(accountsEnabled){
        const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1);
        authSession=sessions.get(token);
        if(authSession&&(Date.now()-authSession.touched>30*60000||Date.now()-authSession.created>8*3600000)){sessions.delete(token);authSession=null;}
        if(authSession?.actorId&&!await options.accounts.valid(authSession)){sessions.delete(token);authSession=null;}
        if(!authSession&&url.pathname==='/'&&req.method==='GET'){
          for(const [key,value] of sessions)if(Date.now()-value.touched>30*60000||Date.now()-value.created>8*3600000)sessions.delete(key);
          if(sessions.size>=1000)return reply(429,{message:'会话过多，请稍后重试'});
          const key=crypto.randomBytes(32).toString('hex');authSession={token:key,csrf:crypto.randomBytes(32).toString('hex'),created:Date.now(),touched:Date.now()};sessions.set(key,authSession);res.setHeader('Set-Cookie',cookieName+'='+key+cookieAttributes);
        }
        if(authSession){authSession.touched=Date.now();requestCsrf=authSession.csrf;}
        if(authSession?.actorId)service=options.serviceFor(authSession.actorId);
        if(url.pathname==='/api/login-state'&&req.method==='GET'&&authSession)return reply(200,{csrf:requestCsrf});
        if(url.pathname==='/api/login'&&req.method==='POST'){
          if(!authSession||req.headers.origin!==origin||req.headers['x-csrf-token']!==requestCsrf||!String(req.headers['content-type']).startsWith('application/json'))return reply(403,{message:'登录请求过期，请刷新'});
          let body='';req.setEncoding('utf8');for await(const part of req){body+=part;if(Buffer.byteLength(body)>2048)return reply(413,{message:'登录请求过大'});}
          let input;try{input=JSON.parse(body);}catch{return reply(400,{message:'登录格式无效'});}
          if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.username!=='string'||typeof input.password!=='string'||!/^[a-zA-Z0-9_-]{3,32}$/.test(input.username)||input.password.length>128)return reply(400,{message:'请输入有效的账号和密码'});
          const account=await verifyAccount(input.username,input.password);if(!account)return reply(401,{message:'账号或密码不正确，连续错误请15分钟后重试'});
          await options.serviceFor(account.actorId).session();sessions.delete(authSession.token);
          const key=crypto.randomBytes(32).toString('hex');sessions.set(key,{...account,token:key,csrf:crypto.randomBytes(32).toString('hex'),created:Date.now(),touched:Date.now()});res.setHeader('Set-Cookie',cookieName+'='+key+cookieAttributes);return reply(200,{ok:true});
        }
        if(url.pathname.startsWith('/api/')&&!authSession?.actorId)return reply(401,{message:'请先使用自己的账号登录'});
        if(url.pathname==='/api/logout'&&req.method==='POST'){
          if(req.headers.origin!==origin||req.headers['x-csrf-token']!==requestCsrf)return reply(403,{message:'请刷新后重试'});sessions.delete(authSession.token);res.setHeader('Set-Cookie',cookieName+'=; Max-Age=0'+cookieAttributes);return reply(200,{ok:true});
        }
      }
      if (req.method === 'GET' && files[url.pathname]) {
        const [sourceFile, mime] = files[url.pathname];
        const file=accountsEnabled&&url.pathname==='/'&&!authSession?.actorId?'login.html':sourceFile;
        if (url.pathname === '/'&&!accountsEnabled) res.setHeader('Set-Cookie', cookieName + '=' + session + cookieAttributes);
        res.writeHead(200, { 'Content-Type': mime }); res.end(await fs.readFile(path.join(__dirname, 'public', file))); return;
      }
      if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return reply(403, { message: '请从后台页面操作' });
      if (!accountsEnabled && !(req.headers.cookie || '').split(';').some(value => value.trim() === cookieName + '=' + session)) return reply(401, { message: '会话已过期，请刷新后台页面' });
      if (req.method === 'GET' && url.pathname === '/api/session') return reply(200, { ...await service.session(), csrf:requestCsrf, independentLogin:!!accountsEnabled, ...(accountsEnabled?{username:authSession.username}:{}) });
      if (req.method === 'GET' && url.pathname === '/api/cats') return reply(200, await service.list(url.searchParams.get('cursor')));
      if (req.method === 'GET' && url.pathname === '/api/cat') return reply(200, await service.get(url.searchParams.get('id')));
      if (req.method === 'GET' && url.pathname === '/api/logs') return reply(200, await service.logs());
      const gets = {
        '/api/image-search-capabilities': () => service.imageSearch.capabilities(),
        '/api/image-search-result': () => service.imageSearch.result(url.searchParams.get('id')),
        '/api/catalog': () => service.operations.catalog(),
        '/api/audit': () => service.operations.logs(Object.fromEntries(url.searchParams)),
        '/api/backups': () => service.operations.backups(),
        '/api/relationships': () => service.relationships.list(),
        '/api/map': () => service.map.list(),
        '/api/map-cat': () => service.map.get(url.searchParams.get('id')),
        '/api/map-image': () => service.map.image(url.searchParams.get('id'),url.searchParams.get('reference')),
        '/api/history': () => service.tools.history(url.searchParams.get('id'), url.searchParams.get('cursor')),
        '/api/photos': () => service.tools.photos(url.searchParams.get('id'), url.searchParams.get('cursor')),
        '/api/photo-image': () => service.tools.photoImage(url.searchParams.get('id'),url.searchParams.get('full')==='1'),
        '/api/reviews': () => service.tools.review('list', {type:url.searchParams.get('type'),cursor:url.searchParams.get('cursor')}),
        '/api/review': () => service.tools.review('get', {type:url.searchParams.get('type'),id:url.searchParams.get('id')})
      };
      if(req.method==='GET' && gets[url.pathname])return reply(200,await gets[url.pathname]());
      const posts = {
        '/api/image-search': payload => service.imageSearch.start(payload),
        '/api/image-search-cancel': payload => service.imageSearch.cancel(payload.id),
        '/api/backup-create': payload => service.operations.backup(payload),
        '/api/backup-drill': payload => service.operations.drill(payload.id),
        '/api/batch-undo-preview': payload => service.operations.undoPreview(payload),
        '/api/backup-preview': payload => service.operations.restorePreview(payload),
        '/api/relationship-save': payload => service.relationships.save(payload),
        '/api/manage': payload => service.management.call(payload),
        '/api/map-save': payload => service.map.save(payload),
        '/api/save': payload => service.save(payload), '/api/batch': payload => service.batch(payload),
        '/api/prepare': payload => service.tools.prepare(payload), '/api/restore-preview': payload => service.tools.restorePreview(payload),
        '/api/cover-preview': payload => service.tools.coverPreview(payload), '/api/cover': payload => service.tools.cover(payload), '/api/upload-photo': payload => service.tools.upload(payload),
        '/api/move-photo': payload => service.tools.move(payload), '/api/review-image': payload => service.tools.review('image',payload),
        '/api/review-reference': payload => service.tools.reviewReference(payload),
        '/api/review-decision': payload => service.tools.review('decide',payload),
        '/api/import-preview': async payload => { await service.session(); const sheet=await require('./lib/spreadsheet').parseSpreadsheet(payload); return service.tools.prepare({...sheet,reason:payload.reason}); }
      };
      if (req.method !== 'POST' || !posts[url.pathname]) return reply(404, { message: '接口不存在' });
      if (req.headers.origin !== origin || req.headers['x-csrf-token'] !== requestCsrf || !String(req.headers['content-type']).startsWith('application/json')) return reply(403, { message: '请求校验失败，请刷新后重试' });
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 8 * 1024 * 1024) return reply(413, { message: '请求过大，请缩小图片或表格后重试' }); }
      let payload;
      try { payload = JSON.parse(body); } catch { return reply(400, { message: '请求格式无效' }); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return reply(400, { message: '请求格式无效' });
      reply(200, await posts[url.pathname](payload));
    } catch (error) {
      const status = error.businessCode === 'LOGIN_RATE_LIMIT' ? 429 : error.businessCode === 'VERSION_CONFLICT' ? 409 : error.businessCode === 'FORBIDDEN' || error.businessCode === 'ACCOUNT_UNAVAILABLE' ? 403 : error.businessCode ? 400 : 500;
      reply(status, { code: error.businessCode || 'INTERNAL_ERROR', message: error.businessCode ? error.message : '服务暂时不可用，请保留编辑内容后重试' });
    }
  });
  server.requestTimeout = 60000; server.headersTimeout = 10000; server.keepAliveTimeout = 5000;
  return server;
}

async function main() {
  const configuration = await loadCloudConfig();
  const access = deployment.fromEnvironment(configuration);
  const mode = configuration.ADMIN_MODE || 'demo';
  if (!['demo', 'cloud'].includes(mode)) throw new Error('ADMIN_MODE 只能为 demo 或 cloud');
  const accounts=require('./lib/accounts').createAccounts();
  if (access.networked && mode !== 'cloud') throw deployment.invalid('联网模式必须明确配置ADMIN_MODE=cloud');
  if (access.networked && !await accounts.hasActive()) throw deployment.invalid('联网模式需要先设置至少一个有效的独立账号；服务未开放');
  const config = mode === 'cloud' ? cloudRuntime(configuration) : await demoRuntime(path.join(__dirname, '.local', 'demo.json'));
  const service = createService(config);
  await service.session(); // 正式连接或权限失败时禁止悄悄回退演示模式。
  let qqBridge;
  if (access.mode === 'lan') {
    const qq = require('./lib/qq-bridge');
    qqBridge = qq.createHttpHandler(qq.createBridge(config));
  }
  const server = createServer(service,{accounts,deployment:access,qqBridge,serviceFor:actorId=>createService({...config,actorId})});
  const port = process.env.ADMIN_PORT === undefined ? 4318 : Number(process.env.ADMIN_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('ADMIN_PORT 无效');
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, access.bindHost, resolve); });
  console.log('一职有猫 · 档案管理 ' + (access.networked ? access.publicOrigin : 'http://127.0.0.1:' + port));
  console.log(mode === 'demo' ? '演示模式：仅修改本机虚构档案，不连接正式数据。' : '正式模式：保存后将更新小程序共用的云端档案。');
}
if (require.main === module) main().catch(error => { console.error(error.code === 'ADMIN_DEPLOYMENT_INVALID' ? error.message : '后台启动失败。请核对端口、SDK依赖和服务端配置；正式模式还需检查云端连接与管理员权限。'); process.exitCode = 1; });
module.exports = { createServer };
