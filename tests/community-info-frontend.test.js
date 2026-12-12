const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const {protectPage}=require('../miniprogram/utils/form-guard');const model=require('../miniprogram/utils/site-information-data');
const tick=()=>new Promise(r=>setImmediate(r));
function harness(type='team') {
 let page,answer=true,failSave=false,override;const calls=[],modals=[],alerts=[];const data={version:1,content:{developers:'原人员',releaseItems:[{version:'1.1.7',date:'2026-10-23',changes:['观察纯文字']}],supportItems:[],supportLegacyLines:[],hasQr:false,qrImage:''}};
 const user={userId:'admin',role:'super_volunteer',status:'active'};
 const wx={setNavigationBarTitle(){},showToast(){},enableAlertBeforeUnload(){alerts.push(true);},disableAlertBeforeUnload(){alerts.push(false);},async showModal(p){modals.push(p);return {confirm:answer};}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/community-info/index'),'utf8'),{Page:d=>{page=d;},require:name=>({'../../services/cloud':{async call(name,event){calls.push([name,event]);if(override)return override(name,event);if(event.action==='saveSiteInformation'){if(failSave)throw Error('保存断网');return {version:2,content:event.content};}if(event.section==='qr')return {version:data.version,content:{qrImage:data.content.qrImage}};return structuredClone(data);}},'../../utils/community-editor':require('../miniprogram/utils/community-editor'),'../../config/release-notes':[],'../../utils/site-information-data':model,'../../utils/form-guard':{protectPage},'../../utils/submission-draft':{currentDiscovery:()=>({date:'2026-10-24'})}}[name]),getApp:()=>({globalData:{user}}),wx,Date,JSON,Object,Array,Number,Error,Promise});
 page.data=structuredClone(page.data);page.setData=function(patch){for(const [key,value]of Object.entries(patch)){const keys=key.split('.');let obj=this.data;keys.slice(0,-1).forEach(k=>{obj=obj[k];});obj[keys.at(-1)]=value;}};page.onLoad({type});page.onShow();
 return{page,calls,modals,alerts,user,data,override:fn=>{override=fn;},ready:tick,answer:v=>{answer=v;},failSave:()=>{failSave=true;}};
}
const event=(key,value)=>({currentTarget:{dataset:{key}},detail:{value}});
test('团队入口只请求team内容，不请求qr；新增版本分字段并保留原日志',async()=>{const h=harness();await h.ready();await h.page.edit();assert.deepEqual(h.calls.map(c=>c[1].section),['team']);h.page.openItem({currentTarget:{dataset:{}}});h.page.rowField(event('version','1.1.8'));h.page.rowDate(event('', '2026-10-24'));h.page.rowField(event('body','更快\n更好编辑'));h.page.commitItem();assert.equal(h.page.data.draft.releaseItems.length,2);assert.equal(h.page.data.draft.releaseItems[0].version,'1.1.8');assert.equal(h.page._exitGuard.dirty(),true);assert.equal(h.alerts.at(-1),true);await h.page.save();const saved=h.calls.find(c=>c[1].action==='saveSiteInformation')[1];assert.equal(saved.section,'team');assert.equal(saved.content.qrImage,undefined);assert.equal(saved.content.supportItems,undefined);assert.equal(h.page.data.editing,false);});
test('取消编辑需确认；拒绝放弃保留内容；暂存后可继续填写',async()=>{const h=harness();await h.ready();await h.page.edit();h.page.field(event('developers','新人员'));h.answer(false);await h.page.closeEdit();assert.equal(h.page.data.editing,true);assert.equal(h.page.data.draft.developers,'新人员');h.page.stash();assert.equal(h.page.data.editing,false);assert.equal(h.page.data.hasDraft,true);await h.page.edit();assert.equal(h.page.data.draft.developers,'新人员');h.page.field(event('developers','继续编辑'));h.answer(true);await h.page.closeEdit();assert.equal(h.page.data.editing,false);assert.equal(h.page.data.hasDraft,false);assert.equal(h.modals.length,2);});
test('投喂列表首次不取码，主动编辑才取；金额输入校验且保存失败不清草稿',async()=>{const h=harness('support');await h.ready();assert.deepEqual(h.calls.map(c=>c[1].section),['support']);await h.page.edit();assert.deepEqual(h.calls.map(c=>c[1].section),['support','qr']);h.page.openItem({currentTarget:{dataset:{}}});h.page.rowField(event('amount','-1'));h.page.commitItem();assert.equal(h.page.data.rowFormOpen,true);assert.match(h.page.data.rowError,/金额/);h.page.rowField(event('amount','6.66'));h.page.commitItem();assert.equal(h.page.data.draft.supportItems[0].amountCents,666);h.failSave();await h.page.save();assert.equal(h.page.data.editing,true);assert.equal(h.page.data.draft.supportItems[0].amountCents,666);assert.match(h.page.data.editError,/断网/);});
test('移除只影响草稿且需确认，旧记录整理后才转换',async()=>{const h=harness('support');h.data.content.supportLegacyLines=['03/14 匿名 2元'];await h.ready();await h.page.load();await h.page.edit();h.page.openItem({currentTarget:{dataset:{legacy:0}}});assert.equal(h.page.data.legacyOriginal,'03/14 匿名 2元');h.page.rowField(event('amount','2'));h.page.commitItem();assert.equal(h.page.data.draft.supportLegacyLines.length,0);assert.equal(h.page.data.draft.supportItems.length,1);h.answer(false);await h.page.removeItem({currentTarget:{dataset:{index:0}}});assert.equal(h.page.data.draft.supportItems.length,1);h.answer(true);await h.page.removeItem({currentTarget:{dataset:{index:0}}});assert.equal(h.page.data.draft.supportItems.length,0);assert.equal(h.calls.filter(c=>c[1].action==='saveSiteInformation').length,0);});

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
test('重复读取共用请求，失败后允许重试，卸载后不回填状态',async()=>{
 const h=harness();await h.ready();const pending=deferred();h.override(()=>pending.promise);
 const a=h.page.load(),b=h.page.load();await h.ready();assert.equal(a,b);assert.equal(h.calls.length,2);
 pending.reject(Error('读取断网'));await a;assert.match(h.page.data.error,/断网/);assert.equal(h.page.data.loading,false);
 const next=deferred();h.override(()=>next.promise);const retry=h.page.load();await h.ready();assert.equal(h.calls.length,3);
 h.page.onUnload();const before=JSON.stringify(h.page.data);next.resolve({version:8,content:{developers:'晚到内容'}});await retry;
 assert.equal(JSON.stringify(h.page.data),before);
});
test('重复点击编辑不会丢失已填写内容，关闭码后晚到请求不重新打开',async()=>{
 const team=harness();await team.ready();await team.page.edit();team.page.field(event('developers','未保存修改'));await team.page.edit();assert.equal(team.page.data.draft.developers,'未保存修改');
 const h=harness('support');await h.ready();h.page.data.content.hasQr=true;
 const pending=deferred();h.override(()=>pending.promise);const opening=h.page.openQr();h.page.closeQr();
 pending.resolve({version:1,content:{qrImage:'data:image/png;base64,example'}});await opening;
 assert.equal(h.page.data.qrOpen,false);assert.equal(h.page.data.qrImage,'');assert.equal(h.page.data.qrLoading,false);
});
test('投喂草稿和保存只携带该区块的字段，编辑不改动公开原记录',async()=>{
 const h=harness('support');await h.ready();h.data.content.supportItems=[{date:'2026-10-24',nickname:'匿名',amountCents:666}];await h.page.load();await h.page.edit();
 assert.equal(h.page.data.draft.releaseItems,undefined);assert.equal(h.page.data.draft.developers,undefined);assert.equal(h.page.data.draft.supportItems[0].amountLabel,undefined);
 h.page.openItem({currentTarget:{dataset:{index:0}}});h.page.rowField(event('amount','8.88'));h.page.commitItem();
 assert.equal(h.page.data.supportRows[0].amountCents,666);assert.equal(h.page.data.draft.supportItems[0].amountCents,888);
 await h.page.save();const saved=h.calls.find(c=>c[1].action==='saveSiteInformation')[1].content;
 assert.equal(saved.supportItems[0].amountCents,888);assert.equal(saved.supportItems[0].amountLabel,undefined);assert.equal(saved.releaseItems,undefined);
});
