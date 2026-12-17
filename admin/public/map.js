'use strict';
let mapData=null,mapSelected=null,mapDraft=null,mapDirty=false,mapPicking=false,mapImageReady=false,mapRequest=0,mapDetailRequest=0,mapSaveRequest=null,mapZoom=1,mapGroup=null,mapResizeObserver=null;
const previousMayNavigate=mayNavigate;
mayNavigate=function(){if(mapDirty&&!busy&&!confirm('地图上有未保存的区域修改，确定放弃并离开吗？'))return false;const allowed=previousMayNavigate();if(allowed){mapDirty=false;mapSaveRequest=null;}return allowed;};
const previousOpenEditor=openEditor;
openEditor=function(cat){previousOpenEditor(cat);if(current?.id!==cat.id)return;const head=$('editor').querySelector('.editor-actions');if(!head)return;const button=document.createElement('button');button.type='button';button.textContent='地图区域';button.onclick=async()=>{await openFeature('map');if(feature==='map')selectMapCat(cat.id);};head.prepend(button);};
function mapPointText(point){return point?'横向 '+(point.xRatio*100).toFixed(1)+'% · 纵向 '+(point.yRatio*100).toFixed(1)+'%':'未标点';}
async function mapPage(){
  mapResizeObserver?.disconnect();
  const request=++mapRequest,epoch=featureEpoch;mapDetailRequest++;mapData=null;mapSelected=null;mapDraft=null;mapDirty=false;mapPicking=false;mapSaveRequest=null;mapImageReady=false;mapZoom=1;mapGroup=null;
  $('toolsView').innerHTML='<p class="loading" role="status">正在读取校园地图与区域记录…</p>';
  try{const result=await api('map');if(request!==mapRequest||epoch!==featureEpoch||feature!=='map')return;mapData=result;
    $('toolsView').innerHTML='<div class="section-intro map-intro"><p>查看猫咪的常出没区域，选择档案后可在底图上选点维护。位置来自人工观察记录。</p><button id="refreshMap">刷新地图</button></div>'+(result.referenceOnly?'<p class="notice">当前没有正式登记的底图。这里显示校园参考图，可浏览建筑和维护地点文字；正式底图登记后才能保存标点。</p>':'')+'<div class="map-workspace"><section class="map-board" aria-label="校园地图工作区"><div class="map-controls"><div><button id="mapZoomOut" aria-label="缩小地图">缩小</button><output id="mapScale">100%</output><button id="mapZoomIn" aria-label="放大地图">放大</button><button id="mapFit">适合窗口</button></div><label class="check-label"><input id="mapNames" type="checkbox">显示猫咪名字</label></div><div class="map-viewport" id="mapViewport"><div id="mapPlane" class="map-plane" tabindex="0" role="group" aria-label="校园底图；选点模式下按 Enter 在当前视野中心创建待保存点，再用方向键微调"><div id="mapImageState" role="status">'+(result.map?'正在读取校园底图…':'当前尚未配置校园底图。')+'</div><div id="mapPins"></div><div id="mapPlacePin" hidden></div><div id="mapDraftPin" class="map-draft-pin" hidden><span></span><strong>待保存位置</strong></div></div></div><p id="mapHint" class="map-hint" role="status" aria-live="polite">拖动或滚动查看地图，用上方按钮缩放。绿色标记表示已有区域，数字表示相邻猫咪数量。</p><div class="map-building"><label>建筑参考<select id="mapPlace"><option value="">选择校园地点</option>'+result.places.map(p=>'<option value="'+escape(p.id)+'">'+escape(p.name)+'</option>').join('')+'</select></label><p>猫咪标点代表常出没区域，不是实时定位。</p></div></section><aside class="map-inspector" aria-label="地图档案与区域维护"><section class="map-browser"><label>搜索猫咪或区域<input id="mapSearch" type="search" placeholder="名字、别名、毛色或地点"></label><div class="map-filters" role="group" aria-label="标点筛选"><button data-map-filter="all" aria-pressed="true">全部 '+result.items.length+'</button><button data-map-filter="mapped" aria-pressed="false">已标点 '+result.items.filter(c=>c.point).length+'</button><button data-map-filter="unmapped" aria-pressed="false">未标点 '+result.items.filter(c=>!c.point).length+'</button></div><p id="mapListHint" class="muted"></p><div id="mapCatList" class="map-cat-list"></div></section><section id="mapDetail" class="map-detail"><h2>选择一份档案</h2><p>点击地图标记或上方列表，在这里查看与维护常出没区域。</p></section></aside></div>';
    $('refreshMap').onclick=()=>{if(busy)return;if(mapDirty&&!confirm('刷新将放弃尚未保存的区域修改，确定刷新吗？'))return;mapPage();};
    $('mapSearch').oninput=()=>{mapGroup=null;renderMapList();renderMapPins();};
    $('toolsView').querySelectorAll('[data-map-filter]').forEach(b=>b.onclick=()=>{$('toolsView').querySelectorAll('[data-map-filter]').forEach(n=>n.setAttribute('aria-pressed',String(n===b)));mapGroup=null;renderMapList();renderMapPins();});
    $('mapNames').onchange=renderMapPins;$('mapZoomIn').onclick=()=>setMapZoom(mapZoom+.25);$('mapZoomOut').onclick=()=>setMapZoom(mapZoom-.25);$('mapFit').onclick=()=>{setMapZoom(1);$('mapViewport').scrollTo({left:0,top:0});};
    $('mapPlace').disabled=!result.places.length;$('mapPlace').onchange=()=>{const p=result.places.find(p=>p.id===$('mapPlace').value);$('mapPlacePin').hidden=!p;if(p){$('mapPlacePin').style.left=(p.xRatio*100)+'%';$('mapPlacePin').style.top=(p.yRatio*100)+'%';$('mapPlacePin').textContent=p.name;focusMapPoint(p);}};
    installMapGestures();renderMapList();renderMapPins();setMapZoom(1);if(typeof ResizeObserver==='function'){mapResizeObserver=new ResizeObserver(()=>{if(feature==='map'&&request===mapRequest)setMapZoom(mapZoom);});mapResizeObserver.observe($('mapViewport'));}
    if(result.map){$('mapPlane').style.aspectRatio=result.map.widthPx+'/'+result.map.heightPx;await loadMapImage(request);}
    else $('mapPlane').classList.add('map-unavailable');
  }catch(e){if(request!==mapRequest||epoch!==featureEpoch)return;$('toolsView').innerHTML='<div class="empty"><h2>地图暂时无法读取</h2><p>'+escape(e.message)+'</p><button id="retryMap">重新读取地图</button></div>';$('retryMap').onclick=mapPage;}
}
async function loadMapImage(request){
  try{const result=await api('map-image?id='+encodeURIComponent(mapData.map.id)+(mapData.referenceOnly?'&reference=1':''));if(request!==mapRequest||feature!=='map')return;
    // 列表与图像分两次读取，同一 ID 也可能在期间切换了版本或尺寸。
    // 已在运行的旧后台可能只返回原图，让它在重启前继续正常显示。
    if ((result.map || result.atlasBase64) && (result.referenceOnly !== mapData.referenceOnly ||
        ['id','campusId','version','widthPx','heightPx'].some(key=>result.map?.[key]!==mapData.map[key]))) {
      throw new Error('底图已更新，请刷新地图');
    }
    const image=document.createElement('img');
    image.alt=mapData.map.name;
    image.draggable=false;
    image.className='campus-map-image';
    const current=()=>request===mapRequest && feature==='map' && image.isConnected;
    const original='data:'+result.mimeType+';base64,'+result.imageBase64;
    let vector=!!result.atlasBase64;
    image.onerror=()=>{
      if(!current())return;
      if(vector){vector=false;image.src=original;return;}
      mapImageFailure(request,new Error('校园底图显示失败'));
    };
    image.onload=()=>{
      if(!current())return;
      if(vector && (!image.naturalWidth || image.naturalWidth!==image.naturalHeight)){image.onerror();return;}
      mapImageReady=true;
      $('mapImageState').hidden=true;
      $('mapPlane').classList.add('map-loaded');
      if(mapSelected)renderMapDetail();
    };
    $('mapPlane').prepend(image);
    image.src=vector?'data:image/svg+xml;base64,'+result.atlasBase64:original;
  }catch(e){mapImageFailure(request,e);}
}
function mapImageFailure(request,error){if(request!==mapRequest||feature!=='map')return;mapImageReady=false;$('mapPlane').classList.remove('map-loaded');$('mapImageState').hidden=false;$('mapImageState').innerHTML='<p>'+escape(error.message)+'</p><button id="retryMapImage">重新读取底图</button>';$('retryMapImage').onclick=()=>{$('mapPlane').querySelector('img')?.remove();$('mapImageState').textContent='正在重新读取底图…';loadMapImage(request);};if(mapSelected)renderMapDetail();}
function filteredMapCats(){const query=$('mapSearch').value.trim().toLocaleLowerCase(),filter=$('toolsView').querySelector('[data-map-filter][aria-pressed="true"]')?.dataset.mapFilter||'all';return mapData.items.filter(c=>(filter==='all'||(filter==='mapped'?!!c.point:!c.point))&&(!query||[c.name,c.coatColor,c.areaName,...c.aliases].join(' ').toLocaleLowerCase().includes(query))&&(!mapGroup||mapGroup.includes(c.id)));}
function renderMapList(){const cats=filteredMapCats();$('mapListHint').textContent=(mapGroup?'当前标记内 ':'当前匹配 ')+cats.length+' 份档案';
  $('mapCatList').innerHTML=cats.length?cats.map(c=>'<button class="map-cat-row'+(mapSelected?.id===c.id?' selected':'')+'" data-map-cat="'+escape(c.id)+'" aria-pressed="'+(mapSelected?.id===c.id)+'"><strong>'+escape(c.name)+'</strong><span>'+escape(c.areaName||'地点待补')+'</span><small>'+escape(c.point?'已标点':c.pointState==='needs_check'?'区域记录需核对':c.pointState==='other_map'?'当前底图未标点':'未标点')+'</small></button>').join(''):'<p class="empty">没有匹配的档案，试试其他名字或切换“全部”。</p>';
  $('mapCatList').querySelectorAll('[data-map-cat]').forEach(b=>b.onclick=()=>selectMapCat(b.dataset.mapCat));
}
function renderMapPins(){if(!$('mapPins'))return;const showNames=$('mapNames').checked,cats=filteredMapCats().filter(c=>c.point),groups=[];
  for(const c of cats){let group=groups.find(g=>Math.hypot(g.point.xRatio-c.point.xRatio,g.point.yRatio-c.point.yRatio)<.022);if(!group){group={point:c.point,cats:[]};groups.push(group);}group.cats.push(c);}
  $('mapPins').innerHTML=groups.map((g,i)=>{const focused=g.cats.some(c=>c.id===mapSelected?.id),names=g.cats.map(c=>c.name).join('、');return '<button class="map-cat-pin'+(focused?' focused':'')+((showNames||focused)?' named':'')+'" data-map-pin="'+i+'" aria-label="'+escape(names+'的常出没区域')+'" title="'+escape(names)+'"><span class="map-dot">'+(g.cats.length>1?g.cats.length:'')+'</span><span class="pin-label">'+escape(names)+'</span></button>';}).join('');
  $('mapPins').querySelectorAll('[data-map-pin]').forEach(b=>{const point=groups[Number(b.dataset.mapPin)].point;b.style.left=(point.xRatio*100)+'%';b.style.top=(point.yRatio*100)+'%';b.onclick=event=>{event.stopPropagation();if(busy||mapPicking)return;const group=groups[Number(b.dataset.mapPin)];if(group.cats.length===1)selectMapCat(group.cats[0].id);else{mapGroup=group.cats.map(c=>c.id);renderMapList();notice('这个标记包含 '+group.cats.length+' 只猫咪，请从右侧列表选择；使用搜索或筛选可返回完整列表。');}};});
  updateDraftPin();
}
function setMapZoom(value){const viewport=$('mapViewport'),plane=$('mapPlane');mapZoom=Math.min(3,Math.max(1,value));const x=(viewport.scrollLeft+viewport.clientWidth/2-plane.offsetLeft)/(plane.offsetWidth||1),y=(viewport.scrollTop+viewport.clientHeight/2-plane.offsetTop)/(plane.offsetHeight||1);const aspect=mapData?.map?mapData.map.widthPx/mapData.map.heightPx:1,base=Math.max(1,Math.min(viewport.clientWidth,viewport.clientHeight*aspect));plane.style.width=(base*mapZoom)+'px';$('mapScale').textContent=Math.round(mapZoom*100)+'%';$('mapZoomOut').disabled=mapZoom===1;$('mapZoomIn').disabled=mapZoom===3;viewport.scrollLeft=plane.offsetLeft+x*plane.offsetWidth-viewport.clientWidth/2;viewport.scrollTop=plane.offsetTop+y*plane.offsetHeight-viewport.clientHeight/2;}
function focusMapPoint(point){if(!pointValidClient(point))return;const viewport=$('mapViewport'),plane=$('mapPlane');if(mapZoom===1)setMapZoom(1.5);viewport.scrollTo({left:plane.offsetLeft+point.xRatio*plane.offsetWidth-viewport.clientWidth/2,top:plane.offsetTop+point.yRatio*plane.offsetHeight-viewport.clientHeight/2,behavior:'auto'});}
const pointValidClient=p=>!!p&&[p.xRatio,p.yRatio].every(n=>Number.isFinite(n)&&n>=0&&n<=1);
function installMapGestures(){const viewport=$('mapViewport'),plane=$('mapPlane');let drag=null;
  viewport.addEventListener('pointerdown',e=>{if(e.button!==0||e.target.closest('button')||!mapImageReady)return;drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:viewport.scrollLeft,top:viewport.scrollTop,moved:false};viewport.setPointerCapture(e.pointerId);});
  viewport.addEventListener('pointermove',e=>{if(!drag||e.pointerId!==drag.id)return;if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>6)drag.moved=true;if(drag.moved){viewport.scrollLeft=drag.left-(e.clientX-drag.x);viewport.scrollTop=drag.top-(e.clientY-drag.y);e.preventDefault();}});
  viewport.addEventListener('pointerup',e=>{if(!drag||e.pointerId!==drag.id)return;const moved=drag.moved;drag=null;if(viewport.hasPointerCapture(e.pointerId))viewport.releasePointerCapture(e.pointerId);if(!moved&&mapPicking&&!busy&&mapImageReady){const bounds=plane.getBoundingClientRect(),point={xRatio:(e.clientX-bounds.left)/bounds.width,yRatio:(e.clientY-bounds.top)/bounds.height};if(pointValidClient(point)){setMapDraft(point);plane.focus({preventScroll:true});}}});
  viewport.addEventListener('pointercancel',()=>{drag=null;});
  plane.addEventListener('keydown',e=>{if(!mapPicking||busy||!mapImageReady||mapData.referenceOnly)return;if((e.key==='Enter'||e.key===' ')&&!mapDraft){e.preventDefault();const bounds=plane.getBoundingClientRect(),view=viewport.getBoundingClientRect();setMapDraft({xRatio:Math.max(0,Math.min(1,(view.left+viewport.clientLeft+viewport.clientWidth/2-bounds.left)/bounds.width)),yRatio:Math.max(0,Math.min(1,(view.top+viewport.clientTop+viewport.clientHeight/2-bounds.top)/bounds.height))});$('mapHint').textContent='已创建待保存点。使用方向键微调，按住 Shift 可加大步长；填写原因后预览确认。';return;}if(!mapDraft||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();const step=e.shiftKey?.02:.005;setMapDraft({xRatio:Math.max(0,Math.min(1,mapDraft.xRatio+(e.key==='ArrowLeft'?-step:e.key==='ArrowRight'?step:0))),yRatio:Math.max(0,Math.min(1,mapDraft.yRatio+(e.key==='ArrowUp'?-step:e.key==='ArrowDown'?step:0)))});});
}
function updateDraftPin(){const pin=$('mapDraftPin');if(!pin)return;pin.hidden=!mapDraft||!mapDirty||!mapImageReady;if(!pin.hidden){pin.style.left=(mapDraft.xRatio*100)+'%';pin.style.top=(mapDraft.yRatio*100)+'%';}}
function captureMapForm(){if(!mapSelected||!$('mapArea'))return;mapSelected.form={area:$('mapArea').value,reason:$('mapReason').value,time:$('mapTime').value};}
function setMapDraft(point){mapDraft={...point};mapDirty=true;mapSaveRequest=null;updateDraftPin();if($('mapPointSummary'))$('mapPointSummary').textContent=mapPointText(point)+' · 待保存';if($('mapClearPoint'))$('mapClearPoint').disabled=busy;if($('mapFocus'))$('mapFocus').disabled=busy;}
async function selectMapCat(id){if(busy||!mapData)return;if(mapDirty&&!confirm('当前区域修改尚未保存，确定放弃并选择其他档案吗？'))return;const request=++mapDetailRequest,page=mapRequest,epoch=featureEpoch;mapDirty=false;mapSaveRequest=null;mapPicking=false;mapDraft=null;mapSelected=null;$('mapViewport').classList.remove('picking');renderMapList();renderMapPins();$('mapDetail').innerHTML='<p role="status">正在读取所选档案的最新区域…</p>';updateDraftPin();
  try{const detail=await api('map-cat?id='+encodeURIComponent(id));if(request!==mapDetailRequest||page!==mapRequest||epoch!==featureEpoch||feature!=='map')return;
    if(detail.map?.id!==(mapData.referenceOnly?undefined:mapData.map?.id)||detail.map?.version!==(mapData.referenceOnly?undefined:mapData.map?.version))throw new Error('底图版本已变化，请刷新地图后再选点');
    mapSelected=detail;mapDraft=detail.point?{...detail.point}:null;renderMapDetail();renderMapList();renderMapPins();if(detail.point)focusMapPoint(detail.point);
  }catch(e){if(request===mapDetailRequest&&page===mapRequest&&epoch===featureEpoch){$('mapDetail').innerHTML='<p class="error">'+escape(e.message)+'</p><button id="retryMapCat">重新读取档案</button>';$('retryMapCat').onclick=()=>selectMapCat(id);}}
}
function renderMapDetail(){if(!mapSelected||!$('mapDetail'))return;captureMapForm();const c=mapSelected,form=c.form||{area:c.areaName,reason:'',time:new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)};
  $('mapDetail').innerHTML='<div class="pair-heading"><div><h2>'+escape(c.name)+'</h2><p class="muted">'+escape(c.updatedAt?'区域更新于 '+dateText(c.updatedAt):'尚未保存地图区域')+'</p></div><button id="mapOpenArchive">编辑档案</button></div><form id="mapForm"><label>常出没区域<input id="mapArea" required maxlength="80" value="'+escape(form.area)+'"></label><div class="map-point-summary"><span>地图标点</span><strong id="mapPointSummary" aria-live="polite">'+escape(mapPointText(mapDraft))+'</strong></div><div class="map-point-actions"><button type="button" id="mapPick" '+(!mapImageReady||mapData.referenceOnly?'disabled':'')+'>'+(mapPicking?'结束选点':'在地图上选点')+'</button><button type="button" id="mapFocus" '+(!mapDraft?'disabled':'')+'>定位到标点</button><button type="button" id="mapClearPoint" '+(!mapDraft?'disabled':'')+'>移除标点</button></div><p class="muted">'+(mapData.referenceOnly?'参考底图不支持保存坐标。':'选择选点模式后，可点击底图，或按 Enter 在当前视野中心创建待保存点，再用方向键微调。')+'</p><label>观察确认时间<input id="mapTime" type="datetime-local" required value="'+escape(form.time)+'"></label><label>修改原因<textarea id="mapReason" required maxlength="500" placeholder="说明观察依据和区域调整原因">'+escape(form.reason)+'</textarea></label><p class="muted">保存后同步小程序的地点与地图区域，并记录本次调整。</p><div class="map-save-actions"><button type="button" id="mapDiscard">放弃修改并重读</button><button type="submit" class="primary" id="mapPreviewSave">预览并保存</button></div><p id="mapSaveStatus" role="status"></p></form>';
  $('mapOpenArchive').onclick=async()=>{if(!canLeave()||!mayNavigate())return;activate('archives');try{const cat=await api('cat?id='+encodeURIComponent(c.id));if(cat){items=items.map(item=>item.id===cat.id?cat:item);dirty=false;openEditor(cat);}}catch(e){notice(e.message,true);}};
  $('mapForm').oninput=()=>{mapDirty=true;mapSaveRequest=null;captureMapForm();updateDraftPin();};
  $('mapPick').onclick=()=>{if(busy||!mapImageReady||mapData.referenceOnly)return;captureMapForm();mapPicking=!mapPicking;$('mapPick').textContent=mapPicking?'结束选点':'在地图上选点';$('mapViewport').classList.toggle('picking',mapPicking);$('mapHint').textContent=mapPicking?'请点击常出没区域，或按 Enter 在当前视野中心创建待保存点，再用方向键微调。黄色标记尚未保存；拖动不会落点。':'拖动或滚动查看地图，用上方按钮缩放。';if(mapPicking){$('mapViewport').scrollIntoView({block:'center',inline:'nearest',behavior:'auto'});$('mapPlane').focus({preventScroll:true});}};
  $('mapFocus').onclick=()=>focusMapPoint(mapDraft);
  $('mapClearPoint').onclick=()=>{if(busy)return;mapDraft=null;mapDirty=true;mapSaveRequest=null;mapPicking=false;$('mapViewport').classList.remove('picking');renderMapDetail();updateDraftPin();};
  $('mapDiscard').onclick=()=>selectMapCat(c.id);$('mapForm').onsubmit=previewMapSave;
}
function previewMapSave(event){event.preventDefault();if(busy||!mapSelected)return;captureMapForm();const form=mapSelected.form;
  const when=new Date(form.time);if(!Number.isFinite(when.getTime())||when>new Date()||when.getFullYear()<2000){$('mapSaveStatus').textContent='请选择不晚于现在的观察确认时间。';return;}
  if(mapDraft&&(!mapImageReady||mapData.referenceOnly)){ $('mapSaveStatus').textContent='底图尚未完整读取，请重新读取后再保存标点。';return; }
  const area=form.area.trim(),reason=form.reason.trim();if(!area||!reason)return;
  const old=mapSelected.point,changed=area!==mapSelected.areaName||JSON.stringify(mapDraft)!==JSON.stringify(old);
  if(!changed){$('mapSaveStatus').textContent='区域和标点没有变化。';return;}
  if(!mapSaveRequest)mapSaveRequest={id:mapSelected.id,expectedVersion:mapSelected.locationVersion,expectedProfileVersion:mapSelected.profileVersion,areaName:area,reason,eventAt:when.toISOString(),mapId:mapDraft?mapData.map.id:null,xRatio:mapDraft?.xRatio??null,yRatio:mapDraft?.yRatio??null,requestKey:newRequestKey()};
  const payload=mapSaveRequest,catId=mapSelected.id;
  showAction('核对区域调整 · '+mapSelected.name,'<table class="diff-table"><thead><tr><th>内容</th><th>当前值</th><th>保存后</th></tr></thead><tbody><tr><th>常出没区域</th><td>'+escape(mapSelected.areaName)+'</td><td>'+escape(area)+'</td></tr><tr><th>地图标点</th><td>'+escape(mapPointText(old))+'</td><td>'+escape(mapPointText(mapDraft))+'</td></tr></tbody></table><p class="map-confirm-note">观察确认时间：'+escape(dateText(payload.eventAt))+'</p><p>修改原因：'+escape(reason)+'</p>','确认保存区域',()=>api('map-save',payload),async result=>{
    mapDirty=false;mapSaveRequest=null;mapPicking=false;
    // 先确认已保存，刷新读取失败不再把已确认的操作当成写入失败。
    const message='“'+mapSelected.name+'”区域已保存，第 '+result.locationVersion+' 版。';
    try{await refreshChanged(catId);await mapPage();await selectMapCat(catId);notice(message);}catch(e){notice(message+'。重新读取失败，请刷新地图核对最新记录。',true);}
  });
}
window.addEventListener('beforeunload',event=>{if(mapDirty){event.preventDefault();event.returnValue='';}});
