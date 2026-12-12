'use strict';
const $ = id => document.getElementById(id);
const statuses = { active:'校园活动中', under_observation:'观察中', rescued:'已救助', adopted:'已领养', missing:'暂未发现', deceased:'已离世', archived:'已归档' };
const sexes = { unknown:'待确认', male:'公', female:'母' };
const sizes = { unknown:'待确认', small:'偏小', medium:'中等', large:'偏大' };
const neuters = { unknown:'待确认', yes:'已绝育', no:'未绝育' };
const adoptions = { unknown:'待确认', not_adopted:'未领养', open:'寻找领养', fostered:'寄养中', adopted:'已领养' };
const labels = { name:'名字', sex:'性别', coatColor:'毛色', ageEstimate:'年龄估计', breed:'品种', bodySize:'体型', neuterStatus:'绝育情况', personalityTags:'性格标签', intro:'简介', frequentLocationName:'常出没地点', status:'档案状态', aliases:'别名', birthMonth:'估计出生月份', interactionGuide:'相处指南', adoptionStatus:'领养状态' };
let items = [], cursor = null, selected = new Set(), current = null, csrf = '', busy = false, listBusy = false, dirty = false, pendingBatch = null, pendingSave = null;
let draftStore=null,activeDraft=null,draftIssue='';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const options = (values, choice = '', blank) => (blank === undefined ? '' : '<option value="">' + escape(blank) + '</option>') + Object.entries(values).map(([value, label]) => '<option value="' + escape(value) + '"' + (value === choice ? ' selected' : '') + '>' + escape(label) + '</option>').join('');
const notice = (text, error = false) => { $('notice').textContent = text; $('notice').classList.toggle('error', error); $('notice').hidden = !text; };
async function api(route, body) {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
  let response;
  try { response = await fetch('/api/' + route, body === undefined ? { cache:'no-store',signal:controller.signal } : { signal:controller.signal,method:'POST', headers:{'Content-Type':'application/json','X-CSRF-Token':csrf}, body:JSON.stringify(body) }); } catch(error) { if(error.name==='AbortError')throw new Error('请求超过 45 秒，结果尚未确认，请保留原内容并重试');throw error; } finally { clearTimeout(timer); }
  const value = await response.json();
  if(response.status===401)$('loginRequired').hidden=false;
  if (!response.ok) throw Object.assign(new Error(value.message || '请求失败，请重试'), {code:value.code});
  return value;
}
function filtered() {
  const query = $('search').value.trim().toLocaleLowerCase();
  return items.filter(cat => (!($('missingFilter')?.value) || ($('missingFilter').value === 'any' ? missing(cat)>0 : isMissing(cat,$('missingFilter').value))) && (!$('location').value || cat.frequentLocationName === $('location').value) && (!$('status').value || cat.status === $('status').value) && (!query || [cat.name, cat.coatColor, cat.frequentLocationName, ...(cat.aliases || [])].join(' ').toLocaleLowerCase().includes(query)));
}
function isMissing(cat,key) { return !cat[key] || (['sex','neuterStatus','adoptionStatus'].includes(key) && cat[key]==='unknown'); }
function missing(cat) { return ['sex','neuterStatus','birthMonth','interactionGuide','adoptionStatus','coverPhotoId'].filter(key=>isMissing(cat,key)).length; }
function render() {
  const visible = filtered();
  $('rows').innerHTML = visible.map(cat => '<tr' + (current?.id === cat.id ? ' class="current"' : '') + '><td class="check"><input type="checkbox" data-select="' + escape(cat.id) + '" aria-label="选择' + escape(cat.name) + '"' + (selected.has(cat.id) ? ' checked' : '') + (busy ? ' disabled' : '') + '></td><td class="name"><button data-edit="' + escape(cat.id) + '"' + (busy ? ' disabled' : '') + '>' + escape(cat.name) + '</button><span class="sub">' + escape(cat.coatColor || '毛色待补') + ' · ' + escape(sexes[cat.sex] || '待确认') + '</span></td><td>' + escape(cat.frequentLocationName || '待补充') + '</td><td><span class="badge' + (cat.status === 'under_observation' ? ' observation' : '') + '">' + escape(statuses[cat.status] || '待确认') + '</span></td><td class="missing">' + (missing(cat) ? missing(cat) + ' 项' : '已补全') + '</td></tr>').join('');
  $('empty').hidden = visible.length > 0 || listBusy;
  if (!visible.length && !items.length && !$('search').value && !$('location').value && !$('status').value) {
    $('empty').querySelector('h2').textContent = '还没有可维护的公开档案';
    $('empty').querySelector('p').textContent = '新猫线索审核并正式建档后，会显示在这里。';
  } else { $('empty').querySelector('h2').textContent = '没有找到匹配的档案'; $('empty').querySelector('p').textContent = '试试其他名字，或清除地点和状态筛选。'; }
  $('count').textContent = '全库 ' + items.length + ' 份 · 当前匹配 ' + visible.length + ' 份' + (cursor ? '（档案尚未完整读取）' : '');
  $('export').disabled = !visible.length || busy;
  $('bulkbar').hidden = selected.size === 0;
  $('selectedCount').textContent = '已选择 ' + selected.size + ' 份档案';
  const eligible = visible.slice(0, 50);
  $('selectAll').checked = eligible.length > 0 && eligible.every(cat => selected.has(cat.id));
  $('selectAll').indeterminate = eligible.some(cat => selected.has(cat.id)) && !$('selectAll').checked;
  $('selectAll').disabled = busy || !eligible.length;
  $('loadMore').hidden = !cursor;
  $('loadMore').disabled = listBusy || busy;
  $('loadMore').textContent = listBusy ? '正在加载…' : '加载更多档案';
  for (const id of ['openBatch', 'clearSelection', 'refresh', 'todayTab', 'archivesTab', 'logsTab', 'mapTab', 'photosTab', 'imageSearchTab', 'missingTab', 'importTab', 'reviewTab', 'duplicatesTab', 'managementTab', 'relationshipsTab', 'operationsTab']) $(id).disabled = busy || listBusy;
}
function locationOptions() {
  const old = $('location').value;
  $('location').innerHTML = options(Object.fromEntries([...new Set(items.map(cat => cat.frequentLocationName).filter(Boolean))].sort().map(x => [x, x])), old, '全部地点');
}
async function load(more = false) {
  if (listBusy || busy) return;
  listBusy = true; render();
  try {
    const result = await api('catalog');
    if (!more) { items = []; selected.clear(); }
    const merged = new Map(items.map(cat => [cat.id, cat])); result.items.forEach(cat => merged.set(cat.id, cat)); items = [...merged.values()]; cursor = result.nextCursor;
    locationOptions(); notice(''); return true;
  } catch (error) { notice(error.message + '。已加载的资料和编辑内容仍保留。', true); }
  finally { listBusy = false; render(); }
}
function canLeave() { return !busy && (!dirty || confirm(activeDraft && !draftIssue ? '修改尚未提交，草稿已保存在本机。确定离开当前编辑吗？' : '这份档案还有未保存的修改，确定放弃这些修改吗？')); }
function input(key, type = 'text', max = 100, wide = false) {
  const value = Array.isArray(current[key]) ? current[key].join('、') : current[key] || '';
  return '<label' + (wide ? ' class="span2"' : '') + '>' + labels[key] + '<input name="' + key + '" type="' + type + '" value="' + escape(value) + '" maxlength="' + max + '"' + (['name','coatColor','breed','frequentLocationName'].includes(key) ? ' required' : '') + (key === 'birthMonth' ? ' min="1990-01" max="' + new Date(Date.now() + 8 * 3600000).toISOString().slice(0,7) + '"' : '') + '></label>';
}
const select = (key, values) => '<label>' + labels[key] + '<select name="' + key + '">' + options(values, current[key] || 'unknown') + '</select></label>';
const textarea = key => '<label class="span2">' + labels[key] + '<textarea name="' + key + '" maxlength="500">' + escape(current[key] || '') + '</textarea></label>';
function openEditor(cat) {
  if (!canLeave()) return;
  cat={...cat,profileVersion:cat.profileVersion??0};
  current = structuredClone(cat); dirty = false; pendingSave = null;
  $('editor').innerHTML = '<div class="editor-head"><div><h2>' + escape(cat.name) + '</h2><p>档案版本 ' + cat.profileVersion + ' · ' + escape(cat.id) + '</p></div><div class="editor-actions"><button id="reloadCurrent" type="button">重新读取</button><button id="topSave" class="primary" type="submit" form="editForm">保存</button></div></div><form id="editForm"><fieldset><legend>基本资料</legend><div class="form-grid">' + input('name','text',30) + select('sex',sexes) + input('aliases','text',167,true) + '<p class="muted span2">多个别名用顿号分隔，最多 8 个。</p>' + input('coatColor','text',30) + input('breed','text',30) + input('ageEstimate','text',60) + input('birthMonth','month',7) + select('bodySize',sizes) + select('neuterStatus',neuters) + '</div></fieldset><fieldset><legend>活动与状态</legend><div class="form-grid">' + input('frequentLocationName','text',100,true) + select('status',statuses) + select('adoptionStatus',adoptions) + '<p class="muted span2">档案状态与领养状态分别维护。“已归档”仍会公开展示。</p></div></fieldset><fieldset><legend>外观与相处</legend><div class="form-grid">' + input('personalityTags','text',77,true) + '<p class="muted span2">性格标签用顿号分隔，最多 6 个。</p>' + textarea('intro') + textarea('interactionGuide') + '</div></fieldset><fieldset><legend>本次修改</legend><label>修改原因<textarea name="reason" required maxlength="500" placeholder="说明本次修改的依据，保存到修改记录"></textarea></label><div id="changePreview" class="changes">修改资料后，这里会显示变更字段。</div></fieldset><footer><div><span class="muted" id="saveHint">保存后保留修改记录</span><p class="draft-status muted" id="draftStatus" role="status"></p></div><button class="primary" type="submit" id="saveCat">保存修改</button></footer></form>';
  $('editForm').addEventListener('input', () => { dirty = true; const changed = changedFields(); $('changePreview').textContent = changed.length ? '将修改：' + changed.map(key => labels[key]).join('、') : '资料字段尚未变化。'; $('saveHint').textContent = '有未保存的修改'; if($('draftOffer'))$('draftOffer').hidden=true;persistDraft(); });
  $('editForm').addEventListener('submit', saveCurrent);
  $('reloadCurrent').onclick = reloadCurrent;
  offerDraft(cat);
  render();
  if (matchMedia('(max-width:950px)').matches) $('editor').scrollIntoView({behavior:'auto',block:'start'});
}
function initDrafts(session) {
  try { draftStore=AdminDrafts.create(window.localStorage,session.draftScope); }
  catch { draftIssue='本机草稿不可用，请保留页面或复制编辑内容。'; }
}
function rawDraftValues() {
  const form=$('editForm');
  return Object.fromEntries([...Object.keys(labels),'reason'].map(key=>[key,form.elements.namedItem(key).value]));
}
function persistDraft() {
  if(!current||!$('editForm')||!dirty)return;
  try {
    if(!draftStore)throw Error('草稿不可用');
    activeDraft=draftStore.save(current.id,structuredClone(current),rawDraftValues(),pendingSave?structuredClone(pendingSave):null);
    draftIssue='';$('draftStatus').textContent='草稿已存本机 · '+new Date(activeDraft.savedAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})+' · 尚未提交';
    $('draftStatus').classList.remove('error');
  } catch { draftIssue='草稿未能保存，请保持本页或复制编辑内容。';$('draftStatus').textContent=draftIssue;$('draftStatus').classList.add('error'); }
}
function offerDraft(latest) {
  activeDraft=null;
  if(draftIssue)$('draftStatus').textContent=draftIssue;
  let draft;
  try { draft=draftStore?.get(latest.id); }
  catch { $('draftStatus').textContent='本机草稿无法读取。当前云端资料仍可编辑，请先保留原草稿。';return; }
  if(!draft)return;
  activeDraft=draft;
  const plan=AdminDrafts.restorePlan(draft,latest),box=document.createElement('section');box.id='draftOffer';box.className='draft-offer';box.setAttribute('aria-label','本机草稿恢复');
  const show=(key,value)=>({sex:sexes,status:statuses,neuterStatus:neuters,adoptionStatus:adoptions,bodySize:sizes}[key]?.[value]??value)||'（空）';
  box.innerHTML='<h3>有一份未提交的草稿</h3><p>'+escape(new Date(draft.savedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}))+' 保存在此浏览器中，恢复后仍需手动保存。</p>'+
    (plan.retry?'<p>上次保存结果尚未确认。恢复后将保留原请求编号，再次保存会核对原操作结果。</p>':plan.conflict?'<p>档案已从第 '+draft.base.profileVersion+' 版更新到第 '+latest.profileVersion+' 版。请核对下表；恢复只带入你修改过的字段，其余保留最新资料。</p>':'')+
    (plan.conflict?'<div class="table-scroll"><table class="diff-table"><thead><tr><th>字段</th><th>草稿内容</th><th>最新资料</th></tr></thead><tbody>'+plan.changes.map(c=>'<tr><th>'+escape(labels[c.field])+'</th><td>'+escape(show(c.field,c.after))+'</td><td>'+escape(show(c.field,c.latest))+'</td></tr>').join('')+'</tbody></table></div>':'')+
    '<div class="draft-actions"><button type="button" id="restoreDraft">'+(plan.conflict&&!plan.retry?'按对照恢复草稿':'继续编辑草稿')+'</button><button type="button" id="discardDraft">丢弃这份草稿</button></div>';
  $('editForm').before(box);
  $('restoreDraft').onclick=()=>{
    if(busy)return;
    current=structuredClone(plan.base);pendingSave=plan.pending?structuredClone(plan.pending):null;
    $('editor').querySelector('.editor-head p').textContent='档案版本 '+current.profileVersion+' · '+current.id;
    for(const [key,value]of Object.entries(plan.values))$('editForm').elements.namedItem(key).value=value;
    dirty=true;box.hidden=true;const changed=changedFields();$('changePreview').textContent=changed.length?'将修改：'+changed.map(key=>labels[key]).join('、'):'资料字段尚未变化。';
    $('saveHint').textContent=plan.retry?'已恢复原保存请求，点击保存核对结果':'草稿已恢复，尚未提交';persistDraft();$('editForm').elements.namedItem('name').focus();
  };
  $('discardDraft').onclick=()=>{
    if(busy||!confirm('确定丢弃这份本机草稿吗？云端资料不受影响。'))return;
    try { if(!draftStore.remove(latest.id,draft.revision))throw Error('草稿已被其他页面更新，请重新读取后核对。');activeDraft=null;box.remove();$('draftStatus').textContent='已丢弃本机草稿。'; }
    catch(e) { $('draftStatus').textContent=e.message;$('draftStatus').classList.add('error'); }
  };
}

