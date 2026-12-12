'use strict';
// Only the native navigation disclosure is responsive; data flows and destinations are unchanged.
const shellNavigation=document.querySelector('.nav-disclosure');
if(shellNavigation){const media=matchMedia('(min-width: 961px)');const sync=()=>{shellNavigation.open=media.matches;};sync();media.addEventListener('change',sync);}

// Desktop shortcuts wait for the normal identity/data loading before navigating.
// Only known tabs can be opened; their existing click handlers retain all guards.
(()=>{
  const destinations={today:'todayTab',archives:'archivesTab',review:'reviewTab',photos:'photosTab',map:'mapTab',management:'managementTab',operations:'operationsTab',relationships:'relationshipsTab'};
  const destination=location.hash.slice(1);
  const id=Object.hasOwn(destinations,destination)?destinations[destination]:null;
  if(!id)return;
  const button=document.getElementById(id);
  if(!button)return;
  let observer,timer;
  const open=()=>{
    if(button.disabled)return;
    observer?.disconnect();clearTimeout(timer);
    button.click();
  };
  if(!button.disabled){open();return;}
  observer=new MutationObserver(open);
  observer.observe(button,{attributes:true,attributeFilter:['disabled']});
  timer=setTimeout(()=>observer.disconnect(),90000);
})();

// 常用任务直达原页面，仍经过原有未保存内容和忙碌状态检查。
function openManagementSection(section,contentType='photos') {
  if(!Object.hasOwn(managementSections,section)||!window.adminReady||!mayNavigate())return;
  mgSection=section;mgContentType=contentType;activate('management');mgPage();
}
function openNotesReview(){
  if(!window.adminReady||!mayNavigate())return;
  activate('review');reviewPage('observations');
}
function syncSimpleNavigation(){
  const notes=feature==='review'&&$('reviewType')?.value==='observations'||feature==='management'&&mgSection==='content'&&mgContentType==='observations';
  for(const button of document.querySelectorAll('[data-management],[data-shortcut]')){
    button.disabled=!window.adminReady||busy||listBusy;
    const active=button.dataset.shortcut==='notes'?notes:feature==='management'&&button.dataset.management===mgSection&&!notes;
    button.classList.toggle('active',active);
    if(active){button.setAttribute('aria-current','page');const group=button.closest('.nav-group');if(group)group.open=true;}
    else button.removeAttribute('aria-current');
  }
  if(notes){$('reviewTab').classList.remove('active');$('reviewTab').removeAttribute('aria-current');}
  else if(feature==='review'){$('reviewTab').classList.add('active');$('reviewTab').setAttribute('aria-current','page');}
  if(feature==='management'){$('managementTab').classList.remove('active');$('managementTab').removeAttribute('aria-current');}
  for(const button of document.querySelectorAll('.nav-group .nav.active'))button.closest('.nav-group').open=true;
}
for(const button of document.querySelectorAll('[data-management]'))button.onclick=()=>openManagementSection(button.dataset.management);
$('notesTab').onclick=openNotesReview;
const simpleActivate=activate;activate=function(name){simpleActivate(name);syncSimpleNavigation();};
const simpleRender=render;render=function(){simpleRender();syncSimpleNavigation();};
window.addEventListener('admin:ready',syncSimpleNavigation);
syncSimpleNavigation();
