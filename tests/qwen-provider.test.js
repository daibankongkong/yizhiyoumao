const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {analyze,ENDPOINT}=require('../cloudfunctions/yzym_aiRecognize/lib/provider');
function transport({status=200,body='{}',timeout=false,chunkBytes=0}={}){
 const calls=[];
 const request=(url,options,callback)=>{
  const req=new EventEmitter();req.destroy=()=>{};req.end=payload=>{calls.push({url,options,payload});queueMicrotask(()=>{if(timeout){req.emit('timeout');return;}const res=new EventEmitter();res.statusCode=status;res.resume=()=>{};res.destroy=()=>{};callback(res);if(status===200){res.emit('data',chunkBytes?Buffer.alloc(chunkBytes):Buffer.from(body));res.emit('end');}});};return req;
 };return {calls,request};
}
const args={key:'synthetic-key-for-test',model:'qwen3.8-max',images:['data:image/jpeg;base64,YQ==','data:image/jpeg;base64,Yg==']};
test('千问请求固定官方 HTTPS 地址、JSON输出和非思考模式，图片只来自服务端数据',async()=>{
 const h=transport({body:JSON.stringify({choices:[{message:{content:'{"isCat":true,"candidates":[]}'}}]})});
 assert.equal((await analyze(args,h.request)).isCat,true);assert.equal(h.calls.length,1);const call=h.calls[0],body=JSON.parse(call.payload);assert.equal(call.url,ENDPOINT);assert.equal(body.model,'qwen3.8-max');assert.equal(body.enable_thinking,false);assert.equal(body.response_format.type,'json_object');assert.equal(body.max_tokens,600);assert.equal(call.options.headers.Authorization,'Bearer '+args.key);
 assert.deepEqual(body.messages[0].content.filter(c=>c.type==='image_url').map(c=>c.image_url.url),[args.images[1],args.images[0]]);assert.equal(body.messages[0].content.filter(c=>c.type==='text').at(-1).text,'TARGET：只识别这张照片中的猫，参照上面的R编号。');
});
test('供应商鉴权、限流、超时、损坏及过大响应均脱敏，不泄露密钥或原始错误',async()=>{
 for(const [setup,code] of [[{status:401},'AI_AUTH_ERROR'],[{status:429},'AI_BUSY'],[{status:500},'AI_UNAVAILABLE'],[{timeout:true},'AI_TIMEOUT'],[{body:'private-provider-error-raw'},'AI_BAD_RESPONSE'],[{chunkBytes:524289},'AI_BAD_RESPONSE']]){
  const h=transport(setup);await assert.rejects(analyze(args,h.request),error=>{assert.equal(error.businessCode,code);assert.ok(!error.message.includes(args.key));assert.ok(!error.message.includes('private-provider-error-raw'));return true;});
 }
 await assert.rejects(analyze(args,()=>{throw new Error('synthetic-key-for-test');}),error=>error.businessCode==='AI_UNAVAILABLE'&&!error.message.includes(args.key));
});
test('过大出站包在发起供应商连接之前被拒绝',async()=>{
 let calls=0;await assert.rejects(analyze({...args,images:['x'.repeat(8*1024*1024)]},()=>{calls++;}),{businessCode:'AI_IMAGE_INVALID'});assert.equal(calls,0);
});
test('供应商等待受云函数剩余执行预算限制，且不能突破35秒上限',async()=>{
 for(const [budget,expected] of [[2000,2000],[99999,35000],[0,1000]]){
  const h=transport({timeout:true});await assert.rejects(analyze({...args,timeoutMs:budget},h.request),{businessCode:'AI_TIMEOUT'});assert.equal(h.calls[0].options.timeout,expected);
 }
});
test('不同目标照片保留完全相同的公开图库前缀，R编号仍对应原参考顺序',async()=>{
 const h=transport({body:JSON.stringify({choices:[{message:{content:'{"isCat":null,"candidates":[]}'},finish_reason:'stop'}]})});
 const refs=['data:image/jpeg;base64,cjE=','data:image/jpeg;base64,cjI='];
 await analyze({...args,images:['target-a',...refs]},h.request);
 await analyze({...args,images:['target-b',...refs]},h.request);
 const first=JSON.parse(h.calls[0].payload).messages[0].content,second=JSON.parse(h.calls[1].payload).messages[0].content;
 assert.deepEqual(first.slice(0,-1),second.slice(0,-1));
 assert.deepEqual(first.filter(c=>c.type==='image_url').map(c=>c.image_url.url),[...refs,'target-a']);
 assert.deepEqual(first.filter(c=>c.type==='text').slice(1,3).map(c=>c.text),['R1','R2']);
});
test('截断或被过滤的响应不能当成完整识别结果',async()=>{
 for(const finish_reason of ['length','content_filter']){
  const h=transport({body:JSON.stringify({choices:[{finish_reason,message:{content:'{"isCat":true,"candidates":[]}'}}]})});
  await assert.rejects(analyze(args,h.request),{businessCode:'AI_BAD_RESPONSE'});
 }
});
