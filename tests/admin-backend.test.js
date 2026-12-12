const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { demoRuntime, cloudRuntime } = require('../admin/lib/runtime');
const { createService } = require('../admin/lib/service');
const { createServer } = require('../admin/server');

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yzym-admin-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'demo.json');
  const config = await demoRuntime(filename), service = createService(config);
  return { config, service, filename };
}
function edit(cat, patch = {}, requestKey = 'admin_test_request_001') {
  return { id: cat.id, expectedVersion: cat.profileVersion, requestKey, reason: '核对校园观察后整理', cat: { ...cat, ...patch } };
}

test('电脑后台保存复用事务、幂等与审计，演示资料重启仍保留', async t => {
  const { service, filename } = await fixture(t);
  const cat = (await service.list()).items[0];
  const payload = edit(cat, { name: '示例·更新后名字' });
  const saved = await service.save(payload);
  assert.equal(saved.profileVersion, 1);
  assert.deepEqual(await service.save(payload), saved);
  const restored = createService(await demoRuntime(filename));
  assert.equal((await restored.get(cat.id)).name, '示例·更新后名字');
  const logs = (await restored.logs()).items;
  assert.equal(logs.length, 1); assert.equal(logs[0].reason, payload.reason);
  assert.ok(logs[0].fields.includes('name'));
  assert.ok(!JSON.stringify(logs).includes('_openid'));
});

test('批量修改清楚区分成功与版本冲突，原内容重试不重复写入', async t => {
  const { service } = await fixture(t);
  const [a, b] = (await service.list()).items;
  await service.save(edit(b, { intro: '由另一位管理员先更新' }, 'concurrent_request_01'));
  const payload = { items: [edit(a, { frequentLocationName: '图书馆' }, 'batch_request_item_a'), edit(b, { status: 'rescued' }, 'batch_request_item_b')] };
  const result = await service.batch(payload);
  assert.equal(result.results[0].ok, true);
  assert.equal(result.results[1].code, 'VERSION_CONFLICT');
  assert.deepEqual(await service.batch(payload), result);
  assert.equal((await service.logs()).items.length, 2);
  assert.equal((await service.get(b.id)).intro, '由另一位管理员先更新');
  assert.equal((await service.get(b.id)).status, b.status);
});

test('后台每次读取与保存重新验证实际管理员权限', async t => {
  const { service, config } = await fixture(t);
  const cat = (await service.list()).items[0];
  await config.runtime.db.runTransaction(tx => tx.collection('yzym_users').doc(config.actorId).update({ data: { role: 'user' } }));
  for (const run of [()=>service.session(), ()=>service.list(), ()=>service.logs(), ()=>service.get(cat.id), ()=>service.save(edit(cat,{name:'不应保存'}))]) {
    await assert.rejects(run, error=>error.businessCode === 'FORBIDDEN');
  }
});

test('列表只返回档案白名单，非法批量和查询不会落库', async t => {
  const { service, config } = await fixture(t);
  const cat = (await service.list()).items[0];
  await config.runtime.db.runTransaction(tx => tx.collection('yzym_cats').doc(cat.id).update({data:{_openid:'private-openid',internalNotes:'private-note'}}));
  const text = JSON.stringify(await service.list());
  assert.ok(!text.includes('private-')); assert.ok(!text.includes('_openid'));
  await assert.rejects(()=>service.list({$gt:0}), error=>error.businessCode==='INVALID_ARGUMENT');
  await assert.rejects(()=>service.batch({items:[]}), error=>error.businessCode==='INVALID_ARGUMENT');
  await assert.rejects(()=>service.batch({items:[edit(cat),edit(cat)]}), error=>error.businessCode==='INVALID_ARGUMENT');
  await assert.rejects(()=>service.save(edit(cat,{status:'published'})), error=>error.businessCode==='INVALID_ARGUMENT');
  assert.equal((await service.logs()).items.length,0);
});

function request(server, url, {method='GET',headers={},body,port=4318}={}) {
  return new Promise(resolve => {
    const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
    Object.assign(req,{method,url,headers:{host:'127.0.0.1:'+port,...headers},socket:{localPort:port}});
    const responseHeaders={};
    const res={setHeader:(key,value)=>responseHeaders[key.toLowerCase()]=value,writeHead(status,values){this.status=status;for(const[key,value]of Object.entries(values||{}))this.setHeader(key,value);},end(value){resolve({status:this.status,headers:responseHeaders,body:String(value??'')});}};
    server.emit('request',req,res);
  });
}

