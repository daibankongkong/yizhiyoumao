'use strict';
// 桌面管理扩展：预览与实际写入分离，保存重试始终保留同一版本及请求编号。
const featureTitles={archives:'档案管理',map:'校园地图',photos:'照片管理',missing:'待补全清单',import:'表格导入',review:'投稿审核',duplicates:'重复排查',logs:'修改记录'};
const featureTabs={archives:'archivesTab',map:'mapTab',photos:'photosTab',missing:'missingTab',import:'importTab',review:'reviewTab',duplicates:'duplicatesTab',logs:'logsTab'};
const fieldName=key=>labels[key]||({coverPhotoId:'封面照片',coverFileId:'封面文件'}[key])||key;
const displayValue=(key,value)=>key==='coverPhotoId'?(value?'已设置照片':'未设置'):Array.isArray(value)?value.join('、')||'（空）':({sex:sexes,status:statuses,bodySize:sizes,neuterStatus:neuters,adoptionStatus:adoptions}[key]?.[value]??(value===null||value===undefined||value===''?'（空）':value));
const dateText=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'时间待核对';
const catChoices=(id='',blank='请选择猫咪')=>options(Object.fromEntries(items.map(c=>[c.id,c.name+' · '+c.coatColor+' · '+c.frequentLocationName])),id,blank);
const changedHTML=(changes,past=false)=>changes.length?'<table class="diff-table"><thead><tr><th>字段</th><th>'+(past?'修改前':'当前值')+'</th><th>'+(past?'修改后':'保存后')+'</th></tr></thead><tbody>'+changes.map(c=>'<tr><th>'+escape(fieldName(c.field))+'</th><td>'+escape(displayValue(c.field,c.before))+'</td><td>'+escape(displayValue(c.field,c.after))+'</td></tr>').join('')+'</tbody></table>':'<p>当前资料与目标值一致，无需保存。</p>';
let feature='archives',featureEpoch=0,actionPending=false,importRows=[],uploadQueue=[],historyCursor=null,historyItems=[],reviewCursor=null,reviewItems=[],reviewCurrent=null,reviewPending=null;
let historyEpoch=0,photoEpoch=0,reviewQueueEpoch=0,reviewDetailEpoch=0,reviewAutoNext=true,reviewProcessed=0;
function activate(name) {
  feature=name;featureEpoch++;
  $('archivesView').hidden=name!=='archives';$('logsView').hidden=name!=='logs';$('toolsView').hidden=['archives','logs'].includes(name);
  $('pageTitle').textContent=featureTitles[name];$('export').hidden=!['archives','missing'].includes(name);
  if($('pageDescription'))$('pageDescription').textContent=name==='today'?'查看待办，继续未完成的编辑。':name==='archives'?'查找、补全和整理校园猫咪的资料。':name==='review'?'核对内容与附图，逐条处理投稿。':'维护校园猫咪的资料与记录。';
  for(const [key,id] of Object.entries(featureTabs)){$(id).classList.toggle('active',key===name);if(key===name)$(id).setAttribute('aria-current','page');else $(id).removeAttribute('aria-current');}
  $('notice').hidden=true;
}
function mayNavigate(){if(busy||listBusy)return false;if(reviewPending&&!confirm('审核结果尚未确认，确定放弃原请求重试并离开吗？'))return false;if(uploadQueue.length&&!confirm('有尚未上传成功的照片，离开后需要重新选择。确定离开吗？'))return false;if(importRows.some(r=>r.payload)&&!confirm('导入预览里还有未保存的档案，确定放弃本次预览吗？'))return false;uploadQueue=[];importRows=[];return true;}
async function allCats() {
  while(cursor){const previous=cursor;const ok=await load(true);if(!ok||cursor===previous)throw new Error('档案未完整加载，请刷新后重试');}
}
async function task(work) {
  if(busy)return;
  busy=true;const controls=[...$('toolsView').querySelectorAll('button,input,select,textarea')].map(n=>[n,n.disabled]);controls.forEach(([n])=>n.disabled=true);render();
  try{return await work();}catch(e){notice(e.message+'。当前内容仍保留，可重试。',true);}
  finally{busy=false;controls.forEach(([n,disabled])=>{if(n.isConnected)n.disabled=disabled;});render();}
}
function errorIn(node,error){node.textContent=error.message+'。请重试。';node.classList.add('error');}
function showAction(title,html,saveLabel,work,onSuccess) {
  $('actionTitle').textContent=title;$('actionContent').innerHTML=html;$('actionResult').textContent='';$('actionSubmit').textContent=saveLabel;$('actionSubmit').disabled=false;actionPending=false;
  $('actionSubmit').onclick=async()=>{
    if(busy)return;busy=true;actionPending=true;$('actionSubmit').disabled=true;$('actionClose').disabled=true;$('actionCancel').disabled=true;$('actionSubmit').textContent='正在保存…';render();
    try{const result=await work();actionPending=false;busy=false;$('actionDialog').close();await onSuccess(result);}
    catch(e){$('actionResult').textContent=e.message+'。保留了原请求，点击重试可核对保存结果。';$('actionSubmit').textContent='重试原操作';}
    finally{busy=false;$('actionSubmit').disabled=false;$('actionClose').disabled=false;$('actionCancel').disabled=false;render();}
  };
  $('actionDialog').showModal();
}
function closeAction(){if(busy)return;if(actionPending&&!confirm('上次保存结果尚未确认，确定关闭重试窗口吗？'))return;$('actionDialog').close();actionPending=false;}
$('actionClose').onclick=closeAction;$('actionCancel').onclick=closeAction;$('actionDialog').addEventListener('cancel',e=>{e.preventDefault();closeAction();});
async function refreshChanged(id) {
  const cat=await api('cat?id='+encodeURIComponent(id));if(!cat)return;
  items=items.map(c=>c.id===id?cat:c);if(current?.id===id&&!dirty){const wasBusy=busy;busy=false;openEditor(cat);busy=wasBusy;}locationOptions();render();
}
async function openFeature(name) {
  if(!mayNavigate())return;activate(name);
  if(name==='archives'){render();return;}
  if(name==='logs')return loadHistory();
  $('toolsView').innerHTML='<p class="loading" role="status">正在读取档案…</p>';
  try{await allCats();if(feature!==name)return;
    if(name==='map')await mapPage();if(name==='missing')renderMissing();if(name==='duplicates')renderDuplicates();if(name==='photos')photoPage(current?.id||items[0]?.id||'');if(name==='import')importPage();if(name==='review')reviewPage();
  }catch(e){errorIn($('toolsView'),e);}
}
for(const [name,id] of Object.entries(featureTabs))$(id).onclick=()=>openFeature(name);
// 编辑区增加就近入口，资料草稿保留在原编辑面板中。
const originalOpenEditor=openEditor;
openEditor=function(cat){originalOpenEditor(cat);if(current?.id!==cat.id)return;const head=$('editor').querySelector('.editor-actions');if(!head)return;
  const photo=document.createElement('button');photo.type='button';photo.textContent='管理照片';photo.onclick=()=>openFeature('photos');head.prepend(photo);
};
function renderMissing() {
  const keys=['sex','neuterStatus','birthMonth','interactionGuide','adoptionStatus','coverPhotoId'];
  $('toolsView').innerHTML='<div class="section-intro"><p>共 '+items.filter(c=>missing(c)>0).length+' 份档案有待补资料。只根据已记录的事实补全，无法确认的项目可继续保留待确认。</p><button id="missingRefresh">刷新清单</button></div><div class="missing-summary">'+keys.map(key=>'<button data-missing="'+key+'">'+escape(fieldName(key))+' <strong>'+items.filter(c=>isMissing(c,key)).length+'</strong></button>').join('')+'</div><div class="table-scroll"><table><thead><tr><th>猫咪</th><th>常出没地点</th><th>待补项目</th><th>操作</th></tr></thead><tbody>'+items.filter(c=>missing(c)>0).map(c=>'<tr><th>'+escape(c.name)+'</th><td>'+escape(c.frequentLocationName)+'</td><td>'+keys.filter(k=>isMissing(c,k)).map(k=>escape(fieldName(k))).join('、')+'</td><td><button data-complete="'+escape(c.id)+'">补全资料</button></td></tr>').join('')+'</tbody></table></div>';
  if(!items.some(c=>missing(c)>0))$('toolsView').insertAdjacentHTML('beforeend','<div class="empty"><h2>当前清单已补全</h2><p>仍可以在档案管理中继续核对资料。</p></div>');
  $('missingRefresh').onclick=()=>task(async()=>{{const result=await api('cats');items=result.items;cursor=result.nextCursor;while(cursor){const page=await api('cats?cursor='+encodeURIComponent(cursor));items.push(...page.items);cursor=page.nextCursor;}}renderMissing();});
  $('toolsView').querySelectorAll('[data-missing]').forEach(b=>b.onclick=()=>{activate('archives');reset();$('missingFilter').value=b.dataset.missing;render();});
  $('toolsView').querySelectorAll('[data-complete]').forEach(b=>b.onclick=()=>{if(!canLeave())return;activate('archives');openEditor(items.find(c=>c.id===b.dataset.complete));});
}
function renderDuplicates() {
  const normalizeName=x=>String(x||'').normalize('NFKC').toLocaleLowerCase().replace(/[\s·・.，,、_-]/g,'');const pairs=[];
  for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){
    const a=items[i],b=items[j],an=[a.name,...(a.aliases||[])].map(normalizeName).filter(Boolean),bn=[b.name,...(b.aliases||[])].map(normalizeName).filter(Boolean);let reason='';
    if(an.some(n=>bn.includes(n)))reason='名字或别名相同';else if(a.coatColor&&a.coatColor===b.coatColor&&a.frequentLocationName===b.frequentLocationName)reason='毛色与常出没地点相同';
    if(reason)pairs.push({a,b,reason});
  }
  $('toolsView').innerHTML='<div class="section-intro"><p>发现 '+pairs.length+' 组需要人工核对的档案。依据名字、别名、毛色及地点寻找线索；相似资料不代表同一只猫。</p><button id="rerunDuplicates">重新排查</button></div><p class="muted">并排核对资料和照片；发现照片放错档案，可在照片管理中调整归属。档案合并涉及投稿与历史关系，当前请先核对并整理资料。</p><div id="duplicatePairs">'+(pairs.length?pairs.map((p,i)=>'<article class="duplicate-pair"><div class="pair-heading"><h2>'+escape(p.reason)+'</h2><button data-dismiss="'+i+'">本轮已核对</button></div><div class="compare-columns">'+[p.a,p.b].map(c=>'<section><h3>'+escape(c.name)+'</h3><dl><dt>别名</dt><dd>'+escape((c.aliases||[]).join('、')||'未填写')+'</dd><dt>毛色 / 性别</dt><dd>'+escape(c.coatColor)+' · '+escape(sexes[c.sex])+'</dd><dt>地点</dt><dd>'+escape(c.frequentLocationName)+'</dd><dt>状态</dt><dd>'+escape(statuses[c.status])+'</dd><dt>简介</dt><dd>'+escape(c.intro||'未填写')+'</dd></dl><button data-compare-photo="'+escape(c.id)+'">查看照片</button> <button data-compare-edit="'+escape(c.id)+'">编辑档案</button></section>').join('')+'</div></article>').join(''):'<div class="empty"><h2>当前没有发现相似档案</h2><p>仍可使用档案搜索，核对有疑问的名字和别名。</p></div>')+'</div>';
  $('rerunDuplicates').onclick=renderDuplicates;
  $('toolsView').querySelectorAll('[data-dismiss]').forEach(b=>b.onclick=()=>{b.closest('article').remove();notice('该组已从本轮排查中收起，重新排查时会再次显示。');});
  $('toolsView').querySelectorAll('[data-compare-photo]').forEach(b=>b.onclick=()=>{activate('photos');photoPage(b.dataset.comparePhoto);});
  $('toolsView').querySelectorAll('[data-compare-edit]').forEach(b=>b.onclick=()=>{if(!canLeave())return;activate('archives');openEditor(items.find(c=>c.id===b.dataset.compareEdit));});
}
async function loadHistory(more=false,id='') {
  const epoch=featureEpoch,request=++historyEpoch;$('logsView').innerHTML='<div class="section-intro"><p>逐项查看修改前后的值，也可恢复某次修改前的字段。恢复会生成新版本，不覆盖其他字段。</p><label>按档案查看<select id="historyCat">'+catChoices(id,'全部档案')+'</select></label></div><div id="logs" role="status">正在加载修改记录…</div><button id="historyMore" class="load-more" hidden>加载更早记录</button>';
  $('historyCat').onchange=()=>loadHistory(false,$('historyCat').value);
  try{const result=await api('history?'+(id?'id='+encodeURIComponent(id)+'&':'')+(more&&historyCursor?'cursor='+encodeURIComponent(historyCursor):''));if(epoch!==featureEpoch||request!==historyEpoch)return;historyItems=more?[...historyItems,...result.items]:result.items;historyCursor=result.nextCursor;
    $('logs').innerHTML=historyItems.length?historyItems.map((log,i)=>'<article class="history-row"><div class="pair-heading"><div><h2>'+escape(items.find(c=>c.id===log.catId)?.name||log.catId)+' · 第 '+log.version+' 版</h2><p class="muted">'+escape(dateText(log.date))+'</p></div><button data-restore="'+i+'">恢复修改前的字段</button></div><p>'+escape(log.reason)+'</p>'+changedHTML(log.fields.filter(k=>k!=='coverFileId').map(field=>({field,before:log.before[field],after:log.after[field]})),true)+'</article>').join(''):'<div class="empty"><h2>还没有修改记录</h2><p>保存资料后，每次修改的原因与版本都会保留在这里。</p></div>';
    $('historyMore').hidden=!historyCursor;$('historyMore').onclick=()=>loadHistory(true,id);
    $('logs').querySelectorAll('[data-restore]').forEach(b=>b.onclick=()=>restoreHistory(historyItems[Number(b.dataset.restore)]));
  }catch(e){if(epoch===featureEpoch&&request===historyEpoch)errorIn($('logs'),e);}
}
function restoreHistory(log) {
  if(busy||!canLeave())return;
  showAction('恢复修改前的字段','<p>将读取当前版本，再核对第 '+log.version+' 版修改前的字段。</p><label>恢复原因<textarea id="restoreReason" maxlength="500" placeholder="说明为什么需要恢复"></textarea></label>','预览恢复内容',async()=>{
    const result=await api('restore-preview',{logId:log.id,reason:$('restoreReason').value.trim()});return result;
  },result=>showAction('核对恢复 · '+result.name,'<p>以当前第 '+result.version+' 版为基础，仅恢复下列字段。</p>'+changedHTML(result.changes),'确认恢复',async()=>{if(!result.payload)throw new Error('没有需要恢复的字段');return api('save',result.payload);},async()=>{await refreshChanged(result.id);await loadHistory(false,$('historyCat')?.value||'');notice('已恢复指定字段，并保留为新的档案版本。');}));
}
async function photoPage(id) {
  if(feature!=='photos')return;const epoch=featureEpoch,request=++photoEpoch;
  $('toolsView').innerHTML='<div class="section-intro"><label class="cat-picker">选择档案<select id="photoCat">'+catChoices(id)+'</select></label><p>管理已公开照片、封面与归属。新上传的照片审核通过后，才会出现在小程序。</p></div><div id="photoBody" role="status">'+(id?'正在加载相册…':'请先选择一份档案。')+'</div>';
  $('photoCat').onchange=()=>{if(uploadQueue.length&&!confirm('还有未成功上传的照片，确定切换档案吗？')){$('photoCat').value=id;return;}uploadQueue=[];photoPage($('photoCat').value);};
  if(!id)return;
  try{const result=await api('photos?id='+encodeURIComponent(id));if(epoch!==featureEpoch||request!==photoEpoch||feature!=='photos')return;renderPhotoBody(result,id);}
  catch(e){if(epoch===featureEpoch&&request===photoEpoch)errorIn($('photoBody'),e);}
}
function renderPhotoBody(result,id) {
  const c=items.find(c=>c.id===id);
  $('photoBody').innerHTML='<details class="upload-section"><summary>批量上传照片</summary><form id="uploadForm"><div class="form-grid"><label class="span2">选择照片<input id="photoFiles" type="file" multiple accept="image/jpeg,image/png"></label><label>拍摄时间<input id="photoDate" type="datetime-local" required value="'+new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)+'"></label><label>拍摄地点<input id="photoLocation" required maxlength="80" value="'+escape(c?.frequentLocationName||'')+'"></label><label class="span2">照片说明<input id="photoDescription" maxlength="300"></label></div><p class="muted">每批最多 20 张 JPEG / PNG，每张不超过 2MB、4096 像素边长。上传会去除 EXIF / GPS 元数据。</p><label class="check-label"><input type="checkbox" id="photoConfirmed" required>我确认这些照片对应所选猫咪，且有权上传。</label><div id="uploadFiles" class="file-results"></div><button type="submit" id="uploadSubmit" class="primary">上传到待审核</button><p id="uploadStatus" role="status"></p></form></details><div class="section-intro"><h2>档案相册</h2><button id="refreshPhotos">刷新相册</button></div><div id="photoGrid" class="photo-grid"></div><button id="photoMore" class="load-more" '+(result.nextCursor?'':'hidden')+'>加载更多照片</button>';
  let gallery=result.items.slice(),next=result.nextCursor;
  function cards(rows){return rows.map(p=>'<article class="photo-card" data-photo="'+escape(p.id)+'"><div class="photo-stage" id="image-'+escape(p.id)+'">'+(p.status==='approved'?'正在读取照片…':p.status==='pending'?'待审核照片':p.status==='rejected'?'未通过审核':'已停止展示')+'</div><div class="photo-meta"><p><strong>'+escape(p.location||'地点待补')+'</strong> <span class="badge">'+(p.id===result.coverPhotoId?'当前封面':({approved:'已公开',pending:'待审核',rejected:'未通过',withdrawn:'已撤回'}[p.status]||p.status))+'</span></p><p>'+escape(p.description||'未填写说明')+'</p><p class="muted">'+escape(dateText(p.date))+' · '+escape(p.authorName||'校园观察者')+'</p>'+(p.status==='approved'?'<div class="photo-actions"><button data-photo-zoom="'+escape(p.id)+'">放大细节</button><button data-cover="'+escape(p.id)+'" '+(p.id===result.coverPhotoId?'disabled':'')+'>设为封面</button><button data-move="'+escape(p.id)+'">纠正归属</button></div>':p.status==='pending'?'<button data-review-photo="'+escape(p.id)+'">查看并审核</button>':'')+'</div></article>').join('');}
  async function displayRows(rows,append=false){if(!append)$('photoGrid').innerHTML='';$('photoGrid').insertAdjacentHTML('beforeend',cards(rows));if(!gallery.length)$('photoGrid').innerHTML='<div class="empty"><h3>还没有照片</h3><p>从上方选择照片，上传后进入投稿审核。</p></div>';
    $('photoGrid').querySelectorAll('[data-photo-zoom]').forEach(b=>b.onclick=()=>openPhotoViewer({photoId:b.dataset.photoZoom,title:(c?.name||'猫咪')+'的档案照片'}));
    $('photoGrid').querySelectorAll('[data-cover]').forEach(b=>b.onclick=()=>setCover(id,b.dataset.cover));
    $('photoGrid').querySelectorAll('[data-move]').forEach(b=>b.onclick=()=>movePhoto(gallery.find(p=>p.id===b.dataset.move)));
    $('photoGrid').querySelectorAll('[data-review-photo]').forEach(b=>b.onclick=()=>{const p=gallery.find(x=>x.id===b.dataset.reviewPhoto);activate('review');reviewPage(p.newCatReportId?'newCats':'photos',p.newCatReportId||p.id);});
    for(const p of rows)if(p.status==='approved'){
      const node=$('image-'+p.id);try{const img=await api('photo-image?id='+encodeURIComponent(p.id));if(!node?.isConnected)continue;node.innerHTML='<img alt="'+escape(c?.name||'猫咪')+'的档案照片" src="data:'+img.mimeType+';base64,'+img.imageBase64+'">';}catch(e){if(node?.isConnected){node.textContent='照片读取失败';const retry=document.createElement('button');retry.textContent='重试';retry.onclick=async()=>{retry.disabled=true;try{const img=await api('photo-image?id='+encodeURIComponent(p.id));node.innerHTML='<img alt="'+escape(c?.name||'猫咪')+'的档案照片" src="data:'+img.mimeType+';base64,'+img.imageBase64+'">';}catch(e){retry.disabled=false;notice(e.message+'，可以再次重试。',true);}};node.append(retry);}}
    }
  }
  displayRows(gallery);
  $('photoMore').onclick=()=>task(async()=>{const page=await api('photos?id='+encodeURIComponent(id)+'&cursor='+encodeURIComponent(next));gallery.push(...page.items);next=page.nextCursor;await displayRows(page.items,true);$('photoMore').hidden=!next;});
  $('refreshPhotos').onclick=()=>{if(uploadQueue.length&&!confirm('尚有未成功的上传，刷新后需重新选择照片，确定刷新吗？'))return;uploadQueue=[];photoPage(id);};
  $('photoFiles').onchange=()=>{uploadQueue=[];const files=[...$('photoFiles').files];if(files.length>20||files.some(f=>f.size>2097152||!['image/jpeg','image/png'].includes(f.type))){$('uploadStatus').textContent='每批最多 20 张 JPEG / PNG，单张不能超过 2MB。';$('photoFiles').value='';return;}uploadQueue=files.map(file=>({file,key:newRequestKey(),status:'等待上传'}));renderUploadList();};
  $('uploadForm').onsubmit=event=>{event.preventDefault();task(async()=>{
    if(!uploadQueue.length)throw new Error('请先选择照片');
    for(const item of uploadQueue.filter(x=>!x.done)){
      try{
        if(!item.payload)item.payload={catId:id,requestKey:item.key,location:$('photoLocation').value.trim(),discoveredAt:new Date($('photoDate').value).toISOString(),description:$('photoDescription').value.trim(),confirmed:$('photoConfirmed').checked,data:await fileBase64(item.file)};
        item.status='正在上传…';renderUploadList();await api('upload-photo',item.payload);item.done=true;item.status='已上传，等待审核';delete item.payload;
      }catch(e){item.status=e.message+'；可重试';}renderUploadList();
    }
    const failed=uploadQueue.filter(x=>!x.done).length;$('uploadStatus').textContent=failed?'还有 '+failed+' 张未确认，点击重试将继续使用原照片和原信息。':'全部照片已上传。请在“投稿审核”中核验，审核通过后再设封面。';
    $('uploadSubmit').textContent=failed?'重试未成功照片':'继续上传照片';
    if(!failed){uploadQueue=[];$('photoFiles').value='';for(const key of ['photoFiles','photoDate','photoLocation','photoDescription','photoConfirmed'])delete $(key).dataset.locked;}else for(const key of ['photoFiles','photoDate','photoLocation','photoDescription','photoConfirmed'])$(key).dataset.locked='true';
  }).then(()=>{for(const key of ['photoFiles','photoDate','photoLocation','photoDescription','photoConfirmed'])if($(key))$(key).disabled=!!$(key).dataset.locked;});};
}
function renderUploadList(){$('uploadFiles').innerHTML=uploadQueue.map(x=>'<p>'+escape(x.file.name)+' <span>'+escape(x.status)+'</span></p>').join('');}
function fileBase64(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('文件读取失败，请重新选择'));reader.readAsDataURL(file);});}
function setCover(id,photoId){if(!canLeave())return;const image=document.querySelector('[data-photo="'+photoId+'"] img');if(!image)return notice('请等照片完整显示后再设置封面。',true);const source=image.src;showAction('设置档案封面','<p>将所选的已公开照片设为当前档案封面。</p><label>修改原因<input id="coverReason" maxlength="500" value="核对照片后更新档案封面"></label>','预览封面变更',()=>api('cover-preview',{id,photoId,reason:$('coverReason').value.trim()}),result=>showAction('核对封面 · '+result.name,'<img class="cover-preview" alt="即将设置的档案封面" src="'+escape(source)+'">'+changedHTML(result.changes),'确认设为封面',()=>api('cover',result.payload),async()=>{await refreshChanged(id);await photoPage(id);notice('封面已更新，并写入修改记录。');}));}
function movePhoto(photo){if(!canLeave())return;const image=document.querySelector('[data-photo="'+photo.id+'"] img');if(!image)return notice('请等照片完整显示后再核对归属。',true);const source=image.src;showAction('纠正照片归属','<img class="cover-preview" alt="待核对归属的照片" src="'+escape(source)+'"><p>当前归属：<strong>'+escape(items.find(c=>c.id===photo.catId)?.name||photo.catId)+'</strong>。原档案若使用此照片作封面，封面会清空；目标档案封面保持原值。</p><label>正确归属<select id="moveTarget">'+catChoices('')+'</select></label><label>调整原因<textarea id="moveReason" maxlength="500"></textarea></label><label class="check-label"><input type="checkbox" id="moveSafety">已看过照片并确认正确归属</label>','预览归属调整',async()=>{const target=$('moveTarget').value;if(!target||target===photo.catId)throw new Error('请选择另一份档案');if(!$('moveSafety').checked)throw new Error('请先人工核对照片归属');const reason=$('moveReason').value.trim();if(!reason)throw new Error('请填写调整原因');return {id:photo.id,targetCatId:target,expectedVersion:photo.reviewVersion,requestKey:newRequestKey(),reason,safetyConfirmed:true};},payload=>showAction('核对照片归属','<p>'+escape(items.find(c=>c.id===photo.catId)?.name)+' → <strong>'+escape(items.find(c=>c.id===payload.targetCatId)?.name)+'</strong></p><p>'+escape(payload.reason)+'</p>','确认调整归属',()=>api('move-photo',payload),async()=>{await refreshChanged(photo.catId);await refreshChanged(payload.targetCatId);await photoPage(photo.catId);notice('照片归属已调整，关联记录与存储引用已同步。');}));}
function importPage(){importRows=[];$('toolsView').innerHTML='<div class="section-intro"><p>先导出档案，在 Excel 中修改后，以 CSV 或 XLSX 导入。保留档案编号和版本号，每次最多 200 行、4MB。</p><button id="importExport">导出当前筛选档案</button></div><form id="importForm" class="import-form"><label>选择表格<input id="sheetFile" type="file" accept=".csv,.xlsx" required></label><label>本次导入原因<textarea id="importReason" maxlength="500" required placeholder="说明这批资料的来源与修改依据"></textarea></label><p class="muted">空单元格保持原值；要清空选填字段，请填入【清空】。表格只更新现有档案。公式、宏和外部链接不支持导入。</p><button type="submit" class="primary">读取并预览变更</button></form><div id="importPreview" role="status"></div>';
  $('importExport').onclick=()=>$('export').onclick();
  $('importForm').onsubmit=event=>{event.preventDefault();if(importRows.some(r=>r.payload)&&!confirm('放弃上次尚未确认的导入请求，重新读取表格吗？'))return;task(async()=>{const file=$('sheetFile').files[0];if(!file)throw new Error('请选择表格');if(file.size>4194304)throw new Error('表格不能超过 4MB');$('importPreview').textContent='正在读取并核对档案版本…';const result=await api('import-preview',{name:file.name,data:await fileBase64(file),reason:$('importReason').value.trim()});importRows=result.items;renderImport();});};
}
function renderImport(){const valid=importRows.filter(r=>r.ok&&r.payload),errors=importRows.filter(r=>!r.ok),unchanged=importRows.filter(r=>r.ok&&!r.payload);
  $('importPreview').innerHTML='<div class="section-intro"><h2>导入预览</h2><p>'+valid.length+' 份有变更 · '+errors.length+' 份需修正 · '+unchanged.length+' 份无变更或已保存</p></div>'+importRows.map((r,i)=>'<article class="import-row"><h3>'+escape(r.name||r.id||'第 '+(i+2)+' 行')+'</h3>'+(r.ok?changedHTML(r.changes||[]):'<p class="error">'+escape(r.message)+'</p>')+(r.saved?'<p class="saved">已保存</p>':'')+'</article>').join('')+(errors.length?'<p class="error">请先修正全部错误后重新预览。本次没有写入任何档案。</p>':'')+'<div class="sticky-actions"><p>确认后逐份保存，每 50 份一组。版本冲突会保留在结果中，不会覆盖其他人的更新。</p><button class="primary" id="saveImport" '+(!valid.length||errors.length?'disabled':'')+'>确认保存 '+valid.length+' 份档案</button></div><div id="importResult" role="status"></div>';
  $('saveImport').onclick=()=>task(async()=>{const pending=importRows.filter(r=>r.payload);let count=0;
    for(let i=0;i<pending.length;i+=50){const batch=pending.slice(i,i+50);let result;
      try{result=await api('batch',{items:batch.map(r=>r.payload)});}catch(e){$('importResult').textContent=e.message+'。点击重试会继续使用原版本及原请求。';$('saveImport').textContent='重试未成功档案';return;}
      for(const row of result.results){const record=batch.find(r=>r.id===row.id);if(row.ok){record.saved=true;record.payload=null;record.changes=[];count++;await refreshChanged(record.id);}else record.message=row.message;}
    }
    const failures=importRows.filter(r=>r.payload);renderImport();$('importResult').textContent='本次已确认保存 '+count+' 份。'+(failures.length?failures.map(r=>(r.name||r.id)+'：'+(r.message||'尚未确认')).join('；')+'。可重试原操作，或重新导出并核对冲突。':'全部导入完成。');if(failures.length)$('saveImport').textContent='重试未成功档案';notice(failures.length?'部分档案未保存，请查看逐项结果。':'表格导入已完成。',!!failures.length);
  });
}
const reviewTypeLabels={photos:'猫咪照片投稿',newCats:'新猫线索投稿',observations:'观察记录与便利贴'};
const reviewStateLabels={normal:'状态正常',eating:'正在进食',resting:'正在休息',needs_attention:'需要关注',not_seen:'这次没有看到',other:'其他观察'};
const reviewKind=(type,r)=>type==='observations'?(r.entryKind==='sticky_note'?'便利贴留言':'观察记录'):reviewTypeLabels[type];
const reviewCatLabel=r=>r.catName||(r.catLookupFailed?'猫咪信息暂未读取，请重新读取投稿核对':'关联猫咪档案暂不可用');
const reviewTitle=(type,r)=>type==='newCats'?(r.suggestedName||'待确认的新猫')+' · 新猫线索投稿':(r.catName||'关联猫咪待核对')+' · '+reviewKind(type,r);
const reviewAttachmentLabel=(type,r)=>r.imageCount?'含投稿附图 · '+r.imageCount+' 张':type==='observations'?(r.entryKind==='sticky_note'?'文字留言 · 未附照片':'文字观察 · 未附照片'):'未附照片';
async function loadReviewReference(type,id,live) {
  const node=$('reviewReference');if(!node)return;
  node.textContent='正在读取当前公开档案参考照…';
  try {
    const ref=await api('review-reference',{type,id});if(!live()||!node.isConnected)return;
    if(!ref.imageAvailable){node.textContent=ref.catAvailable?'这只猫咪尚未设置公开封面。请核对上方关联猫咪和投稿原文。':'关联猫咪档案暂不可用，请重新读取投稿并人工核对归属。';return;}
    node.innerHTML='<img alt="'+escape(ref.catName||'关联猫咪')+'的档案参考照（非本次投稿）" src="data:'+escape(ref.mimeType)+';base64,'+escape(ref.imageBase64)+'">';
    const image=node.querySelector('img');image.onerror=()=>{if(live()&&node.isConnected)referenceError('参考照显示失败');};
  }catch {if(live()&&node.isConnected)referenceError('档案参考照暂时无法读取');}
  function referenceError(message){node.textContent=message+'，可重试读取。';const retry=document.createElement('button');retry.type='button';retry.textContent='重试参考照';retry.onclick=()=>loadReviewReference(type,id,live);node.append(retry);}
}
function reviewPage(type='photos',openId=''){
  reviewCurrent=null;reviewPending=null;reviewItems=[];reviewCursor=null;reviewQueueEpoch++;
  $('toolsView').innerHTML='<div class="section-intro"><label>投稿类型<select id="reviewType">'+options(reviewTypeLabels,type)+'</select></label><button id="reviewRefresh">刷新待审核</button><p>'+({photos:'为已有猫咪补充照片，核对归属与全部投稿附图。',newCats:'新猫线索经人工核对后建立档案或归入已有猫咪，不会自动建档。',observations:'区分普通观察与便利贴留言；没有附图的文字记录也可审核。'}[type])+'</p></div><div class="review-workspace"><section><p id="reviewProgress" class="muted">本次已处理 '+reviewProcessed+' 条</p><div class="review-queue-scroll" id="reviewQueueScroll"><div id="reviewList" role="status">正在读取待审核投稿…</div><button class="load-more" id="reviewMore" hidden>加载更多投稿</button></div></section><section id="reviewDetail" class="review-detail"><div class="empty"><h2>选择一条投稿</h2><p>在这里核对内容、照片与档案关联。</p></div></section></div>';
  if(type==='observations')$('pageTitle').textContent='便利贴与观察';
  else $('pageTitle').textContent='投稿审核';
  if(typeof syncSimpleNavigation==='function')syncSimpleNavigation();
  if(type!=='newCats'){
    const published=document.createElement('button');published.type='button';published.id='reviewPublished';published.textContent='查看已公开';
    published.onclick=()=>openManagementSection('content',type);$('toolsView').querySelector('.section-intro').append(published);
  }
  $('reviewType').onchange=()=>{if(reviewPending&&!confirm('上一条审核结果尚未确认，确定放弃重试并切换类型吗？')){$('reviewType').value=type;return;}reviewPage($('reviewType').value);};
  $('reviewRefresh').onclick=()=>{if(reviewPending&&!confirm('审核结果尚未确认，确定刷新吗？'))return;reviewPage(type);};$('reviewMore').onclick=()=>loadReviewQueue(type,true);
  return loadReviewQueue(type).then(()=>{if(openId&&feature==='review'&&$('reviewType').value===type)return openReview(type,openId);});
}
function renderReviewQueue(type) {
  const top=$('reviewQueueScroll').scrollTop;
  $('reviewList').classList.remove('error');
  $('reviewList').innerHTML=reviewItems.length?reviewItems.map(r=>'<button class="queue-row" data-review="'+escape(r.id)+'" '+(reviewCurrent?.id===r.id?'aria-current="true"':'')+'><strong>'+escape(reviewTitle(type,r))+'</strong><span>'+escape(r.description||r.coatColor||'未填写描述')+'</span><small>'+escape(dateText(r.submittedAt))+' · '+escape(r.authorName||'校园观察者')+'</small><small>'+escape(reviewAttachmentLabel(type,r))+'</small></button>').join(''):'<div class="empty"><h2>当前没有待审核投稿</h2><p>新投稿会显示在这里，稍后可以刷新查看。</p></div>';
  $('reviewMore').hidden=!reviewCursor;if(!busy)$('reviewMore').disabled=false;
  $('reviewList').querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>openReview(type,b.dataset.review));
  $('reviewQueueScroll').scrollTop=top;
  $('reviewProgress').textContent='本次已处理 '+reviewProcessed+' 条';
}
async function loadReviewQueue(type,more=false) {
  const epoch=featureEpoch,request=++reviewQueueEpoch;
  const live=()=>feature==='review'&&epoch===featureEpoch&&request===reviewQueueEpoch&&$('reviewType').value===type;
  $('reviewMore').disabled=true;
  try {
    const result=await api('reviews?type='+type+(more&&reviewCursor?'&cursor='+encodeURIComponent(reviewCursor):''));if(!live())return false;
    reviewItems=more?[...new Map([...reviewItems,...result.items].map(r=>[r.id,r])).values()]:result.items;reviewCursor=result.nextCursor;
    renderReviewQueue(type);return true;
  } catch(e) {
    if(live()){notice(e.message+'。已加载的审核列表仍保留，可点击刷新重试。',true);if(!reviewItems.length)errorIn($('reviewList'),e);}
    return false;
  } finally {if(live())$('reviewMore').disabled=false;}
}
async function nextReview(type,index=0,previousNotice='') {
  const epoch=featureEpoch;
  if(!reviewItems[index]&&reviewCursor){
    const loaded=await loadReviewQueue(type,true);
    if(feature!=='review'||epoch!==featureEpoch||$('reviewType').value!==type)return;
    if(!loaded){$('reviewDetail').innerHTML='<div class="review-complete"><h2>下一条暂时无法读取</h2><p>刚才的审核已保存，请重试读取后续投稿。</p><button type="button" id="reviewRetryNext">重试读取下一条</button></div>';$('reviewRetryNext').onclick=()=>nextReview(type,index);return;}
  }
  if(feature!=='review'||epoch!==featureEpoch||$('reviewType').value!==type)return;
  const next=reviewItems[index]||reviewItems[0];
  if(next){notice(previousNotice || '上一条审核已保存，请继续核对当前投稿。');return openReview(type,next.id);}
  $('reviewDetail').innerHTML='<div class="review-complete"><h2>当前列表已处理完</h2><p>本次已处理 '+reviewProcessed+' 条。可刷新待审核，或切换投稿类型继续。</p><button type="button" id="reviewCheckNew">刷新待审核</button></div>';
  $('reviewCheckNew').onclick=()=>reviewPage(type);
}
async function openReview(type,id){if(busy)return;if(reviewPending&&!confirm('上一条审核结果未确认，确定放弃重试并打开其他投稿吗？'))return;reviewPending=null;const epoch=featureEpoch,request=++reviewDetailEpoch;const live=()=>feature==='review'&&epoch===featureEpoch&&request===reviewDetailEpoch&&reviewCurrent?.type===type&&reviewCurrent?.id===id;reviewCurrent={type,id};renderReviewQueue(type);$('reviewDetail').textContent='正在读取投稿…';
  try{const r=await api('review?type='+type+'&id='+encodeURIComponent(id));if(!live())return;const fields=type==='photos'?{catId:'关联猫咪',discoveredAt:'拍摄时间',discoveredLocation:'拍摄地点',description:'照片说明'}:type==='newCats'?{suggestedName:'建议名字',coatColor:'毛色',estimatedSex:'大概性别',discoveredAt:'发现时间',discoveredLocation:'发现地点',description:'线索描述'}:r.entryKind==='sticky_note'?{catId:'关联猫咪',noteAuthorName:'公开署名',description:'留言原文'}:{catId:'关联猫咪',observedAt:'观察时间',locationName:'观察地点',catState:'猫咪状态',description:'观察原文'};
    const tokens=Array(r.imageCount).fill(null);
    $('reviewDetail').innerHTML='<h2>'+escape(reviewTitle(type,r))+'</h2><p class="muted">'+escape(dateText(r.submittedAt))+' · '+escape(r.authorName||'校园观察者')+' · 审核版本 '+r.reviewVersion+'</p><dl class="review-fields">'+Object.entries(fields).map(([k,l])=>'<dt>'+l+'</dt><dd>'+escape(k==='catId'?reviewCatLabel(r):k==='noteAuthorName'?(r[k]||'匿名留言'):/At$/.test(k)?dateText(r[k]):k==='estimatedSex'?sexes[r[k]]:(k==='catState'?(reviewStateLabels[r[k]]||'状态待核对'):(r[k]||'未填写')))+'</dd>').join('')+'</dl>'+(type==='observations'&&r.entryKind==='sticky_note'?'<p class="review-context-note">这是便利贴留言，不作为猫咪最近出现记录。</p>':'')+(['photos','observations'].includes(type)?'<section class="review-reference" aria-labelledby="reviewReferenceTitle"><h3 id="reviewReferenceTitle">档案参考照</h3><p class="muted">仅用于辨认关联猫咪，并非本次投稿附图，也不计入附图核验。</p><div id="reviewReference" role="status"></div></section>':'')+'<section class="review-attachments" aria-labelledby="reviewAttachmentsTitle"><h3 id="reviewAttachmentsTitle">本次投稿附图</h3><p class="muted">'+escape(reviewAttachmentLabel(type,r))+(r.imageCount?'，请逐张核对。':'。这不是照片加载失败，请核对文字内容和关联猫咪。')+'</p><div id="reviewImages" class="review-images">'+tokens.map((_,i)=>'<div id="reviewImage'+i+'">正在读取第 '+(i+1)+' 张照片…</div>').join('')+'</div></section>'+(r.status==='pending'?'<form id="decisionForm">'+(type==='newCats'?'<fieldset><legend>通过后的档案处理</legend><label>处理方式<select id="newResolution">'+options({merged:'归入现有档案',created:'建立新档案'},'merged')+'</select></label><div id="mergeFields"><label>现有档案<select id="newCatId">'+catChoices('')+'</select></label></div><div id="newFields" hidden><div class="form-grid"><label>正式名字<input id="newName" maxlength="30" value="'+escape(r.suggestedName||'')+'"></label><label>性别<select id="newSex">'+options(sexes,r.estimatedSex||'unknown')+'</select></label><label>毛色<input id="newCoat" maxlength="30" value="'+escape(r.coatColor||'')+'"></label><label>绝育情况<select id="newNeuter">'+options(neuters,'unknown')+'</select></label></div></div></fieldset>':'')+(type!=='observations'?'<label class="check-label"><input id="validContribution" type="checkbox">申请计入贡献榜（重复照片不计榜，自审通过后需其他志愿者复核）</label>':'')+'<label>审核理由<textarea id="reviewReason" maxlength="500" placeholder="通过时可说明依据；不通过时必须填写原因"></textarea></label><div class="reason-shortcuts" aria-label="常用审核理由"><button type="button" data-review-reason="内容清楚，猫咪归属核对无误">内容与归属已核对</button>'+(r.imageCount?'<button type="button" data-review-reason="照片较模糊，请补充清晰照片后重新提交">照片不清晰</button>':'')+'<button type="button" data-review-reason="猫咪归属需要进一步确认，请核对后重新提交">归属待确认</button></div><label class="check-label"><input id="reviewSafety" type="checkbox" required>'+(r.imageCount?'已逐项核对内容、猫咪归属和全部投稿照片':'已逐项核对文字内容和关联猫咪')+'</label><p id="imageProgress" class="muted">'+(r.imageCount?'正在核验照片，完成后可通过。':'这条投稿没有附图，请核对文字内容。')+'</p><label class="check-label review-next-setting"><input type="checkbox" id="reviewAutoNext" '+(reviewAutoNext?'checked':'')+'>保存后打开下一条，仍需逐条人工核验</label><div class="decision-actions"><button type="button" id="rejectReview">不通过</button><button type="submit" class="primary" id="approveReview" '+(r.imageCount?'disabled':'')+'>通过审核</button></div><p id="decisionResult" role="status"></p></form>':'<p>该投稿已处理，请刷新待审核列表。</p>');
    if(['photos','observations'].includes(type))loadReviewReference(type,id,live);
    if(type==='newCats'&&$('newResolution'))$('newResolution').onchange=()=>{$('mergeFields').hidden=$('newResolution').value!=='merged';$('newFields').hidden=$('newResolution').value!=='created';};
    async function decide(decision){if(busy)return;
      if(!reviewPending){if(!$('reviewSafety').checked){$('decisionResult').textContent='请先勾选人工核验确认。';return;}if(decision==='approved'&&tokens.some(x=>!x)){$('decisionResult').textContent='请先成功读取全部附图。';return;}const reason=$('reviewReason').value.trim();if(decision==='rejected'&&!reason){$('decisionResult').textContent='请填写不通过原因。';return;}
        const payload={type,id,expectedVersion:r.reviewVersion,requestKey:newRequestKey(),decision,reason,safetyConfirmed:true,isValidContribution:!!$('validContribution')?.checked,previewTokens:tokens.slice()};
        if(type==='newCats'&&decision==='approved'){payload.resolution=$('newResolution').value;if(payload.resolution==='merged'){payload.catId=$('newCatId').value;if(!payload.catId){$('decisionResult').textContent='请选择要归入的档案。';return;}}else payload.cat={name:$('newName').value.trim(),sex:$('newSex').value,coatColor:$('newCoat').value.trim(),neuterStatus:$('newNeuter').value,ageEstimate:'',breed:'未知',bodySize:'unknown',personalityTags:[],intro:r.description||''};}
        reviewPending=payload;
      }
      let saved=null;
      const nextIndex=Math.max(0,reviewItems.findIndex(row=>row.id===id)),continueNext=reviewAutoNext;reviewQueueEpoch++;
      await task(async()=>{
        try { saved=await api('review-decision',reviewPending);reviewPending=null; }
        catch(e) { $('decisionResult').textContent=e.message+'。保留了原结论及请求编号，请重试核对结果。';$('approveReview').textContent='重试原审核结论'; }
      });
      if(!saved) {
        if(reviewPending){$('decisionForm')?.querySelectorAll('input,select,textarea').forEach(n=>n.disabled=true);$('rejectReview').disabled=true;$('approveReview').disabled=false;}
        return;
      }
      reviewProcessed++;
      const hadRow=reviewItems.some(row=>row.id===id);reviewItems=reviewItems.filter(row=>row.id!==id);
      if(hadRow&&reviewCursor){const offset=Number(reviewCursor.replace('offset_',''));if(Number.isSafeInteger(offset)&&offset>0)reviewCursor='offset_'+(offset-1);}
      reviewCurrent=null;renderReviewQueue(type);
      const pendingCredit=saved.contributionReviewStatus==='pending'
        ? '照片已公开，尚未计榜。请其他有权限的志愿者在小程序「志愿者中心 → 计榜复核」核对。' : '';
      $('reviewDetail').innerHTML='<div class="review-complete"><h2>'+(saved.status==='approved'?'审核已通过':'已标记不通过')+'</h2><p>'+escape(pendingCredit || '审核结果和原因已保存。')+'</p><button type="button" id="reviewNext">查看下一条</button></div>';
      $('reviewNext').onclick=()=>nextReview(type,nextIndex);
      notice(pendingCredit || '审核已保存。');
      // Catalog refresh is independent: a read failure must never turn a confirmed decision into a failed save.
      if(saved.catId)api('cat?id='+encodeURIComponent(saved.catId)).then(row=>{if(row){if(items.some(c=>c.id===row.id))items=items.map(c=>c.id===row.id?row:c);else items.push(row);render();}}).catch(()=>notice('审核已保存；档案摘要暂未刷新，可稍后刷新档案。',true));
      if(continueNext)await nextReview(type,nextIndex,pendingCredit);
    }
    if($('decisionForm')){
      const syncLabel=()=>{$('approveReview').textContent=reviewAutoNext?'通过并查看下一条':'通过审核';};syncLabel();
      $('reviewAutoNext').onchange=()=>{reviewAutoNext=$('reviewAutoNext').checked;syncLabel();};
      $('decisionForm').querySelectorAll('[data-review-reason]').forEach(button=>button.onclick=()=>{$('reviewReason').value=button.dataset.reviewReason;$('reviewReason').focus();});
      $('decisionForm').onsubmit=e=>{e.preventDefault();decide('approved');};$('rejectReview').onclick=()=>decide('rejected');
    }
    async function loadImage(i){const node=$('reviewImage'+i);try{const image=await api('review-image',{type,id,imageIndex:i});if(!live()||!node?.isConnected)return;node.innerHTML='<img alt="投稿附图 '+(i+1)+'" src="data:'+image.mimeType+';base64,'+image.imageBase64+'">';const img=node.querySelector('img');await new Promise((resolve,reject)=>{if(img.complete&&img.naturalWidth)return resolve();img.onload=resolve;img.onerror=()=>reject(new Error('图片显示失败'));});if(!live()||!node.isConnected)return;tokens[i]=image.previewToken;const ready=tokens.filter(Boolean).length;if($('imageProgress'))$('imageProgress').textContent='已显示 '+ready+' / '+r.imageCount+' 张照片。';if($('approveReview')&&!busy&&!reviewPending)$('approveReview').disabled=ready!==r.imageCount;if(ready===r.imageCount&&!reviewPending&&$('decisionResult')?.textContent==='请先成功读取全部附图。')$('decisionResult').textContent='';
      }catch(e){if(live()&&node?.isConnected){node.textContent=e.message;const retry=document.createElement('button');retry.textContent='重新读取照片';retry.onclick=()=>loadImage(i);node.append(retry);}}}
    for(let i=0;i<r.imageCount&&live();i++)await loadImage(i);
  }catch(e){if(live())errorIn($('reviewDetail'),e);}
}
// 可往返导入的完整档案表；导出仅针对当前筛选结果。
$('export').onclick=()=>{
  const columns=['id','profileVersion',...Object.keys(labels)],names={id:'档案编号',profileVersion:'档案版本',...labels};
  const cell=value=>'"'+String(Array.isArray(value)?value.join('、'):value??'').replace(/^(?:[\s]*[=+@-]|')/,x=>"'"+x).replace(/"/g,'""')+'"';
  const text='\ufeff'+[columns.map(k=>cell(names[k])).join(','),...filtered().map(cat=>columns.map(k=>cell(displayValue(k,cat[k])==='（空）'?'':displayValue(k,cat[k]))).join(','))].join('\r\n');
  const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'})),link=document.createElement('a');link.href=url;link.download='一职有猫-档案-'+new Date(Date.now()+28800000).toISOString().slice(0,10)+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
window.addEventListener('beforeunload',event=>{if(uploadQueue.length||importRows.some(r=>r.payload)||reviewPending||actionPending){event.preventDefault();event.returnValue='';}});
