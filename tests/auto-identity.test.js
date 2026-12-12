const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const tick = () => new Promise(r => setImmediate(r));
function deferred() { let resolve, reject; const promise = new Promise((a,b) => { resolve=a;reject=b; }); return {promise,resolve,reject}; }
function harness(mode='cloud') {
 let auth, definition, calls=0, response=deferred(), initializations=0;
 const config={mode,cloudEnvId:'test-env'};
 const app={globalData:{user:null,cloudReady:false},};
 let registered=false; queueMicrotask(()=>{registered=true;});
 vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/services/auth.js'),'utf8'),{
  module:{set exports(v){auth=v;}},require:n=>n==='../config/env'?config:{call(){calls++;return response.promise;}},getApp:()=>{ if (!registered) throw new Error('App尚未注册'); return app; }
 });
 vm.runInNewContext(fs.readFileSync(path.join(root,'miniprogram/app.js'),'utf8'),{
  App(d){definition=d;},require:n=>n==='./config/env'?config:n==='./services/auth'?auth:{cleanup:async()=>{}},
  wx:{cloud:{init(){initializations++;}}}
 });
 Object.assign(app,definition);app.globalData={...definition.globalData};
 return {app,auth,get calls(){return calls;},get initializations(){return initializations;},get response(){return response;},next(){response=deferred();}};
}
test('启动自动连接，首屏不等待；启动、个人页和投稿并发只调用一次并恢复云端资料',async()=>{
 const h=harness();h.app.onLaunch();h.app.onShow();const joining=h.auth.login();await tick();
 assert.equal(h.app.globalData.cloudReady,true);assert.equal(h.calls,1);assert.equal(h.app.globalData.identityConnecting,true);
 const user={userId:'u_test',nickname:'用户已经保存的昵称',avatarFileId:'cloud://saved-avatar',role:'user'};
 h.response.resolve(user);assert.equal(await joining,user);assert.equal(h.app.globalData.user.nickname,user.nickname);assert.equal(h.app.globalData.user.avatarFileId,user.avatarFileId);assert.equal(h.app.globalData.identityConnecting,false);
 h.app.onShow();await tick();assert.equal(h.calls,1);
});
test('自动连接失败不阻塞公开浏览，不残留身份；手动重试重新核验账号',async()=>{
 const h=harness();h.app.onLaunch();await tick();h.response.reject(new Error('network'));await tick();
 assert.equal(h.app.globalData.cloudReady,true);assert.equal(h.app.globalData.user,null);assert.match(h.app.globalData.identityError,/network/);assert.equal(h.app.globalData.identityConnecting,false);
 h.next();const retry=h.auth.login();await tick();assert.equal(h.calls,2);h.response.resolve({role:'user',nickname:'saved'});await retry;assert.equal(h.app.globalData.identityError,'');
 h.next();const revoked=h.auth.login();h.response.reject(Object.assign(new Error('账号停用'),{code:'ACCOUNT_UNAVAILABLE'}));await assert.rejects(revoked,{code:'ACCOUNT_UNAVAILABLE'});assert.equal(h.app.globalData.user,null);
});
test('演示模式不自动连接或创建账号',async()=>{
 const h=harness('demo');h.app.onLaunch();h.app.onShow();await tick();assert.equal(h.calls,0);assert.equal(h.initializations,0);await assert.rejects(h.auth.login(),{code:'DEMO_MODE'});
});
