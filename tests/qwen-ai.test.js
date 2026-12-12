const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createAi}=require('../cloudfunctions/yzym_aiRecognize/lib/gateway');
const policy=require('../cloud-shared/policy');
const {PNG}=require('../cloudfunctions/yzym_aiRecognize/node_modules/pngjs');
const jpeg=require('../cloudfunctions/yzym_aiRecognize/node_modules/jpeg-js');
const {thumbnail}=require('../cloudfunctions/yzym_aiRecognize/lib/thumbnail');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const owner='u_'+'a'.repeat(64),root='cloud://example-env.example-bucket/yzym/';
const privateBytes=Buffer.from('synthetic sealed bytes'),sealed=root+'sealed/'+owner+'/us_'+'b'.repeat(64)+'/'+'c'.repeat(32)+'.png';
function harness(options={}) {
 const store={users:[{_id:owner,_openid:'test-owner',appId:'test-app',role:'user',status:'active',deletedAt:null}],upload_sessions:[{_id:'session',ownerUserId:owner,status:'uploaded',deletedAt:null,expiresAt:new Date(Date.now()+3600000),sealedFileId:sealed,contentHash:hash(privateBytes)}],cats:[{_id:'cat-one',name:'橘子',visibility:'published',deletedAt:null,coverPhotoId:'photo-one',coverFileId:root+'public/cats/cat-one/photo-one/'+'d'.repeat(32)+'.jpg'}],cat_photos:[{_id:'photo-one',catId:'cat-one',status:'approved',deletedAt:null,publicFileId:root+'public/cats/cat-one/photo-one/'+'d'.repeat(32)+'.jpg',reviewVersion:1}],ai_results:[]};
 const calls=[],downloads=[],queries=[];let transactions=0;let txTail=Promise.resolve(),clock=Date.now();
 let transactionInFlight=0;
 const transactionalCollection=(name,state)=>{const base=collection(name,state);return {...base,doc:id=>{const document=base.doc(id);return Object.fromEntries(Object.entries(document).map(([method,fn])=>[method,async(...args)=>{if(options.strictTransaction && transactionInFlight)throw new Error('ResourceUnavailable.TransactionBusy');transactionInFlight++;try{await new Promise(resolve=>setImmediate(resolve));return await fn(...args);}finally{transactionInFlight--;}}]));}};};
 const fault=(code,message)=>Object.assign(new Error(message),{businessCode:code});
 function collection(name,state=store) {
  const records=()=>state[name]||(state[name]=[]);
  function query(filter={},max=100,sort){return {where:f=>query(f,max,sort),orderBy:(field,direction)=>query(filter,max,{field,direction}),limit:n=>query(filter,n,sort),async get(){queries.push({name,filter});const rows=records().filter(row=>Object.entries(filter).every(([k,v])=>v&&v.$in?v.$in.includes(row[k]):v&&v.$gt!==undefined?row[k]>v.$gt:row[k]===v));if(sort)rows.sort((a,b)=>(a[sort.field]<b[sort.field]?-1:a[sort.field]>b[sort.field]?1:0)*(sort.direction==='desc'?-1:1));return {data:structuredClone(rows.slice(0,max))};}};}
  return {...query(),doc:id=>({async get(){return {data:structuredClone(records().find(r=>r._id===id)||null)};},async update({data}){Object.assign(records().find(r=>r._id===id),structuredClone(data));},async set({data}){const record={...structuredClone(data),_id:id},index=records().findIndex(r=>r._id===id);if(index<0)records().push(record);else records()[index]=record;}})};
 }
 const runtime={collection,tableName:name=>name,db:{command:{in:values=>({$in:values}),gt:value=>({$gt:value})},serverDate:()=>new Date(clock),runTransaction:fn=>{transactions++;const call=txTail.then(async()=>{const staged=structuredClone(store),result=await fn({collection:name=>transactionalCollection(name,staged)});for(const name of Object.keys(store))delete store[name];Object.assign(store,staged);return result;});txTail=call.catch(()=>{});return call;}},fault,policy,requirePermission(user,p){if(!policy.can(user,p))throw fault('FORBIDDEN','无权限');},async currentUser(){const user=structuredClone(store.users[0]);if(!policy.validUser(user)||user.deletedAt!==null)throw fault('ACCOUNT_UNAVAILABLE','账号不可用');return {user};}};
 const gateway=createAi(runtime,{env:{AI_ENABLED:'true',DASHSCOPE_API_KEY:'synthetic-test-key',...(options.env||{})},now:()=>clock,embed:options.embed,download:async id=>{downloads.push(id);if(options.downloadHook)await options.downloadHook(store);return id===sealed?(options.privateBytes||privateBytes):Buffer.from('public synthetic reference');},thumbnail:()=> 'data:image/jpeg;base64,c3ludGhldGlj',analyze:async value=>{calls.push(value);if(options.analyze)return options.analyze(value,store);return {isCat:true,quality:'clear',coatColors:['橘色'],features:['额头花纹相近'],candidates:[{reference:'R1',score:.7,identityEvidence:'distinctive',conflicts:[],reasons:['鼻侧白斑边界一致']},{reference:'R99',score:1,reasons:['伪造']},{reference:'R1',score:.9,reasons:['重复']},{reference:'https://example.com',score:1}]};}});
 return {store,calls,downloads,queries,transactions:()=>transactions,advance:ms=>{clock+=ms;},call:(event={})=>gateway.handle({action:'analyze',uploadSessionId:'session',externalAiConsent:true,...event})};
}
const code=businessCode=>({businessCode});
test('千问仅在云端启用且配置密钥后提供能力，不外发或写入未配置请求',async()=>{
 for(const env of [{AI_ENABLED:'false'},{DASHSCOPE_API_KEY:''},{AI_MODEL:'unknown'}]){
  const h=harness({env}),cap=await h.call({action:'capabilities'});assert.equal(cap.configured,false);assert.equal(cap.status,'not_configured');assert.equal(cap.candidates.length,0);await assert.rejects(h.call(),code('AI_NOT_CONFIGURED'));assert.equal(h.calls.length,0);assert.equal(h.downloads.length,0);assert.equal(h.store.users[0].aiUsageCount,undefined);
 }
 const h=harness(),cap=await h.call({action:'capabilities'});assert.equal(cap.modelVersion,'qwen3.8-flash');assert.equal(cap.requiresHumanConfirmation,true);assert.ok(!JSON.stringify(cap).includes('synthetic-test-key'));
});
test('识猫需要明确同意及本人的有效上传会话，拒绝客户端 URL 和任意未封存对象',async()=>{
 const h=harness();await assert.rejects(h.call({externalAiConsent:false}),code('AI_CONSENT_REQUIRED'));
 await assert.rejects(h.call({uploadSessionId:undefined,url:'https://example.com/cat.jpg'}),code('INVALID_ARGUMENT'));
 h.store.upload_sessions[0].ownerUserId='other';await assert.rejects(h.call(),code('UPLOAD_NOT_AVAILABLE'));
 h.store.upload_sessions[0].ownerUserId=owner;h.store.upload_sessions[0].expiresAt=new Date(0);await assert.rejects(h.call(),code('UPLOAD_EXPIRED'));
 h.store.upload_sessions[0].expiresAt=new Date(Date.now()+100000);h.store.upload_sessions[0].sealedFileId=root+'pending/unsafe.upload';await assert.rejects(h.call(),code('AI_IMAGE_INVALID'));
 assert.equal(h.calls.length,0);assert.equal(h.downloads.length,0);
});
test('只比对正式审核封面，模型只能返回白名单候选，缓存不重复花费或外发',async()=>{
 const h=harness();h.store.cats.push({_id:'draft',visibility:'draft',deletedAt:null},{_id:'broken',visibility:'published',deletedAt:null,coverPhotoId:'photo-one',coverFileId:h.store.cats[0].coverFileId});
 const first=await h.call();assert.equal(first.candidates.length,1);assert.equal(first.candidates[0].catId,'cat-one');assert.equal(first.candidates[0].name,'橘子');assert.equal(first.referenceCount,1);assert.equal(first.requiresHumanConfirmation,true);assert.equal(h.calls.length,1);assert.equal(h.downloads.length,2);
 const outbound=h.calls[0];assert.equal(outbound.images.length,2);assert.ok(!JSON.stringify(outbound.images).includes(owner));assert.ok(!JSON.stringify(outbound.images).includes('cat-one'));
 const second=await h.call();assert.equal(second.cached,true);assert.equal(h.calls.length,1);assert.equal(h.downloads.length,2);assert.equal(h.store.users[0].aiUsageCount,1);assert.equal(h.store.upload_sessions[0].aiAttemptCount,1);
 assert.equal(h.store.cat_photos[0].status,'approved');assert.equal(h.store.upload_sessions[0].status,'uploaded');assert.equal(h.store.cats[0].name,'橘子');assert.equal(h.store.ai_results.length,1);
 const saved=JSON.stringify(h.store.ai_results);assert.ok(!saved.includes('synthetic-test-key'));assert.ok(!saved.includes('data:image'));assert.ok(!saved.includes('cloud://'));assert.equal(h.store.ai_results[0].selectedCatId,null);
});
test('撤回参考档案、替换私有照片和撤销账号，均不再返回旧识别结果',async()=>{
 const replaced=harness({privateBytes:Buffer.from('tampered')});await assert.rejects(replaced.call(),code('AI_IMAGE_INVALID'));assert.equal(replaced.calls.length,0);
 const before=harness({downloadHook:state=>{state.cat_photos[0].status='rejected';}});await assert.rejects(before.call(),code('AI_REFERENCE_CHANGED'));assert.equal(before.calls.length,0);
 for(const mutation of [state=>{state.cats[0].visibility='draft';},state=>{state.upload_sessions[0].status='consumed';},state=>{state.users[0].status='disabled';}]){
  const h=harness({analyze:async(_,store)=>{mutation(store);return {isCat:true,candidates:[{reference:'R1',score:1}]};}});await assert.rejects(h.call());assert.equal(h.store.ai_results.length,0);assert.equal(h.store.upload_sessions[0].aiLeaseToken,'');
 }
 const cached=harness();await cached.call();cached.store.cats[0].visibility='draft';await assert.rejects(cached.call(),code('AI_NO_REFERENCES'));assert.equal(cached.calls.length,1);
});
test('并发识别只产生一次供应商调用；服务故障可重试一次，随后限次并保留手动流程',async()=>{
 let finish;const pending=new Promise(resolve=>{finish=resolve;}),h=harness({analyze:()=>pending});const first=h.call();await new Promise(resolve=>setImmediate(resolve));await assert.rejects(h.call(),code('AI_BUSY'));assert.equal(h.calls.length,1);finish({isCat:true,candidates:[]});await first;
 const failed=harness({analyze:async()=>{throw Object.assign(new Error('模拟供应商故障'),{businessCode:'AI_UNAVAILABLE'});}});
 for(let i=0;i<2;i++){await assert.rejects(failed.call(),code('AI_UNAVAILABLE'));assert.equal(failed.store.upload_sessions[0].aiLeaseToken,'');}
 await assert.rejects(failed.call(),code('AI_SESSION_LIMIT'));assert.equal(failed.calls.length,2);assert.equal(failed.store.upload_sessions[0].status,'uploaded');
 const daily=harness({env:{AI_DAILY_LIMIT:'1'}});daily.store.users[0].aiUsageDay=new Date(Date.now()+8*3600000).toISOString().slice(0,10);daily.store.users[0].aiUsageCount=1;await assert.rejects(daily.call(),code('AI_DAILY_LIMIT'));assert.equal(daily.calls.length,0);
});
test('缺少已审核参考照片时不伪造匹配，即使公开档案超过20条',async()=>{
 const missing=harness();missing.store.cat_photos=[];await assert.rejects(missing.call(),code('AI_NO_REFERENCES'));assert.equal(missing.calls.length,0);
 const many=harness();many.store.cats=Array.from({length:21},(_,i)=>({_id:'cat'+i,visibility:'published',deletedAt:null}));await assert.rejects(many.call(),code('AI_NO_REFERENCES'));assert.equal(many.calls.length,0);
});
test('非猫和不可信字段不给候选，模型输出不能创建档案或改变身份',async()=>{
 const h=harness({analyze:async()=>({isCat:false,features:['<script>bad</script>','电话' + '138' + '0'.repeat(8),'尾巴较长'],candidates:[{reference:'R1',score:1}],newCat:{name:'伪造'}})});
 const result=await h.call();assert.deepEqual(result.candidates,[]);assert.deepEqual(result.features,['尾巴较长']);assert.equal(h.store.cats.length,1);assert.equal(h.store.upload_sessions[0].status,'uploaded');
 const bad=harness({analyze:async()=>({isCat:'yes',candidates:[]})});await assert.rejects(bad.call(),code('AI_BAD_RESPONSE'));assert.equal(bad.store.ai_results.length,0);
});
test('识猫缩略图重新编码，移除附加内容、限制体积并拒绝损坏或超大输入',()=>{
 const png=PNG.sync.write({width:2,height:2,data:Buffer.from(Array(4).fill([20,100,60,255]).flat())});
 const source=Buffer.from(jpeg.encode({width:2,height:2,data:Buffer.from(Array(4).fill([20,100,60,255]).flat()),comments:['private-metadata']},80).data);assert.ok(source.includes(Buffer.from('private-metadata')));assert.match(thumbnail(png),/^data:image\/jpeg;base64,/);
 const result=thumbnail(source);assert.match(result,/^data:image\/jpeg;base64,/);const bytes=Buffer.from(result.split(',')[1],'base64');assert.ok(bytes.length<=192*1024);assert.ok(!bytes.includes(Buffer.from('private-metadata')));
 assert.throws(()=>thumbnail(Buffer.from('not image')));assert.throws(()=>thumbnail(Buffer.alloc(2097153)));
});
test('慢图片准备压缩供应商等待预算；预算不足时不外发并释放会话锁',async()=>{
 let slow;slow=harness({downloadHook:()=>slow.advance(20000)});await slow.call();assert.equal(slow.calls.length,1);assert.equal(slow.calls[0].timeoutMs,2000);
 let exhausted;exhausted=harness({downloadHook:()=>exhausted.advance(22000)});await assert.rejects(exhausted.call(),code('AI_TIMEOUT'));assert.equal(exhausted.calls.length,0);assert.equal(exhausted.store.ai_results.length,0);assert.equal(exhausted.store.upload_sessions[0].aiLeaseToken,'');assert.equal(exhausted.store.upload_sessions[0].status,'uploaded');
});
test('下一次识别复用公开图但重新读取私有照片；撤回参考图立即阻断缓存出站',async()=>{
 const h=harness({analyze:async()=>{throw Object.assign(new Error('busy'),{businessCode:'AI_BUSY'});}});
 await assert.rejects(h.call(),code('AI_BUSY'));assert.equal(h.downloads.length,2);
 await assert.rejects(h.call(),code('AI_BUSY'));assert.equal(h.downloads.length,3);assert.equal(h.downloads[2],sealed);
 h.store.cat_photos[0].status='rejected';await assert.rejects(h.call(),code('AI_NO_REFERENCES'));assert.equal(h.calls.length,2);
});
test('参考图审核版本变化强制重新准备，不跨版本命中缩略图',async()=>{
 const h=harness({analyze:async()=>{throw Object.assign(new Error('busy'),{businessCode:'AI_BUSY'});}});
 await assert.rejects(h.call(),code('AI_BUSY'));h.store.cat_photos[0].reviewVersion++;
 await assert.rejects(h.call(),code('AI_BUSY'));assert.equal(h.downloads.length,4);
});

