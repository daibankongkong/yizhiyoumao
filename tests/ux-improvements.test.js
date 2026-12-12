const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { createStore, TTL } = require('../miniprogram/utils/local-drafts');
const { enhancePage } = require('../miniprogram/utils/page-experience');
const { submitAttempt } = require('../miniprogram/utils/submission-attempt');
let userId = 'draft-user-a';
global.getApp = () => ({globalData:{user:{userId}}});
function platform() {
 const storage=new Map(),files=new Map(),removed=[],modals=[];
 const manager={unlink(p){removed.push(p.filePath);files.delete(p.filePath);if(p.success)p.success();},access(p){(files.has(p.path)?p.success:p.fail)();},getFileInfo(p){p.success({size:200});},copyFile(p){files.set(p.destPath,files.get(p.srcPath)||'image');p.success();}};
 const wx={env:{USER_DATA_PATH:'/local'},getStorageSync:key=>storage.has(key)?structuredClone(storage.get(key)):'',setStorageSync:(key,value)=>storage.set(key,structuredClone(value)),getFileSystemManager:()=>manager,
 getImageInfo:p=>p.success({width:100,height:100,type:'jpeg'}),showModal:async p=>{modals.push(p);return{confirm:true};},showToast(){},enableAlertBeforeUnload(){},disableAlertBeforeUnload(){}};
 return{wx,storage,files,removed,modals};
}
function pageHarness(h,name='upload',extra={}) {
 const definition={data:{success:false,demo:false,loading:false,submitting:false,uploading:false,photoPath:'',uploadSessionId:'',location:'',description:'',date:'2026-10-01',time:'10:00',cats:[{_id:'cat-one',name:'一号'}],catIndex:0,selectedCatId:'cat-one',confirmed:false,...extra},
 onLoad(){this._alive=true;this._requestKey='note_original';},onUnload(){this._alive=false;},changeField(e){this.setData({[e.detail.field]:e.detail.value});},field(e){this.setData({['form.'+e.detail.field]:e.detail.value});},loadDetail:async function(id){this.setData({allowed:true,detail:{id,profileVersion:2},form:{name:'原名',reason:''}});},close(){this.setData({detail:null});},save:async function(){},submit:async function(){}};
 const page=enhancePage(name,definition,h.wx);page.data=structuredClone(page.data);page.setData=function(patch){for(const[k,v]of Object.entries(patch)){const parts=k.split('.');let ref=this.data;for(const key of parts.slice(0,-1))ref=ref[key];ref[parts.at(-1)]=v;}};
 return page;
}
test('草稿按账号隔离，过期和超出上限只回收本模块照片',()=>{
 const h=platform(),a=createStore(h.wx,'a'),b=createStore(h.wx,'b');
 a.save('upload',{description:'甲',photoPath:'/local/yzym-form-draft-old.jpg'});assert.equal(b.read('upload'),null);
 const [key]=h.storage.keys();const rows=h.storage.get(key);rows.upload.updatedAt=Date.now()-TTL-1;h.storage.set(key,rows);assert.equal(a.read('upload'),null);assert.ok(h.removed.includes('/local/yzym-form-draft-old.jpg'));
 a.save('outside',{photoPath:'/local/keep-user-photo.jpg'});a.remove('outside');assert.ok(!h.removed.includes('/local/keep-user-photo.jpg'));
 for(let i=0;i<10;i++)a.save('cat:'+i,{form:{name:String(i)}});assert.ok(Object.keys(h.storage.get(key)).length<=8);
});
test('投稿草稿保留文字、照片、发现时间与请求编号，恢复后重新确认猫咪',async()=>{
 const h=platform();global.wx=h.wx;userId='draft-user-a';h.files.set('/selected.jpg','image');
 const first=pageHarness(h);await first.onLoad({});first.changeField({detail:{field:'description',value:'在台阶休息'}});first.setData({location:'食堂',photoPath:'/selected.jpg',uploadSessionId:'sealed-session',confirmed:true});await first.saveLocalDraft();
 const row=createStore(h.wx,userId).read('upload');assert.equal(row.requestKey,'note_original');assert.equal(row.description,'在台阶休息');assert.match(row.photoPath,/yzym-form-draft-/);assert.equal(h.files.get(row.photoPath),'image');
 first.onUnload();const second=pageHarness(h);await second.onLoad({});assert.equal(second.data.draftAvailable,true);await second.resumeLocalDraft();assert.equal(second.data.location,'食堂');assert.equal(second.data.time,'10:00');assert.equal(second.data.confirmed,false);assert.equal(second.data.uploadSessionId,'sealed-session');second.onUnload();
});
test('照片失效时保留文字并要求重新选图，不把不存在的本机照片当作可提交照片',async()=>{
 const h=platform();userId='draft-user-a';createStore(h.wx,userId).save('upload',{description:'草稿文字',photoPath:'/local/yzym-form-draft-lost.jpg',uploadSessionId:'expired-session',requestKey:'note_keep'});
 const page=pageHarness(h);await page.onLoad({});await page.resumeLocalDraft();assert.equal(page.data.description,'草稿文字');assert.equal(page.data.uploadSessionId,'');assert.match(page.data.photoError,/失效/);page.onUnload();
});
test('从投稿入口明确选择续填才自动恢复对应草稿，未选续填仍等待本人操作', async () => {
 const h=platform(); userId='draft-user-a';
 createStore(h.wx,userId).save('upload',{description:'已有猫咪照片草稿',requestKey:'keep-photo-key'});
 createStore(h.wx,userId).save('new-cat',{description:'新猫线索草稿',requestKey:'keep-new-key'});
 const plain=pageHarness(h); await plain.onLoad({}); assert.equal(plain.data.description,''); assert.equal(plain.data.draftAvailable,true); plain.onUnload();
 for(const [name,description,key] of [['upload','已有猫咪照片草稿','keep-photo-key'],['new-cat','新猫线索草稿','keep-new-key']]) {
  const page=pageHarness(h,name); await page.onLoad({resumeDraft:'1'});
  assert.equal(page.data.description,description); assert.equal(page._requestKey,key); assert.equal(page.data.confirmed,false); assert.equal(page.data.draftAvailable,false); page.onUnload();
 }
});
test('成功提交清理对应草稿，切换账号不会保存或读取前一个账号草稿',async()=>{
 const h=platform();userId='draft-user-a';const page=pageHarness(h);await page.onLoad({});page.changeField({detail:{field:'location',value:'图书馆'}});await page.saveLocalDraft();userId='draft-user-b';await page.saveLocalDraft();assert.equal(createStore(h.wx,'draft-user-b').read('upload'),null);
 userId='draft-user-a';page.setData({success:true});assert.equal(createStore(h.wx,userId).read('upload'),null);page.onUnload();
});
test('档案草稿版本过期时保留参考，不覆盖最新档案',async()=>{
 const h=platform();userId='draft-user-a';createStore(h.wx,userId).save('cat:cat-one',{version:1,form:{name:'旧草稿',reason:'待核对'}});
 const page=pageHarness(h,'cat-maintain',{allowed:true,detail:null,form:{}});await page.onLoad({});await page.loadDetail('cat-one');await page.resumeLocalDraft();assert.equal(page.data.form.name,'原名');assert.match(page.data.draftNotice,/已有更新/);assert.equal(page.data.draftAvailable,true);page.onUnload();
});
test('草稿写入失败不显示保存成功，不影响继续填写',async()=>{
 const h=platform();h.wx.setStorageSync=()=>{throw new Error('quota');};const page=pageHarness(h);await page.onLoad({});page.changeField({detail:{field:'description',value:'内容'}});await page.saveLocalDraft();assert.equal(page.data.draftSaved,false);assert.match(page.data.draftNotice,/未能保存/);assert.equal(page.data.description,'内容');page.onUnload();
});
test('网络结果不明保留原提交，核对时复用完全相同的请求，明确拒绝解除锁定',async()=>{
 const payload={requestKey:'note_same',catId:'cat-one',uploadSessionId:'session-a'},calls=[];let network=true;
 const api={submitPhoto:async p=>{calls.push(structuredClone(p));if(network)throw new Error('timeout');return{id:'photo-one',status:'pending'};}};
 const page={data:{},setData(p){Object.assign(this.data,p);},_draftPersistence:{save:async()=>{}}};
 await assert.rejects(submitAttempt(page,'submitPhoto',payload,api));assert.equal(page.data.submissionUncertain,true);assert.deepEqual(page._pendingSubmission.payload,payload);
 const original=page._pendingSubmission;page._pendingSubmission=null;network=false;await submitAttempt(page,original.method,original.payload,api);assert.deepEqual(calls[0],calls[1]);assert.equal(page._pendingSubmission,null);
 await assert.rejects(submitAttempt(page,'submitPhoto',payload,{submitPhoto:async()=>{throw Object.assign(new Error('expired'),{code:'UPLOAD_EXPIRED'});}}));assert.equal(page.data.submissionUncertain,false);
});
test('未确认的提交随草稿恢复，保留原请求和照片会话，不生成新投稿编号',async()=>{
 const h=platform();userId='draft-user-a';const pending={method:'submitPhoto',payload:{requestKey:'note_pending',uploadSessionId:'old-session'}};
 createStore(h.wx,userId).save('upload',{description:'待核对',requestKey:'note_pending',uploadSessionId:'old-session',pendingSubmission:pending});
 const page=pageHarness(h);await page.onLoad({});await page.resumeLocalDraft();assert.deepEqual(page._pendingSubmission,pending);assert.equal(page.data.submissionUncertain,true);assert.equal(page.data.uploadSessionId,'old-session');assert.equal(page._requestKey,'note_pending');page.onUnload();
});
function retryHarness(row) {
 let calls=0,uploads=0;const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/utils/submission-retry'),'utf8'),{module,require:name=>name==='../services/submissions'?{getRejected:async()=>{calls++;return row;},uploadSelectedPhoto:async()=>{uploads++;}}:require('../miniprogram/utils/submission-draft')});
 const page={data:{cats:[{_id:'cat-one',name:'一号'}]},onLoad(){this._alive=true;},setData(p){Object.assign(this.data,p);}};
 return{page:module.exports.withSubmissionRetry('upload',page),calls:()=>calls,uploads:()=>uploads};
}
test('修改后重投稿读取当前本人记录，保留原时间地点和原因，不自动上传照片',async()=>{
 const h=retryHarness({id:'old-one',catId:'cat-one',status:'rejected',discoveredAt:'2026-10-01T02:30:00.000Z',discoveredLocation:'食堂',description:'原说明',reviewReason:'请补清晰照片',hasImage:true});
 await h.page.onLoad({retryId:'old-one'});assert.equal(h.calls(),1);assert.equal(h.uploads(),0);assert.equal(h.page.data.date,'2026-10-01');assert.equal(h.page.data.time,'10:30');assert.equal(h.page.data.location,'食堂');assert.equal(h.page.data.retryReason,'请补清晰照片');assert.equal(h.page.data.confirmed,false);
});
test('本人记录状态改变或不是拒绝记录时，不允许进入重投流程',async()=>{
 let sent;const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/submissions'),'utf8'),{module,require:name=>({'../config/env':{mode:'cloud'},'./cloud':{call:async(n,p)=>{sent=p;return{status:'approved'};}},'./auth':{},'../utils/dates':{dateLabel(){}},'../utils/submission-draft':require('../miniprogram/utils/submission-draft')})[name],getApp:()=>({globalData:{user:{userId}}})});
 await assert.rejects(module.exports.getRejected('photos','mine'),/状态已有变化/);assert.equal(sent.action,'getMine');assert.equal(sent.id,'mine');
});

