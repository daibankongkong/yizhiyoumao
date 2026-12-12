const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const vm=require('vm');
const crypto=require('crypto');
const policy=require('../cloud-shared/policy');
const collections=require('../cloud-shared/collections');
const functions=require('../miniprogram/config/cloud-functions');
const root=path.resolve(__dirname,'..');
const wxContext={OPENID:'test-openid',APPID:collections.EXPECTED_APP_ID};
const userId='u_'+crypto.createHash('sha256').update(wxContext.APPID+':'+wxContext.OPENID).digest('hex');
function user(role='user',permissions=[]) { return {_id:userId,_openid:wxContext.OPENID,appId:wxContext.APPID,role,permissions,nickname:'测试用户',status:'active',deletedAt:null}; }
function harness(options={}) {
  const store={users:options.user?[options.user]:[],...(options.records||{})},updates=[],queries=[];
  const db={command:{in:values=>({$in:values}),gt:value=>({$gt:value})},serverDate(){return new Date('2026-10-08T12:00:00Z');},collection(physicalName){
    assert.ok(physicalName.startsWith(collections.PREFIX), '必须使用新版集合前缀');
    const name=physicalName.slice(collections.PREFIX.length);
    if(!store[name])store[name]=[];
    function builder(filter={},max=100,order=[]){return {
      where(f){return builder(f,max,order);},limit(n){return builder(filter,n,order);},orderBy(key,direction){return builder(filter,max,[...order,[key,direction]]);},
      async get(){
        queries.push({name,filter});
        const rows=store[name].filter(row=>Object.entries(filter).every(([key,value])=>{
          if(value && Array.isArray(value.$in)) return value.$in.includes(row[key]);
          if(value && value.$gt!==undefined) return row[key]>value.$gt;
          return row[key]===value;
        }));
        for (const [key,direction] of order.slice().reverse()) rows.sort((a,b)=>(a[key]>b[key]?1:a[key]<b[key]?-1:0)*(direction==='desc'?-1:1));
        return {data:rows.slice(0,max)};
      }
    };}
    return {...builder(),async add({data}){if(store[name].some(r=>r._id===data._id))throw new Error('duplicate');store[name].push(data);return {_id:data._id};},doc(id){return {async update({data}){const row=store[name].find(r=>r._id===id);assert.ok(row);Object.assign(row,data);updates.push({name,id,data});}};}};
  }};
  const cloud={DYNAMIC_CURRENT_ENV:'test',init(){},database(){return db;},getWXContext(){return options.context||wxContext;}};
  function load(file,deps){const module={exports:{}};vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,exports:module.exports,require(n){if(n==='crypto')return crypto;if(n in deps)return deps[n];throw new Error('Unexpected require '+n);},process:{env:options.env||{}},console:{error(){}},Date,Number,Object,Array,Promise,Set},{filename:file});return module.exports;}
  const runtime=load(path.join(root,'cloud-shared/runtime.js'),{'wx-server-sdk':cloud,'./policy':policy,'./collections':collections});
  return {store,updates,queries,call(name,event={}){return load(path.join(root,'cloudfunctions',functions[name],'index.js'),{'./lib/runtime':runtime,'./lib/submission-settings':require('../cloud-shared/submission-settings'),'./lib/cat-community-data':require('../cloud-shared/cat-community-data'),'./lib/gateway':require('../cloudfunctions/yzym_aiRecognize/lib/gateway'),'./lib/notification-queue':require('../cloud-shared/notification-queue'),'./lib/storage-ledger':require('../cloud-shared/storage-ledger'),'./lib/storage-maintenance':require('../cloudfunctions/yzym_volunteerGateway/lib/storage-maintenance'),'./lib/photo-reassignment':require('../cloudfunctions/yzym_volunteerGateway/lib/photo-reassignment'),'./lib/content-withdrawals':require('../cloudfunctions/yzym_volunteerGateway/lib/content-withdrawals'),'./lib/records':require('../cloudfunctions/yzym_publicData/lib/records'),'./lib/reviews':require('../cloudfunctions/yzym_volunteerGateway/lib/reviews'),'./lib/roles':require('../cloudfunctions/yzym_volunteerGateway/lib/roles'),'./lib/maintenance':require('../cloudfunctions/yzym_volunteerGateway/lib/maintenance'),'./lib/locations':require('../cloudfunctions/yzym_volunteerGateway/lib/locations'),'./lib/timeline':require('../cloudfunctions/yzym_volunteerGateway/lib/timeline'),'./lib/announcements':require('../cloudfunctions/yzym_volunteerGateway/lib/announcements'),'./lib/announcement-images':require('../cloud-shared/announcement-images'),'./lib/campus-map':require('../cloud-shared/campus-map')}).main(event,{request_id:'test-request'});}};
}
test('首次登录忽略客户端身份、角色、权限，不返回 OPENID',async()=>{
 const h=harness(),r=await h.call('login',{role:'super_volunteer',openid:'other',permissions:['permission.assign']});
 assert.equal(r.ok,true);assert.equal(r.data.role,'user');assert.equal(h.store.users.length,1);assert.equal(h.store.users[0]._id,userId);assert.equal(h.store.users[0]._openid,wxContext.OPENID);assert.ok(!('_openid'in r.data));assert.ok(!('appId'in r.data));
});
test('并发首次登录只创建一个用户',async()=>{const h=harness();const r=await Promise.all([h.call('login'),h.call('login'),h.call('login')]);assert.ok(r.every(v=>v.ok));assert.equal(h.store.users.length,1);assert.equal(h.store.users[0].role,'user');});
test('再次登录不覆盖角色，只更新 lastActiveAt',async()=>{const h=harness({user:user('super_volunteer')});const r=await h.call('login',{role:'user'});assert.equal(r.data.role,'super_volunteer');assert.deepEqual(Object.keys(h.updates[0].data),['lastActiveAt']);});
test('软删除或缺失删除状态的账号不能登录或进入受保护云函数',async()=>{
 for(const deletedAt of [new Date(),undefined]) {
  const h=harness({user:{...user('super_volunteer'),deletedAt}});
  for(const [name,event] of [['login',{}],['volunteerGateway',{action:'capabilities'}],['aiRecognize',{action:'capabilities'}]]) {
   const result=await h.call(name,event);
   assert.equal(result.ok,false,name+' 必须拒绝已删除或状态不完整的账号');
   assert.equal(result.code,'ACCOUNT_UNAVAILABLE');
  }
  assert.equal(h.updates.length,0);
 }
});
test('缺失上下文和错误 AppID 不创建用户',async()=>{for(const o of [{context:{}},{env:{EXPECTED_APP_ID:'other'}}]){const h=harness(o);assert.equal((await h.call('login')).ok,false);assert.equal(h.store.users.length,0);}});
test('停用、未知角色、身份不一致均拒绝受保护操作',async()=>{for(const v of [{status:'suspended'},{role:'unknown'},{_openid:'other'},{appId:'other'}]){const h=harness({user:{...user('super_volunteer'),...v}});assert.equal((await h.call('volunteerGateway',{action:'capabilities'})).ok,false);}});
test('普通用户伪造角色和权限无法进入志愿者中心',async()=>{const h=harness({user:user('user',['announcement.publish'])});assert.equal((await h.call('volunteerGateway',{action:'publishAnnouncement',role:'super_volunteer'})).code,'FORBIDDEN');assert.equal(h.updates.length,0);});
test('志愿者只获得角色内授予权限，不能发布公告',async()=>{const h=harness({user:user('volunteer',['photo.review','announcement.publish'])});assert.equal((await h.call('volunteerGateway',{action:'reviewPhoto'})).code,'INVALID_ARGUMENT');assert.equal((await h.call('volunteerGateway',{action:'publishAnnouncement'})).code,'FORBIDDEN');assert.equal((await h.call('volunteerGateway',{action:'editCat'})).code,'FORBIDDEN');});
test('超级志愿者缺少必要参数时写动作不会更改数据',async()=>{const h=harness({user:user('super_volunteer')});assert.equal((await h.call('volunteerGateway',{action:'assignPermission'})).code,'INVALID_ARGUMENT');assert.equal((await h.call('volunteerGateway',{action:'editCat'})).code,'INVALID_ARGUMENT');assert.equal(h.updates.length,0);});
test('公开接口只返回投稿是否开启，普通志愿者不能读写开关配置', async () => {
  const h = harness({ user: user('volunteer'), records: { announcements: [
    { _id: 'submission_settings', kind: 'submission_settings', status: 'configuration', deletedAt: null, enabled: false, version: 1 }
  ] } });
  const publicStatus = await h.call('publicData', { action: 'submissionAvailability' });
  assert.deepEqual({ ...publicStatus.data }, { enabled: false });
  assert.equal((await h.call('volunteerGateway', { action: 'getSubmissionSettings' })).code, 'FORBIDDEN');
  assert.equal((await h.call('volunteerGateway', { action: 'saveSubmissionSettings', enabled: true, expectedVersion: 1 })).code, 'FORBIDDEN');
  assert.equal((await h.call('publicData', { action: 'announcements' })).data.length, 0);
});
test('公开图鉴排除草稿、删除项并过滤私有字段',async()=>{const base={name:'测试猫',visibility:'published',deletedAt:null,createdBy:'private',privateFileId:'cloud://private',contact:'secret',_openid:'private'};const h=harness({records:{cats:[{...base,_id:'public'},{...base,_id:'draft',visibility:'draft'},{...base,_id:'deleted',deletedAt:new Date()}]}});const r=await h.call('publicData',{action:'cats'});assert.equal(r.data.length,1);for(const f of ['createdBy','privateFileId','contact','_openid'])assert.ok(!(f in r.data[0]));assert.equal((await h.call('publicData',{action:'cat',catId:'draft'})).data,null);});
test('图鉴分页读到第 30 份以后的档案，更新排序字段不会移动分页边界', async () => {
  const cats = Array.from({length:35}, (_, i) => ({
    _id:`cat_${String(i).padStart(2, '0')}`, visibility:'published', deletedAt:null, updatedAt:new Date('2026-10-10')
  }));
  cats.push({ ...cats[0], _id:'cat_draft', visibility:'draft' }, { ...cats[0], _id:'cat_deleted', deletedAt:new Date() });
  const h = harness({ records:{ cats } });
  const first = await h.call('publicData', { action:'cats', paged:true });
  assert.equal(first.ok, true);
  assert.equal(first.data.items.length, 30);
  assert.equal(first.data.nextCursor, 'cat_29');
  cats[34].updatedAt = new Date('2026-11-22');
  const last = await h.call('publicData', { action:'cats', paged:true, cursor:first.data.nextCursor });
  assert.deepEqual(Array.from(last.data.items, cat => cat._id), ['cat_30', 'cat_31', 'cat_32', 'cat_33', 'cat_34']);
  assert.equal(last.data.nextCursor, null);
  assert.equal((await h.call('publicData', { action:'cats', paged:true, cursor:{ $gt:'' } })).code, 'INVALID_ARGUMENT');
  assert.equal((await h.call('publicData', { action:'cats' })).data.length, 30);
});
test('公开接口不接受任意集合读取和查询对象注入',async()=>{const h=harness();assert.equal((await h.call('publicData',{action:'users',collection:'users'})).code,'INVALID_ACTION');assert.equal((await h.call('publicData',{action:'cat',catId:{$ne:null}})).code,'INVALID_ARGUMENT');assert.equal(h.queries.length,0);});
const publishedMap={_id:'map-test',campusId:'main-campus',version:1,widthPx:800,heightPx:800,isCurrent:true,visibility:'published',deletedAt:null,fileId:'cloud://example-env.example-bucket/yzym/public/maps/map-test/v1.jpg'};
test('地图核对底图、猫咪可见性、当前指针与坐标比例',async()=>{
 const h=harness({records:{campus_maps:[publishedMap],cats:[{_id:'public',currentLocationId:'loc-0',visibility:'published',deletedAt:null},{_id:'draft',visibility:'draft',deletedAt:null}],cat_locations:['public','draft','public'].map((catId,i)=>({_id:'loc-'+i,catId,mapId:'map-test',campusId:'main-campus',isCurrent:true,visibility:'published',deletedAt:null,xRatio:i===2?4:.2,yRatio:.8}))}});
 const r=await h.call('publicData',{action:'locations',campusId:'main-campus'});assert.equal(r.data.length,1);assert.equal(r.data[0].catId,'public');assert.equal(r.data[0].cat._id,'public');assert.ok(!('_openid'in r.data[0].cat));
 assert.equal((await h.call('publicData',{action:'locations',campusId:'main-campus',mapId:'old-map'})).data.length,0);
 const missing=harness({records:{cats:h.store.cats,cat_locations:h.store.cat_locations}});assert.equal((await missing.call('publicData',{action:'locations',campusId:'main-campus'})).data.length,0);
});
test('地图批量读取同一底图的公开档案', async () => {
  const cats = Array.from({length:19}, (_, i) => ({ _id:`cat_${i}`, currentLocationId:`loc_${i}`, visibility:'published', deletedAt:null }));
  const cat_locations = cats.map(cat => ({ _id:cat.currentLocationId, catId:cat._id, mapId:'map-test', campusId:'main-campus', isCurrent:true,
    visibility:'published', deletedAt:null, xRatio:.2, yRatio:.8 }));
  const h = harness({ records:{ campus_maps:[publishedMap], cats, cat_locations } });
  const result = await h.call('publicData', { action:'locations', campusId:'main-campus' });
  assert.equal(result.data.length, 19);
  assert.equal(h.queries.filter(query => query.name === 'cats').length, 1);
});
test('公告仅返回发布摘要，无正文和发布人',async()=>{const h=harness({records:{announcements:[{_id:'public',status:'published',deletedAt:null,title:'公告',body:'正文',publisherUserId:'private'},{_id:'draft',status:'draft',deletedAt:null}]}});const r=await h.call('publicData',{action:'announcements'});assert.equal(r.data.length,1);assert.ok(!('body'in r.data[0]));assert.ok(!('publisherUserId'in r.data[0]));});
test('未配置 AI 给空候选，要求人工确认且不写结果',async()=>{const h=harness({user:user()});const r=await h.call('aiRecognize',{action:'capabilities'});assert.equal(r.data.status,'not_configured');assert.equal(r.data.candidates.length,0);assert.equal(r.data.isCat,null);assert.equal(r.data.requiresHumanConfirmation,true);assert.ok(!h.store.ai_results);assert.equal(h.updates.length,0);});
test('AI 拒绝他人会话、过期会话和任意 URL',async()=>{const h=harness({user:user(),records:{upload_sessions:[{_id:'others',ownerUserId:'other',status:'uploaded',deletedAt:null,expiresAt:new Date(Date.now()+100000)},{_id:'expired',ownerUserId:userId,status:'uploaded',deletedAt:null,expiresAt:new Date(0)},{_id:'valid',ownerUserId:userId,status:'uploaded',deletedAt:null,expiresAt:new Date(Date.now()+100000)}]}});assert.equal((await h.call('aiRecognize',{action:'analyze',uploadSessionId:'others'})).code,'UPLOAD_NOT_AVAILABLE');assert.equal((await h.call('aiRecognize',{action:'analyze',uploadSessionId:'expired'})).code,'UPLOAD_EXPIRED');assert.equal((await h.call('aiRecognize',{action:'analyze',url:'https://example.com/cat.jpg'})).code,'INVALID_ARGUMENT');assert.equal((await h.call('aiRecognize',{action:'analyze',uploadSessionId:'valid'})).code,'AI_NOT_CONFIGURED');assert.equal(h.updates.length,0);});
