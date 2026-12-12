const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {createPublicView}=require('../miniprogram/utils/public-view');
const routes=require('../miniprogram/config/routes');
const cat={_id:'cat_test',name:'小橘',coverFileId:'',community:{}};
function harness(kind='cat-detail',overrides={}){
 let page;const titles=[],state={stack:[],title:''};
 const catalog={getCat:async()=>cat,listNotes:async()=>({catAvailable:true,items:[],nextCursor:null}),...overrides};
 const wx={setNavigationBarTitle({title}){titles.push(title);state.title=title;},stopPullDownRefresh(){}};
 const deps={'../../utils/submission-availability':{watchSubmissionAvailability:page=>page},'../../config/env':{mode:'cloud'},'../../services/catalog':catalog,'../../utils/public-view':{createManualView: require('../miniprogram/utils/public-view').createManualView,createPublicView,REFRESH_AFTER:25000},'../../config/routes':routes,'../../utils/navigation':{navigate(){}},'../../services/images':{previewPublicImage:async()=>{}},'../../utils/form-guard':require('../miniprogram/utils/form-guard'),'../../services/submissions':{},'../../utils/dates':{dateLabel:()=>''},'../../utils/submission-draft':require('../miniprogram/utils/submission-draft')};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages',kind,'index.js'),'utf8'),{Page:p=>{page=p;},require:n=>deps[n],wx,getCurrentPages:()=>state.stack,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},Date,encodeURIComponent});
 page.data=structuredClone(page.data);page.setData=function(patch){for(const[k,v]of Object.entries(patch)){const keys=k.split('.');let target=this.data;for(const key of keys.slice(0,-1))target=target[key];target[keys.at(-1)]=v;}};
 state.stack=[page];return{page,state,titles,catalog};
}
test('从便利贴或分享面板返回新鲜档案时立即恢复标题，无需额外读取',async()=>{
 let reads=0;const h=harness('cat-detail',{getCat:async()=>{reads++;return cat;}});await h.page.onLoad({id:cat._id});h.page.onShow();h.page.onHide();
 h.state.title='小橘的便利贴墙';h.page.onShow();assert.equal(h.state.title,'小橘 · 猫咪档案');assert.equal(reads,1);h.page.onUnload();
});
test('后台档案异步读取不覆盖当前便利贴页的标题，即使隐藏事件尚未送达',async()=>{
 let resolve;const h=harness('cat-detail',{getCat:()=>new Promise(r=>{resolve=r;})});const loading=h.page.onLoad({id:cat._id});h.state.stack=[h.page,{route:'pages/cat-notes/index'}];h.state.title='小橘的便利贴墙';
 resolve(cat);await loading;assert.equal(h.state.title,'小橘的便利贴墙');h.page.onUnload();
});
test('后台便利贴读取不会修改当前分享打开的档案标题',async()=>{
 let resolve;const h=harness('cat-notes',{listNotes:()=>new Promise(r=>{resolve=r;})});const loading=h.page.onLoad({id:cat._id});await new Promise(r=>setImmediate(r));h.state.stack=[h.page,{route:'pages/cat-detail/index'}];h.state.title='小橘 · 猫咪档案';
 resolve({catAvailable:true,items:[],nextCursor:null});await loading;assert.equal(h.state.title,'小橘 · 猫咪档案');h.page.onUnload();
});
test('从分享界面返回便利贴页也恢复自己的标题',async()=>{
 const h=harness('cat-notes');await h.page.onLoad({id:cat._id});h.page.onShow();h.page.onHide();h.state.title='其他页面标题';h.page.onShow();assert.equal(h.state.title,'小橘的便利贴墙');h.page.onUnload();
});
test('分享档案明确携带档案标题与档案路由，不带便利贴路径',async()=>{
 const h=harness();await h.page.onLoad({id:cat._id});const share=h.page.onShareAppMessage();assert.ok(share.title.includes('猫咪档案'));assert.equal(share.path,routes.cat_detail+'?id='+cat._id);assert.ok(!share.path.includes('cat-notes'));h.page.onUnload();
});
