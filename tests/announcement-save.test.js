const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const payload={id:'ann_test',expectedVersion:1,title:'修订',body:'正文',category:'重要通知',summary:'',isPinned:false,safetyConfirmed:true,reason:'核对',photos:[],requestKey:'edit_request_001'};
const receipt={id:payload.id,status:'published',title:payload.title,imageCount:0,publishVersion:2,reviewLogId:'annm_'+'a'.repeat(64)};
const confirmed={...receipt,verified:true,latestVersion:2,latestStatus:'published',latestChanged:false};
function harness(responses){let calls=[],profiles=0;const cloud={async call(name,data){calls.push({name,data:structuredClone(data)});const response=responses.shift();if(response instanceof Error)throw response;return response;}};
  const module={exports:{}};vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/announcement-save'),'utf8'),{module,require:name=>name==='./cloud'?cloud:{ensureProfile:async()=>{profiles++;}}});return{api:module.exports,calls,profiles:()=>profiles};}
test('编辑成功须再读匹配审计才返回，核验沿用原提交编号与内容',async()=>{
  const h=harness([receipt,confirmed]),result=await h.api.save(payload);assert.equal(result.verified,true);assert.equal(h.calls.length,2);assert.equal(h.calls[0].data.action,'editAnnouncement');assert.equal(h.calls[1].data.action,'confirmAnnouncementEdit');assert.equal(h.calls[1].data.reviewLogId,receipt.reviewLogId);assert.equal(h.calls[1].data.requestKey,payload.requestKey);assert.equal(h.calls[1].data.body,payload.body);assert.equal(h.profiles(),2);
});
test('无效写回执不能显示成功或发送无依据的回执编号',async()=>{
  for(const bad of [undefined,{...receipt,id:'other'},{...receipt,publishVersion:1},{...receipt,reviewLogId:'bad'}]){const h=harness([bad]);await assert.rejects(h.api.save(payload),e=>e.code==='SAVE_VERIFICATION_PENDING');assert.equal(h.calls.length,1);}
});
test('写回应丢失或读取失败保留待核验状态，下一次只读核验不重复写入',async()=>{
  for(const err of [new Error('network'),Object.assign(new Error('timeout'),{code:'ETIMEDOUT'}),Object.assign(new Error('unknown result'),{code:'INTERNAL_ERROR'})]){const h=harness([err,confirmed]);await assert.rejects(h.api.save(payload),e=>e.code==='SAVE_VERIFICATION_PENDING');assert.equal((await h.api.confirm(payload)).verified,true);assert.equal(h.calls[1].data.action,'confirmAnnouncementEdit');}
  const h=harness([receipt,Object.assign(new Error('read failed'),{requestId:'req_123'})]);await assert.rejects(h.api.save(payload),e=>e.code==='SAVE_VERIFICATION_PENDING'&&e.requestId==='req_123');
});
test('缺失审计返回未确认，错误版本/未核验回执仍不能显示成功',async()=>{
  const h=harness([Object.assign(new Error('missing'),{code:'SAVE_NOT_CONFIRMED'})]);await assert.rejects(h.api.confirm(payload),e=>e.code==='SAVE_NOT_CONFIRMED');
  for(const bad of [{...confirmed,verified:false},{...confirmed,latestVersion:1},{...confirmed,publishVersion:3},{...confirmed,latestStatus:'unknown'}])await assert.rejects(harness([bad]).api.confirm(payload),e=>e.code==='SAVE_VERIFICATION_PENDING');
});
test('明确拒绝写入及撤权不伪装为网络待核验，读回最新撤回状态可保留',async()=>{
  for(const code of ['FORBIDDEN','NO_CHANGE','VERSION_CONFLICT','UPLOAD_EXPIRED'])await assert.rejects(harness([Object.assign(new Error(code),{code})]).api.save(payload),e=>e.code===code);
  await assert.rejects(harness([receipt,Object.assign(new Error('revoked'),{code:'FORBIDDEN'})]).api.save(payload),e=>e.code==='FORBIDDEN');
  const r=await harness([{...confirmed,latestStatus:'withdrawn',latestVersion:3,latestChanged:true}]).api.confirm(payload);assert.equal(r.latestStatus,'withdrawn');
});
