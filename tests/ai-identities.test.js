const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const core=require('../cloudfunctions/yzym_aiRecognize/lib/identity-catalog');
const provider=require('../cloudfunctions/yzym_aiRecognize/lib/identity-provider');
const {createIdentityProfiles}=require('../admin/lib/identity-profiles');
const vector=i=>Array.from({length:768},(_,j)=>i===j?1:0);
const describe=n=>({identityConflict:false,conflictReasons:[],photos:Array.from({length:n},(_,i)=>({reference:'P'+(i+1),isCat:true,quality:'clear',view:['front','left','right','back'][i%4],visibleParts:['face','body','legs','tail','ears'],traits:[{part:'face',description:'鼻旁不对称黑斑',distinctive:true}]}))});
async function setup(t,options={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cat-identities-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const connection=await require('../admin/lib/runtime').demoRuntime(path.join(dir,'db.json')),r=connection.runtime;
 const source=(n,catId='demo_cat_1')=>({_id:'photo_'+n,catId,deletedAt:null,status:'approved',reviewVersion:1,publicFileId:'cloud://example-env.example-bucket/yzym/public/cats/'+catId+'/photo_'+n+'/'+'c'.repeat(32)+'.jpg'});
 for(let n=1;n<=(options.count||3);n++)await r.collection('cat_photos').doc('photo_'+n).set({data:source(n)});
 let embeddings=0,descriptions=0,downloadCount=0;
 const deps={download:async()=>{downloadCount++;return Buffer.from('fake image');},thumbnail:()=> 'data:image/jpeg;base64,c3ludGhldGlj',embed:async({images})=>{embeddings++;return images.map(()=>vector(0));},describe:async({images})=>{descriptions++;if(options.onDescribe)await options.onDescribe(r);return options.description||describe(images.length);}};
 const s=createIdentityProfiles(r,connection.actorId,{key:'synthetic-key',provider:'qwen-platform'},deps);
 return {r,s,source,actorId:connection.actorId,counts:()=>({embeddings,descriptions,downloadCount})};
}
test('逐图特点保留来源，缺失角度明确列出，多猫照片不能产生可检索身份',()=>{
 const d=core.parseDescription(describe(1),1);const report=core.summarize([{photoId:'photo1',description:d.photos[0]}]);assert.equal(report.status,'needs_photos');assert.ok(report.missing.includes('补左侧全身'));assert.equal(report.traits[0].photoId,'photo1');
 const raw=describe(1);raw.photos[0].quality='multiple';assert.deepEqual(core.parseDescription(raw,1).photos[0].traits,[]);
 assert.throws(()=>core.parseDescription({...describe(2),photos:[describe(1).photos[0],describe(1).photos[0]]},2));
});
test('向量召回按猫去重且每猫最多两图，未建档猫仍参与核对',()=>{
 const refs=Array.from({length:12},(_,i)=>({catId:'cat'+Math.floor(i/3),photoId:'photo'+i,vector:vector(0)}));refs.push({catId:'unindexed',photoId:'fallback'});
 const result=core.shortlist(refs,vector(0),2);assert.equal(result.length,5);assert.equal(result.at(-1).catId,'unindexed');assert.equal(new Set(result.map(r=>r.catId)).size,3);
 assert.throws(()=>core.shortlist(refs,[1,2]));
});
test('建档保存审核照片特征与缩图，重复运行不重新调用模型，新图只增量计算',async t=>{
 const h=await setup(t);const first=await h.s.build('demo_cat_1');assert.equal(first.summary.usablePhotoCount,3);assert.equal(first.summary.status,'ready');assert.deepEqual(h.counts(),{embeddings:1,descriptions:1,downloadCount:3});
 const again=await h.s.build('demo_cat_1');assert.equal(again.cached,true);assert.equal(h.counts().embeddings,1);
 await h.r.collection('cat_photos').doc('photo_4').set({data:h.source(4)});await h.s.build('demo_cat_1');assert.equal(h.counts().embeddings,2);assert.equal(h.counts().downloadCount,4);
 const profiles=await h.s.report();assert.equal(profiles[0].needsUpdate,false);
});
test('撤回或更换参考图时旧向量不进入识别，新增照片使补图清单标记待更新',async t=>{
 const h=await setup(t);await h.s.build('demo_cat_1');const cats=(await h.r.collection('cats').get()).data;
 assert.equal((await core.indexedReferences(h.r,cats,{provider:'qwen-platform'})).refs.length,3);
 await h.r.collection('cat_photos').doc('photo_1').update({data:{status:'rejected'}});
 assert.equal((await core.indexedReferences(h.r,cats,{provider:'qwen-platform'})).refs.length,2);assert.equal((await h.s.report())[0].needsUpdate,true);
 await h.s.build('demo_cat_1');assert.equal(h.counts().embeddings,1);
});
test('模型调用期间撤回参考或停用操作人，不能落盘图片或档案',async t=>{
 for(const mutate of [async r=>r.collection('cat_photos').doc('photo_1').update({data:{status:'rejected'}}),async r=>{const u=(await r.collection('users').get()).data[0];await r.collection('users').doc(u._id).update({data:{status:'disabled'}});}]){
  const h=await setup(t,{onDescribe:mutate});await assert.rejects(h.s.build('demo_cat_1'));assert.equal((await h.r.collection('ai_results').get()).data.length,0);
 }
});
test('特征冲突转人工核对、不进入向量召回；完整建档前不能启用',async t=>{
 const raw=describe(3);raw.identityConflict=true;raw.conflictReasons=['可见鼻口花纹互相矛盾'];const h=await setup(t,{description:raw});
 await h.s.build('demo_cat_1');assert.equal((await h.s.report())[0].status,'needs_review');assert.equal((await core.indexedReferences(h.r,(await h.r.collection('cats').get()).data,{provider:'qwen-platform'})).refs.length,0);
 await assert.rejects(h.s.activate(true),{businessCode:'AI_INDEX_INCOMPLETE'});
 for(let i=2;i<=6;i++)await h.s.build('demo_cat_'+i);await h.s.activate(true);assert.equal((await h.r.collection('ai_results').doc(core.SETTINGS_ID).get()).data.enabled,true);await h.s.activate(false);
});
test('照片或向量处理失败不会发布半份猫档案，成功图片可继续复用',async t=>{
 const h=await setup(t,{count:5});let count=0;
 const s=createIdentityProfiles(h.r,h.actorId,{key:'test',provider:'qwen-platform'},{download:async()=>Buffer.from('x'),thumbnail:()=> 'data:image/jpeg;base64,eA==',embed:async({images})=>images.map(()=>vector(0)),describe:async({images})=>{if(++count===2)throw Error('failed');return describe(images.length);}});
 await assert.rejects(s.build('demo_cat_1'));assert.equal((await h.r.collection('ai_results').get()).data.filter(x=>x.recordType==='cat_identity_photo').length,4);assert.equal((await h.r.collection('ai_results').where({_id:core.profileId('demo_cat_1')}).get()).data.length,0);
 await h.s.build('demo_cat_1');assert.equal(h.counts().downloadCount,1);
});

test('图像向量接口固定模型/维度，按index复原乱序结果并拒绝缺失或异常向量',async()=>{
 const {EventEmitter}=require('node:events');let sent;
 const request=(_url,options,callback)=>{const req=new EventEmitter();req.destroy=()=>{};req.end=body=>{sent=JSON.parse(body);setImmediate(()=>{const response=new EventEmitter();response.statusCode=200;response.destroy=()=>{};callback(response);response.emit('data',Buffer.from(JSON.stringify({output:{embeddings:[{index:1,embedding:vector(1)},{index:0,embedding:vector(0)}]}})));response.emit('end');});};return req;};
 const rows=await provider.embed({key:'test',images:['data:image/jpeg;base64,eA==','data:image/jpeg;base64,eQ==']},request);assert.equal(sent.model,'qwen3-vl-embedding');assert.equal(sent.parameters.dimension,768);assert.equal(rows[0][0],1);assert.equal(rows[1][1],1);
 await assert.rejects(provider.embed({key:'test',images:['https://arbitrary.example/image']},request));assert.throws(()=>provider.unit(Array(768).fill(0)));
});
test('建档模型截断输出不落盘，不接受错误R编号或不可见部位的臆测',async()=>{
 const {EventEmitter}=require('node:events');
 const request=(_url,options,callback)=>{const req=new EventEmitter();req.destroy=()=>{};req.end=()=>{setImmediate(()=>{const response=new EventEmitter();response.statusCode=200;response.destroy=()=>{};callback(response);response.emit('data',Buffer.from(JSON.stringify({choices:[{finish_reason:'length',message:{content:'{}'}}]})));response.emit('end');});};return req;};
 await assert.rejects(provider.describe({key:'test',images:['data:image/jpeg;base64,eA==']},request),{businessCode:'AI_BAD_RESPONSE'});
 const raw=describe(1);raw.photos[0].visibleParts=['tail'];assert.deepEqual(core.parseDescription(raw,1).photos[0].traits,[]);
});
test('同猫部分照片有冲突，只停用有疑点组，其他清晰参考继续可检索',async t=>{
 const h=await setup(t,{count:5});let batch=0;
 const s=createIdentityProfiles(h.r,h.actorId,{key:'test',provider:'qwen-platform'},{download:async()=>Buffer.from('x'),thumbnail:()=> 'data:image/jpeg;base64,eA==',embed:async({images})=>images.map(()=>vector(0)),describe:async({images})=>{const raw=describe(images.length);if(batch++===1){raw.identityConflict=true;raw.conflictReasons=['可见鼻口斑块矛盾'];}return raw;}});
 const built=await s.build('demo_cat_1');assert.equal(built.summary.status,'needs_review');assert.equal(built.summary.indexedPhotoCount,4);const refs=await core.indexedReferences(h.r,(await h.r.collection('cats').get()).data,{provider:'qwen-platform'});assert.equal(refs.refs.length,4);
 const report=(await s.report())[0];assert.equal(report.conflictPhotos[0].comparisons.length,2);
});

test('中央细节仅补充完整目标图，裁剪保持边界并沿用去元数据和体积限制',()=>{
 const {PNG}=require('../cloudfunctions/yzym_aiRecognize/node_modules/pngjs'),jpeg=require('../cloudfunctions/yzym_aiRecognize/node_modules/jpeg-js'),{thumbnail}=require('../cloudfunctions/yzym_aiRecognize/lib/thumbnail');
 const data=Buffer.alloc(16*16*4);for(let y=0;y<16;y++)for(let x=0;x<16;x++){const i=(y*16+x)*4,inside=x>=4&&x<12&&y>=4&&y<12;data[i]=inside?0:255;data[i+2]=inside?255:0;data[i+3]=255;}
 const bytes=PNG.sync.write({width:16,height:16,data}),full=thumbnail(bytes,768),detail=thumbnail(bytes,768,true);assert.notEqual(full,detail);
 const decoded=jpeg.decode(Buffer.from(detail.split(',')[1],'base64'));assert.equal(decoded.width,16);assert.equal(decoded.height,16);assert.ok(decoded.data[2]>240);assert.ok(decoded.data[0]<15);assert.ok(Buffer.from(detail.split(',')[1],'base64').length<=192*1024);
});