test('CloudBase同一事务禁止并发操作，多参考图仍能完成并正确保存识别结果',async()=>{
 const h=harness({strictTransaction:true});
 for(let i=2;i<=4;i++){const catId='cat-'+i,photoId='photo-'+i,fileId=root+'public/cats/'+catId+'/'+photoId+'/'+'e'.repeat(32)+'.jpg';h.store.cats.push({_id:catId,name:'猫'+i,visibility:'published',deletedAt:null,coverPhotoId:photoId,coverFileId:fileId});h.store.cat_photos.push({_id:photoId,catId,status:'approved',deletedAt:null,publicFileId:fileId,reviewVersion:1});}
 const result=await h.call();assert.equal(result.status,'succeeded');assert.equal(result.referenceCount,4);assert.equal(h.store.ai_results.length,1);assert.equal(h.store.upload_sessions[0].aiLeaseToken,'');assert.equal(h.calls.length,1);
 assert.equal((await h.call()).cached,true);assert.equal(h.calls.length,1);
});
test('11只猫的三次事务外复核各只查询一批封面，成功后不额外启动释放锁事务', async()=>{
 const h=harness({strictTransaction:true});
 for(let i=2;i<=11;i++){
  const catId='cat-'+i,photoId='photo-'+i,fileId=root+'public/cats/'+catId+'/'+photoId+'/'+'e'.repeat(32)+'.jpg';
  h.store.cats.push({_id:catId,name:'猫'+i,visibility:'published',deletedAt:null,coverPhotoId:photoId,coverFileId:fileId});
  h.store.cat_photos.push({_id:photoId,catId,status:'approved',deletedAt:null,publicFileId:fileId,reviewVersion:1});
 }
 const result=await h.call();
 assert.equal(result.referenceCount,11);
 const photoQueries=h.queries.filter(q=>q.name==='cat_photos');
 assert.equal(photoQueries.length,3);
 assert.ok(photoQueries.every(q=>q.filter._id.$in.length===11));
 assert.equal(h.transactions(),2);
 assert.equal(h.calls.length,1);
 assert.equal(h.store.upload_sessions[0].aiLeaseToken,'');
});
test('相似毛色、稳定特征冲突、模糊、多猫及不完整证据不作为身份候选',async()=>{
 const candidate={reference:'R1',score:.99,identityEvidence:'distinctive',conflicts:[],reasons:['鼻侧白斑边界一致']};
 for(const overrides of [{identityEvidence:'coat_only'},{identityEvidence:'insufficient'},{identityEvidence:undefined},{conflicts:['脸部白斑边界不同']},{conflicts:undefined},{reasons:['<script>bad</script>']}]){
  const h=harness({analyze:async()=>({isCat:true,quality:'clear',candidates:[{...candidate,...overrides}]})});
  const result=await h.call();assert.deepEqual(result.candidates,[]);assert.equal(result.matchStatus,'no_match');
 }
 for(const quality of ['unclear','multiple',undefined,'anything']){
  const h=harness({analyze:async()=>({isCat:true,quality,candidates:[candidate]})});
  const result=await h.call();assert.deepEqual(result.candidates,[]);assert.equal(result.matchStatus,'uncertain');
 }
 const h=harness({analyze:async()=>({isCat:true,quality:'clear',candidates:[candidate]})});
 assert.equal((await h.call()).matchStatus,'matched');
 assert.equal(h.store.upload_sessions[0].status,'uploaded');
});
test('批量查询也逐项核验归属、公开路径和审核状态，不把异猫或撤回图送出',async()=>{
 for(const mutate of [s=>{s.cat_photos[0].catId='another';},s=>{s.cat_photos[0].deletedAt=new Date();},s=>{s.cat_photos[0].publicFileId=sealed;},s=>{s.cat_photos[0].status='pending';}]){
  const h=harness();mutate(h.store);await assert.rejects(h.call(),code('AI_NO_REFERENCES'));assert.equal(h.downloads.length,0);assert.equal(h.calls.length,0);
 }
});
test('缩图不再单点取样，保留高频黑白细纹的平均信息且不改变宽高比例',()=>{
 const width=1536,height=64,data=Buffer.alloc(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++) { const i=(y*width+x)*4,v=x%2?255:0;data[i]=data[i+1]=data[i+2]=v;data[i+3]=255; }
 const source=PNG.sync.write({width,height,data}),result=thumbnail(source,768);
 const decoded=jpeg.decode(Buffer.from(result.split(',')[1],'base64'),{useTArray:true});
 assert.equal(decoded.width,768);assert.equal(decoded.height,32);
 const pixel=decoded.data[(16*768+384)*4];
 assert.ok(pixel>110&&pixel<145,'交替细纹不能因降采样变成纯黑或纯白');
});

