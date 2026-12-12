const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {create,restorePlan}=require('../admin/public/drafts');
const {demoRuntime}=require('../admin/lib/runtime');
const {createService}=require('../admin/lib/service');
const {createServer}=require('../admin/server');
const fields=['name','sex','coatColor','ageEstimate','breed','bodySize','neuterStatus','personalityTags','intro','frequentLocationName','status','aliases','birthMonth','interactionGuide','adoptionStatus'];
function memory() {const rows=new Map();return {get length(){return rows.size;},key:i=>[...rows.keys()][i],getItem:k=>rows.get(k)||null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};}
function fixture() {const base={id:'cat_01',profileVersion:2,name:'小白',intro:'原简介',coatColor:'纯白',aliases:[],personalityTags:[]};const values=Object.fromEntries(fields.map(k=>[k,Array.isArray(base[k])?base[k].join('、'):String(base[k]??'')]));values.reason='根据观察补充';return {base,values};}
test('本机草稿按操作人与环境隔离，逐猫保存并跨实例恢复原始输入',()=>{
  const storage=memory(),a=create(storage,'a'.repeat(64)),b=create(storage,'b'.repeat(64)),{base,values}=fixture();values.intro='  未提交的简介\n第二行';
  const saved=a.save(base.id,base,values);assert.equal(create(storage,'a'.repeat(64)).get(base.id).values.intro,values.intro);assert.equal(b.get(base.id),null);
  a.save('cat_02',{...base,id:'cat_02'},values);assert.equal(a.list().length,2);assert.equal(b.list().length,0);assert.equal(a.remove(base.id,saved.revision),true);assert.equal(a.list().length,1);
});
test('保存成功只清除自己的草稿版本，不删除另一窗口后来写入的内容',()=>{
  const a=create(memory(),'a'.repeat(64)),{base,values}=fixture(),first=a.save(base.id,base,values),second=a.save(base.id,base,{...values,intro:'另一个窗口的新内容'});
  assert.equal(a.remove(base.id,first.revision),false);assert.equal(a.get(base.id).revision,second.revision);
});
test('存储被禁用、损坏及空间不足会明确失败，不伪造保存成功',()=>{
  const {base,values}=fixture(),storage=memory(),a=create(storage,'a'.repeat(64));a.save(base.id,base,values);storage.setItem(storage.key(0),'{损坏');assert.throws(()=>a.get(base.id));
  assert.throws(()=>create(storage,'invalid'));
  const full=create({...memory(),setItem(){throw Error('QuotaExceeded');}},'a'.repeat(64));assert.throws(()=>full.save(base.id,base,values),/QuotaExceeded/);
});
test('版本变化先生成字段对照，恢复只带入编辑过的字段，保留最新未编辑字段',()=>{
  const store=create(memory(),'a'.repeat(64)),{base,values}=fixture();values.intro='我的草稿简介';
  const draft=store.save(base.id,base,values),latest={...base,profileVersion:3,coatColor:'最新毛色',name:'最新名字'},plan=restorePlan(draft,latest);
  assert.equal(plan.conflict,true);assert.deepEqual(plan.changes.map(c=>c.field),['intro']);assert.equal(plan.base.profileVersion,3);assert.equal(plan.values.coatColor,'最新毛色');assert.equal(plan.values.name,'最新名字');assert.equal(plan.values.intro,'我的草稿简介');assert.equal(plan.values.reason,values.reason);
});
test('结果不明的保存恢复原版本、原请求及原内容，避免重试重复修改',()=>{
  const store=create(memory(),'a'.repeat(64)),{base,values}=fixture(),pending={fingerprint:'original',payload:{id:base.id,expectedVersion:2,requestKey:'original_request_001'}};
  const draft=store.save(base.id,base,values,pending),plan=restorePlan(draft,{...base,profileVersion:3,name:'服务器已保存的名字'});
  assert.equal(plan.retry,true);assert.equal(plan.base.profileVersion,2);assert.deepEqual(plan.pending,pending);assert.equal(plan.values.name,values.name);
});
test('会话草稿范围稳定、不同账号和环境隔离，不向前端暴露内部身份',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yzym-humanized-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=await demoRuntime(path.join(dir,'demo.json')),service=createService(config),session=await service.session();
  assert.match(session.draftScope,/^[a-f0-9]{64}$/);assert.deepEqual(await service.session(),session);assert.equal(JSON.stringify(session).includes(config.actorId),false);
  const other={...(await config.runtime.collection('users').where({_id:config.actorId}).get()).data[0],_id:'u_'+'b'.repeat(64),_openid:'demo-other'};
  await config.runtime.db.runTransaction(tx=>tx.collection(config.runtime.tableName('users')).add({data:other}));
  assert.notEqual((await createService({...config,actorId:other._id}).session()).draftScope,session.draftScope);
  assert.notEqual((await createService({...config,runtime:{...config.runtime,environmentId:'other-env'}}).session()).draftScope,session.draftScope);
  const server=createServer(service);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const origin='http://127.0.0.1:'+server.address().port;const root=await fetch(origin),cookie=root.headers.get('set-cookie').split(';')[0];
  for(const file of ['drafts.js','today.js','humanized.css'])assert.equal((await fetch(origin+'/'+file)).status,200);
  const httpSession=await (await fetch(origin+'/api/session',{headers:{cookie}})).json();assert.equal(httpSession.draftScope,session.draftScope);
  const counts=await (await fetch(origin+'/api/manage',{method:'POST',headers:{cookie,origin,'content-type':'application/json','x-csrf-token':httpSession.csrf},body:JSON.stringify({action:'queueCounts'})})).json();assert.equal(counts.counts.photos,0);assert.equal(counts.counts.feedback,0);
});