test('本机接口拒绝未登录、跨域、DNS重绑定和缺少CSRF的写请求', async t => {
  const { service }=await fixture(t), server=createServer(service);
  t.after(()=>server.close());
  assert.equal((await request(server,'/api/cats')).status,401);
  assert.equal((await request(server,'/',{headers:{host:'evil.example:4318'}})).status,403);
  const root=await request(server,'/');assert.equal(root.status,200);
  const cookie=root.headers['set-cookie'].split(';')[0];
  const session=JSON.parse((await request(server,'/api/session',{headers:{cookie}})).body);
  assert.equal(session.mode,'demo');
  assert.equal((await request(server,'/api/session',{headers:{cookie,'sec-fetch-site':'same-site'}})).status,403);
  const cat=(await service.list()).items[0], body=edit(cat,{name:'示例·HTTP保存'});
  const headers={cookie,origin:'http://127.0.0.1:4318','content-type':'application/json'};
  assert.equal((await request(server,'/api/save',{method:'POST',headers,body})).status,403);
  assert.equal((await request(server,'/api/save',{method:'POST',headers:{...headers,'x-csrf-token':session.csrf,origin:'https://evil.example'},body})).status,403);
  const saved=await request(server,'/api/save',{method:'POST',headers:{...headers,'x-csrf-token':session.csrf},body});
  assert.equal(saved.status,200);assert.equal(JSON.parse(saved.body).profileVersion,1);
  assert.equal((await request(server,'/../lib/runtime.js',{headers:{cookie}})).status,404);
});

test('正式模式缺配置立即失败，不会降级演示或接受客户端指定身份', () => {
  assert.throws(()=>cloudRuntime({}),/ADMIN_CLOUD_ENV/);
  assert.throws(()=>cloudRuntime({ADMIN_CLOUD_ENV:'env',ADMIN_OPERATOR_ID:'u_forged',TENCENTCLOUD_SECRETID:'test',TENCENTCLOUD_SECRETKEY:'test'}),/完整用户编号/);
});

test('Node SDK 适配保留事务回调结果，传递直接数据参数并拒绝错误响应', async () => {
  const { adaptNodeDatabase } = require('../admin/lib/node-database');
  const calls=[]; let code;
  const row={_id:'cat_test',profileVersion:0};
  const nativeCollection={where(){return this;},orderBy(){return this;},skip(){return this;},limit(){return this;},
    async get(){return code?{code}:{data:[row]};},doc(id){return{async get(){return{data:row};},async update(data){calls.push(['update',id,data]);return{updated:1};}};},
    async add(data){calls.push(['add',data]);return{id:data._id};}};
  const native={collection:()=>nativeCollection,serverDate:()=>({$date:'server'}),runTransaction:async handler=>handler({collection:()=>nativeCollection})};
  const db=adaptNodeDatabase(native);
  assert.deepEqual((await db.collection('cats').where({}).orderBy('updatedAt','desc').skip(0).limit(10).get()).data,[row]);
  const result=await db.runTransaction(async tx=>{
    await tx.collection('cats').doc(row._id).update({data:{profileVersion:1}});
    await tx.collection('logs').add({data:{_id:'log_1'}});
    return{profileVersion:1};
  });
  assert.deepEqual(result,{profileVersion:1});
  assert.deepEqual(calls,[['update','cat_test',{profileVersion:1}],['add',{_id:'log_1'}]]);
  assert.deepEqual(db.serverDate(),{$date:'server'});
  code='ACCESS_DENIED';await assert.rejects(()=>db.collection('cats').get(),error=>error.code==='ACCESS_DENIED');
});

test('配置确认输错后重试，拼接环境编号不会被当成同意保存', async () => {
  const {confirmStep}=require('../admin/setup-cloud');
  const answers=['确定example-env','', '确定'];
  let questions=0;const messages=[];
  assert.equal(await confirmStep({question:async()=>{questions++;return answers.shift();}},'保存？',message=>messages.push(message)),true);
  assert.equal(questions,3);assert.equal(messages.length,2);
  assert.equal(await confirmStep({question:async()=> 'q'},'保存？',()=>{}),false);
});