test('删除草稿后离开不会重新保存；再次编辑后可保存新草稿',async()=>{
 const h=platform();userId='draft-user-a';const page=pageHarness(h);await page.onLoad({});page.changeField({detail:{field:'location',value:'食堂'}});await page.saveLocalDraft();await page.discardLocalDraft();page.onHide();assert.equal(createStore(h.wx,userId).read('upload'),null);
 page.changeField({detail:{field:'location',value:'图书馆'}});await page.saveLocalDraft();assert.equal(createStore(h.wx,userId).read('upload').location,'图书馆');page.onUnload();
});
test('照片保存过程中提交成功，迟到的本机副本不能复活已清理的草稿',async()=>{
 const h=platform();global.wx=h.wx;userId='draft-user-a';let finish;const manager=h.wx.getFileSystemManager(),copy=manager.copyFile;manager.copyFile=p=>{finish=()=>copy(p);};
 const page=pageHarness(h);await page.onLoad({});page.setData({photoPath:'/selected.jpg',description:'猫咪'});const pending=page.saveLocalDraft();await new Promise(setImmediate);assert.equal(typeof finish,'function');page.setData({success:true});finish();await pending;assert.equal(createStore(h.wx,userId).read('upload'),null);assert.ok(h.removed.some(path=>path.startsWith('/local/yzym-form-draft-')));page.onUnload();
});
