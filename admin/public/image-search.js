'use strict';
featureTitles.imageSearch = '以图找猫'; featureTabs.imageSearch = 'imageSearchTab';
const aiSearchState = { source: '', data: '', requestKey: '', job: null, capabilities: null, selection: 0 };
let aiSearchEpoch = 0;
$('imageSearchTab').onclick = () => { if (!mayNavigate() || !canLeave()) return; activate('imageSearch'); aiSearchPage(); };
function aiSearchPhase(job) {
  return ({ preparing: '正在准备参考照片…', indexing: '正在建立图片索引：' + job.done + ' / ' + job.total + ' 张（复用 ' + job.cached + ' 张）', searching: '正在查找外观相似的档案…', comparing: '正在比较候选照片的花纹与细节…', complete: '相似照片检索完成' })[job.phase] || '正在处理…';
}
async function aiSearchPage() {
  const epoch = ++aiSearchEpoch;
  $('toolsView').innerHTML = '<div class="section-intro"><p>单独选择一张猫咪照片，查找档案中的相似照片，放大并排核对。</p><button id="aiRefresh" type="button">刷新服务状态</button></div><div class="image-search-workspace"><section class="ai-source"><h2>本次照片</h2><label>选择照片<input id="aiFile" type="file" accept="image/jpeg,image/png,image/webp"></label><div id="aiTarget" class="ai-target"></div><p class="muted">建议单只猫、脸部与身体花纹清楚。照片仅用于本次检索，不会自动投稿或归档。</p><label class="check-label"><input id="aiConsent" type="checkbox">我同意将本次照片和公开档案参考照片发送至千问进行相似比对。</label><div class="ai-actions"><button id="aiStart" class="primary" type="button" disabled>查找相似猫咪</button><button id="aiCancel" type="button" hidden>停止检索</button><button id="aiClear" type="button">清除照片</button></div><p id="aiStatus" role="status" aria-live="polite"></p></section><section class="ai-results"><h2>相似候选</h2><p id="aiCoverage" class="muted">正在读取服务状态…</p><div id="aiResults"></div></section></div>';
  const current = () => feature === 'imageSearch' && epoch === aiSearchEpoch;
  $('aiRefresh').onclick = aiSearchPage;
  $('aiClear').onclick = () => {
    if (aiSearchState.job?.status === 'running') return;
    aiSearchState.selection++; if (aiSearchState.source) URL.revokeObjectURL(aiSearchState.source);
    Object.assign(aiSearchState, { source: '', data: '', requestKey: '', job: null }); aiSearchPage();
  };
  function target() {
    $('aiTarget').replaceChildren();
    if (!aiSearchState.source) { $('aiTarget').textContent = '尚未选择照片'; return; }
    const button = document.createElement('button'); button.className = 'ai-photo'; button.type = 'button'; button.setAttribute('aria-label', '放大本次照片');
    const image = document.createElement('img'); image.src = aiSearchState.source; image.alt = '本次用于检索的照片'; button.append(image);
    button.onclick = () => openPhotoViewer({ src: aiSearchState.source, title: '本次照片' }); $('aiTarget').append(button);
  }
  function update() {
    if (!current()) return;
    const running = aiSearchState.job?.status === 'running', cap = aiSearchState.capabilities;
    $('aiFile').disabled = running; $('aiClear').disabled = running; $('aiConsent').disabled = running;
    $('aiStart').disabled = running || !cap?.configured || cap.referencePhotoCount > cap.maxPhotos || !cap.referencePhotoCount || !aiSearchState.data || !$('aiConsent').checked;
    $('aiCancel').hidden = !running;
  }
  $('aiConsent').onchange = update;
  $('aiFile').onchange = async () => {
    const file = $('aiFile').files[0]; if (!file) return;
    const selection = ++aiSearchState.selection;
    $('aiStart').disabled = true; $('aiStatus').textContent = '正在准备所选照片…';
    if (aiSearchState.source) URL.revokeObjectURL(aiSearchState.source);
    Object.assign(aiSearchState, { source: '', data: '', job: null, requestKey: '' }); $('aiConsent').checked = false;
    try {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) throw Error('请选择20MB以内的JPEG、PNG或WebP照片');
      const source = URL.createObjectURL(file); let prepared;
      try { prepared = await aiPrepareImage(source); } catch (e) { URL.revokeObjectURL(source); throw e; }
      if (selection !== aiSearchState.selection) { URL.revokeObjectURL(source); return; }
      Object.assign(aiSearchState, { source, data: prepared, requestKey: newRequestKey() });
      if (current()) { target(); $('aiResults').replaceChildren(); $('aiStatus').textContent = '照片已准备。确认同意后开始检索。'; update(); }
    } catch (e) { if (current() && selection === aiSearchState.selection) { $('aiStatus').textContent = e.message; target(); update(); } }
  };
  $('aiStart').onclick = async () => {
    if (!aiSearchState.data || !$('aiConsent').checked) return;
    $('aiStart').disabled = true; $('aiFile').disabled = true; $('aiClear').disabled = true; $('aiStatus').textContent = '正在提交检索请求…'; $('aiResults').replaceChildren();
    try {
      const job = await api('image-search', { data: aiSearchState.data, requestKey: aiSearchState.requestKey, externalAiConsent: true });
      aiSearchState.job = job;
      if (current()) { update(); await poll(); }
    } catch (e) { if (current()) { $('aiStatus').textContent = e.message + '。照片仍保留，可核对后重试。'; update(); } }
  };
  $('aiCancel').onclick = async () => {
    $('aiCancel').disabled = true;
    try { await api('image-search-cancel', { id: aiSearchState.job.id }); if (current()) $('aiStatus').textContent = '正在停止。已经发送的千问调用可能仍计费。'; }
    catch (e) { if (current()) { $('aiStatus').textContent = e.message; $('aiCancel').disabled = false; } }
  };
  async function poll() {
    if (!current() || !aiSearchState.job) return;
    const id = aiSearchState.job.id;
    try {
      const job = await api('image-search-result?id=' + encodeURIComponent(id));
      if (!current() || aiSearchState.job?.id !== id) return;
      aiSearchState.job = job; update();
      if (job.status === 'running') { $('aiStatus').textContent = aiSearchPhase(job) + ' 离开页面不会停止检索。'; setTimeout(poll, 1000); return; }
      aiSearchState.requestKey = newRequestKey();
      if (job.status !== 'succeeded') { $('aiStatus').textContent = job.error?.message || '本次检索已停止。'; return; }
      $('aiStatus').textContent = '已完成，候选需要人工核对，不会自动修改档案。'; await aiRenderCandidates(job.result, current);
    } catch (e) {
      if (!current()) return;
      $('aiStatus').textContent = e.message + '。保留了任务，点击刷新服务状态重新核对。';
      if (e.code === 'AI_REFERENCE_CHANGED' || e.code === 'AI_JOB_UNAVAILABLE') { aiSearchState.job = null; aiSearchState.requestKey = newRequestKey(); $('aiResults').replaceChildren(); update(); }
    }
  }
  target();
  try {
    const cap = await api('image-search-capabilities'); if (!current()) return;
    aiSearchState.capabilities = cap;
    $('aiCoverage').textContent = '当前参考库：' + cap.referencePhotoCount + ' 张公开照片，覆盖 ' + cap.referenceCatCount + ' / ' + cap.publicCatCount + ' 份公开档案。';
    if (!cap.configured) $('aiStatus').textContent = '千问尚未在本机配置。' + cap.setupInstruction;
    else if (cap.referencePhotoCount > cap.maxPhotos) $('aiStatus').textContent = '照片超过当前索引容量，暂不能检索；不会只搜部分照片。';
    else $('aiStatus').textContent = '千问模型：' + cap.model + '。首次索引需要处理参考照片，后续复用有效索引。';
    if (aiSearchState.job) await poll();
    update();
  } catch (e) { if (current()) $('aiStatus').textContent = e.message + '。可点击刷新服务状态重试。'; }
}
async function aiPrepareImage(source) {
  const image = new Image(); image.src = source; await image.decode();
  if (image.naturalWidth > 8192 || image.naturalHeight > 8192 || image.naturalWidth * image.naturalHeight > 32000000) throw Error('照片像素过大，请先缩小至3200万像素以内');
  let scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
  for (let attempt = 0; attempt < 5; attempt++) {
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d'); ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(); ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', .88).split(',')[1]; if (data.length < 2600000) return data; scale *= .72;
  }
  throw Error('照片暂时无法压缩，请换一张较小照片');
}
async function aiRenderCandidates(result, current) {
  const host = $('aiResults');
  $('aiCoverage').textContent = '本次已检索 ' + result.referencePhotoCount + ' 张公开照片，覆盖 ' + result.referenceCatCount + ' / ' + result.publicCatCount + ' 份档案。相似顺序仅供比对，不代表身份确认概率。';
  if (!result.candidates.length) {
    host.textContent = result.isCat === false ? '未识别到清晰猫咪，请换一张照片。' : result.quality === 'multiple' ? '照片中有多只猫，请选择单只猫的照片。' : '个体特征不够清楚，未给出候选。可以换一张清晰照片；空候选不代表一定是新猫。'; return;
  }
  host.innerHTML = result.candidates.map((c, i) => '<article class="ai-candidate"><h3>' + escape(c.name) + '</h3><button type="button" class="ai-photo" data-ai-photo="' + i + '" aria-label="放大' + escape(c.name) + '的档案照片"><span>正在读取照片…</span></button><p>' + escape(c.location || '地点未填写') + '</p><p class="badge">' + ({ distinctive: '有独特特征对应线索', coat_only: '仅毛色相近，身份待核对', insufficient: '个体证据不足' }[c.evidence]) + '</p><p>相似点：' + escape(c.similarities.join('；') || '未提供清楚的相似依据') + '</p><p>差异：' + escape(c.differences.join('；') || '未指出差异，不代表没有差异') + '</p><div class="ai-actions"><button type="button" data-ai-compare="' + i + '">并排放大对比</button><button type="button" data-ai-album="' + i + '">查看全部照片</button><button type="button" data-ai-archive="' + i + '">查看档案</button></div></article>').join('');
  host.querySelectorAll('[data-ai-photo]').forEach(b => b.onclick = () => { const c = result.candidates[Number(b.dataset.aiPhoto)]; openPhotoViewer({ photoId: c.photoId, title: c.name }); });
  host.querySelectorAll('[data-ai-compare]').forEach(b => b.onclick = () => { const c = result.candidates[Number(b.dataset.aiCompare)]; openPhotoViewer([{ src: aiSearchState.source, title: '本次照片' }, { photoId: c.photoId, title: c.name + ' · 档案参考照片' }], { comparison: true }); });
  host.querySelectorAll('[data-ai-album]').forEach(b => b.onclick = () => { if (!mayNavigate() || !canLeave()) return; activate('photos'); photoPage(result.candidates[Number(b.dataset.aiAlbum)].catId); });
  host.querySelectorAll('[data-ai-archive]').forEach(b => b.onclick = async () => { if (!mayNavigate() || !canLeave()) return; try { const cat = await api('cat?id=' + encodeURIComponent(result.candidates[Number(b.dataset.aiArchive)].catId)); activate('archives'); openEditor(cat); } catch (e) { notice(e.message, true); } });
  for (let i = 0; i < result.candidates.length; i++) {
    const button = host.querySelector('[data-ai-photo="' + i + '"]'), c = result.candidates[i];
    try { const photo = await api('photo-image?id=' + encodeURIComponent(c.photoId)); if (!current() || !button.isConnected) return; button.innerHTML = '<img alt="' + escape(c.name) + '的参考照片" src="data:' + photo.mimeType + ';base64,' + photo.imageBase64 + '">'; }
    catch { if (button.isConnected) button.textContent = '照片暂不可用，点击重新读取大图'; }
  }
}
