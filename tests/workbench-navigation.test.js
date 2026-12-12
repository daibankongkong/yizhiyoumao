const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

function shortcut(hash,disabled){
  let clicked=0,observed=null,disconnected=0,callback;
  const button={disabled,click(){clicked++;}};
  const context={$:()=>({}),activate(){},render(){},window:{adminReady:false,addEventListener(){}},feature:'archives',busy:false,listBusy:false,location:{hash},document:{querySelector(){return null;},querySelectorAll(){return [];},getElementById(id){observed=id;return button;}},
    MutationObserver:class{constructor(cb){callback=cb;}observe(){}disconnect(){disconnected++;}},
    setTimeout(){return 1;},clearTimeout(){}};
  vm.runInNewContext(fs.readFileSync('admin/public/shell.js','utf8'),context);
  return {get clicked(){return clicked;},get observed(){return observed;},get disconnected(){return disconnected;},
    enable(){button.disabled=false;callback();}};
}

test('工作台入口等待身份核验和资料加载完成才调用现有导航',()=>{
  const page=shortcut('#review',true);
  assert.equal(page.observed,'reviewTab');assert.equal(page.clicked,0);
  page.enable();assert.equal(page.clicked,1);assert.equal(page.disconnected,1);
});
test('允许的快捷入口沿用原有按钮，无效片段不操作页面',()=>{
  for(const [hash,id] of [['map','mapTab'],['management','managementTab'],['operations','operationsTab'],['archives','archivesTab'],['photos','photosTab']]){
    const page=shortcut('#'+hash,false);assert.equal(page.observed,id);assert.equal(page.clicked,1);
  }
  for(const hash of ['','#logout','#<script>','#constructor','#toString']){
    const page=shortcut(hash,false);assert.equal(page.clicked,0);assert.equal(page.observed,null);
  }
});

test('登录成功后保留工作台入口，跳转目标始终留在本站根目录',async()=>{
  let redirected;
  const form={querySelector(){return button;}},button={},status={},reload={};
  const nodes={loginForm:form,loginStatus:status,loginReload:reload};
  const context={document:{getElementById:id=>nodes[id]},location:{hash:'#review',assign(url){redirected=url;}},
    AbortController,setTimeout,clearTimeout,FormData:class{*[Symbol.iterator](){yield ['username','demo'];yield ['password','demo-only'];}},
    fetch:async route=>({ok:true,json:async()=>route==='/api/login-state'?{csrf:'demo-token'}:{ok:true}})};
  vm.runInNewContext(fs.readFileSync('admin/public/login.js','utf8'),context);
  await new Promise(resolve=>setImmediate(resolve));
  await form.onsubmit({preventDefault(){}});
  assert.equal(redirected,'/#review');
});

test('健康检查仅本机返回项目摘要，不暴露路径或改变鉴权',async t=>{
  const os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yzym-workbench-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {demoRuntime}=require('../admin/lib/runtime'),{createService}=require('../admin/lib/service'),{createServer}=require('../admin/server');
  const config=await demoRuntime(path.join(dir,'demo.json'));
  const server=createServer(createService(config));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/healthz');
  assert.deepEqual(await response.json(),{ok:true});
  assert.equal(response.headers.get('x-yzym-instance'),crypto.createHash('sha256').update(path.resolve('admin')).digest('hex'));
  assert.ok(!response.headers.get('x-yzym-instance').includes(dir));
});
