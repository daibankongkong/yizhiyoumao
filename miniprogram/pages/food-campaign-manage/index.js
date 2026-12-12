const service = require('../../services/food-campaign');
const model = require('../../utils/food-campaign-data');
const { protectPage } = require('../../utils/form-guard');
const { requestKey } = require('../../utils/submission-draft');
const routes = require('../../config/routes');
const { navigate } = require('../../utils/navigation');
const DENIED = ['FORBIDDEN','ACCOUNT_UNAVAILABLE','IDENTITY_MISMATCH','PROFILE_REQUIRED','UNAUTHENTICATED'];
Page(protectPage({
  data: { loading:true,loaded:false,allowed:false,ready:false,saving:false,error:'',saveError:'',notice:'',changed:false,confirmed:false,versionConflict:false,version:0,phases:model.PHASES,phaseIndex:0,form:null },
  onLoad() { this._alive=true; this._visible=true; this._generation=0; this._ruleCounter=0; },
  onShow() { this._visible=true; return this.load(false); },
  onHide() { this._visible=false; this._generation++; },
  onUnload() { this._alive=false; this._visible=false; this._generation++; },
  async load(force) {
    if (this.data.saving) return;
    const generation=++this._generation;
    this.setData({loading:true,ready:false,error:'',notice:''});
    try {
      const result=await service.editor();
      if (!this._alive || !this._visible || generation!==this._generation) return;
      if (!force && this.data.loaded && this.data.changed) {
        const conflict=result.version!==this.data.version;
        this.setData({allowed:true,ready:true,versionConflict:conflict,notice:conflict?'其他志愿者已更新活动，你的填写已保留。请刷新后核对最新内容。':'已核对权限，继续本次未保存的修改。'});
      } else this.apply(result);
    } catch (error) {
      if (this._alive && this._visible && generation===this._generation) {
        const denied=DENIED.includes(error.code);
        this.setData({error:error.message||'活动管理暂时无法读取，请重试',ready:false,...(denied?{allowed:false,loaded:false}:{})});
      }
    } finally { if(this._alive && this._visible && generation===this._generation)this.setData({loading:false}); }
  },
  apply(result) {
    const form=Object.assign({},result.content,{totalText:result.content.total===null?'':String(result.content.total),rules:result.content.rules.map(rule=>Object.assign({id:'rule-'+(++this._ruleCounter)},rule))});
    this._baseline=JSON.stringify(form); this._saveFingerprint=''; this._requestKey='';
    this.setData({form,version:result.version,phaseIndex:model.PHASES.findIndex(item=>item.value===form.phase),allowed:true,loaded:true,ready:true,changed:false,confirmed:false,versionConflict:false,error:'',saveError:''});
    if(this._exitGuard)this._exitGuard.clean();
  },
  busy() { return this.data.saving || this.data.loading || !this.data.allowed || !this.data.ready; },
  dirty() { this.setData({changed:JSON.stringify(this.data.form)!==this._baseline,confirmed:false,saveError:'',notice:''}); },
  field(event) {
    if(this.busy())return;
    const {field,value}=event.detail;
    if(!Object.keys(model.TEXT_FIELDS).concat(['totalText']).includes(field))return;
    this.setData({['form.'+field]:value}); this.dirty();
  },
  phase(event) {
    if(this.busy())return;
    const index=Number(event.detail.value); if(!model.PHASES[index])return;
    this.setData({phaseIndex:index,'form.phase':model.PHASES[index].value}); this.dirty();
  },
  entry(event) { if(!this.busy()){this.setData({'form.entryVisible':event.detail.value===true});this.dirty();} },
  date(event) {
    if(this.busy())return;
    const key=event.currentTarget.dataset.field;if(!['startDate','endDate'].includes(key))return;
    this.setData({['form.'+key]:event.detail.value});this.dirty();
  },
  clearDate(event) { if(!this.busy()){const key=event.currentTarget.dataset.field;if(['startDate','endDate'].includes(key)){this.setData({['form.'+key]:''});this.dirty();}} },
  ruleField(event) {
    if(this.busy())return;
    const index=this.data.form.rules.findIndex(rule=>rule.id===event.currentTarget.dataset.id),{field,value}=event.detail;
    if(index<0||!['title','body'].includes(field))return;
    this.setData({['form.rules['+index+'].'+field]:value});this.dirty();
  },
  addRule() { if(!this.busy()&&this.data.form.rules.length<8){this.setData({'form.rules':this.data.form.rules.concat({id:'rule-'+(++this._ruleCounter),title:'',body:''})});this.dirty();} },
  removeRule(event) {
    if(this.busy()||this.data.form.rules.length<=1)return;
    this.setData({'form.rules':this.data.form.rules.filter(rule=>rule.id!==event.currentTarget.dataset.id)});this.dirty();
  },
  confirm(event) { if(!this.busy())this.setData({confirmed:Array.isArray(event.detail.value)&&event.detail.value.includes('confirmed')}); },
  refresh() { return this.load(true); },
  openActivity() { if(!this.data.saving)return navigate(routes.food_campaign); },
  async save() {
    if(this.busy()||!this.data.changed||!this.data.confirmed||this.data.versionConflict)return;
    let content;
    try {
      const quantity=this.data.form.totalText.trim();
      if(quantity&&!/^\d{1,7}$/.test(quantity))throw new Error('计划份数请填写整数，未确定时留空');
      content=model.validate(Object.assign({},this.data.form,{total:quantity===''?null:Number(quantity)}));
    }catch(error){this.setData({saveError:error.message});return;}
    const fingerprint=JSON.stringify({content,version:this.data.version});
    if(fingerprint!==this._saveFingerprint){this._saveFingerprint=fingerprint;this._requestKey=requestKey();}
    this.setData({saving:true,saveError:'',notice:''});
    try {
      const result=await service.save({content,expectedVersion:this.data.version,safetyConfirmed:true,requestKey:this._requestKey});
      if(!this._alive)return;
      this.apply(result);
      this.setData({notice:result.replayed?'上次请求已保存，现已显示云端最新内容。':'活动内容已保存，活动页会读取这次修改。'});
      wx.showToast({title:'活动已保存',icon:'success'});
    }catch(error){if(this._alive){if(DENIED.includes(error.code))this.setData({allowed:false,ready:false,loaded:false,error:error.message||'志愿者权限已变化，请重新核对'});else this.setData({saveError:error.message||'保存失败，已保留填写内容，请重试',...(error.code==='CONFLICT'?{versionConflict:true}:{})});}}
    finally{if(this._alive)this.setData({saving:false});}
  }
},{scope:data=>data.loaded?'food-campaign-editor':'',snapshot:data=>data.form,busy:data=>data.saving||data.loading,edit:['field','phase','entry','date','clearDate','ruleField','addRule','removeRule'],discard:['refresh']},wx));
