const crypto=require('crypto');
const provider=require('./provider');
const identity=require('./identity-catalog');
const identityProvider=require('./identity-provider');
const {downloadBounded}=require('./download');
const {thumbnail}=require('./thumbnail');
const {mapLimit,createReferenceCache}=require('./preparation');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const ROOT = require('./storage-config').root + 'yzym/';
const MODELS=['qwen3.8-max','qwen3.7-plus','qwen3.8-flash'];
const REFERENCE_BATCH_SIZE=20,CATALOG_PAGE_SIZE=100;
const contract={schemaVersion:1,provider:'unconfigured',status:'not_configured',isCat:null,coatColors:[],patterns:[],features:[],candidates:[],requiresHumanConfirmation:true};
function createAi(runtime,deps={}) {
  const {db,collection,tableName,fault,currentUser,requirePermission,policy}=runtime;
  const env=deps.env||{},model=env.AI_MODEL||'qwen3.8-flash';
  const enabled=env.AI_ENABLED==='true' && typeof env.DASHSCOPE_API_KEY==='string' && !!env.DASHSCOPE_API_KEY.trim() && MODELS.includes(model);
  const download=deps.download||((id,max)=>downloadBounded(runtime.cloud,id,max));
  const makeThumbnail=deps.thumbnail||thumbnail,callProvider=deps.analyze||provider.analyze;
  const now=deps.now||Date.now;
  const referenceImage=createReferenceCache(now);
  const dailyLimit=Math.min(100,Math.max(1,Number.parseInt(env.AI_DAILY_LIMIT,10)||20));
  const idValid=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(id);
  const one=async(name,id)=>{const r=await collection(name).where({_id:id}).limit(1).get();return r.data[0]||null;};
  async function txOne(tx,name,id) {
    try {const result=await tx.collection(tableName(name)).doc(id).get();return Array.isArray(result.data)?result.data[0]||null:result.data||null;}
    catch(error){if(error&&typeof error.errMsg==='string'&&error.errMsg.includes('document with _id '+id+' does not exist'))return null;throw error;}
  }
  function checkSession(session,owner) {
    if(!session||session.deletedAt!==null||session.ownerUserId!==owner||session.status!=='uploaded')throw fault('UPLOAD_NOT_AVAILABLE','上传会话不存在或不可用于识别');
    if(!(session.expiresAt instanceof Date)||session.expiresAt.getTime()<=now())throw fault('UPLOAD_EXPIRED','照片上传会话已过期，请重新选择照片');
  }
  function sealed(session) {
    const prefix=ROOT+'sealed/'+session.ownerUserId+'/';
    if(!/^u_[a-f0-9]{64}$/.test(session.ownerUserId)||typeof session.sealedFileId!=='string'||!session.sealedFileId.startsWith(prefix)||!/^us_[a-f0-9]{64}\/[a-f0-9]{32}\.(jpg|png)$/.test(session.sealedFileId.slice(prefix.length))||!/^[a-f0-9]{64}$/.test(session.contentHash||''))throw fault('AI_IMAGE_INVALID','照片封存信息需要重新核对，请重新上传');
    return session.sealedFileId;
  }
  function publicFile(file,catId,photoId) {
    const prefix=ROOT+'public/cats/'+catId+'/'+photoId+'/';
    return typeof file==='string'&&file.startsWith(prefix)&&/^[a-f0-9]{32}\.(jpg|png)$/.test(file.slice(prefix.length));
  }
  async function references(deadline,settings) {
    const checkBudget=()=>{if(now()>=deadline)throw fault('AI_TIMEOUT','档案比对等待超时，请稍后重试或手动核对猫咪');};
    const rows=[];let cursor;
    // 按稳定主键翻页，公开档案数量不再触发首版20条限制。
    for(;;){
      checkBudget();
      const filter={visibility:'published',deletedAt:null};
      if(cursor!==undefined)filter._id=db.command.gt(cursor);
      const page=(await collection('cats').where(filter).orderBy('_id','asc').limit(CATALOG_PAGE_SIZE).get()).data;
      rows.push(...page);
      if(page.length<CATALOG_PAGE_SIZE)break;
      cursor=page[page.length-1]._id;
    }
    const valid=rows.filter(cat=>idValid(cat._id)&&idValid(cat.coverPhotoId)&&publicFile(cat.coverFileId,cat._id,cat.coverPhotoId)).sort((a,b)=>String(a._id).localeCompare(String(b._id)));
    // 事务外批量读取同一批封面；每次核验仍访问数据库，不缓存公开状态。
    const ids=Array.from(new Set(valid.map(cat=>cat.coverPhotoId)));
    const photoBatches=[];
    for(let i=0;i<ids.length;i+=REFERENCE_BATCH_SIZE)photoBatches.push(ids.slice(i,i+REFERENCE_BATCH_SIZE));
    const photos=(await mapLimit(photoBatches,3,async batch=>{
      checkBudget();
      return (await collection('cat_photos').where({_id:db.command.in(batch)}).limit(REFERENCE_BATCH_SIZE).get()).data;
    })).flat();
    const byId=new Map(photos.map(photo=>[photo._id,photo]));
    const candidates=valid.map(cat=>{
      const p=byId.get(cat.coverPhotoId);
      if(!p||p.deletedAt!==null||p.status!=='approved'||p.catId!==cat._id||p.publicFileId!==cat.coverFileId)return null;
      return {catId:cat._id,name:typeof cat.name==='string'?cat.name.slice(0,30):'未命名猫咪',photoId:p._id,fileId:p.publicFileId,version:p.reviewVersion||0};
    });
    let refs=candidates.filter(Boolean),indexed=false;
    if(settings&&settings.enabled===true&&settings.pipeline===identity.VERSION&&settings.provider==='qwen-platform') {
      checkBudget();
      const catalog=await identity.indexedReferences(runtime,rows,settings);
      const covered=new Set(catalog.refs.map(r=>r.catId));
      const blocked=new Set(catalog.profiles.filter(p=>p.summary&&p.summary.status==='needs_review').map(p=>p.catId));
      const fallback=refs.filter(r=>!covered.has(r.catId)&&!blocked.has(r.catId));
      // 建档尚未覆盖大部分档案时保留原有全库流程，不能只返回已建档的一部分。
      if(catalog.refs.length&&fallback.length<=10){refs=[...catalog.refs,...fallback];indexed=true;}
      else refs=refs.filter(r=>!blocked.has(r.catId));
    }
    refs.sort((a,b)=>a.catId.localeCompare(b.catId)||a.photoId.localeCompare(b.photoId));
    return {refs,total:rows.length,indexed,fingerprint:hash(JSON.stringify({refs,indexed}))};
  }
  function cleanList(value,count=4,max=60) {
    return Array.isArray(value)?value.filter(v=>typeof v==='string'&&v.trim()&&v.length<=max&&!/[<>\u0000-\u001f\u007f]|https?:|cloud:|\d{5,}/.test(v)).slice(0,count).map(v=>v.trim()):[];
  }
  function present(value,reference) {
    if(!value||!['boolean','object'].includes(typeof value.isCat)||(typeof value.isCat==='object'&&value.isCat!==null))throw fault('AI_BAD_RESPONSE','识别结果不完整，请手动核对猫咪');
    const candidates=[],seen=new Set(),quality=['clear','unclear','multiple'].includes(value.quality)?value.quality:'unclear';
    if(value.isCat===true && quality==='clear' && Array.isArray(value.candidates))for(const item of value.candidates.slice(0,10)) {
      if(!item||typeof item.reference!=='string'||!/^R[1-9][0-9]?$/.test(item.reference)||!Number.isFinite(item.score)||item.score<0||item.score>1)continue;
      // 自评分不是身份置信度；仅毛色相近、看不清或存在稳定花纹冲突时不推荐身份。
      const reasons=cleanList(item.reasons,2,60);
      if(item.identityEvidence!=='distinctive'||!Array.isArray(item.conflicts)||item.conflicts.length||!reasons.length)continue;
      const ref=reference.refs[Number(item.reference.slice(1))-1];if(!ref||seen.has(ref.catId))continue;seen.add(ref.catId);
      candidates.push({catId:ref.catId,name:ref.name,score:item.score,reasons});
    }
    return {schemaVersion:1,provider:'qwen',modelVersion:model,status:'succeeded',isCat:value.isCat,quality,matchStatus:value.isCat===false?'not_cat':value.isCat!==true||quality!=='clear'?'uncertain':candidates.length?'matched':'no_match',coatColors:cleanList(value.coatColors),patterns:cleanList(value.patterns),features:cleanList(value.features),candidates:candidates.sort((a,b)=>b.score-a.score).slice(0,3),referenceCount:reference.refs.length,publicCatCount:reference.total,requiresHumanConfirmation:true};
  }
  async function handle(event) {
    // 微信云函数控制台本环境上限60秒；给结果复核、事务及错误收尾预留时间。
    const requestStarted=now(),requestDeadline=requestStarted+50000;
    const auth=await currentUser();requirePermission(auth.user,'photo.submit');
    if(event.action==='capabilities')return enabled?{...contract,provider:'qwen',modelVersion:model,status:'ready',configured:true,referenceBatchSize:REFERENCE_BATCH_SIZE,supportsReferenceBatches:true}:{...contract,configured:false};
    if(event.action!=='analyze')throw fault('INVALID_ACTION','不支持此识别操作');
    if(!idValid(event.uploadSessionId))throw fault('INVALID_ARGUMENT','请提供有效的上传会话编号');
    const session=await one('upload_sessions',event.uploadSessionId);checkSession(session,auth.user._id);
    if(!enabled)throw fault('AI_NOT_CONFIGURED','AI 辅助识猫暂未开放，你仍可手动选择猫咪');
    if(event.externalAiConsent!==true)throw fault('AI_CONSENT_REQUIRED','请先确认将照片发送至千问进行辅助比对');
    const currentReferences=async()=>references(requestDeadline-8000,await one('ai_results',identity.SETTINGS_ID));
    const fileId=sealed(session),reference=await currentReferences();
    if(!reference.refs.length)throw fault('AI_NO_REFERENCES','目前缺少可比对的公开参考照片，请先手动核对猫咪');
    const fingerprint=hash(JSON.stringify({session:session._id,owner:auth.user._id,source:session.contentHash,fileId,model,pipeline:reference.indexed?'identity-retrieval-v2':'evidence-batches-v3',references:reference.fingerprint}));
    const resultId='ai_'+fingerprint,cached=await one('ai_results',resultId);
    if(cached&&cached.deletedAt===null&&cached.ownerUserId===auth.user._id&&cached.status==='succeeded'&&cached.expiresAt instanceof Date&&cached.expiresAt.getTime()>now()) {
      await currentUser();const latest=await one('upload_sessions',session._id);checkSession(latest,auth.user._id);
      if(latest.contentHash!==session.contentHash||latest.sealedFileId!==fileId||(await currentReferences()).fingerprint!==reference.fingerprint)throw fault('AI_REFERENCE_CHANGED','照片或参考档案已变化，请重新识别');
      const checkedAuth=await currentUser();requirePermission(checkedAuth.user,'photo.submit');
      return {...cached.result,publicCatCount:reference.total,cached:true};
    }
    const lease=crypto.randomBytes(16).toString('hex'),day=new Date(now()+8*3600000).toISOString().slice(0,10);
    await db.runTransaction(async tx=>{
      const fresh=await txOne(tx,'upload_sessions',session._id),user=await txOne(tx,'users',auth.user._id);checkSession(fresh,auth.user._id);
      if(!policy.validUser(user)||user.deletedAt!==null||user._openid!==auth.user._openid||user.appId!==auth.user.appId)throw fault('ACCOUNT_UNAVAILABLE','当前账号暂时无法识别');requirePermission(user,'photo.submit');
      if(fresh.contentHash!==session.contentHash||fresh.sealedFileId!==fileId)throw fault('AI_REFERENCE_CHANGED','照片已变化，请重新选择');
      if(fresh.aiLeaseUntil instanceof Date&&fresh.aiLeaseUntil.getTime()>now())throw fault('AI_BUSY','这张照片正在识别，请稍候');
      if((fresh.aiAttemptCount||0)>=2)throw fault('AI_SESSION_LIMIT','这张照片的识别次数已用完，请手动核对或重新选择照片');
      const used=user.aiUsageDay===day?Number(user.aiUsageCount)||0:0;
      if(used>=dailyLimit)throw fault('AI_DAILY_LIMIT','今天的辅助识别次数已用完，仍可手动确认猫咪');
      await tx.collection(tableName('users')).doc(user._id).update({data:{aiUsageDay:day,aiUsageCount:used+1}});
      await tx.collection(tableName('upload_sessions')).doc(session._id).update({data:{aiLeaseToken:lease,aiLeaseUntil:new Date(now()+120000),aiAttemptCount:(fresh.aiAttemptCount||0)+1}});
    });
    let leaseReleased=false;
    try {
      const preparationStarted=now();
      const checkPreparation=()=>{if(now()-preparationStarted>45000||now()>=requestDeadline-9000)throw fault('AI_TIMEOUT','照片准备时间较长，请稍后重试或手动确认');};
      let comparisonRefs=reference.refs,queryEmbeddingMs=0,targetDetail;
      const targetImage=async()=>{
        const privateBytes=await download(fileId,2097152);
        if(!Buffer.isBuffer(privateBytes)||hash(privateBytes)!==session.contentHash)throw fault('AI_IMAGE_INVALID','封存照片核对失败，请重新上传');
        if(reference.indexed)targetDetail=makeThumbnail(privateBytes,768,true);
        return makeThumbnail(privateBytes,reference.indexed?768:1024);
      };
      let target;
      if(reference.indexed){
        target=await targetImage();checkPreparation();
        // 目标照片只外发一次向量提取；发送前重新核验会话及参考状态。
        const embedAuth=await currentUser();requirePermission(embedAuth.user,'photo.submit');
        const embedSession=await one('upload_sessions',session._id);checkSession(embedSession,auth.user._id);
        if(embedSession.aiLeaseToken!==lease||embedSession.contentHash!==session.contentHash||embedSession.sealedFileId!==fileId||(await currentReferences()).fingerprint!==reference.fingerprint)throw fault('AI_REFERENCE_CHANGED','照片或参考档案已变化，请重新识别');
        const embedStart=now(),timeoutMs=Math.min(12000,requestDeadline-now()-18000);
        if(timeoutMs<1000)throw fault('AI_TIMEOUT','图片检索准备超时');
        const [vector]=await (deps.embed||identityProvider.embed)({key:env.DASHSCOPE_API_KEY,provider:'qwen-platform',images:[target],timeoutMs});
        queryEmbeddingMs=now()-embedStart;
        comparisonRefs=identity.shortlist(reference.refs,vector,5);
      }
      const images=await mapLimit([null,...comparisonRefs],3,async ref=>{
        checkPreparation();
        if(!ref)return target||targetImage();
        return referenceImage(ref,async()=>{
          if(ref.imageId){
            const saved=await one('ai_results',ref.imageId);
            if(saved&&saved.recordType==='cat_identity_photo'&&saved.deletedAt===null&&saved.sourceKey===identity.sourceKey(ref)&&typeof saved.image==='string'&&saved.image.startsWith('data:image/jpeg;base64,')&&saved.image.length<=270000)return saved.image;
          }
          return makeThumbnail(await download(ref.fileId,2097152),768);
        });
      });
      const imagePreparationMs=now()-preparationStarted;
      checkPreparation();
      // 撤回或更换参考图时不把旧照片送出；供应商只接收图片与 R 编号，不接收用户/档案标识或地点。
      if((await currentReferences()).fingerprint!==reference.fingerprint)throw fault('AI_REFERENCE_CHANGED','参考档案已变化，请重新识别');
      const freshAuth=await currentUser();requirePermission(freshAuth.user,'photo.submit');const beforeCall=await one('upload_sessions',session._id);checkSession(beforeCall,auth.user._id);
      if(!(beforeCall.aiLeaseUntil instanceof Date)||beforeCall.aiLeaseUntil.getTime()<=now()||beforeCall.aiLeaseToken!==lease||beforeCall.contentHash!==session.contentHash||beforeCall.sealedFileId!==fileId)throw fault('AI_REFERENCE_CHANGED','上传照片已变化，请重新识别');
      const batches=[];
      for(let i=0;i<comparisonRefs.length;i+=REFERENCE_BATCH_SIZE)batches.push({refs:comparisonRefs.slice(i,i+REFERENCE_BATCH_SIZE),images:[images[0],...images.slice(i+1,i+1+REFERENCE_BATCH_SIZE)]});
      // 每组独立使用R1起编号，先映射回本组档案，再合并；任一组失败不返回部分匹配。
      const started=now(),parts=await mapLimit(batches,2,async(batch,index)=>{
        // 后续排队组可能在较晚时刻启动，发送前重新核验撤回及会话状态。
        if(index>=2){
          if((await currentReferences()).fingerprint!==reference.fingerprint)throw fault('AI_REFERENCE_CHANGED','参考档案已变化，请重新识别');
          const batchAuth=await currentUser();requirePermission(batchAuth.user,'photo.submit');
          const batchSession=await one('upload_sessions',session._id);checkSession(batchSession,auth.user._id);
          if(batchSession.aiLeaseToken!==lease||batchSession.contentHash!==session.contentHash||batchSession.sealedFileId!==fileId)throw fault('AI_REFERENCE_CHANGED','上传照片已变化，请重新识别');
        }
        const timeoutMs=Math.min(35000,requestDeadline-now()-8000);
        if(timeoutMs<1000)throw fault('AI_TIMEOUT','档案比对等待超时，请稍后重试或手动核对猫咪');
        const raw=await callProvider({key:env.DASHSCOPE_API_KEY,model,images:batch.images,timeoutMs,targetDetail,referenceGroups:reference.indexed?batch.refs.map(r=>'C'+(comparisonRefs.findIndex(x=>x.catId===r.catId)+1)):undefined});
        return present(raw,{refs:batch.refs,total:reference.total});
      }),providerMs=now()-started;
      const isCat=parts.every(part=>part.isCat===true)?true:parts.every(part=>part.isCat===false)?false:null;
      const quality=isCat===null?'unclear':parts.every(part=>part.quality==='clear')?'clear':parts.some(part=>part.quality==='multiple')?'multiple':'unclear';
      const candidates=isCat===true&&quality==='clear'?parts.flatMap(part=>part.candidates).sort((a,b)=>b.score-a.score).slice(0,3):[];
      const result={...parts[0],isCat,quality,candidates,matchStatus:isCat===false?'not_cat':isCat!==true||quality!=='clear'?'uncertain':candidates.length?'matched':'no_match',referenceCount:reference.refs.length,batchCount:batches.length,pipeline:reference.indexed?'identity-retrieval-v2':'evidence-batches-v3',comparedPhotoCount:comparisonRefs.length,comparedCatCount:new Set(comparisonRefs.map(r=>r.catId)).size};
      const latestAuth=await currentUser();requirePermission(latestAuth.user,'photo.submit');const latest=await one('upload_sessions',session._id);checkSession(latest,auth.user._id);
      if(latest.aiLeaseToken!==lease||latest.contentHash!==session.contentHash||latest.sealedFileId!==fileId||(await currentReferences()).fingerprint!==reference.fingerprint)throw fault('AI_REFERENCE_CHANGED','照片或参考档案已变化，请重新识别');
      const expiresAt=new Date(Math.min(session.expiresAt.getTime(),now()+300000)),finalizationStarted=now();
      await db.runTransaction(async tx=>{
        const current=await txOne(tx,'upload_sessions',session._id);checkSession(current,auth.user._id);
        if(current.aiLeaseToken!==lease||current.contentHash!==session.contentHash||current.sealedFileId!==fileId)throw fault('AI_REFERENCE_CHANGED','照片状态已变化，请重新识别');
        const checkedUser=await txOne(tx,'users',auth.user._id);
        if(!policy.validUser(checkedUser)||checkedUser.deletedAt!==null||checkedUser._openid!==auth.user._openid||checkedUser.appId!==auth.user.appId)throw fault('ACCOUNT_UNAVAILABLE','当前账号暂时无法识别');requirePermission(checkedUser,'photo.submit');
        // CloudBase 同一事务只允许一个在途操作，否则返回 TransactionBusy。
        for(const ref of comparisonRefs){
          const cat=await txOne(tx,'cats',ref.catId),photo=await txOne(tx,'cat_photos',ref.photoId);
          if(!cat||cat.deletedAt!==null||cat.visibility!=='published'||(!ref.profileId&&(cat.coverPhotoId!==ref.photoId||cat.coverFileId!==ref.fileId))||!photo||photo.deletedAt!==null||photo.status!=='approved'||photo.catId!==ref.catId||photo.publicFileId!==ref.fileId||(photo.reviewVersion||0)!==ref.version)throw fault('AI_REFERENCE_CHANGED','参考档案已变化，请重新识别');
        }
        for(const ref of [...new Map(comparisonRefs.filter(r=>r.profileId).map(r=>[r.profileId,r])).values()]){
          const profile=await txOne(tx,'ai_results',ref.profileId);
          if(!profile||profile.deletedAt!==null||profile.revision!==ref.profileRevision)throw fault('AI_REFERENCE_CHANGED','猫咪特征档案已变化，请重新识别');
        }
        await tx.collection(tableName('ai_results')).doc(resultId).set({data:{schemaVersion:1,createdAt:db.serverDate(),updatedAt:db.serverDate(),deletedAt:null,ownerUserId:auth.user._id,uploadSessionId:session._id,photoId:null,provider:'qwen',modelVersion:model,requestId:lease,status:'succeeded',isCat:result.isCat,catConfidence:null,coatColors:result.coatColors,patterns:result.patterns,features:result.features,candidates:result.candidates,requiresHumanConfirmation:true,selectedCatId:null,confirmedAt:null,latencyMs:now()-requestStarted,providerLatencyMs:providerMs,preparationLatencyMs:started-requestStarted,errorCode:'',expiresAt,result}});
        await tx.collection(tableName('upload_sessions')).doc(session._id).update({data:{aiLeaseToken:'',aiLeaseUntil:null}});
      });
      leaseReleased=true;
      return {...result,cached:false,timing:{preparationMs:started-requestStarted,imagePreparationMs,queryEmbeddingMs,providerMs,finalizationMs:now()-finalizationStarted,totalMs:now()-requestStarted}};
    } finally {
      // 只释放自己持有的锁；任何错误均不记录原始模型响应、照片、密钥或签名链接。
      try {if(!leaseReleased)await db.runTransaction(async tx=>{const latest=await txOne(tx,'upload_sessions',session._id);if(latest&&latest.aiLeaseToken===lease)await tx.collection(tableName('upload_sessions')).doc(session._id).update({data:{aiLeaseToken:'',aiLeaseUntil:null}});});}catch(_){/* 有效期到达后可重试。 */}
    }
  }
  return {handle};
}
module.exports={createAi};
