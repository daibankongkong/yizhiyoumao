const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const routes = require('../miniprogram/config/routes');
const { enhancePage } = require('../miniprogram/utils/page-experience');
function navHarness(initial = []) {
  const stack = initial.map(row => typeof row === 'string' ? {route: row.slice(1), options: {}} : row);
  const calls = [], toasts = []; let fail = false, paused = false, resume;
  const wx = { showToast: p => toasts.push(p.title) };
  for (const method of ['navigateTo', 'navigateBack', 'redirectTo', 'switchTab']) wx[method] = p => {
    calls.push({method, url:p.url, delta:p.delta});
    const execute = () => {
      if (fail) return p.fail({errMsg:method+':fail'});
      if (method === 'navigateBack') stack.splice(stack.length-p.delta, p.delta);
      else {
        const [route, query] = p.url.split('?'), row = {route:route.slice(1), options:Object.fromEntries(new URLSearchParams(query))};
        if (method === 'switchTab') stack.splice(0,stack.length,row);
        else if (method === 'redirectTo') stack.splice(stack.length-1,1,row);
        else stack.push(row);
      }
      p.success({});
    };
    if (paused) resume=execute; else execute();
  };
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/utils/navigation'),'utf8'), {module,require:()=>routes,wx,getCurrentPages:()=>stack});
  return {api:module.exports,stack,calls,toasts,fail(value){fail=value;},pause(){paused=true;},resume(){paused=false;resume();}};
}
test('快速连点只打开一个页面，完成后同页再点也不叠加', async () => {
  const h=navHarness([routes.home]);h.pause();const first=h.api.navigate(routes.upload);await Promise.resolve();
  assert.equal(await h.api.navigate(routes.upload),false);h.resume();assert.equal(await first,true);await h.api.navigate(routes.upload);assert.equal(h.calls.length,1);
});
test('跳转失败能再次点击，tab跳转去掉查询参数，不接收无效路由', async()=>{
  const h=navHarness([routes.home]);h.fail(true);assert.equal(await h.api.navigate(routes.upload),false);assert.equal(h.toasts.length,1);
  h.fail(false);await h.api.navigate(routes.me+'?unused=yes');assert.equal(h.calls.at(-1).method,'switchTab');assert.equal(h.calls.at(-1).url,routes.me);
  assert.equal(await h.api.navigate('/pages/not-found/index'),false);assert.equal(h.calls.length,2);
});
test('正常返回来源页，单独打开时回首页；用户取消不弹错误、不跳首页', async()=>{
  const h=navHarness([routes.map,routes.cat_detail]);await h.api.back();assert.equal(h.stack[0].route,routes.map.slice(1));assert.equal(h.calls[0].delta,1);
  const single=navHarness([routes.cat_detail]);await single.api.back();assert.equal(single.calls[0].method,'switchTab');assert.equal(single.calls[0].url,routes.home);
  const canceled=navHarness([{route:routes.upload.slice(1),_exitGuard:{confirmLeave:async()=>false}}]);await canceled.api.back();assert.equal(canceled.calls.length,0);assert.equal(canceled.toasts.length,0);
});
test('查看结果收起上传与新猫任务，返回仍是最初来源页',async()=>{
  const h=navHarness([routes.home,routes.cat_detail,routes.upload,routes.new_cat]);await h.api.finish(routes.my_uploads+'?type=newCats');
  assert.deepEqual(h.calls.map(c=>c.method),['navigateBack','redirectTo']);assert.equal(h.calls[0].delta,1);assert.equal(h.stack.length,3);assert.equal(h.stack[1].route,routes.cat_detail.slice(1));
  await h.api.back();assert.equal(h.stack.at(-1).route,routes.cat_detail.slice(1));
});
test('已有相同记录页时复用；另一只猫的档案不能误当同页',async()=>{
  const h=navHarness([routes.me,routes.my_uploads,routes.upload]);await h.api.finish(routes.my_uploads);assert.equal(h.calls[0].method,'navigateBack');assert.equal(h.stack.length,2);
  const cats=navHarness([routes.home,{route:routes.cat_detail.slice(1),options:{id:'cat-1'}}]);await cats.api.navigate(routes.cat_detail+'?id=cat-2');assert.equal(cats.calls[0].method,'navigateTo');
});
test('成功页返回浏览跳过连续任务页，不在两张表单之间来回',async()=>{
  const h=navHarness([routes.home,routes.cat_detail,routes.upload,routes.new_cat]);await h.api.back(routes.home,{skipTasks:true});assert.equal(h.calls[0].delta,2);assert.equal(h.stack.at(-1).route,routes.cat_detail.slice(1));
});
test('投稿完成后返回或查看结果会收起类型选择页，下一次返回不落入空表单', async () => {
  const h = navHarness([routes.home, routes.submission_entry, routes.upload, routes.new_cat]);
  await h.api.back(routes.home, { skipTasks: true }); assert.equal(h.stack.length, 1); assert.equal(h.calls[0].delta, 3);
  const result = navHarness([routes.food_campaign, routes.submission_entry, routes.new_cat]);
  await result.api.finish(routes.my_uploads + '?type=newCats'); assert.equal(result.stack.length, 2);
  await result.api.back(); assert.equal(result.stack.at(-1).route, routes.food_campaign.slice(1));
});
function guardHarness(name='upload', patch={}) {
  const alerts=[],modals=[],positions=[],toasts=[];let confirm=false;
  const wx={enableAlertBeforeUnload:()=>alerts.push(true),disableAlertBeforeUnload:()=>alerts.push(false),showModal:async p=>{modals.push(p);return{confirm};},showToast:p=>toasts.push(p.title),pageScrollTo:p=>positions.push(p.scrollTop),nextTick:fn=>fn()};
  const page=enhancePage(name,{data:{success:false,submitting:false,uploading:false,photoPath:'',uploadSessionId:'',location:'',description:'',date:'2026-10-18',time:'10:00',form:{name:'原名字'},allowed:true,detail:{id:'cat-one'},profileOpen:true,profileReady:true,profileNickname:'原昵称',profileAvatarPath:'',profileRemoveAvatar:false,...patch},
    onLoad(){this._alive=true;},onUnload(){this._alive=false;},changeField(e){this.setData({[e.detail.field]:e.detail.value});},field(e){this.setData({['form.'+e.detail.field]:e.detail.value});},changeTab(e){this.setData({type:e.detail.value,detail:null});},nickname(e){this.setData({'profile.nickname':e.detail.value,profileSaved:false});},profileNicknameChange(e){this.setData({profileNickname:e.detail.value});},closeProfile(){this.setData({profileOpen:false});},close(){this.setData({detail:null});},open(){this.setData({detail:{id:'cat-two'}});}
  },wx);
  page.data=structuredClone(page.data);page.setData=function(patch){for(const[key,value]of Object.entries(patch)){const parts=key.split('.');let ref=this.data;for(const part of parts.slice(0,-1))ref=ref[part];ref[parts.at(-1)]=value;}};page.onLoad();
  return {page,wx,alerts,modals,positions,toasts,yes(){confirm=true;}};
}
test('只在实际修改后提醒，改回原值解除；成功、隐藏、销毁不留下全局拦截',()=>{
  const h=guardHarness();assert.equal(h.page._exitGuard.dirty(),false);h.page.changeField({detail:{field:'description',value:'看到猫咪休息'}});assert.equal(h.page._exitGuard.dirty(),true);assert.equal(h.alerts.at(-1),true);
  h.page.changeField({detail:{field:'description',value:''}});assert.equal(h.page._exitGuard.dirty(),false);assert.equal(h.alerts.at(-1),false);
  h.page.changeField({detail:{field:'location',value:'图书馆'}});h.page.onHide();assert.equal(h.alerts.at(-1),false);h.page.onShow();assert.equal(h.alerts.at(-1),true);h.page.setData({success:true});assert.equal(h.alerts.at(-1),false);h.page.onUnload();
});
test('编辑中返回列表可继续编辑，确认放弃后才关闭，并恢复原列表滚动位置',async()=>{
  const h=guardHarness('cat-maintain',{detail:null});h.page.onPageScroll({scrollTop:728});await h.page.open();assert.equal(h.positions.at(-1),0);h.page.field({detail:{field:'name',value:'新名字'}});
  await h.page.close();assert.equal(h.page.data.detail.id,'cat-two');assert.equal(h.modals.length,1);h.yes();await h.page.close();assert.equal(h.page.data.detail,null);assert.equal(h.positions.at(-1),728);
});
test('个人资料弹层取消保留昵称，提交处理中不允许关闭',async()=>{
  const h=guardHarness('me');h.page.profileNicknameChange({detail:{value:'猫咪同学'}});await h.page.closeProfile();assert.equal(h.page.data.profileOpen,true);h.yes();h.page.setData({savingProfile:true});await h.page.closeProfile();assert.equal(h.page.data.profileOpen,true);assert.match(h.toasts.at(-1),/正在处理/);h.page.setData({savingProfile:false});await h.page.closeProfile();assert.equal(h.page.data.profileOpen,false);
});
test('旧基础库缺少返回提醒接口时表单照常填写，应用内取消仍受保护',async()=>{
  const h=guardHarness('cat-maintain');delete h.wx.enableAlertBeforeUnload;delete h.wx.disableAlertBeforeUnload;h.page.field({detail:{field:'name',value:'新名字'}});await h.page.close();assert.ok(h.page.data.detail);h.page.onUnload();
});
test('榜单展示设置保存后解除提醒，再编辑仍能重新保护',()=>{
  const h=guardHarness('leaderboard',{profileLoaded:true,profileSaved:false,profile:{nickname:'校园观察者',consent:false}});
  h.page.nickname({detail:{value:'观察员'}});assert.equal(h.page._exitGuard.dirty(),true);
  h.page.setData({profileSaved:true});assert.equal(h.page._exitGuard.dirty(),false);assert.equal(h.alerts.at(-1),false);
  h.page.nickname({detail:{value:'新名字'}});assert.equal(h.page._exitGuard.dirty(),true);
});
test('离开确认期间详情被权限清空，不执行迟到的放弃操作',async()=>{
  const h=guardHarness('cat-maintain');let resolve;h.wx.showModal=()=>new Promise(r=>resolve=r);h.page.field({detail:{field:'name',value:'新名字'}});const close=h.page.close();h.page.setData({allowed:false,detail:null});resolve({confirm:true});await close;assert.equal(h.page.data.detail,null);assert.equal(h.page.data.form.name,'新名字');
});
