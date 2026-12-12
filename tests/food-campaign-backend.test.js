const test=require('node:test'),assert=require('node:assert/strict');
const {createFoodCampaign}=require('../cloud-shared/food-campaign');
const model=require('../cloud-shared/food-campaign-data'),policy=require('../cloud-shared/policy');
function harness(){
 const state={users:{v:{_id:'v',_openid:'open',appId:'app',role:'volunteer',permissions:[],status:'active',deletedAt:null}},announcements:{},review_logs:{}};
 const table=name=>({doc:id=>({async get(){if(!state[name][id])throw{errMsg:'document with _id '+id+' does not exist'};return{data:state[name][id]};},async set({data}){state[name][id]=structuredClone(data);}})});
 const rt={policy,tableName:n=>n,fault:(code,message)=>Object.assign(Error(message),{businessCode:code}),collection:name=>({where:filter=>({limit:()=>({async get(){return{data:Object.entries(state[name]).map(([id,row])=>({...row,_id:id})).filter(row=>Object.entries(filter).every(([k,v])=>row[k]===v))};}})})}),db:{runTransaction:fn=>fn({collection:table})}};
 const auth={user:{_id:'v',role:'volunteer'},identity:{userId:'v',openid:'open',appid:'app'}};
 return{state,auth,api:createFoodCampaign(rt),event:(content=model.defaults(),expectedVersion=0,requestKey='request_0001')=>({content,expectedVersion,requestKey,safetyConfirmed:true})};
}
test('普通志愿者和超级志愿者均可编辑，缺省配置安全，公开响应剔除身份与审计字段',async()=>{
 for(const role of ['volunteer','super_volunteer']){const h=harness();h.state.users.v.role=role;const initial=await h.api.editor(h.auth);assert.equal(initial.version,0);assert.equal(initial.effectivePhase,'preparing');
 const result=await h.api.save(h.event({...model.defaults(),title:'校园猫咪征集',privateOwner:'secret',version:99}),h.auth);assert.equal(result.version,1);const pub=await h.api.read();assert.equal(pub.content.title,'校园猫咪征集');assert.equal(pub.updatedBy,undefined);assert.equal(pub.content.privateOwner,undefined);assert.equal(pub.content.version,undefined);assert.equal(pub.rewardSystemEnabled,false);assert.equal(h.state.announcements.food_campaign.status,'configuration');assert.equal(Object.values(h.state.review_logs)[0].actorUserId,'v');}
});
test('事务内重新核对角色、停用、删除和微信身份，撤权后的旧授权不能读取编辑器或保存',async()=>{
 for(const patch of [{role:'user'},{status:'disabled'},{deletedAt:'now'},{_openid:'other'},{appId:'other'},{_id:'another'}]){const h=harness();Object.assign(h.state.users.v,patch);await assert.rejects(h.api.editor(h.auth));await assert.rejects(h.api.save(h.event(),h.auth));assert.equal(Object.keys(h.state.announcements).length,0);assert.equal(Object.keys(h.state.review_logs).length,0);}
});
test('旧版本不覆盖他人修改；相同请求幂等重试不重复保存或审计',async()=>{
 const h=harness(),first=h.event({...model.defaults(),title:'第一版'});await h.api.save(first,h.auth);const replay=await h.api.save(first,h.auth);assert.equal(replay.replayed,true);assert.equal(replay.version,1);assert.equal(Object.keys(h.state.review_logs).length,1);
 await assert.rejects(h.api.save(h.event({...model.defaults(),title:'旧版本'},0,'request_0002'),h.auth),e=>e.businessCode==='CONFLICT');
 await h.api.save(h.event({...model.defaults(),title:'第二版'},1,'request_0003'),h.auth);const late=await h.api.save(first,h.auth);assert.equal(late.content.title,'第二版');assert.equal(late.version,2);assert.equal(Object.keys(h.state.review_logs).length,2);
 await assert.rejects(h.api.save(h.event({...model.defaults(),title:'复用错误'},0,'request_0001'),h.auth),e=>e.businessCode==='REQUEST_KEY_REUSED');
});
test('保存前校验版本、公开确认、请求编号、日期、规则和计划份数，拒绝伪造开启发奖字段',async()=>{
 const h=harness();for(const patch of [{expectedVersion:-1},{safetyConfirmed:false},{requestKey:'bad'}])await assert.rejects(h.api.save({...h.event(),...patch},h.auth));
 for(const patch of [{phase:'ready'},{phase:'open'},{entryVisible:'true'},{total:1.5},{total:-1},{total:1000001},{startDate:'2026-02-30'},{startDate:'2026-11-01',endDate:'2026-10-28'},{rules:[]},{rules:[{title:'',body:'有内容'}]},{title:'\u0000'}])await assert.rejects(h.api.save(h.event({...model.defaults(),...patch}),h.auth));
 const r=await h.api.save(h.event({...model.defaults(),rewardSystemEnabled:true,claimCode:'unsafe'}),h.auth);assert.equal(r.rewardSystemEnabled,false);assert.equal(r.content.claimCode,undefined);
});
test('活动按北京时间整天边界自动开始结束，暂停优先；计划0和未知数量区分',()=>{
 const c={...model.defaults(),phase:'open',startDate:'2026-10-28',endDate:'2026-10-29',rewardSpec:'规格',total:50,eligibility:'现场核对',pickup:'校内指定地点'};assert.doesNotThrow(()=>model.validate(c));
 assert.equal(model.effectivePhase(c,Date.parse('2026-10-27T15:59:59Z')),'scheduled');assert.equal(model.effectivePhase(c,Date.parse('2026-10-27T16:00:00Z')),'open');assert.equal(model.effectivePhase(c,Date.parse('2026-10-29T15:59:59Z')),'open');assert.equal(model.effectivePhase(c,Date.parse('2026-10-29T16:00:00Z')),'ended');assert.equal(model.effectivePhase({...c,phase:'paused'},Date.now()),'paused');
 assert.equal(model.validate({...model.defaults(),total:0}).total,0);assert.equal(model.validate(model.defaults()).total,null);
});
test('被其他记录占用的配置编号不被覆盖，数据库错误不降级为首次配置',async()=>{
 const h=harness();h.state.announcements.food_campaign={kind:'unrelated',version:0};await assert.rejects(h.api.editor(h.auth),e=>e.businessCode==='CONFLICT');await assert.rejects(h.api.save(h.event(),h.auth),e=>e.businessCode==='CONFLICT');assert.equal(h.state.announcements.food_campaign.kind,'unrelated');
});