function addReferences(h,count) {
 h.store.cats=[];h.store.cat_photos=[];
 for(let i=1;i<=count;i++){
  const catId='cat-'+String(i).padStart(4,'0'),photoId='photo-'+i,fileId=root+'public/cats/'+catId+'/'+photoId+'/'+'e'.repeat(32)+'.jpg';
  h.store.cats.push({_id:catId,name:'猫'+i,visibility:'published',deletedAt:null,coverPhotoId:photoId,coverFileId:fileId});
  h.store.cat_photos.push({_id:photoId,catId,status:'approved',deletedAt:null,publicFileId:fileId,reviewVersion:1});
 }
}
const batchMatch=(reference='R1')=>({isCat:true,quality:'clear',candidates:[{reference,score:.8,identityEvidence:'distinctive',conflicts:[],reasons:['鼻侧白斑边界一致']}]});
test('20条边界及21、41条公开档案全部比对，各组R1映射回各自档案且只计一次使用',async()=>{
 for(const count of [20,21,41]){
  const h=harness({analyze:async()=>batchMatch(),strictTransaction:true});addReferences(h,count);
  const result=await h.call(),batchCount=Math.ceil(count/20);
  assert.equal(result.referenceCount,count);assert.equal(result.publicCatCount,count);assert.equal(result.batchCount,batchCount);
  assert.equal(h.calls.length,batchCount);assert.ok(h.calls.every(c=>c.images.length>=2&&c.images.length<=21));
  assert.deepEqual(result.candidates.map(c=>c.catId),Array.from({length:batchCount},(_,i)=>'cat-'+String(1+i*20).padStart(4,'0')));
  assert.equal(h.downloads.length,count+1);assert.equal(h.store.users[0].aiUsageCount,1);assert.equal(h.store.upload_sessions[0].aiAttemptCount,1);
  assert.equal((await h.call()).cached,true);assert.equal(h.calls.length,batchCount);
 }
});
test('超过100条公开档案按稳定主键翻页，不遗漏最后一组或无效封面后的有效猫咪',async()=>{
 const h=harness({analyze:async()=>batchMatch()});addReferences(h,101);
 // 前20条不能阻挡后面有审核封面的档案。
 for(let i=0;i<20;i++)h.store.cat_photos[i].status='pending';
 const result=await h.call();assert.equal(result.publicCatCount,101);assert.equal(result.referenceCount,81);assert.equal(h.calls.length,5);
 assert.ok(h.queries.some(q=>q.name==='cats'&&q.filter._id&&q.filter._id.$gt));
 assert.ok(h.queries.filter(q=>q.name==='cat_photos').every(q=>q.filter._id.$in.length<=20));
 assert.ok(result.candidates.some(c=>c.catId==='cat-0021'));
 assert.equal(h.calls.at(-1).images.length,2);
});
test('分组比对并发最多2组、私有照片只准备一次，候选总数不超过3个',async()=>{
 let active=0,peak=0;
 const h=harness({analyze:async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setImmediate(r));active--;return batchMatch();}});addReferences(h,81);
 const result=await h.call();assert.equal(peak,2);assert.equal(result.candidates.length,3);assert.equal(h.downloads.filter(id=>id===sealed).length,1);
});
test('任一组失败不保存部分结果，等待在途组结束后释放锁；下一次可完整重试',async()=>{
 let index=0,fail=true,settled=false;
 const h=harness({analyze:async()=>{const n=index++;if(n===1&&fail)throw Object.assign(new Error('busy'),{businessCode:'AI_BUSY'});await new Promise(r=>setImmediate(r));settled=true;return batchMatch();}});addReferences(h,41);
 await assert.rejects(h.call(),code('AI_BUSY'));assert.equal(settled,true);assert.equal(h.calls.length,2);assert.equal(h.store.ai_results.length,0);assert.equal(h.store.upload_sessions[0].aiLeaseToken,'');
 fail=false;assert.equal((await h.call()).referenceCount,41);assert.equal(h.store.ai_results.length,1);
});
test('组间非猫判断矛盾或任一组看不清时不推荐身份',async()=>{
 for(const other of [{isCat:false,quality:'clear',candidates:[]},{isCat:true,quality:'unclear',candidates:[]}]){
  let n=0;const h=harness({analyze:async()=>n++===0?batchMatch():other});addReferences(h,21);
  const result=await h.call();assert.equal(result.matchStatus,'uncertain');assert.deepEqual(result.candidates,[]);
 }
});
test('排队组使用剩余请求时间，预算不足时停止且不保存部分匹配',async()=>{
 let h;h=harness({analyze:async()=>{h.advance(21000);return batchMatch();}});addReferences(h,41);
 await assert.rejects(h.call(),code('AI_TIMEOUT'));assert.equal(h.calls.length,2);assert.equal(h.store.ai_results.length,0);assert.equal(h.store.upload_sessions[0].aiLeaseToken,'');
});
test('第二组参考被撤回时不保存或返回旧候选',async()=>{
 const h=harness({analyze:async(_,state)=>{state.cat_photos[20].status='rejected';return batchMatch();}});addReferences(h,21);
 await assert.rejects(h.call(),code('AI_REFERENCE_CHANGED'));assert.equal(h.store.ai_results.length,0);assert.equal(h.store.upload_sessions[0].aiLeaseToken,'');
});
test('第101条档案在最后一页和最后一组仍可成为唯一候选',async()=>{
 const h=harness({analyze:async({images})=>images.length===2?batchMatch():{isCat:true,quality:'clear',candidates:[]}});addReferences(h,101);
 const result=await h.call();assert.deepEqual(result.candidates.map(c=>c.catId),['cat-0101']);assert.equal(result.matchStatus,'matched');assert.equal(result.referenceCount,101);
});
test('组间撤回参考或停用账号，后续排队组不会再发送照片',async()=>{
 for(const mutate of [s=>{s.cat_photos[40].status='rejected';},s=>{s.users[0].status='disabled';},s=>{s.upload_sessions[0].status='consumed';}]){
  let n=0;const h=harness({analyze:async(_,state)=>{if(n++===0)mutate(state);return batchMatch();}});addReferences(h,41);
  await assert.rejects(h.call());assert.equal(h.calls.length,2);assert.equal(h.store.ai_results.length,0);assert.equal(h.store.upload_sessions[0].aiLeaseToken,'');
 }
});

