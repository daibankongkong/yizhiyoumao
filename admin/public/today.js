'use strict';
featureTitles.today='今日待办';featureTabs.today='todayTab';
let todayEpoch=0;
const todayTasks={photos:'猫咪照片投稿',newCats:'新猫线索投稿',observations:'观察记录与便利贴',feedback:'用户反馈',applications:'志愿者申请'};
$('todayTab').onclick=()=>{if(!mayNavigate())return;activate('today');todayPage();};
async function todayPage(refreshCatalog=false) {
  const epoch=++todayEpoch;
  $('toolsView').innerHTML='<section class="today-intro"><div><h2>从待办开始</h2><p>这里汇总当前仍需处理的事项，点击一项即可继续。</p></div><button id="todayRefresh">刷新待办</button></section><section class="today-tasks" aria-label="审核与反馈"><h2>审核与反馈</h2><div id="todayQueues" role="status"><p>正在读取有权限处理的待办…</p></div></section><section class="today-tasks" aria-label="资料整理"><h2>资料整理</h2><div id="todayMissing" role="status">正在核对档案目录…</div></section><section class="today-tasks" aria-label="继续编辑草稿"><h2>继续编辑草稿</h2><div id="todayDrafts"></div></section>';
  const live=()=>feature==='today'&&epoch===todayEpoch;
  $('todayRefresh').onclick=()=>todayPage(true);
  const queues=(async()=>{
    try {
      const {counts}=await api('manage',{action:'queueCounts'});if(!live())return;
      const allowed=Object.keys(todayTasks).filter(type=>Object.hasOwn(counts,type));
      const row=type=>'<div class="todo-row"><div><h3>'+todayTasks[type]+'</h3><p class="muted">'+(counts[type]===null?'数量暂时无法读取，可进入列表核对':counts[type]===0?'当前没有待处理事项':escape(counts[type])+' 条待处理')+'</p></div><button data-today-task="'+type+'">'+(counts[type]===0?'查看列表':'去处理')+'</button></div>';
      const pending=allowed.filter(type=>counts[type]!==0),done=allowed.filter(type=>counts[type]===0);
      $('todayQueues').innerHTML=allowed.length?(pending.length?pending.map(row).join(''):'<p class="muted">当前没有待处理事项，可以继续整理档案。</p>')+(done.length?'<details class="quiet-queues"><summary>暂无待办的栏目（'+done.length+'）</summary>'+done.map(row).join('')+'</details>':''):'<p class="muted">当前账号没有审核或反馈处理权限。</p>';
      $('todayQueues').querySelectorAll('[data-today-task]').forEach(button=>button.onclick=()=>{
        if(!mayNavigate())return;const type=button.dataset.todayTask;
        if(['photos','newCats','observations'].includes(type)){activate('review');reviewPage(type);}
        else {mgSection=type==='feedback'?'feedback':'applications';activate('management');mgPage();}
      });
    } catch { if(live()){$('todayQueues').innerHTML='<p class="error">待办数量读取失败。点击“刷新待办”重试，或从导航进入对应列表。</p>';} }
  })();
  if(refreshCatalog||!window.adminReady.catalogComplete) {
    const ok=await load();window.adminReady.catalogComplete=!!ok;if(!live())return;
  }
  if(live()) {
    $('todayMissing').innerHTML=window.adminReady.catalogComplete?'<div class="todo-row"><div><h3>待补全的猫咪档案</h3><p class="muted">'+items.filter(cat=>missing(cat)>0).length+' 份有待补资料 · 按已记录的事实补充</p></div><button id="todayComplete">查看清单</button></div>':'<p class="error">档案目录尚未完整读取，请刷新待办后重试。</p>';
    if($('todayComplete'))$('todayComplete').onclick=()=>openFeature('missing');
    renderTodayDrafts();
  }
  await queues;
}
function renderTodayDrafts() {
  try {
    if(!draftStore)throw Error('草稿不可用');
    const drafts=draftStore.list();
    $('todayDrafts').innerHTML=drafts.length?drafts.map((draft,index)=>'<div class="todo-row"><div><h3>'+escape(draft.base.name||'猫咪档案')+'</h3><p class="muted">'+escape(dateText(draft.savedAt))+' · 本机草稿，尚未提交</p></div><button data-today-draft="'+index+'">继续编辑</button></div>').join(''):'<p class="muted">没有未提交的本机草稿。编辑档案时会自动保存在此浏览器。</p>';
    $('todayDrafts').querySelectorAll('[data-today-draft]').forEach(button=>button.onclick=async()=>{
      if(!mayNavigate())return;button.disabled=true;const draft=drafts[Number(button.dataset.todayDraft)];
      try {
        const cat=await api('cat?id='+encodeURIComponent(draft.id));if(!cat)throw Error('档案已停止公开或不存在，草稿仍保留在本机。');
        if(feature!=='today')return;
        if(!canLeave())return;activate('archives');openEditor(cat);$('draftOffer')?.scrollIntoView({block:'nearest'});
      } catch(e) {notice(e.message,true);}finally{button.disabled=false;}
    });
  } catch { $('todayDrafts').innerHTML='<p class="error">本机草稿暂不可读取，请保持编辑页面或复制未保存内容。</p>'; }
}
function startToday() {if(!location.hash||location.hash==='#today'){activate('today');todayPage();}}
window.addEventListener('admin:ready',startToday,{once:true});
window.addEventListener('storage',event=>{if(feature==='today'&&event.key?.startsWith('yzym-admin-draft:'))renderTodayDrafts();});
if(window.adminReady)startToday();
