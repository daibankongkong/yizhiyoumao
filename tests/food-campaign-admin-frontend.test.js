const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const model=require('../cloud-shared/food-campaign-data'),routes=require('../miniprogram/config/routes');
function harness(){
 let page,readError=null,saveError=null,confirmAnswer=false,key=0;const calls=[],alerts=[],modals=[];let remote={version:0,content:model.defaults(),effectivePhase:'preparing'};
 const service={editor:async()=>{if(readError)throw readError;return structuredClone(remote);},save:async payload=>{calls.push(structuredClone(payload));if(saveError)throw saveError;remote={...remote,version:remote.version+1,content:payload.content};return structuredClone(remote);}};
 const wx={showToast(){},enableAlertBeforeUnload(){alerts.push(true);},disableAlertBeforeUnload(){alerts.push(false);},showModal:async p=>{modals.push(p);return{confirm:confirmAnswer};}};
 const deps={'../../services/food-campaign':service,'../../utils/food-campaign-data':model,'../../utils/form-guard':require('../miniprogram/utils/form-guard'),'../../utils/submission-draft':{requestKey:()=>`request_key_${++key}`},'../../config/routes':routes,'../../utils/navigation':{navigate:url=>calls.push({url})}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/food-campaign-manage/index'),'utf8'),{Page:p=>{page=p;},require:n=>{assert.ok(n in deps,n);return deps[n];},wx});
 page.data=structuredClone(page.data);page.setData=function(patch){for(const[k,v]of Object.entries(patch)){const parts=k.replace(/\[(\d+)\]/g,'.$1').split('.');let ref=this.data;for(const p of parts.slice(0,-1))ref=ref[p];ref[parts.at(-1)]=v;}};page.onLoad();
 return{page,calls,alerts,modals,remote,ready:()=>page.onShow(),readFail:e=>{readError=e;},saveFail:e=>{saveError=e;},yes:()=>{confirmAnswer=true;},advance:()=>{remote.version++;}};
}
const field=(field,value)=>({detail:{field,value}}),confirm={detail:{value:['confirmed']}};
test('读取授权后可编辑规则与数量，首次修改才提醒，确认保存后清理草稿保护',async()=>{
 const h=harness();await h.ready();assert.equal(h.page.data.allowed,true);assert.equal(h.page._exitGuard.dirty(),false);
 h.page.field(field('rewardSpec','50克试吃装'));h.page.field(field('totalText','50'));const id=h.page.data.form.rules[0].id;h.page.ruleField({detail:{field:'title',value:'原创照片'},currentTarget:{dataset:{id}}});assert.equal(h.page._exitGuard.dirty(),true);assert.equal(h.alerts.at(-1),true);
 h.page.addRule();const added=h.page.data.form.rules.at(-1);h.page.ruleField({detail:{field:'title',value:'一人一份'},currentTarget:{dataset:{id:added.id}}});h.page.ruleField({detail:{field:'body',value:'以公布规则为准'},currentTarget:{dataset:{id:added.id}}});h.page.confirm(confirm);await h.page.save();
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].content.total,50);assert.equal(h.calls[0].content.rules[0].title,'原创照片');assert.equal(h.calls[0].content.rules[0].id,undefined);assert.equal(h.page.data.version,1);assert.equal(h.page.data.changed,false);assert.equal(h.page._exitGuard.dirty(),false);
});
test('未确认、非法数量和缺少规则的征集不能保存；修改内容需重新确认',async()=>{
 const h=harness();await h.ready();h.page.field(field('title','修改后'));await h.page.save();assert.equal(h.calls.length,0);h.page.confirm(confirm);h.page.field(field('totalText','1e3'));assert.equal(h.page.data.confirmed,false);h.page.confirm(confirm);await h.page.save();assert.equal(h.calls.length,0);assert.match(h.page.data.saveError,/整数/);
 h.page.field(field('totalText','3'));h.page.phase({detail:{value:1}});h.page.confirm(confirm);await h.page.save();assert.equal(h.calls.length,0);assert.match(h.page.data.saveError,/补全/);
});
test('网络失败保留填写与请求编号，重试成功；版本冲突不会自动覆盖',async()=>{
 const h=harness();await h.ready();h.page.field(field('title','保留这份修改'));h.page.confirm(confirm);h.saveFail(Error('断网'));await h.page.save();const key=h.calls[0].requestKey;assert.equal(h.page.data.form.title,'保留这份修改');assert.equal(h.page.data.changed,true);h.saveFail(null);await h.page.save();assert.equal(h.calls[1].requestKey,key);
 h.page.field(field('title','另一份草稿'));h.page.confirm(confirm);h.saveFail(Object.assign(Error('其他人已更新'),{code:'CONFLICT'}));await h.page.save();assert.equal(h.page.data.versionConflict,true);const count=h.calls.length;await h.page.save();assert.equal(h.calls.length,count);assert.equal(h.page.data.form.title,'另一份草稿');
});
test('刷新会提醒未保存修改，取消保留；返回页面重新验权且不覆盖草稿',async()=>{
 const h=harness();await h.ready();h.page.field(field('title','本地草稿'));await h.page.refresh();assert.equal(h.page.data.form.title,'本地草稿');assert.equal(h.modals.length,1);h.page.onHide();h.advance();await h.page.onShow();assert.equal(h.page.data.form.title,'本地草稿');assert.equal(h.page.data.versionConflict,true);h.yes();await h.page.refresh();assert.equal(h.page.data.version,1);assert.equal(h.page.data.changed,false);
});
test('撤权后隐藏编辑表单；读取失败不会伪装为可编辑；保存失败撤权同样关闭编辑',async()=>{
 const h=harness();h.readFail(Object.assign(Error('需要志愿者权限'),{code:'FORBIDDEN'}));await h.ready();assert.equal(h.page.data.allowed,false);assert.equal(h.page.data.ready,false);h.readFail(null);await h.page.refresh();h.page.field(field('title','待保存'));h.page.confirm(confirm);h.saveFail(Object.assign(Error('权限已撤销'),{code:'FORBIDDEN'}));await h.page.save();assert.equal(h.page.data.allowed,false);assert.equal(h.page.data.ready,false);
});
