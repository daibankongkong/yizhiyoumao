#!/usr/bin/env node
// 留一照片检索诊断：排除查询照片及像素相同副本，不把同图自匹配当作准确率。
const fs=require('node:fs/promises'),path=require('node:path');
const core=require('../cloudfunctions/yzym_aiRecognize/lib/identity-catalog');
async function main(){
 const config=await require('../admin/lib/cloud-config').loadCloudConfig(),{runtime,actorId}=require('../admin/lib/runtime').cloudRuntime(config),settings=await require('../admin/lib/qwen-config').load();
 const service=require('../admin/lib/identity-profiles').createIdentityProfiles(runtime,actorId,settings),inventory=await service.inventory();
 const catalog=await core.indexedReferences(runtime,inventory.map(r=>r.cat),settings),images=await core.byIds(runtime,'ai_results',catalog.refs.map(r=>r.imageId));
 const byId=new Map(images.map(r=>[r._id,r])),names=new Map(inventory.map(r=>[r.cat._id,r.cat.name])),profiles=new Map(inventory.map(r=>[r.cat._id,r.profile]));
 const imageHashes=new Map(images.map(r=>[r._id,core.hash(r.image)]));
 const cases=[],singleReference=[],conflicted=[];
 for(const target of catalog.refs){
  if(profiles.get(target.catId)?.summary?.status==='needs_review'){conflicted.push(target.photoId);continue;}
  const refs=catalog.refs.filter(r=>r.photoId!==target.photoId&&imageHashes.get(r.imageId)!==imageHashes.get(target.imageId));
  if(!refs.some(r=>r.catId===target.catId)){singleReference.push(target.photoId);continue;}
  const ranked=core.shortlist(refs,target.vector,5),ids=[...new Set(ranked.map(r=>r.catId))];
  cases.push({catId:target.catId,name:names.get(target.catId),photoId:target.photoId,top1:ids[0]===target.catId,top5:ids.includes(target.catId),candidates:ids.map(id=>names.get(id))});
 }
 const result={generatedAt:new Date().toISOString(),scope:'leave-one-photo-out retrieval diagnostic; source archive labels are not independently verified; image vectors only, no identity accuracy claim',catalogCats:inventory.length,indexedCats:new Set(catalog.refs.map(r=>r.catId)).size,indexedPhotos:catalog.refs.length,evaluated:cases.length,excludedSingleReference:singleReference.length,excludedPendingReview:conflicted.length,top1Hits:cases.filter(r=>r.top1).length,top5Hits:cases.filter(r=>r.top5).length,cases};
 if(process.argv.includes('--compare')){
  const samples=cases.filter(r=>r.top5).filter((r,i,all)=>all.findIndex(x=>x.catId===r.catId)===i).slice(0,5),outputs=[];
  for(const sample of samples){
   const target=catalog.refs.find(r=>r.photoId===sample.photoId),targetImage=byId.get(target.imageId).image;
   const refs=core.shortlist(catalog.refs.filter(r=>r.photoId!==target.photoId&&imageHashes.get(r.imageId)!==imageHashes.get(target.imageId)),target.vector,5);
   const start=Date.now();
   try{const raw=await require('../cloudfunctions/yzym_aiRecognize/lib/provider').analyze({key:settings.key,model:'qwen3.8-flash',images:[targetImage,...refs.map(r=>byId.get(r.imageId).image)],targetDetail:require('../cloudfunctions/yzym_aiRecognize/lib/thumbnail').thumbnail(Buffer.from(targetImage.split(',')[1],'base64'),768,true),referenceGroups:refs.map(r=>'C'+(refs.findIndex(x=>x.catId===r.catId)+1))});
    const candidates=raw.isCat===true&&raw.quality==='clear'&&Array.isArray(raw.candidates)?raw.candidates.filter(c=>c.identityEvidence==='distinctive'&&Array.isArray(c.conflicts)&&!c.conflicts.length&&Array.isArray(c.reasons)&&c.reasons.some(x=>core.clean(x,60))&&Number.isFinite(c.score)&&c.score>=0&&c.score<=1).map(c=>({catId:refs[Number(String(c.reference).slice(1))-1]?.catId,score:c.score})).filter(c=>c.catId).sort((a,b)=>b.score-a.score):[];
    outputs.push({name:sample.name,photoId:sample.photoId,providerMs:Date.now()-start,isCat:raw.isCat,quality:raw.quality,candidates:[...new Set(candidates.map(c=>names.get(c.catId)))],topCandidateCorrect:candidates[0]?.catId===sample.catId,correctCandidate:candidates.some(c=>c.catId===sample.catId),wrongCandidate:candidates.some(c=>c.catId!==sample.catId)});
   }catch(e){outputs.push({name:sample.name,error:e.businessCode||'AI_UNAVAILABLE',providerMs:Date.now()-start});}
   console.log(JSON.stringify(outputs.at(-1)));
  }
  result.visualComparison={scope:'five retrieval-hit examples only; not representative accuracy or mobile latency',samples:outputs};
 }
 const file=path.resolve(__dirname,'../verification/ai-profiles-2026-11-15/retrieval-evaluation.json');await fs.writeFile(file,JSON.stringify(result,null,2));console.log(JSON.stringify({...result,cases:undefined}));
}
main().catch(e=>{console.error(JSON.stringify({code:e.businessCode||e.code||'LOCAL_ERROR',message:e.businessCode?e.message:'评测未完成'}));process.exitCode=1;});