const identities=require('../cloudfunctions/yzym_aiRecognize/lib/identity-catalog');
const unitVector=i=>Array.from({length:768},(_,j)=>i===j?1:0);
function addIdentities(h,count){
 addReferences(h,count);
 h.store.ai_results.push({_id:identities.SETTINGS_ID,enabled:true,pipeline:identities.VERSION,provider:'qwen-platform'});
 h.store.cats.forEach((cat,i)=>{
  const photo=h.store.cat_photos[i],sourceKey=identities.sourceKey(photo),imageId=identities.imageId(photo,'qwen-platform');
  h.store.ai_results.push({_id:identities.profileId(cat._id),recordType:'cat_identity_profile',pipeline:identities.VERSION,deletedAt:null,catId:cat._id,provider:'qwen-platform',embeddingModel:'qwen3-vl-embedding',dimension:768,revision:'revision-'+i,summary:{status:'needs_photos'},references:[{photoId:photo._id,sourceKey,imageId,vector:unitVector(i),traits:[{description:'鼻侧特殊白斑'}]}]});
  h.store.ai_results.push({_id:imageId,recordType:'cat_identity_photo',deletedAt:null,sourceKey,image:'data:image/jpeg;base64,c3ludGhldGlj'});
 });
}
test('云端特征检索覆盖全部档案，只精比5只候选且复用预生成缩图',async()=>{
 let embeddings=0;const h=harness({embed:async()=>{embeddings++;return [unitVector(24)];},analyze:async()=>batchMatch()});addIdentities(h,25);
 const result=await h.call();assert.equal(result.pipeline,'identity-retrieval-v2');assert.equal(result.referenceCount,25);assert.equal(result.comparedCatCount,5);assert.equal(result.batchCount,1);assert.equal(result.candidates[0].catId,'cat-0025');assert.equal(h.downloads.length,1);assert.equal(embeddings,1);assert.equal(h.calls[0].images.length,6);assert.ok(h.calls[0].referenceGroups.length);assert.ok(h.calls[0].targetDetail);
 assert.equal((await h.call()).cached,true);assert.equal(embeddings,1);
});
test('索引缺失猫保留封面回退，不会仅因参考少被筛掉',async()=>{
 const h=harness({embed:async()=>[unitVector(2)]});addIdentities(h,12);h.store.ai_results=h.store.ai_results.filter(r=>r._id!==identities.profileId('cat-0012'));
 const result=await h.call();assert.equal(result.referenceCount,12);assert.equal(result.comparedCatCount,6);assert.equal(h.downloads.length,2);
});
test('向量调用期间撤回参考、停用账号或改变会话，禁止继续图像精比',async()=>{
 for(const mutate of [s=>{s.cat_photos[0].status='rejected';},s=>{s.users[0].status='disabled';},s=>{s.upload_sessions[0].status='consumed';}]){
  let h;h=harness({embed:async()=>{mutate(h.store);return [unitVector(0)];}});addIdentities(h,8);await assert.rejects(h.call());assert.equal(h.calls.length,0);assert.equal(h.store.ai_results.filter(r=>r.status==='succeeded').length,0);
 }
});
test('特征档案变化使成功缓存失效并使用新档案，向量服务异常不伪造候选',async()=>{
 let embeddings=0;const h=harness({embed:async()=>{embeddings++;return [unitVector(0)];}});addIdentities(h,8);await h.call();h.store.ai_results.find(r=>r._id===identities.profileId('cat-0001')).revision='changed';await h.call();assert.equal(embeddings,2);
 const failed=harness({embed:async()=>{throw Object.assign(Error('down'),{businessCode:'AI_UNAVAILABLE'});}});addIdentities(failed,8);await assert.rejects(failed.call(),code('AI_UNAVAILABLE'));assert.equal(failed.calls.length,0);assert.equal(failed.store.upload_sessions[0].aiLeaseToken,'');
});

