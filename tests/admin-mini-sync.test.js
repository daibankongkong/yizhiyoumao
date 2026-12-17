const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {PNG}=require('../cloudfunctions/yzym_volunteerGateway/node_modules/pngjs');
const {demoRuntime}=require('../admin/lib/runtime');
const {createService}=require('../admin/lib/service');
const {createServer}=require('../admin/server');

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yzym-admin-sync-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=await demoRuntime(path.join(dir,'demo.json')),r=config.runtime,service=createService(config);
  const update=(table,id,data)=>r.db.runTransaction(tx=>tx.collection(r.tableName(table)).doc(id).update({data}));
  const add=(table,data)=>r.db.runTransaction(tx=>tx.collection(r.tableName(table)).add({data}));
  const observe=(id,extra={})=>add('observations',{_id:id,ownerUserId:config.actorId,catId:'demo_cat_1',observedAt:new Date('2026-11-10'),submittedAt:new Date(),locationName:'教学楼',catState:'normal',description:'仅供本机测试的观察',privatePhotoFileIds:[],publicPhotoFileIds:[],status:'pending',reviewVersion:0,deletedAt:null,...extra});
  async function photo(key,approve=false) {
    const image=new PNG({width:12,height:12});image.data.fill(180);
    for(let i=3;i<image.data.length;i+=4)image.data[i]=255;
    const result=await service.tools.upload({catId:'demo_cat_1',requestKey:key,location:'教学楼',description:'本机照片',discoveredAt:'2026-11-10T01:00:00.000Z',confirmed:true,data:PNG.sync.write(image).toString('base64')});
    if(approve) {
      const preview=await service.tools.review('image',{type:'photos',id:result.id});
      await service.tools.review('decide',{type:'photos',id:result.id,expectedVersion:0,requestKey:'approve_'+key,decision:'approved',safetyConfirmed:true,isValidContribution:false,reason:'演示核验',previewTokens:[preview.previewToken]});
      const cover=await service.tools.coverPreview({id:'demo_cat_1',photoId:result.id,reason:'演示封面'});await service.tools.cover(cover.payload);
    }
    return result;
  }
  return {config,r,service,update,add,observe,photo};
}

test('电脑版自审照片后返回小程序计榜复核状态，重试不重复计分',async t=>{
  const {service,photo,r}=await fixture(t);
  const {id}=await photo('desktop_self_credit');
  const preview=await service.tools.review('image',{type:'photos',id});
  const payload={type:'photos',id,expectedVersion:0,requestKey:'desktop_approve_credit',decision:'approved',
    safetyConfirmed:true,isValidContribution:true,reason:'演示核验',previewTokens:[preview.previewToken]};
  for(let i=0;i<2;i++){
    const receipt=await service.tools.review('decide',payload);
    assert.equal(receipt.status,'approved');
    assert.equal(receipt.contributionReviewStatus,'pending');
  }
  const events=await r.collection('contribution_events').where({photoId:id}).get();
  assert.equal(events.data.length,1);
  assert.equal(events.data[0].eligible,false);
  assert.equal(events.data[0].contributionReviewStatus,'pending');
});

test('桌面审核列表与详情补充实时猫名，名字变化、便利贴与无图记录保持一致',async t=>{
  const {service,update,observe}=await fixture(t);
  await observe('sync_observation');await observe('sync_note',{entryKind:'sticky_note',noteAuthorName:'匿名留言'});
  let queue=await service.tools.review('list',{type:'observations'});
  assert.equal(queue.items.length,2);assert.ok(queue.items.every(r=>r.catName==='示例·橘子' && !r.catLookupFailed && r.imageCount===0));
  assert.equal(queue.items.find(r=>r.id==='sync_note').entryKind,'sticky_note');
  await update('cats','demo_cat_1',{name:'新名字'});
  const detail=await service.tools.review('get',{type:'observations',id:'sync_observation'});assert.equal(detail.catName,'新名字');
  await update('cats','demo_cat_1',{visibility:'withdrawn'});
  queue=await service.tools.review('list',{type:'observations'});assert.equal(queue.items.length,2);assert.ok(queue.items.every(r=>r.catName==='' && !r.catLookupFailed));
});

test('猫名查询失败保留待办并标记失败，撤权后不查询猫名',async t=>{
  const {r,service,observe,update,config}=await fixture(t);await observe('sync_lookup_failure');
  const original=r.collection;let reads=0;
  r.collection=name=>{if(name==='cats'){reads++;throw Error('演示目录故障');}return original(name);};
  const fresh=createService(config),queue=await fresh.tools.review('list',{type:'observations'});
  assert.equal(queue.items.length,1);assert.equal(queue.items[0].catName,'');assert.equal(queue.items[0].catLookupFailed,true);
  await update('users',config.actorId,{role:'volunteer',permissions:['cat.edit']});reads=0;
  await assert.rejects(fresh.tools.review('list',{type:'observations'}),{businessCode:'FORBIDDEN'});assert.equal(reads,0);
});

