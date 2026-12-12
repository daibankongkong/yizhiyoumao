const test=require('node:test');const assert=require('node:assert/strict');const {createSiteInformation}=require('../cloud-shared/site-information');const policy=require('../cloud-shared/policy');
function harness(){const state={users:{admin:{_id:'admin',_openid:'open',appId:'app',role:'super_volunteer',status:'active',deletedAt:null}},announcements:{},review_logs:{}};const table=name=>({doc:id=>({async get(){if(!state[name][id])throw {errMsg:'document with _id '+id+' does not exist'};return {data:state[name][id]};},async set({data}){state[name][id]=data;}})});const rt={policy,tableName:n=>n,fault:(code,msg)=>Object.assign(Error(msg),{businessCode:code}),collection:name=>({where:filter=>({limit:()=>({async get(){return {data:Object.entries(state[name]).map(([id,row])=>({...row,_id:id})).filter(row=>Object.entries(filter).every(([k,v])=>row[k]===v))};}})})}),db:{runTransaction:fn=>fn({collection:table})}};return {state,api:createSiteInformation(rt),auth:{user:{_id:'admin'},identity:{userId:'admin',openid:'open',appid:'app'}}};}
test('公开信息白名单不暴露操作人或其他公告字段，初始返回空配置',async()=>{const h=harness();assert.equal((await h.api.read()).version,0);assert.equal((await h.api.read()).content.qrImage,'');await h.api.save({expectedVersion:0,content:{developers:'小猫',supportRecords:'2026.10.24 匿名 6元',privateOwner:'secret'}},h.auth);const r=await h.api.read();assert.equal(r.content.developers,'小猫');assert.equal(r.content.privateOwner,undefined);assert.equal(r.content.supportRecords,'2026.10.24 匿名 6元');assert.equal(h.state.announcements.site_information.status,'configuration');assert.equal(h.state.review_logs.site_info_1.action,'site_information_update');});
test('后台事务核对角色与身份，普通志愿者/撤权/跨身份不能保存',async()=>{for(const patch of [{role:'volunteer'},{role:'user'},{status:'disabled'},{deletedAt:'now'},{_openid:'other'},{appId:'other'}]){const h=harness();Object.assign(h.state.users.admin,patch);await assert.rejects(h.api.save({expectedVersion:0,content:{}},h.auth));assert.equal(Object.keys(h.state.announcements).length,0);}});
test('并发旧版本拒绝覆盖；重复请求不重复写入审计',async()=>{const h=harness();await h.api.save({expectedVersion:0,content:{developers:'第一版'}},h.auth);await assert.rejects(h.api.save({expectedVersion:0,content:{developers:'过期'}},h.auth),e=>e.businessCode==='CONFLICT');assert.equal((await h.api.read()).content.developers,'第一版');assert.equal(Object.keys(h.state.review_logs).length,1);});
test('拒绝非法链接、控制字符、超长文字及伪造收款码，不发布任意远程图片地址',()=>{const h=harness();for(const p of [{sourceUrl:'javascript:alert(1)'},{sourceUrl:'https://user:pw@example.com'},{developers:'a'.repeat(2001)},{supportText:'\u0000'},{qrImage:'https://example.com/pay.png'},{qrImage:'data:image/svg+xml;base64,AAAA'},{qrImage:'data:image/png;base64,YQ=='},{qrImage:'x'.repeat(210001)}])assert.throws(()=>h.api.fields(p));const bytes=Buffer.from([137,80,78,71,13,10,26,10]);assert.equal(h.api.fields({qrImage:'data:image/png;base64,'+bytes.toString('base64')}).qrImage.startsWith('data:image/png'),true);});

