'use strict';
const loginForm=document.getElementById('loginForm'),loginButton=loginForm.querySelector('[type=submit]'),loginStatus=document.getElementById('loginStatus'),loginReload=document.getElementById('loginReload');
let loginCsrf='';
loginReload.onclick=()=>location.reload();
async function loginRequest(route,options={}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
  try{return await fetch(route,{...options,signal:controller.signal});}
  finally{clearTimeout(timer);}
}
(async()=>{
  try{
    const r=await loginRequest('/api/login-state',{cache:'no-store'}),data=await r.json();
    if(!r.ok||typeof data.csrf!=='string')throw Error('登录请求已过期，请刷新登录页。');
    loginCsrf=data.csrf;loginStatus.textContent='';loginButton.disabled=false;
  }catch{loginStatus.textContent='连接失败，请确认后台正在运行后刷新登录页。';loginReload.hidden=false;}
})();
loginForm.onsubmit=async e=>{
  e.preventDefault();if(!loginCsrf||loginButton.disabled)return;
  loginButton.disabled=true;loginStatus.textContent='正在登录…';
  try{
    const r=await loginRequest('/api/login',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':loginCsrf},body:JSON.stringify(Object.fromEntries(new FormData(loginForm)))}),data=await r.json();
    if(!r.ok){if(r.status===403)loginReload.hidden=false;throw Error(data.message||'登录未完成，请重试。');}
    location.assign('/'+location.hash);
  }catch(error){loginStatus.textContent=error.name==='AbortError'?'登录请求超时，请重试。':error.message;}
  finally{loginButton.disabled=false;}
};
