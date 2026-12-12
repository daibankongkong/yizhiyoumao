const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const service=require('../miniprogram/services/participation');
const draft=require('../miniprogram/utils/submission-draft');
function harness(name,overrides={}){
 let page;const api={getParticipation:async()=>({application:null,feedback:[],role:'user',rankingProfile:{nickname:'校园观察者',consent:false}}),applicationView:service.applicationView,feedbackView:service.feedbackView,submissionKey:service.submissionKey,...overrides};
 vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages',name,'index.js'),'utf8'),{Page:p=>page=p,require(n){const deps={'../../services/participation':api,'../../utils/page-experience': require('../miniprogram/utils/page-experience'), '../../utils/submission-draft':draft,'../../utils/dates':{dateLabel:v=>v},'../../config/enums':{DIRECTIONS:['猫咪观察','照片审核']}};if(n in deps)return deps[n];throw new Error(n);},wx:{stopPullDownRefresh(){},previewImage(){}},Date,Number,Object,Array,Promise,JSON,encodeURIComponent});
 page.data=structuredClone(page.data);page.setData=function(patch){for(const [key,value]of Object.entries(patch)){let o=this.data;const bits=key.split('.');for(const bit of bits.slice(0,-1))o=o[bit];o[bits[bits.length-1]]=value;}};
 return {page,api};
}
test('申请失败保留字段和请求编号，真实云端成功后才显示pending',async()=>{let fail=true;const keys=[];const h=harness('volunteer-apply',{async applyVolunteer(p){keys.push(p.requestKey);if(fail)throw new Error('network failed');return{id:'application-1',status:'pending',displayName:p.displayName};}});await h.page.onLoad();h.page.data.form.displayName='猫咪观察员';h.page.data.form.contactConsent=true;await h.page.submit();assert.equal(h.page.data.application,null);assert.equal(h.page.data.form.displayName,'猫咪观察员');assert.match(h.page.data.error,/检查网络.*重试/);fail=false;await h.page.submit();assert.equal(keys[0],keys[1]);assert.equal(h.page.data.application.status,'pending');});
test('重复点击申请提交只发一次请求，云端返回已有pending时重新读取本人申请',async()=>{let release,calls=0;const h=harness('volunteer-apply',{applyVolunteer(){calls++;return new Promise(resolve=>release=resolve);}});await h.page.onLoad();const pending=h.page.submit();await h.page.submit();assert.equal(calls,1);release({id:'one',status:'pending'});await pending;const h2=harness('volunteer-apply',{async applyVolunteer(){throw Object.assign(new Error('已有待审核申请'),{code:'APPLICATION_PENDING'});}});await h2.page.onLoad();h2.api.getParticipation=async()=>({application:{id:'existing',status:'pending'},role:'user'});await h2.page.submit();assert.equal(h2.page.data.application.id,'existing');});
test('反馈失败不假装成功，重试保持编号，改动正文使用新编号',async()=>{let fail=true;const keys=[];const h=harness('feedback',{async submitFeedback(p){keys.push(p.requestKey);if(fail)throw new Error('offline');return{id:'fb',status:'pending',description:p.description};}});await h.page.onLoad();h.page.data.form.description='按钮显示有问题';await h.page.submit();assert.equal(h.page.data.submitted,null);assert.equal(h.page.data.form.description,'按钮显示有问题');await h.page.submit();assert.equal(keys[0],keys[1]);h.page.data.form.description='修改后的描述';fail=false;await h.page.submit();assert.notEqual(keys[1],keys[2]);assert.equal(h.page.data.submitted.statusLabel,'待处理');});
test('周/月切换不被旧请求覆盖，零贡献不会出现虚构名次',async()=>{let first;const h=harness('leaderboard',{ranking(period){if(period==='week')return new Promise(resolve=>first=resolve);return Promise.resolve({items:[],my:{rank:null,validPhotoCount:0},startsAt:'2026-10-01',endsAt:'2026-11-01'});}});h.page.onLoad();await h.page.changePeriod({detail:{value:'month'}});first({items:[{nickname:'过期结果'}],my:{rank:1,validPhotoCount:99},startsAt:'2026-10-01',endsAt:'2026-11-01'});await new Promise(resolve=>setImmediate(resolve));assert.equal(h.page.data.period,'month');assert.equal(h.page.data.items.length,0);assert.equal(h.page.data.my.rank,null);assert.equal(h.page.data.my.validPhotoCount,0);});
test('榜单展示设置未加载时不能保存，保存失败保留用户选择',async()=>{let calls=0;const h=harness('leaderboard',{ranking:async()=>({items:[],my:{rank:null,validPhotoCount:0},startsAt:'2026-10-01',endsAt:'2026-11-01'}),async setRankingProfile(){calls++;throw new Error('连接失败');}});h.page._alive=true;await h.page.saveProfile();assert.equal(calls,0);await h.page.loadProfile();h.page.data.profile={nickname:'我的昵称',consent:true};await h.page.saveProfile();assert.equal(calls,1);assert.equal(h.page.data.profile.consent,true);assert.equal(h.page.data.profileSaved,false);});
test('贡献榜保留用户头像，图片加载失败时回退默认形象，个人头像可独立选择',async()=>{
 const h=harness('leaderboard',{ranking:async()=>({items:[{nickname:'猫友',avatarUrl:'https://example.test/avatar.jpg'}],my:{rank:null,validPhotoCount:0},startsAt:'2026-10-01',endsAt:'2026-11-01'})});
 h.page._alive=true;h.page._request=0;await h.page.load();assert.equal(h.page.data.items[0].avatarUrl,'https://example.test/avatar.jpg');
 h.page.avatarError({currentTarget:{dataset:{key:h.page.data.items[0].key}}});assert.equal(h.page.data.items[0].avatarUrl,'');
 h.page.changeAvatarConsent({detail:{value:true}});assert.equal(h.page.data.profile.avatarConsent,true);
 h.page.onHide();assert.equal(h.page.data.items.length,0);
});
test('公告不存在显示空状态，离开页面后异步结果不回填',async()=>{let finish;const h=harness('announcement-detail',{announcement:()=>new Promise(resolve=>finish=resolve)});const loading=h.page.onLoad({id:'missing'});h.page.onUnload();finish({id:'late',title:'late'});await loading;assert.equal(h.page.data.item,null);const h2=harness('announcement-detail',{announcement:async()=>null});await h2.page.onLoad({id:'missing'});assert.equal(h2.page.data.item,null);assert.equal(h2.page.data.error,'');assert.equal(h2.page.data.loading,false);});


test('申请和反馈不展示或提交联系方式，旧表单字段不会混入请求',async()=>{
 for(const name of ['volunteer-apply','feedback']){
  const payloads=[];const h=harness(name,{applyVolunteer:async p=>{payloads.push(p);return {id:'app',status:'pending'};},submitFeedback:async p=>{payloads.push(p);return {id:'feedback',status:'pending'};}});await h.page.onLoad();
  h.page.data.form.contact='legacy';h.page.data.form.contactConsent=true;await h.page.submit();
  assert.equal(payloads.length,1);assert.ok(!('contact' in payloads[0]));assert.ok(!('contactConsent' in payloads[0]));
  const markup=fs.readFileSync(path.resolve(__dirname,'../miniprogram/pages',name,'index.wxml'),'utf8');assert.ok(!markup.includes('field="contact"'));assert.ok(!markup.includes('form.contactConsent'));
  if(name==='volunteer-apply'){assert.ok(markup.includes('label="称呼"'));assert.ok(!markup.includes('昵称 / 姓名'));}
 }
});
