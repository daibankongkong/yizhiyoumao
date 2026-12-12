const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function harness(call){const box={module:{exports:{}},require:()=>({call})};vm.runInNewContext(fs.readFileSync('miniprogram/services/ai.js','utf8'),box);return box.module.exports;}
test('识别只发一次云函数请求并传递明确同意，未配置仍可手动核对',async()=>{
 const calls=[],service=harness(async(name,data)=>{calls.push({name,data});return {status:'succeeded'};});
 await service.recognize('session',{externalAiConsent:true});assert.equal(calls.length,1);assert.equal(calls[0].data.action,'analyze');assert.equal(calls[0].data.externalAiConsent,true);
 await service.recognize('session');assert.equal(calls[1].data.externalAiConsent,false);
 const disabled=harness(async()=>{throw {code:'AI_NOT_CONFIGURED'};});assert.equal((await disabled.recognize('session')).status,'not_configured');
 const failed=harness(async()=>{throw {code:'AI_BUSY'};});await assert.rejects(failed.recognize('session'),e=>e.code==='AI_BUSY');
});