test('多角度索引允许已审核相册照片作为参考，不强制每张都是封面',async()=>{
 const h=harness({embed:async()=>[unitVector(0)],analyze:async()=>batchMatch()});addIdentities(h,8);
 const cat=h.store.cats[0],photo=h.store.cat_photos[0];
 cat.coverPhotoId='new-cover';cat.coverFileId=root+'public/cats/'+cat._id+'/new-cover/'+'f'.repeat(32)+'.jpg';
 h.store.cat_photos.push({_id:'new-cover',catId:cat._id,status:'approved',deletedAt:null,publicFileId:cat.coverFileId,reviewVersion:1});
 const result=await h.call();assert.equal(result.status,'succeeded');assert.equal(result.candidates[0].catId,cat._id);assert.equal(h.calls.length,1);
 assert.equal(h.store.ai_results.filter(r=>r.status==='succeeded').length,1);assert.equal(photo.status,'approved');
});
test('相册参考在模型返回后撤回或移到其他猫，仍拒绝结果',async()=>{
 for(const change of [p=>{p.status='rejected';},p=>{p.catId='other-cat';},p=>{p.reviewVersion++;}]){
  const changed=harness({embed:async()=>[unitVector(0)],analyze:async(_args,state)=>{change(state.cat_photos[0]);return batchMatch();}});addIdentities(changed,8);
  await assert.rejects(changed.call(),code('AI_REFERENCE_CHANGED'));assert.equal(changed.store.ai_results.filter(r=>r.status==='succeeded').length,0);
 }
});

test('数据库返回特征档案顺序变化，不误判参考档案变化',async()=>{
 let h;h=harness({embed:async()=>{h.store.ai_results.reverse();return [unitVector(0)];},analyze:async()=>{h.store.ai_results.reverse();return batchMatch();}});addIdentities(h,8);
 const result=await h.call();assert.equal(result.status,'succeeded');assert.equal(result.pipeline,'identity-retrieval-v2');
});
