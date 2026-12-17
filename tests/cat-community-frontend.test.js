const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {createPublicView}=require('../miniprogram/utils/public-view');
const data=require('../miniprogram/utils/cat-community-data');
const draft=require('../miniprogram/utils/submission-draft');
const tick=()=>new Promise(r=>setImmediate(r));
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};}
function clock(){let time=100000,id=0;const tasks=new Map();return{now:()=>time,schedule(fn,delay){tasks.set(++id,{fn,at:time+delay});return id;},cancel(i){tasks.delete(i);},advance(n){time+=n;for(const [i,t]of [...tasks])if(t.at<=time){tasks.delete(i);t.fn();}}};}
function apply(patch){for(const [key,value]of Object.entries(patch)){const keys=key.split('.');let target=this.data;for(const k of keys.slice(0,-1))target=target[k];target[keys.at(-1)]=value;}}
function component(options={}){
 let definition;const calls=[],events=[],toast=[];
 const mine={catId:'cat_one',version:0,favorite:false,rating:null,badge:''};
 const api={mine:async()=>({available:true,mine:structuredClone(mine)}),save:async p=>{calls.push(structuredClone(p));return{mine:{...mine,version:1,[p.kind]:p.value},summary:data.publicCommunity(null)};},...options};
 const deps={'../../services/cat-community':api,'../../utils/cat-community-data':data,'../../utils/submission-draft':draft,'../../utils/navigation':{navigate:url=>events.push(['navigate',url])}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/components/cat-community/index.js'),'utf8'),{Component:d=>{definition=d;},require:n=>deps[n],wx:{showToast:o=>toast.push(o)},console,encodeURIComponent});
 const c={...definition.methods,data:{...structuredClone(definition.data),cat:{_id:'cat_one',community:data.publicCommunity(null)}},setData:apply,triggerEvent:(name,payload)=>events.push([name,payload])};
 definition.lifetimes.attached.call(c);return{c,definition,api,calls,events,toast};
}
test('档案先读真实介绍与首末记录，资料后保留徽章和相处指南，没有评分入口',async()=>{
 const read=file=>fs.readFileSync(path.join(__dirname,'../miniprogram',file),'utf8');
 const page=read('pages/cat-detail/index.wxml'), community=read('components/cat-community/index.wxml');
 assert.match(page,/wx:if="{{cat.intro}}"/);
 assert.match(page,/class="prose">{{cat.intro}}<\/view>[\s\S]+class="facts-grid"/);
 for (const key of ['firstRecordedLabel','lastSeenLabel']) assert.ok(page.indexOf(key)>0 && page.indexOf(key)<page.indexOf('{{factsOpen}}'));
 for (const key of ['interactionGuide','cat-records','cat.neuterLabel','cat.aliasLabel','cat.birthMonthLabel','cat.adoptionLabel','writeNote']) assert.ok(page.includes(key));
 assert.ok(community.indexOf('<slot>')<community.indexOf('猫友徽章'));
 assert.doesNotMatch(community,/星级|评分|overall|rating|star[.-]/i);
 const h=component();await tick();
 assert.equal(h.c.editRating,undefined);assert.equal(h.c.submitRating,undefined);
 await h.c.save('rating',null);assert.equal(h.calls.length,0);
 h.definition.lifetimes.detached.call(h.c);
});
test('重复点击只提交一次，网络失败原载荷复用幂等键',async()=>{
 const wait=deferred();const attempts=[];const h=component({save:async p=>{attempts.push({...p});if(attempts.length===1)return wait.promise;throw new Error('offline');}});await tick();
 const first=h.c.favorite();await h.c.favorite();assert.equal(attempts.length,1);wait.reject(new Error('offline'));await first;
 await h.c.favorite();assert.equal(attempts.length,2);assert.equal(attempts[0].requestKey,attempts[1].requestKey);assert.equal(h.c.data.mine.favorite,false);h.definition.lifetimes.detached.call(h.c);
});
test('徽章版本冲突清除旧本人状态，重新读取后才允许按新版本改赠',async()=>{
 let version=2; const attempts=[];
 const h=component({
  mine:async()=>({available:true,mine:{version,badge:'friendly'}}),
  save:async p=>{attempts.push(p);throw Object.assign(new Error('请重新读取'),{code:'VERSION_CONFLICT'});}
 });
 await tick();
 const pick=()=>h.c.giveBadge({currentTarget:{dataset:{key:'sunshine'}}});
 await pick();assert.equal(h.c.data.mine,null);await pick();assert.equal(attempts.length,1);
 version=3;await h.c.loadMine();assert.equal(h.c.data.mine.badge,'friendly');
 await pick();assert.deepEqual(attempts.map(p=>p.expectedVersion),[2,3]);
 h.definition.lifetimes.detached.call(h.c);
});
test('互动迟到响应不能恢复已离开的页面，回来会重新读取本人状态',async()=>{
 const wait=deferred();let reads=0;const h=component({mine:async()=>{reads++;if(reads===1)return wait.promise;return{available:true,mine:{version:1,favorite:true}};}});
 h.definition.pageLifetimes.hide.call(h.c);wait.resolve({available:true,mine:{version:0,favorite:false}});await tick();assert.equal(h.c.data.mine,null);
 h.definition.pageLifetimes.show.call(h.c);await tick();assert.equal(h.c.data.mine.favorite,true);assert.equal(reads,2);h.definition.lifetimes.detached.call(h.c);
});
function notesHarness(options={}){
 let page;const c=clock(),calls=[],sent=[];
 const cat={_id:'cat_one',name:'小橘'};
 const catalog={getCat:async()=>cat,listNotes:async(id,cursor)=>{calls.push(cursor);return{catAvailable:true,items:[{_id:cursor?'second':'first',description:'公开留言'}],nextCursor:cursor?null:'offset_20'};},...options.catalog};
 const api={submitObservation:async p=>{sent.push(structuredClone(p));},...options.submissions};
 const deps={'../../services/catalog':catalog,'../../utils/submission-availability': { watchSubmissionAvailability: page => page }, '../../utils/form-guard':require('../miniprogram/utils/form-guard'),'../../services/submissions':api,'../../utils/dates':require('../miniprogram/utils/dates'),'../../utils/submission-draft':draft,'../../utils/public-view':{ createManualView: require('../miniprogram/utils/public-view').createManualView,createPublicView:fn=>createPublicView(fn,c),REFRESH_AFTER:25000},'../../utils/navigation':{navigate(){}}};
 class FakeDate extends Date{static now(){return c.now();}}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/cat-notes/index.js'),'utf8'),{Page:d=>{page=d;},require:n=>deps[n],wx:{setNavigationBarTitle(){},stopPullDownRefresh(){},...options.wx},Date:FakeDate,setInterval:()=>1,clearInterval(){},encodeURIComponent});
 page.data=structuredClone(page.data);page.setData=apply;return{page,c,calls,sent,api};
}
test('便利贴分页后长期保留当前会话，等待用户手动刷新',async()=>{
 const h=notesHarness();await h.page.onLoad({id:'cat_one'});h.c.advance(20000);await h.page.more();assert.equal(h.page.data.items.length,2);
 h.page._visible=false;h.c.advance(10001);assert.equal(h.page.data.items.length,2);assert.ok(h.page.data.cat);h.page.onUnload();
});
test('读取原便利贴时锁住输入，读取失败在编辑器外提示并可重试', async () => {
 const wait = deferred(); let reads = 0;
 const h = notesHarness({ submissions: { getRejected: async () => {
  if (++reads === 1) return wait.promise;
  return { catId: 'cat_one', entryKind: 'sticky_note', description: '原留言', reviewReason: '请核对' };
 } } });
 const loading = h.page.onLoad({ id: 'cat_one', retryId: 'retry_1', write: '1' });
 await tick();
 h.page.toggleWriting(); h.page.inputNote({ detail: { value: '不能提前编辑' } }); await h.page.submit();
 assert.equal(h.page.data.retryLoading, true); assert.equal(h.page.data.writing, false);
 assert.equal(h.page.data.note, ''); assert.equal(h.sent.length, 0);
 wait.reject(new Error('读取失败')); await loading;
 assert.equal(h.page.data.retryLoading, false); assert.match(h.page.data.retryError, /读取失败/);
 await h.page.loadRejectedNote();
 assert.equal(h.page.data.writing, true); assert.equal(h.page.data.note, '原留言');
 assert.equal(h.page.data.retryError, ''); assert.equal(h.page.data.retryReason, '请核对');
 h.page.inputNote({ detail: { value: '新文字' } });
 await h.page.loadRejectedNote(); assert.equal(reads, 2); assert.equal(h.page.data.note, '新文字');
 h.page.onUnload();
});
test('旧观察的过时便利贴重投链接不会预填或提交为便利贴', async () => {
 const h=notesHarness({ submissions:{ getRejected:async()=>({catId:'cat_one',description:'旧观察',imageCount:2}) } });
 await h.page.onLoad({id:'cat_one',retryId:'legacy_1'}); await h.page.submit();
 assert.equal(h.page.data.writing,false); assert.equal(h.page.data.note,'');
 assert.match(h.page.data.retryError,/原观察记录/); assert.equal(h.sent.length,0); h.page.onUnload();
});
test('留言提交失败保留草稿，原键重试，成功明确待审且不直接贴到公开墙',async()=>{
 let fail=true;const h=notesHarness({submissions:{submitObservation:async p=>{h.sent.push(structuredClone(p));if(fail)throw new Error('offline');}}});await h.page.onLoad({id:'cat_one'});
 h.page.inputNote({detail:{value:'今天也见到你了'}});await h.page.submit();assert.equal(h.page.data.note,'今天也见到你了');assert.equal(h.sent[0].entryKind,'sticky_note');assert.equal(h.sent[0].noteNameConsent,false);
 fail=false;await h.page.submit();assert.equal(h.sent[0].requestKey,h.sent[1].requestKey);assert.equal(h.sent[0].observedAt,h.sent[1].observedAt);assert.ok(h.page.data.receipt.includes('审核通过'));assert.equal(h.page.data.items.length,1);assert.equal(h.page.data.note,'');h.page.onUnload();
});
test('新照片提示只保存编号和已看时间，读失败可看相册，不提示未来或过旧照片',()=>{
 let saved;const module={exports:{}};const wx={getStorageSync:()=>saved,setStorageSync:(key,value)=>{saved=value;}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/utils/new-photos.js'),'utf8'),{module,exports:module.exports,wx,Date,Number});
 const api=module.exports,now=Date.now(),cat={_id:'cat_one',name:'不保存的名字',coverFileId:'不保存的图片',latestPhotoApprovedAt:new Date(now-1000).toISOString()};
 assert.equal(api.hasNew(cat,now),true);api.markSeen(cat);assert.equal(api.hasNew(cat,now),false);assert.ok(!JSON.stringify(saved).includes('不保存'));
 assert.equal(api.hasNew({...cat,latestPhotoApprovedAt:new Date(now+1000).toISOString()},now),false);
 assert.equal(api.hasNew({...cat,latestPhotoApprovedAt:new Date(now-8*86400000).toISOString()},now),false);
 wx.getStorageSync=()=>{throw new Error('storage');};wx.setStorageSync=()=>{throw new Error('storage');};assert.doesNotThrow(()=>api.markSeen(cat));
});

test('便利贴手动刷新重新核验全部已加载页，保留较早留言',async()=>{
 const h=notesHarness();await h.page.onLoad({id:'cat_one'});await h.page.more();assert.equal(h.page.data.items.length,2);
 await h.page.load(false,true);assert.deepEqual(h.calls,[null,'offset_20',null,'offset_20']);
 assert.deepEqual(Array.from(h.page.data.items,row=>row._id),['first','second']);assert.equal(h.page._loadedPages,2);
 h.page._visible=false;h.c.advance(30001);assert.equal(h.page.data.items.length,2);h.page.onUnload();
});
test('便利贴成功提交后清除完成请求，再写相同文字产生新的投稿编号',async()=>{
 const h=notesHarness();await h.page.onLoad({id:'cat_one'});
 h.page.inputNote({detail:{value:'今天也见到你了'}});await h.page.submit();
 assert.equal(h.page._signature,'');assert.equal(h.page._key,'');assert.equal(h.page._observedAt,'');
 h.page.inputNote({detail:{value:'今天也见到你了'}});await h.page.submit();
 assert.equal(h.sent.length,2);assert.notEqual(h.sent[0].requestKey,h.sent[1].requestKey);assert.equal(h.sent[0].description,h.sent[1].description);h.page.onUnload();
});

test('收藏、赠予、改赠和撤回只提交各自操作，历史评分不变，徽章数量以返回值为准',async()=>{
 const rating=Object.fromEntries(data.DIMENSIONS.map(d=>[d.key,3]));
 const mine={version:4,rating,badge:'',favorite:false};
 const requests=[];
 const h=component({
  mine:async()=>({available:true,mine:{...mine}}),
  save:async p=>{
   requests.push([p.kind,p.value,p.expectedVersion]);assert.equal('rating' in p,false);
   mine[p.kind]=p.value;mine.version++;
   const summary=data.publicCommunity({ratingCount:1,ratingSums:rating,badgeCounts:mine.badge?{[mine.badge]:7}:{}});
   return {mine:{...mine},summary};
  }
 });
 await tick();await h.c.favorite();
 const pick=key=>h.c.giveBadge({currentTarget:{dataset:{key}}});
 await pick('invalid');await pick('sunshine');
 assert.equal(h.c.data.summary.badges.find(b=>b.key==='sunshine').count,7);
 await pick('friendly');assert.equal(h.c.data.mine.badge,'friendly');
 await pick('friendly');assert.equal(h.c.data.mine.badge,'');
 assert.deepEqual(requests,[['favorite',true,4],['badge','sunshine',5],['badge','friendly',6],['badge','',7]]);
 assert.deepEqual(h.c.data.mine.rating,rating);assert.equal(h.c.data.summary.ratingCount,1);
 h.definition.lifetimes.detached.call(h.c);
});
test('慢请求只标记当前动作，失败结束等待而不伪造已收藏状态',async()=>{
 const wait=deferred();const h=component({save:()=>wait.promise});await tick();const saving=h.c.favorite();
 assert.equal(h.c.data.savingKind,'favorite');assert.equal(h.c.data.mine.favorite,false);
 wait.reject(new Error('offline'));await saving;assert.equal(h.c.data.savingKind,'');assert.equal(h.c.data.busy,false);assert.equal(h.c.data.errorAction,'favorite');h.definition.lifetimes.detached.call(h.c);
});
test('撤回徽章时标记当前徽章，并防止连点重复提交',async()=>{
 const wait=deferred();let count=0;const h=component({save:()=>{count++;return wait.promise;}});await tick();h.c.data.mine.badge=data.BADGES[0].key;
 const saving=h.c.giveBadge({currentTarget:{dataset:{key:data.BADGES[0].key}}});
 assert.equal(h.c.data.savingKind,'badge');assert.equal(h.c.data.savingBadge,data.BADGES[0].key);
 h.c.giveBadge({currentTarget:{dataset:{key:data.BADGES[1].key}}});assert.equal(count,1);
 wait.reject(new Error('offline'));await saving;assert.equal(h.c.data.savingBadge,'');h.definition.lifetimes.detached.call(h.c);
});
test('便利贴收起和恢复不丢稿，未提交离开可取消，成功后移除提醒',async()=>{
 const alerts=[];const h=notesHarness({wx:{enableAlertBeforeUnload:()=>alerts.push(true),disableAlertBeforeUnload:()=>alerts.push(false),showModal:async()=>({confirm:false})}});await h.page.onLoad({id:'cat_one'});
 h.page.toggleWriting();assert.equal(h.page.data.noteFocused,true);
 h.page.inputNote({detail:{value:'  '}});assert.equal(h.page.data.noteReady,false);assert.equal(h.page._exitGuard.dirty(),false);
 h.page.inputNote({detail:{value:'今天远远看到你'}});assert.equal(h.page.data.noteReady,true);assert.equal(alerts.at(-1),true);
 h.page.toggleWriting();assert.equal(h.page.data.writing,false);h.page.toggleWriting();assert.equal(h.page.data.note,'今天远远看到你');
 assert.equal(await h.page._exitGuard.confirmLeave(),false);assert.equal(h.sent.length,0);
 await h.page.submit();assert.equal(h.page.data.noteReady,false);assert.equal(h.page._exitGuard.dirty(),false);assert.equal(alerts.at(-1),false);h.page.onUnload();
});
test('留言保存失败继续保护草稿，提交期间的重复点击只写一次',async()=>{
 const wait=deferred();let calls=0;const h=notesHarness({submissions:{submitObservation:()=>{calls++;return wait.promise;}}});await h.page.onLoad({id:'cat_one'});h.page.inputNote({detail:{value:'遇见你很开心'}});
 const saving=h.page.submit();await h.page.submit();assert.equal(calls,1);assert.equal(h.page.data.submitting,true);wait.reject(new Error('offline'));await saving;
 assert.equal(h.page._exitGuard.dirty(),true);assert.equal(h.page.data.note,'遇见你很开心');assert.equal(h.page.data.submitting,false);h.page.onUnload();
});
test('已选分类重复点击与无效分类不触发重新加载',()=>{
 let definition;const events=[];vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/components/section-tabs/index.js'),'utf8'),{Component:d=>{definition=d;}});
 const c={data:{items:[{value:'profile'},{value:'album'}],active:'profile'},triggerEvent:(...args)=>events.push(args)};
 for(const value of ['profile','unknown','album'])definition.methods.select.call(c,{currentTarget:{dataset:{value}}});
 assert.equal(events.length,1);assert.equal(events[0][1].value,'album');
});
