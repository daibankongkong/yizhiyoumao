const catalog = require('../../services/catalog');
const { previewPublicImage } = require('../../services/images');
const { createPublicView, REFRESH_AFTER } = require('../../utils/public-view');
Component({
  properties: { catId: { type:String, value:'', observer() { if (this._alive) this.reset(); } }, title:{type:String,value:'档案封面'}, inlinePreview:{type:Boolean,value:false} },
  data: { cat:null, loading:false, error:'', previewSrc:'' },
  lifetimes: {
    attached() { this._alive=true; this._visible=true; this._serial=0; this._view=createPublicView(()=>{ if(this._alive)this.setData({cat:null,previewSrc:''}); }); this.reset(); },
    detached() { this._alive=false; this.suspend(); }
  },
  pageLifetimes: { hide() { this._visible=false; this.suspend(); }, show() { if(!this._visible){this._visible=true;this.reset();} } },
  methods: {
    suspend() { this._serial++; clearTimeout(this._timer); if(this._view)this._view.clear(); if(this._alive)this.setData({cat:null,loading:false,previewSrc:''}); },
    reset() { this.suspend(); this.setData({error:''}); if(this.data.catId && this._visible)return this.load(); },
    async load() {
      if(!this._alive || !this._visible || !this.data.catId)return;
      const serial=++this._serial, id=this.data.catId, started=Date.now(); this.setData({loading:!this.data.cat,error:''});
      try {
        const cat=await catalog.getCat(id);
        if(!this._alive || !this._visible || serial!==this._serial)return;
        if(!cat)throw new Error('该猫咪档案暂不可用');
        if(!this._view.accept(started))return;
        this.setData({cat,previewSrc:this.data.previewSrc ? cat.coverFileId || '' : ''}); clearTimeout(this._timer); this._timer=setTimeout(()=>this.load(),REFRESH_AFTER);
      } catch(error) { if(this._alive && serial===this._serial){this._view.clear();this.setData({cat:null,previewSrc:'',error:'封面暂时无法核对，请重新加载'});} }
      finally { if(this._alive && serial===this._serial)this.setData({loading:false}); }
    },
    failed() { this.setData({cat:null,error:'封面未能加载，请重试'}); },
    async preview() {
      if(this._previewing || !this._alive || !this._visible)return;
      const serial=this._serial;this._previewing=true;
      try {
        const started=Date.now(), cat=await catalog.getCat(this.data.catId);
        if(!this._alive || !this._visible || serial!==this._serial)return;
        if(!cat || !cat.coverFileId)throw new Error('封面已不可用');
        if(this.data.inlinePreview) {
          if(this._view.accept(started))this.setData({cat,previewSrc:cat.coverFileId,error:''});
        } else await previewPublicImage(cat.coverFileId);
      }
      catch(_) { if(this._alive && serial===this._serial)this.setData({previewSrc:'',error:'封面暂时无法放大，请重新加载'}); }
      finally { this._previewing=false; }
    },
    closePreview() { this.setData({previewSrc:''}); }
  }
});
