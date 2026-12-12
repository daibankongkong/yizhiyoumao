const core=require('../../cloudfunctions/yzym_aiRecognize/lib/identity-catalog');
const provider=require('../../cloudfunctions/yzym_aiRecognize/lib/identity-provider');
const {thumbnail}=require('../../cloudfunctions/yzym_aiRecognize/lib/thumbnail');
const {downloadBounded}=require('../../cloudfunctions/yzym_aiRecognize/lib/download');
const {mapLimit}=require('../../cloudfunctions/yzym_aiRecognize/lib/preparation');
const {EXPECTED_APP_ID}=require('../../cloud-shared/collections');
async function scan(runtime,name,filter={}){
  const rows=[];
  for(let skip=0;skip<10000;skip+=100){const page=(await runtime.collection(name).where(filter).orderBy('_id','asc').skip(skip).limit(100).get()).data;rows.push(...page);if(page.length<100)return rows;}
  throw runtime.fault('AI_CATALOG_LIMIT','档案数量超过当前建档工具上限');
}
function createIdentityProfiles(runtime,actorId,settings,deps={}){
  const embed=deps.embed||provider.embed,describe=deps.describe||provider.describe;
  const download=deps.download||runtime.imageDeps?.download||((id,max)=>downloadBounded(runtime.cloud,id,max));
  const shrink=deps.thumbnail||thumbnail;
  async function auth(tx){
    const result=tx?await tx.collection(runtime.tableName('users')).doc(actorId).get():await runtime.collection('users').where({_id:actorId}).limit(1).get();
    const user=Array.isArray(result.data)?result.data[0]:result.data;
    if(!user||!runtime.policy.validUser(user)||user.deletedAt!==null||user.appId!==EXPECTED_APP_ID||!user._openid)throw runtime.fault('ACCOUNT_UNAVAILABLE','建档操作人不可用');
    runtime.requirePermission(user,'cat.edit');runtime.requirePermission(user,'photo.review');return user;
  }
  const one=async(name,id)=>(await runtime.collection(name).where({_id:id}).limit(1).get()).data[0]||null;
  async function inventory(){
    await auth();const cats=await scan(runtime,'cats',{visibility:'published',deletedAt:null}),photos=await scan(runtime,'cat_photos',{status:'approved',deletedAt:null});
    const profiles=await core.byIds(runtime,'ai_results',cats.map(c=>core.profileId(c._id))),byId=new Map(profiles.map(p=>[p.catId,p]));
    await auth();
    return cats.map(cat=>{const refs=photos.filter(p=>core.validPhoto(p,cat._id)),fingerprint=core.hash(refs.map(core.sourceKey).sort()),profile=byId.get(cat._id);return {cat,photos:refs,fingerprint,profile,needsUpdate:!profile||profile.sourceFingerprint!==fingerprint||profile.pipeline!==core.VERSION||profile.summaryVersion!==2||profile.provider!==settings?.provider};});
  }
  async function checkSources(catId,sources,tx){
    await auth(tx);
    const read=async(name,id)=>{if(!tx)return one(name,id);const v=(await tx.collection(runtime.tableName(name)).doc(id).get()).data;return Array.isArray(v)?v[0]:v;};
    const cat=await read('cats',catId);
    if(!cat||cat.deletedAt!==null||cat.visibility!=='published')throw runtime.fault('AI_REFERENCE_CHANGED','猫咪档案已撤回');
    for(const p of sources){const live=await read('cat_photos',p._id);if(!live||!core.validPhoto(live,catId)||core.sourceKey(live)!==core.sourceKey(p))throw runtime.fault('AI_REFERENCE_CHANGED','参考照片已变化，请重新建档');}
  }
  async function build(catId,{force=false,recheckConflicts=false,onProgress=()=>{}}={}){
    if(!settings?.key)throw runtime.fault('AI_NOT_CONFIGURED','请先配置本机千问接口');
    const row=(await inventory()).find(r=>r.cat._id===catId);if(!row)throw runtime.fault('NOT_FOUND','公开猫咪档案不存在');
    if(!row.needsUpdate&&!force&&!recheckConflicts)return {catId,name:row.cat.name,cached:true,summary:row.profile.summary};
    const entries=[],missing=[];
    const records=await core.byIds(runtime,'ai_results',row.photos.map(p=>core.imageId(p,settings.provider))),byId=new Map(records.map(p=>[p._id,p]));
    for(const photo of row.photos){
      const record=byId.get(core.imageId(photo,settings.provider));
      if(!force&&record&&!(recheckConflicts&&record.identityConflict)&&record.deletedAt===null&&record.recordType==='cat_identity_photo'&&record.sourceKey===core.sourceKey(photo)&&record.description&&typeof record.image==='string'&&record.image.startsWith('data:image/jpeg;base64,')){
        try{provider.unit(record.vector);entries.push(record);continue;}catch(_){}
      }
      missing.push(photo);
    }
    for(let i=0;i<missing.length;i+=4){
      const group=missing.slice(i,i+4);await checkSources(catId,group);
      const images=await mapLimit(group,3,async p=>shrink(await download(p.publicFileId,2097152),768));
      await checkSources(catId,group);
      // 两个模型看到同一组脱敏缩略图；一次失败不保存该组半成品。
      const anchor=entries.find(e=>e.description.isCat===true&&e.description.quality==='clear'&&!e.identityConflict);
      const describeImages=anchor?[anchor.image,...images]:images;
      const results=await Promise.allSettled([embed({key:settings.key,provider:settings.provider,images}),describe({key:settings.key,provider:settings.provider,images:describeImages})]);
      const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;
      const vectors=results[0].value,description=core.parseDescription(results[1].value,describeImages.length);
      if(anchor)description.photos.shift();
      if(!Array.isArray(vectors)||vectors.length!==group.length)throw runtime.fault('AI_BAD_RESPONSE','图片特征数量不完整');
      const built=group.map((p,index)=>({_id:core.imageId(p,settings.provider),recordType:'cat_identity_photo',pipeline:core.VERSION,deletedAt:null,catId,photoId:p._id,fileId:p.publicFileId,version:p.reviewVersion||0,sourceKey:core.sourceKey(p),provider:settings.provider,embeddingModel:provider.EMBEDDING_MODEL,dimension:provider.DIMENSION,buildModel:provider.BUILD_MODEL,description:description.photos[index],identityConflict:description.identityConflict,conflictReasons:description.conflictReasons,conflictSources:description.identityConflict?[...(anchor?[{reference:'P1',photoId:anchor.photoId}]:[]),...group.map((p,i)=>({reference:'P'+(i+(anchor?2:1)),photoId:p._id}))]:[],vector:provider.unit(vectors[index]),image:images[index],updatedAt:new Date(),createdBy:actorId}));
      await runtime.db.runTransaction(async tx=>{await checkSources(catId,group,tx);for(const record of built){const {_id,...data}=record;await tx.collection(runtime.tableName('ai_results')).doc(_id).set({data});}});
      entries.push(...built);onProgress({catId,name:row.cat.name,done:entries.length,total:row.photos.length});
    }
    entries.sort((a,b)=>a.photoId.localeCompare(b.photoId));
    const summary=core.summarize(entries),references=entries.filter(e=>e.description.isCat===true&&e.description.quality==='clear'&&!e.identityConflict).map(e=>({photoId:e.photoId,fileId:e.fileId,version:e.version,sourceKey:e.sourceKey,imageId:e._id,vector:e.vector,traits:e.description.traits}));
    const profile={summaryVersion:2,recordType:'cat_identity_profile',pipeline:core.VERSION,deletedAt:null,catId,provider:settings.provider,embeddingModel:provider.EMBEDDING_MODEL,dimension:provider.DIMENSION,buildModel:provider.BUILD_MODEL,sourceFingerprint:row.fingerprint,sourcePhotoCount:row.photos.length,summary,references,updatedAt:new Date(),createdBy:actorId};
    profile.revision=core.hash([core.VERSION,settings.provider,row.fingerprint,summary,references]);
    await runtime.db.runTransaction(async tx=>{await checkSources(catId,row.photos,tx);await tx.collection(runtime.tableName('ai_results')).doc(core.profileId(catId)).set({data:profile});});
    return {catId,name:row.cat.name,cached:false,summary};
  }
  async function report(){return (await inventory()).map(r=>({catId:r.cat._id,name:r.cat.name,photoCount:r.photos.length,needsUpdate:r.needsUpdate,status:r.profile?.summary?.status||'not_built',usablePhotoCount:r.profile?.summary?.usablePhotoCount||0,indexedPhotoCount:r.profile?.summary?.indexedPhotoCount||0,conflictPhotos:r.profile?.summary?.conflictPhotos||[],missing:r.profile?.summary?.missing||['尚未分析照片角度'],traits:r.profile?.summary?.traits||[],conflictReasons:r.profile?.summary?.conflictReasons||[]}));}
  async function activate(enabled){
    await auth();if(typeof enabled!=='boolean')throw runtime.fault('INVALID_ARGUMENT','启用状态无效');
    if(enabled&&settings?.provider!=='qwen-platform')throw runtime.fault('AI_NOT_CONFIGURED','当前小程序使用千问AI平台，请先使用同来源密钥建立索引');
    if(enabled){const rows=await inventory();if(!rows.length||rows.some(r=>r.needsUpdate))throw runtime.fault('AI_INDEX_INCOMPLETE','请先完成全部当前公开档案的建档，再启用检索');}
    await runtime.db.runTransaction(async tx=>{await auth(tx);await tx.collection(runtime.tableName('ai_results')).doc(core.SETTINGS_ID).set({data:{recordType:'cat_identity_settings',pipeline:core.VERSION,enabled,provider:settings.provider,updatedAt:new Date(),updatedBy:actorId}});});
    return {enabled,provider:settings.provider};
  }
  return {inventory,build,report,activate};
}
module.exports={createIdentityProfiles};