test('观察审核权限可读取关联公开封面，不需要照片审核权限且不签发投稿凭据',async t=>{
  const {service,photo,observe,update,config}=await fixture(t);const cover=await photo('sync_reference_photo',true);await observe('sync_reference_observation');
  await update('users',config.actorId,{role:'volunteer',permissions:['cat.edit','observation.review']});
  const ref=await service.tools.reviewReference({type:'observations',id:'sync_reference_observation',catId:'demo_cat_2',photoId:'wrong_photo'});
  assert.equal(ref.catId,'demo_cat_1');assert.equal(ref.imageAvailable,true);assert.ok(ref.imageBase64);assert.equal(ref.previewToken,undefined);
  await assert.rejects(service.tools.photoImage(cover.id),{businessCode:'FORBIDDEN'});
  await update('cats','demo_cat_1',{coverPhotoId:null});assert.equal((await service.tools.reviewReference({type:'observations',id:'sync_reference_observation'})).imageAvailable,false);
});

test('参考照不能代替真实投稿附图的核验凭据，人工确认仍是必需项',async t=>{
  const {service,r,photo,observe}=await fixture(t);await photo('sync_public_reference',true);const pending=await photo('sync_pending_attachment');
  const p=(await r.collection('cat_photos').where({_id:pending.id}).get()).data[0];
  await observe('sync_attached_observation',{privatePhotoFileIds:[p.privateFileId]});
  const ref=await service.tools.reviewReference({type:'observations',id:'sync_attached_observation'});
  const payload={type:'observations',id:'sync_attached_observation',decision:'approved',expectedVersion:0,requestKey:'sync_reference_proof_rejected',reason:'演示核验',safetyConfirmed:true,previewTokens:[]};
  await assert.rejects(service.tools.review('decide',payload),{businessCode:'SAFETY_CONFIRMATION_REQUIRED'});
  await assert.rejects(service.tools.review('decide',{...payload,previewTokens:[ref.previewToken]}));
  const image=await service.tools.review('image',{type:'observations',id:'sync_attached_observation'});
  await assert.rejects(service.tools.review('decide',{...payload,safetyConfirmed:false,previewTokens:[image.previewToken]}));
  assert.equal((await service.tools.review('get',{type:'observations',id:'sync_attached_observation'})).status,'pending');
  assert.equal((await service.tools.review('decide',{...payload,previewTokens:[image.previewToken]})).status,'approved');
});

test('下载参考照期间撤回照片、改归属或撤权会拒绝迟到图片',async t=>{
  for(const change of ['withdraw','move','permission']) {
    const {service,r,photo,observe,update,config}=await fixture(t);const p=await photo('sync_race_'+change,true);await observe('sync_race_observation');
    const download=r.imageDeps.download;
    r.imageDeps={download:async(id,max)=>{const bytes=await download(id,max);
      if(change==='permission')await update('users',config.actorId,{role:'volunteer',permissions:['cat.edit']});
      else await update('cat_photos',p.id,change==='withdraw'?{status:'withdrawn'}:{catId:'demo_cat_2'});
      return bytes;
    }};
    const fresh=createService(config);
    await assert.rejects(fresh.tools.reviewReference({type:'observations',id:'sync_race_observation'}),error=>error.businessCode===(change==='permission'?'FORBIDDEN':'IMAGE_CHANGED'));
  }
});

test('桌面相册署名沿用已核验的账号昵称，忽略投稿伪造作者且不泄露私有身份',async t=>{
  const {service,photo,update,config}=await fixture(t);const p=await photo('sync_album_author');
  await update('cat_photos',p.id,{authorName:'伪造昵称'});
  const nickname='已核验的观察者';await update('users',config.actorId,{nickname,nicknameSafety:{provider:'wechat_msg_sec_check_v2',status:'approved',contentHash:crypto.createHash('sha256').update(nickname).digest('hex'),traceId:'local-test-only'}});
  let row=(await service.tools.photos('demo_cat_1')).items[0];assert.equal(row.authorName,nickname);assert.equal(row.ownerUserId,undefined);assert.equal(row.privateFileId,undefined);
  await update('users',config.actorId,{nickname:'未经核验的新昵称'});row=(await service.tools.photos('demo_cat_1')).items[0];assert.equal(row.authorName,'校园观察者');
});

test('参考照 HTTP 路由保留会话及 CSRF 校验，缺少封面时返回明确空态',async t=>{
  const {service,observe}=await fixture(t);await observe('sync_http_observation');
  const server=createServer(service);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const origin='http://127.0.0.1:'+server.address().port,home=await fetch(origin),cookie=home.headers.get('set-cookie').split(';')[0];
  const session=await(await fetch(origin+'/api/session',{headers:{cookie}})).json();
  const options={method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({type:'observations',id:'sync_http_observation'})};
  assert.equal((await fetch(origin+'/api/review-reference',options)).status,403);
  const response=await fetch(origin+'/api/review-reference',{...options,headers:{...options.headers,'x-csrf-token':session.csrf}});
  assert.equal(response.status,200);assert.equal((await response.json()).imageAvailable,false);
});
