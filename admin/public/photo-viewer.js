'use strict';
(() => {
  const dialog = document.createElement('dialog');
  dialog.id = 'photoViewer'; dialog.setAttribute('aria-labelledby', 'photoViewerTitle');
  dialog.innerHTML = '<div class="dialog-heading"><h2 id="photoViewerTitle">照片细节</h2><button type="button" id="photoViewerClose">关闭大图</button></div><div class="viewer-navigation"><button type="button" id="viewerPrevious">上一张</button><span id="viewerPosition"></span><button type="button" id="viewerNext">下一张</button></div><p class="muted">滚轮缩放，拖动查看细节；键盘 + / − 缩放，0 适应窗口，1 原始尺寸，Esc 关闭。</p><div id="viewerPanes"></div>';
  document.body.append(dialog);
  let generation = 0, sources = [], currentIndex = 0, comparison = false, controls = [], active = 0, opener = null;
  const text = value => String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeSource = value => typeof value === 'string' && /^(data:image\/(jpeg|png|webp);base64,|blob:)/.test(value);
  function pane(source, index) {
    const section = document.createElement('section'); section.className = 'viewer-pane';
    section.innerHTML = '<h3>' + text(source.title || '档案照片') + '</h3><div class="viewer-toolbar"><button type="button" data-viewer="out" aria-label="缩小照片">缩小</button><output aria-live="polite">正在读取…</output><button type="button" data-viewer="in" aria-label="放大照片">放大</button><button type="button" data-viewer="fit">适应窗口</button><button type="button" data-viewer="actual">原始尺寸</button></div><div class="viewer-stage" tabindex="0" role="region" aria-label="' + text(source.title || '照片') + '细节，可拖动和滚轮缩放"><div class="viewer-plane"></div></div><p class="viewer-info" role="status">正在读取高清照片…</p>';
    const stage = section.querySelector('.viewer-stage'), plane = section.querySelector('.viewer-plane'), img = new Image(), output = section.querySelector('output'), info = section.querySelector('.viewer-info');
    img.alt = source.title || '档案照片'; img.hidden = true; plane.append(img);
    let scale = 1, ready = false, fitting = true, drag = null, epoch = generation;
    const buttons = [...section.querySelectorAll('button')]; buttons.forEach(b => b.disabled = true);
    const fitScale = () => Math.min(1, Math.max(1, stage.clientWidth) / img.naturalWidth, Math.max(1, stage.clientHeight) / img.naturalHeight);
    function layout(next = scale, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
      if (!ready) return;
      const old = scale, oldLeft = Math.max(0, (stage.clientWidth - img.naturalWidth * old) / 2), oldTop = Math.max(0, (stage.clientHeight - img.naturalHeight * old) / 2);
      const pointX = (stage.scrollLeft + x - oldLeft) / old, pointY = (stage.scrollTop + y - oldTop) / old;
      scale = Math.max(.05, Math.min(8, next));
      const width = img.naturalWidth * scale, height = img.naturalHeight * scale;
      const left = Math.max(0, (stage.clientWidth - width) / 2), top = Math.max(0, (stage.clientHeight - height) / 2);
      plane.style.width = Math.max(stage.clientWidth, width) + 'px'; plane.style.height = Math.max(stage.clientHeight, height) + 'px';
      Object.assign(img.style, { width: width + 'px', height: height + 'px', left: left + 'px', top: top + 'px' });
      stage.scrollLeft = pointX * scale + left - x; stage.scrollTop = pointY * scale + top - y;
      output.textContent = Math.round(scale * 100) + '%';
      section.querySelector('[data-viewer=out]').disabled = scale <= .05; section.querySelector('[data-viewer=in]').disabled = scale >= 8;
    }
    const zoom = amount => { fitting = false; layout(scale * amount); };
    const fit = () => { fitting = true; layout(fitScale()); stage.scrollLeft = stage.scrollTop = 0; };
    const actual = () => { fitting = false; layout(1); };
    section.querySelector('[data-viewer=in]').onclick = () => zoom(1.4);
    section.querySelector('[data-viewer=out]').onclick = () => zoom(1 / 1.4);
    section.querySelector('[data-viewer=fit]').onclick = fit; section.querySelector('[data-viewer=actual]').onclick = actual;
    stage.addEventListener('wheel', e => { if (!ready) return; e.preventDefault(); active = index; fitting = false; const box = stage.getBoundingClientRect(); layout(scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX - box.left, e.clientY - box.top); }, { passive: false });
    stage.onpointerdown = e => { if (!ready || e.button !== 0) return; active = index; stage.focus({ preventScroll: true }); drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop }; stage.setPointerCapture(e.pointerId); stage.classList.add('dragging'); e.preventDefault(); };
    stage.onpointermove = e => { if (drag?.id === e.pointerId) { stage.scrollLeft = drag.left - e.clientX + drag.x; stage.scrollTop = drag.top - e.clientY + drag.y; } };
    const release = () => { drag = null; stage.classList.remove('dragging'); };
    stage.onpointerup = release; stage.onpointercancel = release; stage.onlostpointercapture = release;
    section.onfocusin = () => { active = index; };
    const resize = new ResizeObserver(() => { if (ready) fitting ? fit() : layout(); }); resize.observe(stage);
    async function load() {
      info.textContent = '正在读取高清照片…';
      try {
        let src = source.src;
        if (source.photoId) { const result = await api('photo-image?id=' + encodeURIComponent(source.photoId) + '&full=1'); src = 'data:' + result.mimeType + ';base64,' + result.imageBase64; }
        if (epoch !== generation || !dialog.open) return;
        if (!safeSource(src)) throw Error('照片来源不可用');
        img.src = src; await img.decode();
        if (epoch !== generation || !dialog.open) return;
        ready = true; img.hidden = false; buttons.forEach(b => b.disabled = false); fit();
        info.textContent = img.naturalWidth + ' × ' + img.naturalHeight + ' 像素' + (source.note ? '。' + source.note : '');
      } catch (e) {
        if (epoch !== generation || !section.isConnected) return;
        img.hidden = true; img.removeAttribute('src'); info.textContent = e.message + '。';
        const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重新读取'; retry.onclick = () => { retry.remove(); load(); }; info.append(retry);
      }
    }
    controls.push({ zoom, fit, actual, cleanup() { resize.disconnect(); img.removeAttribute('src'); } });
    return { section, load };
  }
  function render() {
    generation++; controls.forEach(c => c.cleanup()); controls = []; active = 0;
    const host = document.getElementById('viewerPanes'); host.replaceChildren(); host.classList.toggle('comparison', comparison);
    const chosen = comparison ? sources.slice(0, 2) : [sources[currentIndex]];
    const panes = chosen.map((source, index) => pane(source, index)); panes.forEach(p => host.append(p.section));
    document.getElementById('viewerPrevious').hidden = document.getElementById('viewerNext').hidden = comparison || sources.length < 2;
    document.getElementById('viewerPrevious').disabled = currentIndex === 0; document.getElementById('viewerNext').disabled = currentIndex >= sources.length - 1;
    document.getElementById('viewerPosition').textContent = comparison ? '左右照片可独立缩放' : sources.length > 1 ? '已加载相册 ' + (currentIndex + 1) + ' / ' + sources.length : '';
    panes.forEach(p => p.load());
  }
  window.openPhotoViewer = (input, options = {}) => {
    opener = document.activeElement; sources = Array.isArray(input) ? input : [input]; currentIndex = options.index || 0; comparison = options.comparison === true;
    if (!sources.length || dialog.open) return;
    dialog.showModal(); render(); document.getElementById('photoViewerClose').focus();
  };
  document.getElementById('photoViewerClose').onclick = () => dialog.close();
  document.getElementById('viewerPrevious').onclick = () => { if (currentIndex > 0) { currentIndex--; render(); } };
  document.getElementById('viewerNext').onclick = () => { if (currentIndex < sources.length - 1) { currentIndex++; render(); } };
  dialog.onclose = () => { generation++; controls.forEach(c => c.cleanup()); controls = []; sources = []; document.getElementById('viewerPanes').replaceChildren(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  dialog.onkeydown = e => {
    const control = controls[active]; if (!control) return;
    if (['+', '=', '-', '0', '1'].includes(e.key)) { e.preventDefault(); if (e.key === '0') control.fit(); else if (e.key === '1') control.actual(); else control.zoom(e.key === '-' ? 1 / 1.4 : 1.4); }
  };
  const selector = '.photo-stage img, .review-images img, #relEvidencePhotos img, .cover-preview';
  function decorate() {
    document.querySelectorAll(selector).forEach(img => { if (img.closest('#photoViewer')) return; img.classList.add('zoomable-photo'); img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', (img.alt || '照片') + '，查看大图细节'); img.title = '点击放大查看细节'; });
  }
  function openImage(img) {
    const card = img.closest('[data-photo]');
    if (card) {
      const gallery = [...document.querySelectorAll('#photoGrid [data-photo]')].filter(n => n.querySelector('img')).map(n => ({ photoId: n.dataset.photo, title: n.querySelector('img').alt }));
      window.openPhotoViewer(gallery, { index: gallery.findIndex(s => s.photoId === card.dataset.photo) });
    } else window.openPhotoViewer({ src: img.src, title: img.alt, note: '当前显示已加载的审核或封面预览' });
  }
  document.addEventListener('click', e => { if (e.target.matches(selector)) openImage(e.target); });
  document.addEventListener('keydown', e => { if (['Enter', ' '].includes(e.key) && e.target.matches(selector)) { e.preventDefault(); openImage(e.target); } });
  new MutationObserver(decorate).observe(document.getElementById('toolsView'), { subtree: true, childList: true });
  new MutationObserver(decorate).observe(document.getElementById('actionContent'), { subtree: true, childList: true });
})();
