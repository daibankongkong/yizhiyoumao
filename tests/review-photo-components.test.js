const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
function component(name,modules,properties={}){
 let definition;const events=[],timers=[],removed=[];
 const dependencies={...modules,'../../services/private-preview':{remove:path=>removed.push(path)},'../../utils/submission-draft':require('../miniprogram/utils/submission-draft')};
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/'+name+'/index.js'),'utf8'),{Component:value=>definition=value,require:key=>dependencies[key],setTimeout:(fn,delay)=>{const t={fn,delay};timers.push(t);return t;},clearTimeout:()=>{},Date,Array,Number,Set});
 const data=Object.fromEntries(Object.entries(definition.properties).map(([key,value])=>[key,value.value]));
 const c={...definition.methods,data:{...data,...structuredClone(definition.data),...properties},setData(patch){for(const [key,value]of Object.entries(patch)){const keys=key.replace(/\[(\d+)\]/g,'.$1').split('.');let current=this.data;for(const k of keys.slice(0,-1))current=current[k];current[keys.at(-1)]=value;}},triggerEvent:(name,data)=>events.push({name,data})};
 definition.lifetimes.attached.call(c);return {c,definition,events,timers,removed};
}
test('审核照片自动逐张读取，只有实际图片 load 才产生核对事件',async()=>{
 const calls=[];const h=component('review-photos',{'../../services/review':{reviewImage:async(type,id,index)=>{calls.push({type,id,index});return '/private/'+index+'.jpg';}}},{recordId:'one',count:3});
 await tick();assert.equal(calls.length,3);assert.equal(h.events.filter(e=>e.name==='checked').length,0);assert.equal(h.c.data.photos[0].path,'/private/0.jpg');
 h.c.loaded({currentTarget:{dataset:{index:0,path:'/private/0.jpg'}}});assert.equal(h.events.filter(e=>e.name==='checked').length,1);
 h.c.loaded({currentTarget:{dataset:{index:0,path:'/private/old.jpg'}}});assert.equal(h.events.filter(e=>e.name==='checked').length,1);
 h.c.select({currentTarget:{dataset:{index:2}}});h.c.open();assert.equal(h.events.at(-1).data.index,2);
 h.definition.pageLifetimes.hide.call(h.c);assert.equal(h.c.data.photos.length,0);assert.equal(h.removed.length,3);
});
test('隐藏后的迟到私有图片只清理不显示；读取失败允许重试且不算已核对',async()=>{
 const pending=deferred();const api={reviewImage:()=>pending.promise};const h=component('review-photos',{'../../services/review':api},{recordId:'one',count:1});
 h.definition.pageLifetimes.hide.call(h.c);pending.resolve('/private/late.jpg');await tick();assert.equal(h.c.data.photos.length,0);assert.ok(h.removed.includes('/private/late.jpg'));assert.ok(!h.events.some(e=>e.name==='checked'));
 api.reviewImage=async()=>{throw Object.assign(new Error('forbidden'),{code:'FORBIDDEN'});};h.definition.pageLifetimes.show.call(h.c);await tick();assert.match(h.c.data.photos[0].error,/暂无此操作权限/);assert.equal(h.events.find(e=>e.name==='failure').data.code,'FORBIDDEN');
 api.reviewImage=async()=>'/private/retry.jpg';h.c.retry();await tick();assert.equal(h.c.data.photos[0].path,'/private/retry.jpg');assert.ok(!h.events.some(e=>e.name==='checked'));
 h.c.expire();assert.equal(h.c.data.photos[0].path,'');assert.match(h.c.data.photos[0].error,/过期/);
});
test('更换猫咪后不显示旧封面，隐藏时清空公开引用，封面撤回后无旧图兜底',async()=>{
 const first=deferred();let count=0;const catalog={getCat:async id=>{count++;return id==='old'?first.promise:{_id:id,name:'新猫',coverFileId:'public-new'};}};
 const h=component('cat-reference',{'../../services/catalog':catalog,'../../services/images':{previewPublicImage:async()=>{}},'../../utils/public-view':{REFRESH_AFTER:25000, createPublicView:()=>({clear(){},accept:()=>true})}},{catId:'old'});
 h.c.data.catId='new';h.c.reset();await tick();assert.equal(h.c.data.cat.name,'新猫');first.resolve({_id:'old',coverFileId:'public-old'});await tick();assert.equal(h.c.data.cat._id,'new');
 h.definition.pageLifetimes.hide.call(h.c);assert.equal(h.c.data.cat,null);catalog.getCat=async()=>null;h.definition.pageLifetimes.show.call(h.c);await tick();assert.equal(h.c.data.cat,null);assert.ok(h.c.data.error);assert.ok(count>=2);
});

test('先读首图再并发其余两张，单张重试保留已经显示及核对的照片',async()=>{
 const first=deferred(),second=deferred(),third=deferred(),calls=[];let retry=false;
 const api={reviewImage:async(type,id,index)=>{calls.push(index);return index===0?first.promise:index===1?(retry?'/private/retry.jpg':second.promise):third.promise;}};
 const h=component('review-photos',{'../../services/review':api},{recordId:'one',count:3});
 await tick();assert.deepEqual(calls,[0]);first.resolve('/private/0.jpg');await tick();assert.deepEqual(calls,[0,1,2]);
 second.resolve('/private/1.jpg');third.resolve('/private/2.jpg');await tick();
 h.c.loaded({currentTarget:{dataset:{index:0,path:'/private/0.jpg'}}});h.c.failed({currentTarget:{dataset:{index:1,path:'/private/old.jpg'}}});assert.equal(h.c.data.photos[1].path,'/private/1.jpg');
 h.c.failed({currentTarget:{dataset:{index:1,path:'/private/1.jpg'}}});assert.equal(h.events.at(-1).data.index,1);
 h.c.select({currentTarget:{dataset:{index:1}}});retry=true;await h.c.retry();assert.deepEqual(calls,[0,1,2,1]);assert.equal(h.c.data.photos[0].path,'/private/0.jpg');assert.equal(h.c.data.photos[2].path,'/private/2.jpg');assert.equal(h.c.data.photos[1].path,'/private/retry.jpg');
 assert.equal(h.events.filter(e=>e.name==='checked').length,1);
});

test('审核封面在页内反复放大关闭不调用系统预览，不触发页面重载；每次放大仍核验公开状态',async()=>{
 let reads=0,native=0,available=true;
 const h=component('cat-reference',{'../../services/catalog':{getCat:async()=>{reads++;return available?{_id:'cat',name:'奶牛',coverFileId:'public-cover'}:null;}},'../../services/images':{previewPublicImage:async()=>{native++;}},'../../utils/public-view':{REFRESH_AFTER:25000, createPublicView:()=>({clear(){},accept:()=>true})}},{catId:'cat',inlinePreview:true});
 await tick();const before=reads;
 for(let i=0;i<3;i++){await h.c.preview();assert.equal(h.c.data.previewSrc,'public-cover');h.c.closePreview();assert.equal(h.c.data.previewSrc,'');assert.equal(h.c.data.cat.name,'奶牛');}
 assert.equal(native,0);assert.equal(reads,before+3);
 available=false;await h.c.preview();assert.equal(h.c.data.previewSrc,'');assert.match(h.c.data.error,/重新加载/);
 h.definition.pageLifetimes.hide.call(h.c);assert.equal(h.c.data.cat,null);assert.equal(h.c.data.previewSrc,'');
});