function formCat() {
  const data = new FormData($('editForm')), cat = {};
  for (const key of Object.keys(labels)) cat[key] = ['aliases','personalityTags'].includes(key) ? String(data.get(key) || '').split(/[、,，\n]/).map(x=>x.trim()).filter(Boolean) : String(data.get(key) || '').trim();
  return cat;
}
function changedFields() { const cat = formCat(); return Object.keys(labels).filter(key => JSON.stringify(cat[key]) !== JSON.stringify(current[key] ?? (['aliases','personalityTags'].includes(key) ? [] : key === 'adoptionStatus' ? 'unknown' : ''))); }
async function reloadCurrent() {
  if (!current || !canLeave()) return;
  busy=true; lockEditor(true); render();
  try {
    const cat=await api('cat?id='+encodeURIComponent(current.id));
    if(!cat) { notice('档案已停止公开或不存在，当前编辑内容仍保留。',true); return; }
    items=items.map(item=>item.id===cat.id?cat:item);dirty=false;busy=false;openEditor(cat);notice('已重新读取最新档案。');
  } catch(error) { notice(error.message+'。当前编辑内容仍保留。',true); }
  finally { busy=false;lockEditor(false);render(); }
}
function lockEditor(lock) { $('editForm')?.querySelectorAll('input,select,textarea,button').forEach(node => node.disabled = lock); if ($('reloadCurrent')) $('reloadCurrent').disabled = lock; if ($('topSave')) $('topSave').disabled = lock; }
async function saveCurrent(event) {
  event.preventDefault(); if (busy) return;
  if (!changedFields().length) return notice('资料没有变化，请修改后再保存。');
  const cat = formCat(), reason = new FormData($('editForm')).get('reason').trim();
  const fingerprint = JSON.stringify({ cat, reason });
  if (!pendingSave || pendingSave.fingerprint !== fingerprint) pendingSave = { fingerprint, payload:{id:current.id,expectedVersion:current.profileVersion,cat,reason,requestKey:newRequestKey()} };
  persistDraft();
  busy = true; lockEditor(true); $('saveCat').textContent = '正在保存…'; render();
  try {
    const result = await api('save', pendingSave.payload);
    const saved = {...current,...cat,profileVersion:result.profileVersion};
    items = items.map(item => item.id === saved.id ? saved : item);
    try { if(activeDraft)draftStore?.remove(saved.id,activeDraft.revision); } catch { draftIssue='资料已保存；本机草稿清理失败，可重新读取后手动丢弃。'; }
    activeDraft=null; dirty = false; pendingSave = null; busy = false;
    openEditor(saved); locationOptions(); notice('“' + saved.name + '”已保存，第 ' + result.profileVersion + ' 版。');
  } catch (error) { notice(error.message + (error.code === 'VERSION_CONFLICT' ? '。你的编辑内容仍保留；请先核对当前内容，再点击“重新读取”。' : '。编辑内容仍保留，可再次点击保存重试。'), true); }
  finally { busy = false; lockEditor(false); if ($('saveCat')) $('saveCat').textContent = '保存修改'; render(); }
}
function reset() { if($('missingFilter'))$('missingFilter').value=''; $('search').value = ''; $('location').value = ''; $('status').value = ''; render(); }
function batchPatch() {
  const patch={};
  for(const [id,key] of [['batchLocation','frequentLocationName'],['batchStatus','status'],['batchSex','sex'],['batchNeuter','neuterStatus'],['batchAdoption','adoptionStatus'],['batchSize','bodySize']]) { const value=$(id)?.value?.trim();if(value)patch[key]=value; }
  if($('batchClearTags')?.checked)patch.personalityTags=[];
  else if($('batchTags')?.value?.trim())patch.personalityTags=$('batchTags').value.split(/[、,，\n]/).map(x=>x.trim()).filter(Boolean);
  return patch;
}
function batchPreview() {
  const patch=batchPatch();
  const display=(key,value)=>Array.isArray(value)?value.join('、')||'（空）':({sex:sexes,status:statuses,neuterStatus:neuters,adoptionStatus:adoptions,bodySize:sizes}[key]?.[value]??value??'（空）');
  $('batchPreview').innerHTML=items.filter(cat=>selected.has(cat.id)).map(cat=>'<div class="preview-row"><strong>'+escape(cat.name)+'</strong>'+Object.keys(patch).filter(key=>JSON.stringify(cat[key])!==JSON.stringify(patch[key])).map(key=>'<p>'+labels[key]+'：'+escape(display(key,cat[key]))+' → '+escape(display(key,patch[key]))+'</p>') .join('')+'</div>').join('');
}
function closeBatch() { if (busy) return; if (pendingBatch?.length && !confirm('还有未成功的项目。关闭后将结束本次重试流程，确定关闭吗？')) return; $('batchDialog').close(); pendingBatch = null; }
async function submitBatch(event) {
  event.preventDefault(); if (busy) return;
  if (!pendingBatch) {
    const patch=batchPatch(), reason=$('batchReason').value.trim();
    if(!Object.keys(patch).length){$('batchResult').textContent='请选择至少一个需要修改的字段。';return;}
    pendingBatch=items.filter(cat=>selected.has(cat.id)).filter(cat=>Object.keys(patch).some(key=>JSON.stringify(cat[key])!==JSON.stringify(patch[key]))).map(cat=>({id:cat.id,expectedVersion:cat.profileVersion,requestKey:newRequestKey(),reason,cat:{...Object.fromEntries(Object.keys(labels).filter(key=>cat[key]!==undefined).map(key=>[key,cat[key]])),...patch}}));
    if (!pendingBatch.length) { pendingBatch=null; $('batchResult').textContent = '选中的档案已经是这些值，无需修改。'; return; }
  }
  busy = true; render(); $('batchForm').querySelectorAll('input,select,textarea,button').forEach(node=>node.disabled=true); $('submitBatch').textContent='正在逐份保存…';
  try {
    const result = await api('batch', {items:pendingBatch});
    const failed = [], lines = [];
    for (const row of result.results) {
      const request = pendingBatch.find(item=>item.id===row.id), old = items.find(item=>item.id===row.id);
      if (row.ok) { items = items.map(item=>item.id===row.id ? {...item,...request.cat,profileVersion:row.data.profileVersion} : item); selected.delete(row.id); lines.push('已保存：' + (old?.name || row.id)); }
      else { failed.push(request); lines.push('未保存：' + (old?.name || row.id) + ' — ' + row.message); }
    }
    pendingBatch = failed.length ? failed : null;
    $('batchResult').textContent = lines.join('\n');
    locationOptions();
    if (current && result.results.some(row=>row.id===current.id && row.ok)) {
      dirty=false; busy=false; openEditor(items.find(item=>item.id===current.id)); busy=true;
    }
    if (!failed.length) { $('submitBatch').textContent='已全部保存'; notice('批量整理完成，共保存 ' + result.results.length + ' 份档案。'); }
    else { notice('部分档案未保存。请查看批量窗口中的逐项结果；成功项目不会重复保存。', true); }
  } catch (error) { $('batchResult').textContent = error.message + '。保留了本次内容，点击“重试未成功项目”核对结果。'; }
  finally {
    busy = false; const retry=!!pendingBatch?.length;
    $('batchForm').querySelectorAll('button').forEach(node=>node.disabled=false);
    $('batchForm').querySelectorAll('input,select,textarea').forEach(node=>node.disabled=retry);
    if (retry) $('submitBatch').textContent='重试未成功项目'; else $('submitBatch').disabled=true;
    render();
  }
}
async function showLogs() {
  if (busy) return;
  $('archivesView').hidden=true; $('logsView').hidden=false; $('pageTitle').textContent='修改记录'; $('export').hidden=true;
  $('archivesTab').classList.remove('active'); $('archivesTab').removeAttribute('aria-current'); $('logsTab').classList.add('active'); $('logsTab').setAttribute('aria-current','page'); $('logs').textContent='正在加载修改记录…';
  try { const result=await api('logs'); $('logs').innerHTML=result.items.length ? result.items.map(log=>'<article class="log-row"><time>' + escape(log.date ? new Date(log.date).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}) : '时间待核对') + '</time><div><strong>' + escape(items.find(cat=>cat.id===log.catId)?.name || log.catId) + ' · 第 ' + log.version + ' 版</strong><p>' + escape(log.reason) + '</p><p class="muted">修改：' + escape((log.fields || []).map(key=>labels[key]||key).join('、')) + '</p></div></article>').join('') : '<div class="empty"><h2>还没有档案修改记录</h2><p>保存档案后，可在这里查看每次修改的原因和版本。</p></div>'; }
  catch(error) { $('logs').textContent=error.message+'。再次点击“修改记录”可重试。'; }
}
for(const [id,values] of [['batchSex',sexes],['batchNeuter',neuters],['batchAdoption',adoptions],['batchSize',sizes]])$(id).innerHTML=options(values,'','保持原值');
$('status').innerHTML=options(statuses,'','全部状态'); $('batchStatus').innerHTML=options(statuses,'','保持原值');
for(const id of ['search','location','status','missingFilter']) $(id).addEventListener('input',render);
$('reset').onclick=reset; $('emptyReset').onclick=reset;
$('refresh').onclick=async()=>{if(!canLeave())return;const ok=await load();if(ok&&current){dirty=false;await reloadCurrent();}}; $('loadMore').onclick=()=>load(true);
$('rows').addEventListener('click',event=>{const node=event.target.closest('[data-edit]'); if(node)openEditor(items.find(cat=>cat.id===node.dataset.edit));});
$('rows').addEventListener('change',event=>{const id=event.target.dataset.select;if(!id)return;if(event.target.checked){if(selected.size>=50){event.target.checked=false;notice('每次最多选择 50 份档案。');return;}selected.add(id);}else selected.delete(id);render();});
$('selectAll').onchange=()=>{if($('selectAll').checked){for(const cat of filtered().slice(0,50)){if(selected.size<50)selected.add(cat.id);}}else filtered().forEach(cat=>selected.delete(cat.id));render();};
$('clearSelection').onclick=()=>{selected.clear();render();};
$('openBatch').onclick=()=>{if(!selected.size||!canLeave())return;dirty=false;if(current)openEditor(items.find(item=>item.id===current.id)||current);pendingBatch=null;$('batchForm').reset();$('batchForm').querySelectorAll('input,select,textarea,button').forEach(node=>node.disabled=false);$('submitBatch').textContent='核对并保存';$('batchResult').textContent='';$('batchSummary').textContent='将整理 '+selected.size+' 份已选择档案。';batchPreview();$('batchDialog').showModal();};
for(const id of ['batchLocation','batchStatus','batchSex','batchNeuter','batchAdoption','batchSize','batchTags','batchClearTags'])$(id).addEventListener('input',batchPreview);
$('closeBatch').onclick=closeBatch; $('cancelBatch').onclick=closeBatch; $('batchDialog').addEventListener('cancel',event=>{event.preventDefault();closeBatch();}); $('batchForm').onsubmit=submitBatch;
$('logsTab').onclick=showLogs;
$('archivesTab').onclick=()=>{$('archivesView').hidden=false;$('logsView').hidden=true;$('pageTitle').textContent='档案管理';$('export').hidden=false;$('archivesTab').classList.add('active');$('archivesTab').setAttribute('aria-current','page');$('logsTab').classList.remove('active');$('logsTab').removeAttribute('aria-current');};
$('export').onclick=()=>{
  const columns=['name','sex','coatColor','frequentLocationName','status','neuterStatus','adoptionStatus','aliases','intro'];
  const cell=value=>'"'+String(Array.isArray(value)?value.join('、'):value??'').replace(/^[\s]*[=+@-]/,x=>"'"+x).replace(/"/g,'""')+'"';
  const display=(key,value)=>({sex:sexes,status:statuses,neuterStatus:neuters,adoptionStatus:adoptions}[key]?.[value]??value);
  const text='\ufeff'+[columns.map(key=>cell(labels[key])).join(','),...filtered().map(cat=>columns.map(key=>cell(display(key,cat[key]))).join(','))].join('\r\n');
  const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download='一职有猫-档案-'+new Date(Date.now()+8*3600000).toISOString().slice(0,10)+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
window.addEventListener('beforeunload',event=>{if(dirty||busy||pendingBatch?.length){event.preventDefault();event.returnValue='';}});
(async()=>{
  try {const session=await api('session');csrf=session.csrf;initDrafts(session);$('account').textContent=session.nickname+' · '+(session.role==='super_volunteer'?'超级志愿者':'志愿者');if(session.independentLogin){const identity=document.createElement('p');identity.textContent='登录账号：'+session.username;const logout=document.createElement('button');logout.id='logout';logout.type='button';logout.textContent='退出登录';logout.onclick=async()=>{if(!mayNavigate()||!canLeave())return;logout.disabled=true;try{await api('logout',{});location.assign('/');}catch(error){notice(error.message,true);logout.disabled=false;}};$('account').append(identity,logout);}$('mode').textContent=session.mode==='demo'?'演示模式 · 这里的猫咪资料均为虚构，修改只保存在本机，不会影响小程序。':'正式数据 · 与小程序共用云端档案，保存后即更新公开资料。';$('mode').classList.toggle('cloud',session.mode==='cloud');const loaded=await load();window.adminReady={session,catalogComplete:!!loaded};window.dispatchEvent(new CustomEvent('admin:ready'));}
  catch(error){$('mode').textContent='连接未完成';$('count').textContent='档案未加载';notice(error.message+'。请刷新页面，或检查后台服务。',true);}
})();
