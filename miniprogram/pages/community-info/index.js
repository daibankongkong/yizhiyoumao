const cloud = require('../../services/cloud');
const releases = require('../../config/release-notes');
const model = require('../../utils/site-information-data');
const editor = require('../../utils/community-editor');
const { protectPage } = require('../../utils/form-guard');
const sessionDrafts = Object.create(null); // 仅内存，不把收款码和人员资料落盘。
const empty = { developers:'', maintainers:'', initialResearchers:'', sourceText:'', sourceUrl:'', supportText:'', supportRecords:'', releaseNotes:'', qrImage:'', hasQr:false, supportEnabled:false };
const copy = value => JSON.parse(JSON.stringify(value));
const today = () => require('../../utils/submission-draft').currentDiscovery().date;
Page(protectPage({
  data: { team:true, loading:true, error:'', content:empty, updates:releases, supportRows:[], legacyLines:[], canEdit:false, editing:false, saving:false, draft:empty, qrOpen:false, preparingQr:false, preparingEdit:false, hasDraft:false, rowFormOpen:false, rowForm:{}, rowError:'' },
  onLoad(options) { this._alive=true; this.setData({team:options.type!=='support'}); this._section=this.data.team?'team':'support'; wx.setNavigationBarTitle({title:this.data.team?'开发团队':'投喂罐头'}); this.load(); },
  onShow() { const user=getApp().globalData.user; this.setData({canEdit:!!user&&user.role==='super_volunteer'&&user.status==='active',hasDraft:!!sessionDrafts[this.draftKey()]}); if (!this.data.editing) this.load(); },
  onUnload() { this._alive=false; this._editGeneration=(this._editGeneration||0)+1; },
  draftKey() { const user=getApp().globalData.user;return (user&&user.userId||'guest')+':'+this._section; },
  load() {
    // 同一页面的重复读取共用在途请求，失败后可以重新发起。
    if (this._loadRequest) return this._loadRequest;
    this.closeQr();
    this.setData({ loading: true, error: '' });
    const request = Promise.resolve()
      .then(() => this.information(this._section))
      .then(result => { if (this._alive) this.apply(result); })
      .catch(error => { if (this._alive) this.setData({ error: error.message || '读取失败，请重试' }); })
      .finally(() => {
        this._loadRequest = null;
        if (this._alive) this.setData({ loading: false });
      });
    this._loadRequest = request;
    return request;
  },
  information(section) {
    const user = getApp().globalData.user;
    const editingSupport = !this.data.team && user && user.role === 'super_volunteer' && user.status === 'active';
    return cloud.call(editingSupport ? 'volunteerGateway' : 'publicData', {
      action: editingSupport ? 'getSiteInformation' : 'siteInformation', section
    });
  },
  apply(result) {
    this.closeQr();
    this._version=result.version;const content=Object.assign({},empty,result.content);
    if (this.data.team) {
      const updates = Array.isArray(content.releaseItems)
        ? content.releaseItems : model.parseReleases(content.releaseNotes, releases);
      this.setData({ content, updates });
    } else {
      const parsed = Array.isArray(content.supportItems)
        ? { rows: content.supportItems, legacy: content.supportLegacyLines || [] }
        : model.parseSupport(content.supportRecords);
      this.setData({ content, supportRows: parsed.rows.map(row => Object.assign({}, row, {
        amountLabel: model.amountLabel(row.amountCents)
      })), legacyLines: parsed.legacy });
    }
  },
  async edit() {
    if(!this.data.canEdit||this.data.loading||this.data.error||this.data.editing||this.busy())return;
    const generation=this._editGeneration=(this._editGeneration||0)+1;
    this.setData({preparingEdit:true,editError:''});
    try {
      let content=Object.assign({},this.data.content);
      if(!this.data.team){const qr=await this.information('qr');if(!this._alive||generation!==this._editGeneration)return;if(qr.version!==this._version){await this.load();throw Error('内容已有更新，请重新打开编辑窗口');}content.qrImage=qr.content.qrImage||'';}
      let draft=editor.createDraft(this.data.team, content, this.data.updates, this.data.supportRows, this.data.legacyLines);
      const key=this.draftKey(),cached=sessionDrafts[key];
      if(cached){if(Date.now()-cached.savedAt>30*60*1000||cached.version!==this._version){const answer=await wx.showModal({title:'草稿需要重新核对',content:'线上内容已更新或草稿已超过30分钟。是否舍弃旧草稿并编辑最新内容？',confirmText:'编辑最新',cancelText:'保留草稿'});if(!answer.confirm)return;delete sessionDrafts[key];}else draft=copy(cached.draft);}
      if(!this._alive||generation!==this._editGeneration)return;
      this.setData({editing:true,draft,rowFormOpen:false,rowForm:{},rowError:'',hasDraft:!!sessionDrafts[key]});
    }catch(e){if(this._alive)this.setData({editError:e.message||'编辑窗口暂时打不开'});}finally{if(this._alive)this.setData({preparingEdit:false});}
  },
  field(e) {if(this.busy())return;const key=e.currentTarget.dataset.key;if(['developers','maintainers','initialResearchers','sourceText','sourceUrl','supportText'].includes(key))this.setData({['draft.'+key]:e.detail.value});},
  busy(){return this.data.saving||this.data.preparingQr||this.data.preparingEdit;},
  closeEdit() {if(this.busy())return;delete sessionDrafts[this.draftKey()];this._editGeneration++;this.setData({editing:false,hasDraft:false,rowFormOpen:false});},
  stash() {if(this.busy()||this.data.rowFormOpen)return;sessionDrafts[this.draftKey()]={draft:copy(this.data.draft),version:this._version,savedAt:Date.now()};if(this._exitGuard)this._exitGuard.clean();this._editGeneration++;this.setData({editing:false,hasDraft:true});wx.showToast({title:'草稿已暂存',icon:'success'});},
  openItem(e) {
    if(this.busy())return;const kind=this.data.team?'release':'support',index=e.currentTarget.dataset.index,legacy=e.currentTarget.dataset.legacy;
    this._itemIndex=index===undefined?-1:Number(index);this._legacyIndex=legacy===undefined?-1:Number(legacy);
    const row=this._itemIndex>=0?(kind==='release'?this.data.draft.releaseItems:this.data.draft.supportItems)[this._itemIndex]:null;
    const form=kind==='release'?{version:row&&row.version||'',date:row&&row.date?row.date.replace(/\./g,'-'):today(),body:row?(row.changes||[]).join('\n'):'',status:row&&row.status||''}:{date:row&&row.date||today(),nickname:row&&row.nickname||'匿名',amount:row?model.amountLabel(row.amountCents):''};
    this._itemBaseline=JSON.stringify(form);this.setData({rowFormOpen:true,rowForm:form,rowError:'',legacyOriginal:this._legacyIndex>=0?this.data.draft.supportLegacyLines[this._legacyIndex]:''});
  },
  rowField(e){if(!this.busy()&&['version','body','status','nickname','amount'].includes(e.currentTarget.dataset.key))this.setData({['rowForm.'+e.currentTarget.dataset.key]:e.detail.value,rowError:''});},
  rowDate(e){if(!this.busy())this.setData({'rowForm.date':e.detail.value,rowError:''});},
  async cancelItem(){if(this.busy())return;if(JSON.stringify(this.data.rowForm)!==this._itemBaseline){const answer=await wx.showModal({title:'这一条尚未加入列表',content:'返回会放弃这一条的修改，列表中其他内容会保留。',confirmText:'放弃这一条',cancelText:'继续填写'});if(!answer.confirm)return;}this.setData({rowFormOpen:false,rowForm:{},rowError:''});},
  commitItem() {
    if (this.busy()) return;
    try {
      const key = this.data.team ? 'releaseItems' : 'supportItems';
      const row = this.data.team ? model.release(this.data.rowForm) : model.support(this.data.rowForm);
      // 行编辑生成新对象，其余条目不变，无需序列化整个列表。
      const rows = this.data.draft[key].slice();
      if (this.data.team && rows.some((item, index) => index !== this._itemIndex && item.version === row.version)) {
        throw Error('这个版本号已存在，请编辑原记录');
      }
      if (this._itemIndex < 0) rows.unshift(row);
      else rows[this._itemIndex] = row;
      const legacy = (this.data.draft.supportLegacyLines || []).slice();
      if (this._legacyIndex >= 0) legacy.splice(this._legacyIndex, 1);
      this.setData({
        ['draft.' + key]: rows, 'draft.supportLegacyLines': legacy,
        rowFormOpen: false, rowForm: {}, rowError: ''
      });
    } catch (error) {
      this.setData({ rowError: error.message });
    }
  },
  async removeItem(e) {
    if (this.busy()) return;
    const key = this.data.team ? 'releaseItems' : 'supportItems';
    const legacy = e.currentTarget.dataset.legacy;
    const index = Number(legacy === undefined ? e.currentTarget.dataset.index : legacy);
    const answer = await wx.showModal({
      title: '从本次编辑中移除？', content: '保存并公开后才会更新展示内容，取消整个编辑可恢复。',
      confirmText: '移除', cancelText: '保留'
    });
    if (!answer.confirm || !this._alive) return;
    const target = legacy === undefined ? key : 'supportLegacyLines';
    const rows = this.data.draft[target].slice();
    rows.splice(index, 1);
    this.setData({ ['draft.' + target]: rows });
  },
  async chooseQr() {
    if(this.busy())return;const generation=this._editGeneration;this.setData({preparingQr:true});
    try{const result=await wx.chooseMedia({count:1,mediaType:['image'],sourceType:['album']});let file=result.tempFiles[0].tempFilePath;if(result.tempFiles[0].size>150*1024){const compressed=await wx.compressImage({src:file,quality:75,compressedWidth:600,compressedHeight:600});file=compressed.tempFilePath;}
      const stat=await new Promise((resolve,reject)=>wx.getFileSystemManager().getFileInfo({filePath:file,success:resolve,fail:reject}));if(stat.size>150*1024)throw Error('图片仍超过150KB，请先裁切收款码后重选');const data=await new Promise((resolve,reject)=>wx.getFileSystemManager().readFile({filePath:file,encoding:'base64',success:r=>resolve(r.data),fail:reject}));const mime=data.startsWith('iVBOR')?'png':data.startsWith('/9j/')?'jpeg':'';if(!mime)throw Error('请选择PNG或JPG收款码');if(this._alive&&generation===this._editGeneration&&this.data.editing)this.setData({'draft.qrImage':'data:image/'+mime+';base64,'+data,editError:''});
    }catch(e){if(this._alive&&generation===this._editGeneration&&!/cancel/.test(e.errMsg||''))this.setData({editError:e.message||'收款码选择失败，请重试'});}finally{if(this._alive&&generation===this._editGeneration)this.setData({preparingQr:false});}
  },
  removeQr(){if(!this.busy())this.setData({'draft.qrImage':''});},
  async save(){
    if(!this.data.editing||this.busy()||this.data.loading||this.data.rowFormOpen)return;this.setData({saving:true,editError:''});
    try{const content=editor.saveContent(this.data.team,this.data.draft);const result=await cloud.call('volunteerGateway',{action:'saveSiteInformation',section:this._section,expectedVersion:this._version,content});if(this._alive){delete sessionDrafts[this.draftKey()];if(this._exitGuard)this._exitGuard.clean();this.apply(result);this.setData({editing:false,hasDraft:false});wx.showToast({title:'内容已保存',icon:'success'});}}
    catch(e){if(this._alive)this.setData({editError:e.message||'保存失败，已保留填写内容'});}finally{if(this._alive)this.setData({saving:false});}
  },
  async openQr() {
    if (this.data.qrLoading || !this.data.content.hasQr) return;
    const generation = this._qrGeneration = (this._qrGeneration || 0) + 1;
    this.setData({ qrLoading: true, qrError: '' });
    try {
      const result = await this.information('qr');
      if (!this._alive || generation !== this._qrGeneration) return;
      if (result.version !== this._version) {
        await this.load();
        throw Error('收款信息已更新，请核对说明后重新打开');
      }
      if (!result.content.qrImage) throw Error('投喂码已移除');
      this.setData({ qrImage: result.content.qrImage, qrOpen: true });
    } catch (error) {
      if (this._alive && generation === this._qrGeneration) {
        this.setData({ qrError: error.message || '投喂码暂时无法读取，请重试' });
      }
    } finally {
      if (this._alive && generation === this._qrGeneration) this.setData({ qrLoading: false });
    }
  },
  closeQr() {
    this._qrGeneration = (this._qrGeneration || 0) + 1;
    this.setData({ qrOpen: false, qrImage: '', qrLoading: false });
  },hold(){},copySource(){if(this.data.content.sourceUrl)wx.setClipboardData({data:this.data.content.sourceUrl});}
},{scope:d=>d.editing?'community-editor':'',snapshot:d=>[d.draft,d.rowFormOpen?d.rowForm:null],busy:d=>d.saving||d.preparingQr||d.preparingEdit,
edit:['field','openItem','rowField','rowDate','commitItem','removeItem','chooseQr','removeQr'],discard:['closeEdit']},wx));