test('正式连接配置仅保存允许字段且权限600，演示模式不读取密钥文件', async t => {
  const {loadCloudConfig,saveCloudConfig}=require('../admin/lib/cloud-config');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yzym-admin-config-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const filename=path.join(dir,'private','cloud.json');
  await saveCloudConfig({ADMIN_MODE:'cloud',ADMIN_CLOUD_ENV:'test_env',CLOUDBASE_APIKEY:'test-only-not-a-real-key',ADMIN_OPERATOR_ID:'u_test',NODE_OPTIONS:'untrusted'},filename);
  assert.equal((await fs.stat(filename)).mode&0o777,0o600);
  assert.equal((await fs.stat(path.dirname(filename))).mode&0o777,0o700);
  const config=await loadCloudConfig({},filename);assert.equal(config.ADMIN_MODE,'cloud');assert.equal(config.NODE_OPTIONS,undefined);
  assert.deepEqual(await loadCloudConfig({ADMIN_MODE:'demo'},filename),{ADMIN_MODE:'demo'});
  await fs.chmod(filename,0o644);await assert.rejects(()=>loadCloudConfig({},filename),/权限/);
});

test('批量部分成功后已保存的打开档案立即更新，失败项继续保留原请求重试', async () => {
  const vm = require('node:vm');
  const source = await fs.readFile(path.join(__dirname, '../admin/public/app.js'), 'utf8');
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value:'', textContent:'', innerHTML:'', disabled:false,
      addEventListener(){}, querySelectorAll(){return [];}, classList:{add(){},remove(){},toggle(){}}, setAttribute(){},removeAttribute(){} });
    return nodes.get(id);
  };
  const context = vm.createContext({ document:{getElementById:node}, window:{addEventListener(){}},
    fetch:()=>new Promise(()=>{}), structuredClone, matchMedia:()=>({matches:false}), confirm:()=>true, crypto:require('node:crypto'), console });
  vm.runInContext(source,context);
  vm.runInContext(`
    items=[{id:'a',name:'示例A',profileVersion:0,status:'active'},{id:'b',name:'示例B',profileVersion:0,status:'active'}];
    current=structuredClone(items[0]);selected=new Set(['a','b']);dirty=false;
    pendingBatch=items.map(cat=>({id:cat.id,expectedVersion:0,requestKey:'retry_'+cat.id,reason:'整理',cat:{...cat,status:'rescued'}}));
    api=async()=>({results:[{id:'a',ok:true,data:{profileVersion:1}},{id:'b',ok:false,code:'VERSION_CONFLICT',message:'版本冲突'}]});
    render=()=>{};locationOptions=()=>{};
  `,context);
  await vm.runInContext('submitBatch({preventDefault(){}})',context);
  const state = JSON.parse(vm.runInContext('JSON.stringify({current,pendingBatch,selected:[...selected],busy})',context));
  assert.equal(state.current.profileVersion,1);assert.equal(state.current.status,'rescued');
  assert.deepEqual(state.selected,['b']);assert.equal(state.pendingBatch.length,1);
  assert.equal(state.pendingBatch[0].requestKey,'retry_b');assert.equal(state.pendingBatch[0].expectedVersion,0);
  assert.equal(node('submitBatch').textContent,'重试未成功项目');
  assert.match(node('editor').innerHTML,/档案版本 1/);assert.equal(state.busy,false);
});


test('演示与正式端口共享浏览器 Cookie 时各自会话仍独立有效', async t => {
  const {service}=await fixture(t), a=createServer(service), b=createServer(service);
  const ca=(await request(a,'/',{port:4318})).headers['set-cookie'].split(';')[0];
  const cb=(await request(b,'/',{port:4319})).headers['set-cookie'].split(';')[0];
  assert.notEqual(ca.split('=')[0],cb.split('=')[0]);
  const cookie=ca+'; '+cb;
  assert.equal((await request(a,'/api/session',{port:4318,headers:{cookie}})).status,200);
  assert.equal((await request(b,'/api/session',{port:4319,headers:{cookie}})).status,200);
  assert.equal((await request(a,'/api/session',{port:4318,headers:{cookie:cb}})).status,401);
});
