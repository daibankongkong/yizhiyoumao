const test=require('node:test'),assert=require('node:assert/strict');
const {mapLimit,createReferenceCache}=require('../cloudfunctions/yzym_aiRecognize/lib/preparation');
test('并行图片准备保持R编号顺序，限制并发并等待失败中的任务收尾',async()=>{
 let active=0,peak=0;
 const result=await mapLimit([30,5,15,1,2],3,async(ms,i)=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,ms));active--;return i;});
 assert.deepEqual(result,[0,1,2,3,4]);assert.equal(peak,3);
 let settled=false,started=0;
 await assert.rejects(mapLimit([0,1,2,3],2,async i=>{started++;if(i===0)throw new Error('bad');await new Promise(r=>setTimeout(r,5));settled=true;}),/bad/);
 assert.equal(settled,true);assert.equal(started,2);
});
test('公开缩略图按文件和审核版本缓存，超时与失败重新读取',async()=>{
 let clock=0,calls=0;const cache=createReferenceCache(()=>clock),ref={fileId:'public-a',version:1},load=async()=>{calls++;return 'jpeg';};
 await cache(ref,load);await cache(ref,load);assert.equal(calls,1);
 await cache({...ref,version:2},load);assert.equal(calls,2);
 await cache({...ref,fileId:'public-b'},load);assert.equal(calls,3);
 clock=300001;await cache(ref,load);assert.equal(calls,4);
 await assert.rejects(cache({fileId:'bad'},async()=>{throw new Error('download');}),/download/);
 assert.equal(await cache({fileId:'bad'},load),'jpeg');
});
test('公开缩略图缓存限制条目和内存',async()=>{
 const cache=createReferenceCache(()=>0);let reload=0;
 for(let i=0;i<25;i++)await cache({fileId:'f'+i},async()=>'jpeg');
 await cache({fileId:'f0'},async()=>{reload++;return 'jpeg';});assert.equal(reload,1);
 const large=createReferenceCache(()=>0);for(let i=0;i<3;i++)await large({fileId:'f'+i},async()=>'x'.repeat(3*1024*1024));
 await large({fileId:'f0'},async()=>{reload++;return 'jpeg';});assert.equal(reload,2);
});
test('同时准备同一公开图只下载一次，失败后下一次仍可重试',async()=>{
 const cache=createReferenceCache(()=>0),ref={fileId:'public-a',version:1};let finish,calls=0;
 const load=()=>{calls++;return new Promise(resolve=>{finish=resolve;});};
 const first=cache(ref,load),second=cache(ref,load);
 assert.equal(calls,1);finish('clean-jpeg');assert.deepEqual(await Promise.all([first,second]),['clean-jpeg','clean-jpeg']);
 let reject;const failing={fileId:'public-b',version:1};
 const work=cache(failing,()=>new Promise((_,fail)=>{reject=fail;})),joined=cache(failing,load);
 reject(new Error('failed'));await assert.rejects(work,/failed/);await assert.rejects(joined,/failed/);
 assert.equal(await cache(failing,async()=>'retry-ok'),'retry-ok');
});