test('按页面读取不携带其他页面信息，收款码只在显式读取qr时返回',async()=>{const h=harness();const qr='data:image/png;base64,'+Buffer.from([137,80,78,71,13,10,26,10]).toString('base64');await h.api.save({expectedVersion:0,content:{developers:'开发者',supportText:'说明',qrImage:qr}},h.auth);const team=await h.api.read('team'),support=await h.api.read('support'),image=await h.api.read('qr');assert.equal(team.content.developers,'开发者');assert.equal(team.content.qrImage,undefined);assert.equal(team.content.supportText,undefined);assert.equal(support.content.qrImage,undefined);assert.equal(support.content.hasQr,true);assert.equal(image.content.qrImage,qr);assert.equal(image.content.developers,undefined);await assert.rejects(h.api.read('unknown'));});
test('分区保存保留另一区内容及收款码，返回数据也不串区',async()=>{const h=harness();const qr='data:image/png;base64,'+Buffer.from([137,80,78,71,13,10,26,10]).toString('base64');await h.api.save({expectedVersion:0,content:{developers:'原开发',supportText:'原说明',qrImage:qr}},h.auth);const result=await h.api.save({section:'team',expectedVersion:1,content:{developers:'新开发',qrImage:'',supportText:'不应覆盖',releaseItems:[{version:'1.2.0',date:'2026-10-24',changes:['更顺手']}] }},h.auth);assert.equal(result.content.qrImage,undefined);const support=await h.api.read('support');assert.equal(support.content.supportText,'原说明');assert.equal((await h.api.read('qr')).content.qrImage,qr);await h.api.save({section:'support',expectedVersion:2,content:{supportItems:[{date:'2026-10-24',nickname:'匿名',amountCents:666}],supportLegacyLines:['旧记录尚待核对']}},h.auth);const all=await h.api.read();assert.equal(all.content.developers,'新开发');assert.equal(all.content.releaseItems[0].version,'1.2.0');assert.equal(all.content.supportItems[0].amountCents,666);assert.match(all.content.supportRecords,/旧记录尚待核对/);});


test('投喂默认关闭，公开读取屏蔽旧内容和投喂码，编辑端仍保留原资料', async () => {
  const h = harness();
  const qr = 'data:image/png;base64,' + Buffer.from([137,80,78,71,13,10,26,10]).toString('base64');
  await h.api.save({ expectedVersion: 0, content: { developers: '开发者', supportText: '原说明', supportRecords: '原记录', qrImage: qr } }, h.auth);
  const settings = await h.api.readPublic('supportSettings');
  assert.deepEqual(settings.content, { supportEnabled: false });
  assert.equal((await h.api.readPublic('support')).content.supportText, '');
  assert.equal((await h.api.readPublic('support')).content.hasQr, false);
  assert.equal((await h.api.readPublic('qr')).content.qrImage, '');
  assert.equal((await h.api.readPublic()).content.qrImage, '');
  assert.equal((await h.api.readPublic('team')).content.developers, '开发者');
  const auth = { user: h.state.users.admin };
  assert.equal((await h.api.editor(auth, 'support')).content.supportText, '原说明');
  assert.equal((await h.api.editor(auth, 'qr')).content.qrImage, qr);
});

test('投喂开关分区只修改开关，开启关闭后原资料完整保留，旧版本不能覆盖', async () => {
  const h = harness();
  await h.api.save({ expectedVersion: 0, content: { developers: '开发者', supportText: '原说明', supportItems: [{date:'2026-11-26',nickname:'匿名',amountCents:666}] } }, h.auth);
  const before = (await h.api.read()).content;
  const saved = await h.api.save({ section: 'supportSettings', expectedVersion: 1, content: { supportEnabled: true, supportText: '意外覆盖' } }, h.auth);
  assert.deepEqual(saved.content, { supportEnabled: true });
  assert.equal((await h.api.readPublic('support')).content.supportText, '原说明');
  await assert.rejects(h.api.save({ section: 'supportSettings', expectedVersion: 1, content: { supportEnabled: false } }, h.auth), { businessCode: 'CONFLICT' });
  await h.api.save({ section: 'support', expectedVersion: 2, content: { supportText: '新说明' } }, h.auth);
  assert.equal((await h.api.readPublic('supportSettings')).content.supportEnabled, true);
  await h.api.save({ section: 'supportSettings', expectedVersion: 3, content: { supportEnabled: false } }, h.auth);
  const after = (await h.api.read()).content;
  assert.deepEqual(after, { ...before, supportText: '新说明' });
  assert.equal(Object.keys(h.state.review_logs).length, 4);
});

test('投喂开关拒绝非布尔值和普通志愿者操作，旧客户端保存保留已开启状态', async () => {
  const h = harness();
  for (const value of ['true', 1, null, undefined]) {
    await assert.rejects(h.api.save({ section: 'supportSettings', expectedVersion: 0, content: { supportEnabled: value } }, h.auth));
  }
  h.state.users.admin.role = 'volunteer';
  await assert.rejects(h.api.save({ section: 'supportSettings', expectedVersion: 0, content: { supportEnabled: true } }, h.auth), { businessCode: 'FORBIDDEN' });
  await assert.rejects(h.api.editor({ user: h.state.users.admin }, 'qr'), { businessCode: 'FORBIDDEN' });
  h.state.users.admin.role = 'super_volunteer';
  await h.api.save({ section: 'supportSettings', expectedVersion: 0, content: { supportEnabled: true } }, h.auth);
  await h.api.save({ expectedVersion: 1, content: { developers: '旧客户端更新' } }, h.auth);
  assert.equal((await h.api.readPublic('supportSettings')).content.supportEnabled, true);
});
