// 只保护当前页的未提交修改；不上传或持久化草稿，不改变原有权限和提交逻辑。
function protectPage(definition, options, wx) {
  function install(page) {
    let baseline = null, scope = '', active = true, destroyed = false, nativeEnabled = false, confirming = false;
    const snapshot = () => JSON.stringify(options.snapshot(page.data, page));
    const busy = () => options.busy ? options.busy(page.data) : !!(page.data.submitting || page.data.choosingPhoto || page.data.uploading || page.data.busy || page.data.pending || page.data.pendingVerification || page.data.savingProfile);
    const currentScope = () => String(options.scope(page.data, page) || '');
    function native(enabled) {
      if (enabled === nativeEnabled) return;
      nativeEnabled = enabled;
      const method = enabled ? 'enableAlertBeforeUnload' : 'disableAlertBeforeUnload';
      if (typeof wx[method] !== 'function') return;
      try { wx[method](enabled ? { message: '内容尚未提交，确认离开当前页面？', fail() {} } : { fail() {} }); } catch (_) {}
    }
    function dirty() {
      const now = currentScope();
      if (!now || now !== scope) { baseline = null; scope = now; }
      return baseline !== null && snapshot() !== baseline;
    }
    function update() {
      if (options.complete && options.complete(page.data)) { baseline = null; scope = currentScope(); }
      const changed = dirty(); native(!destroyed && active && (changed || !!(currentScope() && busy())));
    }
    const guard = {
      discardOnHide: !!options.discardOnHide,
      dirty,
      begin() { dirty(); if (currentScope() && baseline === null) baseline = snapshot(); },
      clean() { baseline = null; scope = currentScope(); update(); },
      async confirmLeave() {
        if (destroyed || confirming) return false;
        if (busy()) { if (wx.showToast) wx.showToast({ title: '正在处理，请稍候再返回', icon: 'none' }); return false; }
        if (!dirty()) return true;
        if (typeof wx.showModal !== 'function') return false;
        confirming = true; const before = currentScope();
        try {
          if (page._draftPersistence) await page._draftPersistence.save();
          const saved = page.data.draftSaved === true;
          const answer = await wx.showModal({ title: '内容尚未提交', content: saved ? '草稿已保存在本机，离开后可回到此处继续填写。' : '离开会放弃本页未提交的修改。', confirmText: saved ? '暂时离开' : '放弃修改', cancelText: '继续编辑', confirmColor: '#275340' });
          return !!answer.confirm && !destroyed && before === currentScope() && !busy();
        } catch (_) { return false; } finally { confirming = false; }
      },
      async discard(action) {
        if (!await guard.confirmLeave()) return;
        guard.clean(); return action();
      },
      show() { active = true; update(); },
      hide() { active = false; native(false); },
      dispose() { destroyed = true; active = false; native(false); }
    };
    const setData = page.setData;
    page.setData = function(patch, callback) { const result = setData.call(this, patch, callback); update(); return result; };
    page._exitGuard = guard;
    return guard;
  }
  const load = definition.onLoad, show = definition.onShow, hide = definition.onHide, unload = definition.onUnload;
  definition.onLoad = function(...args) { install(this); return load && load.apply(this, args); };
  definition.onShow = function(...args) { if (this._exitGuard) this._exitGuard.show(); return show && show.apply(this, args); };
  definition.onHide = function(...args) { if (this._exitGuard) this._exitGuard.hide(); return hide && hide.apply(this, args); };
  definition.onUnload = function(...args) { if (this._exitGuard) this._exitGuard.dispose(); return unload && unload.apply(this, args); };
  (options.edit || []).forEach(name => {
    const method = definition[name]; if (!method) return;
    definition[name] = function(...args) { if (this._exitGuard) this._exitGuard.begin(); return method.apply(this, args); };
  });
  (options.discard || []).forEach(name => {
    const method = definition[name]; if (!method) return;
    definition[name] = function(...args) {
      if (options.unchanged && options.unchanged(name, args[0], this.data)) return;
      const guard = this._exitGuard;
      if (!guard || !guard.dirty()) return method.apply(this, args);
      const result = guard.discard(() => method.apply(this, args));
      if (name === 'onPullDownRefresh') return result.finally(() => { if (wx.stopPullDownRefresh) wx.stopPullDownRefresh(); });
      return result;
    };
  });
  (options.reset || []).forEach(name => {
    const method = definition[name]; if (!method) return;
    definition[name] = function(...args) { if (this._exitGuard) this._exitGuard.clean(); return method.apply(this, args); };
  });
  return definition;
}
module.exports = { protectPage };
