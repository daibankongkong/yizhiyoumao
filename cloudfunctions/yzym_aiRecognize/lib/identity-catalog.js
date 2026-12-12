const crypto=require('crypto');
const {unit,DIMENSION,EMBEDDING_MODEL,BUILD_MODEL}=require('./identity-provider');
const {mapLimit}=require('./preparation');
const hash=value=>crypto.createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const VERSION='cat-identity-v1', SETTINGS_ID='aic_settings_v1';
const ROOT=require('./storage-config').root + 'yzym/public/cats/';
const idValid=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(id);
const profileId=catId=>'aic_'+hash(catId);
const sourceKey=p=>hash([p.catId,p._id||p.photoId,p.publicFileId||p.fileId,p.reviewVersion||p.version||0,VERSION]);
const imageId=(p,provider)=>'aip_'+hash([provider,sourceKey(p),EMBEDDING_MODEL,DIMENSION,BUILD_MODEL]);
function validPhoto(p,catId=p.catId){const prefix=ROOT+catId+'/'+p._id+'/';return idValid(catId)&&idValid(p._id)&&p.catId===catId&&p.deletedAt===null&&p.status==='approved'&&typeof p.publicFileId==='string'&&p.publicFileId.startsWith(prefix)&&/^[a-f0-9]{32}\.(jpg|png)$/.test(p.publicFileId.slice(prefix.length));}
function clean(value,max=40){return typeof value==='string'&&value.trim()&&value.length<=max&&!/[<>\u0000-\u001f\u007f]|https?:|cloud:|\d{5,}/.test(value)?value.trim():'';}
const PARTS=['face','body','legs','tail','ears'],VIEWS=['front','left','right','back','other','unknown'];
function parseDescription(value,count){
  const bad=()=>{throw Object.assign(new Error('猫咪特征建档结果不完整'),{businessCode:'AI_BAD_RESPONSE'});};
  if(!value||typeof value.identityConflict!=='boolean'||!Array.isArray(value.photos)||value.photos.length!==count)bad();
  const result=[];
  for(let i=1;i<=count;i++){
    const rows=value.photos.filter(p=>p&&p.reference==='P'+i);if(rows.length!==1)bad();const p=rows[0];
    if(![true,false,null].includes(p.isCat)||!['clear','unclear','multiple'].includes(p.quality)||!VIEWS.includes(p.view)||!Array.isArray(p.visibleParts)||!Array.isArray(p.traits))bad();
    const usable=p.isCat===true&&p.quality==='clear';
    const visibleParts=usable?[...new Set(p.visibleParts.filter(v=>PARTS.includes(v)))]:[];
    const traits=usable?p.traits.filter(t=>t&&visibleParts.includes(t.part)&&clean(t.description)&&typeof t.distinctive==='boolean').slice(0,4).map(t=>({part:t.part,description:clean(t.description),distinctive:t.distinctive})):[];
    result.push({isCat:p.isCat,quality:p.quality,view:p.view,visibleParts,traits});
  }
  return {photos:result,identityConflict:value.identityConflict,conflictReasons:(Array.isArray(value.conflictReasons)?value.conflictReasons:[]).map(x=>clean(x)).filter(Boolean).slice(0,2)};
}
function summarize(entries){
  const usable=entries.filter(e=>e.description.isCat===true&&e.description.quality==='clear');
  const views=new Set(usable.map(e=>e.description.view)),parts=new Set(usable.flatMap(e=>e.description.visibleParts));
  const missing=[];
  if(!views.has('front')||!parts.has('face'))missing.push('补一张清晰正脸');
  if(!views.has('left'))missing.push('补左侧全身');
  if(!views.has('right'))missing.push('补右侧全身');
  if(!parts.has('tail'))missing.push('补清晰尾巴花纹');
  if(!parts.has('legs'))missing.push('补四肢和脚掌花纹');
  if(usable.length<2)missing.push('清晰参考照片不足2张');
  const traits=usable.flatMap(e=>e.description.traits.map(t=>({...t,photoId:e.photoId})));
  if(!traits.some(t=>t.distinctive))missing.push('缺少可区分个体的明显特征');
  const conflict=entries.some(e=>e.identityConflict);
  return {indexedPhotoCount:usable.filter(e=>!e.identityConflict).length,conflictPhotos:entries.filter(e=>e.identityConflict).map(e=>({photoId:e.photoId,comparisons:e.conflictSources||[],reasons:e.conflictReasons||[]})),status:conflict?'needs_review':missing.length?'needs_photos':'ready',missing,usablePhotoCount:usable.length,traits,conflictReasons:[...new Set(entries.flatMap(e=>e.conflictReasons||[]))].slice(0,6)};
}
async function byIds(runtime,name,ids){const batches=[];for(let i=0;i<ids.length;i+=20)batches.push(ids.slice(i,i+20));return (await mapLimit(batches,3,async batch=>(await runtime.collection(name).where({_id:runtime.db.command.in(batch)}).limit(20).get()).data)).flat();}
async function indexedReferences(runtime,cats,settings){
  const profiles=await byIds(runtime,'ai_results',cats.map(c=>profileId(c._id)));
  const byCat=new Map(cats.map(c=>[c._id,c])),valid=profiles.filter(p=>p.recordType==='cat_identity_profile'&&p.deletedAt===null&&p.pipeline===VERSION&&p.provider===settings.provider&&p.embeddingModel===EMBEDDING_MODEL&&p.dimension===DIMENSION&&byCat.has(p.catId)&&Array.isArray(p.references)&&p.summary);
  const photos=await byIds(runtime,'cat_photos',[...new Set(valid.flatMap(p=>p.references.map(r=>r.photoId)))]),byPhoto=new Map(photos.map(p=>[p._id,p]));
  const refs=[];
  for(const p of valid)for(const r of p.references){
    const live=byPhoto.get(r.photoId);if(!live||!validPhoto(live,p.catId)||sourceKey(live)!==r.sourceKey)continue;
    let vector;try{vector=unit(r.vector);}catch(_){continue;}
    refs.push({catId:p.catId,name:byCat.get(p.catId).name,photoId:r.photoId,fileId:live.publicFileId,version:live.reviewVersion||0,vector,imageId:r.imageId,profileId:p._id,profileRevision:p.revision,traits:r.traits||[]});
  }
  return {refs,profiles};
}
function shortlist(refs,query,limit=5){
  const q=unit(query),indexed=refs.filter(r=>r.vector).map(r=>({...r,retrievalScore:r.vector.reduce((s,x,i)=>s+x*q[i],0)})).sort((a,b)=>b.retrievalScore-a.retrievalScore||a.photoId.localeCompare(b.photoId));
  const catIds=[...new Set(indexed.map(r=>r.catId))].slice(0,limit),selected=[];
  for(const id of catIds)selected.push(...indexed.filter(r=>r.catId===id).slice(0,2));
  // 未建档的猫仍进入视觉核对，不因缺少向量被静默排除。
  return [...selected,...refs.filter(r=>!r.vector)];
}
module.exports={hash,VERSION,SETTINGS_ID,profileId,sourceKey,imageId,validPhoto,clean,parseDescription,summarize,byIds,indexedReferences,shortlist};
