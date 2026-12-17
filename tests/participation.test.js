const test=require('node:test'), assert=require('node:assert/strict');
const {createGateway}=require('../cloudfunctions/yzym_participation/lib/gateway');
const {createRanking,periodWindow}=require('../cloudfunctions/yzym_participation/lib/ranking');
const policy=require('../cloud-shared/policy');
const {tableName}=require('../cloud-shared/collections');
const identity={userId:'u_test',openid:'openid-test',appid:'appid-test'};
const user={_id:identity.userId,_openid:identity.openid,appId:identity.appid,role:'user',permissions:[],status:'active',deletedAt:null,nickname:'私有昵称',rankingConsent:false};
const auth={identity,user};
const clone=structuredClone;
const safetyFor=nickname=>({provider:'wechat_msg_sec_check_v2',status:'approved',contentHash:require('crypto').createHash('sha256').update(nickname).digest('hex'),traceId:'test-trace',checkedAt:new Date()});
function get(row,path){return path.split('.').reduce((v,k)=>v==null?undefined:v[k],row);}
function op(name,value){return {name,value,and(other){return op('and',[this,other]);}};}
function compare(value,condition){if(condition&&condition.name){switch(condition.name){case 'gte':return value>=condition.value;case 'lt':return value<condition.value;case 'gt':return value>condition.value;case 'in':return condition.value.includes(value);case 'and':return condition.value.every(c=>compare(value,c));}}return value===condition;}
function expression(expr,row){
 if(typeof expr==='string'&&expr.startsWith('$'))return get(row,expr.slice(1));
 if(!expr||!expr.name)return expr;
 const args=expr.value.map(item=>expression(item,row));
 if(expr.name==='eq')return args[0]===args[1];
 if(expr.name==='neq')return args[0]!==args[1];
 if(expr.name==='and')return args.every(Boolean);
 if(expr.name==='or')return args.some(Boolean);
 if(expr.name==='ifNull')return args[0]??args[1];
 throw new Error('Unknown aggregate expression '+expr.name);
}
function matches(row,filter){return Object.entries(filter).every(([key,value])=>key==='$expr'?expression(value,row):compare(get(row,key),value));}
function harness(records={},options={}) {
 const state={users:[clone(user)],...clone(records)};let tail=Promise.resolve(),failCommit=false;
 const queryCalls=[],assetCalls=[];
 function coll(physical,store){const name=physical.slice(5);if(!store[name])store[name]=[];
  function query(filter={},order=[],skip=0,limit=100){return{where:f=>query(f,order,skip,limit),orderBy:(k,d)=>query(filter,order.concat([[k,d]]),skip,limit),skip:n=>query(filter,order,n,limit),limit:n=>query(filter,order,skip,n),async get(){queryCalls.push({name,filter});let data=store[name].filter(r=>matches(r,filter));for(const [k,d]of order.slice().reverse())data.sort((a,b)=>(a[k]>b[k]?1:a[k]<b[k]?-1:0)*(d==='desc'?-1:1));return{data:clone(data.slice(skip,skip+limit))};}};}
  function aggregate(){const stages=[];const builder={};for(const kind of ['match','lookup','unwind','group','sort','limit','count'])builder[kind]=value=>{stages.push([kind,value]);return builder;};builder.end=async()=>{let rows=clone(store[name]);for(const [kind,value]of stages){
   if(kind==='match')rows=rows.filter(r=>matches(r,value));
   if(kind==='lookup')rows=rows.map(r=>({...r,[value.as]:clone((store[value.from.slice(5)]||[]).filter(s=>get(s,value.foreignField)===get(r,value.localField)))}));
   if(kind==='unwind'){const key=value.slice(1);rows=rows.flatMap(r=>(get(r,key)||[]).map(v=>({...r,[key]:v})));}
   if(kind==='group'){const groups=new Map();for(const r of rows){const id=expression(value._id,r);let grouped=groups.get(id);if(!grouped){grouped={_id:id};groups.set(id,grouped);}for(const [field,acc]of Object.entries(value)){if(field==='_id')continue;const v=expression(acc.value,r);if(acc.name==='sum')grouped[field]=(grouped[field]||0)+v;else if(acc.name==='first'&&!(field in grouped))grouped[field]=v;else if(acc.name==='min'&&(!(field in grouped)||v<grouped[field]))grouped[field]=v;}}rows=[...groups.values()];}
   if(kind==='sort')for(const [k,d]of Object.entries(value).reverse())rows.sort((a,b)=>(get(a,k)>get(b,k)?1:get(a,k)<get(b,k)?-1:0)*d);
   if(kind==='limit')rows=rows.slice(0,value);
   if(kind==='count')rows=rows.length?[{[value]:rows.length}]:[];
  }return{list:rows};};return builder;}
  return {...query(),aggregate,async add({data}){if(store[name].some(r=>r._id===data._id))throw new Error('duplicate');store[name].push(clone(data));},doc(id){return{async get(){const r=store[name].find(r=>r._id===id);if(!r)throw {errMsg:'document.get:fail document with _id '+id+' does not exist'};return{data:clone(r)};},async update({data}){const r=store[name].find(r=>r._id===id);assert.ok(r);Object.assign(r,clone(data));}};}};
 }
 const command={gte:v=>op('gte',v),lt:v=>op('lt',v),gt:v=>op('gt',v),in:v=>op('in',v),aggregate:Object.fromEntries(['eq','neq','and','or','ifNull','first','min','sum'].map(name=>[name,v=>op(name,v)]))};
 const db={command,serverDate:()=>new Date(),async runTransaction(fn){const work=tail.then(async()=>{const staged=clone(state),result=await fn({collection:n=>coll(n,staged)});if(failCommit){failCommit=false;throw new Error('commit failure');}Object.keys(state).forEach(k=>delete state[k]);Object.assign(state,staged);return result;});tail=work.catch(()=>{});return work;}};
 const runtime={db,tableName,policy,collection:n=>coll(tableName(n),state),asIso:d=>d instanceof Date?d.toISOString():null,fault:(code,message)=>Object.assign(new Error(message),{businessCode:code}),requirePermission(u,p){if(!policy.can(u,p))throw this.fault('FORBIDDEN','forbidden');},cloud:{async getTempFileURL({fileList}){assetCalls.push(fileList);return{fileList:fileList.map(item=>({fileID:typeof item==='string'?item:item.fileID,status:0,tempFileURL:'https://example.com/public-image.png'}))};}}};
 // Avoid relying on method-bound this when destructured by production.
 runtime.cloud.openapi={security:{async msgSecCheck(payload){assetCalls.push({nicknameCheck:payload});if(options.nicknameCheck)return options.nicknameCheck(payload,state);return{errCode:0,result:{suggest:'pass'},traceId:'test-trace'};}}};
 runtime.requirePermission=(u,p)=>{if(!policy.can(u,p))throw runtime.fault('FORBIDDEN','forbidden');};
 const gateway=createGateway(runtime,options.rankingOverride);
 return{state,runtime,queryCalls,assetCalls,failNextCommit(){failCommit=true;},async call(event,actor=auth){try{return{ok:true,data:await gateway.handle(event,actor)};}catch(error){return{ok:false,code:error.businessCode||'INTERNAL_ERROR'};}}};
}
const application=()=>({action:'applyVolunteer',requestKey:'application_key_001',displayName:'测试申请者',collegeGrade:'测试学院/测试年级',contact:'测试联系方式',availableTime:'周末',directions:['猫咪观察'],introduction:'愿意认真记录',reason:'参与校园观察',contactConsent:true});
const feedback=()=>({action:'submitFeedback',requestKey:'feedback_key_001',category:'suggestion',description:'希望补充使用引导',contact:''});
test('榜单昵称修改增加个人资料版本，避免旧编辑窗口覆盖新昵称',async()=>{const h=harness();const r=await h.call({action:'setRankingProfile',consent:true,nickname:'新榜单昵称'});assert.equal(r.ok,true);assert.equal(h.state.users[0].profileVersion,1);await h.call({action:'setRankingProfile',consent:false});assert.equal(h.state.users[0].profileVersion,1);});
test('志愿者申请固定pending，忽略伪造角色、审核人和授权，不公开联系方式',async()=>{const h=harness();const r=await h.call({...application(),status:'approved',role:'super_volunteer',grantedPermissions:['permission.assign'],ownerUserId:'other'});assert.equal(r.ok,true);assert.equal(r.data.status,'pending');assert.equal(h.state.users[0].role,'user');assert.deepEqual(h.state.users[0].permissions,[]);const a=h.state.volunteer_applications[0];assert.equal(a.ownerUserId,user._id);assert.deepEqual(a.grantedPermissions,[]);assert.equal(a.reviewerUserId,null);assert.equal(a.safetyStatus,'manual_required');assert.ok(!('ownerUserId'in r.data));});
test('申请并发重试只有一条，另一个键不能产生第二条pending，更改幂等内容拒绝',async()=>{const h=harness();const results=await Promise.all([h.call(application()),h.call(application()),h.call(application())]);assert.ok(results.every(r=>r.ok));assert.equal(h.state.volunteer_applications.length,1);assert.equal((await h.call({...application(),requestKey:'application_key_002'})).code,'APPLICATION_PENDING');assert.equal((await h.call({...application(),reason:'更改的内容'})).code,'REQUEST_KEY_REUSED');});
test('申请事务失败不留下记录或用户指针，停用与志愿者账户不能申请',async()=>{const h=harness();h.failNextCommit();assert.equal((await h.call(application())).ok,false);assert.equal((h.state.volunteer_applications||[]).length,0);assert.ok(!h.state.users[0].currentVolunteerApplicationId);h.state.users[0].status='suspended';assert.equal((await h.call(application())).code,'ACCOUNT_UNAVAILABLE');h.state.users[0].status='active';h.state.users[0].role='volunteer';assert.equal((await h.call(application())).code,'ALREADY_VOLUNTEER');});
test('拒绝后的新申请原子切换isCurrent，旧内容仍保留',async()=>{const h=harness();await h.call(application());h.state.volunteer_applications[0].status='rejected';const r=await h.call({...application(),requestKey:'application_key_002'});assert.equal(r.ok,true);assert.deepEqual(h.state.volunteer_applications.map(a=>a.isCurrent),[false,true]);assert.equal(h.state.volunteer_applications[1].status,'pending');});
test('空称呼、未知/重复方向与非法请求编号拒绝写入',async()=>{for(const patch of [{displayName:''},{directions:['支付']},{directions:['猫咪观察','猫咪观察']},{directions:[]},{requestKey:'short'}]){const h=harness();assert.equal((await h.call({...application(),...patch})).code,'INVALID_ARGUMENT');assert.ok(!h.state.users[0].currentVolunteerApplicationId);assert.ok(!h.state.volunteer_applications||!h.state.volunteer_applications.length);}});
test('反馈只属于本人且固定pending，同请求重试不重复，短时间新反馈受限',async()=>{const h=harness();const r=await h.call({...feedback(),ownerUserId:'other',status:'resolved',handlerUserId:'fake',privateImageFileIds:['cloud://private']});assert.equal(r.data.status,'pending');assert.equal(h.state.feedback[0].ownerUserId,user._id);assert.equal(h.state.feedback[0].handlerUserId,null);assert.deepEqual(h.state.feedback[0].privateImageFileIds,[]);assert.equal((await h.call(feedback())).ok,true);assert.equal(h.state.feedback.length,1);assert.equal((await h.call({...feedback(),requestKey:'feedback_key_002'})).code,'TOO_FREQUENT');assert.equal((await h.call({...feedback(),description:'changed'})).code,'REQUEST_KEY_REUSED');});
test('个人参与接口只返回本人当前申请和本人反馈，不泄露处理人字段',async()=>{const h=harness();await h.call(application());await h.call(feedback());h.state.feedback.push({_id:'other',ownerUserId:'other',deletedAt:null,contact:'secret'});h.state.volunteer_applications.push({_id:'other-app',ownerUserId:'other',isCurrent:true,deletedAt:null,contact:'secret'});const r=await h.call({action:'getParticipation',ownerUserId:'other'});assert.ok(!('contact' in r.data.application));assert.equal(r.data.feedback.length,1);assert.ok(!('handlerUserId'in r.data.feedback[0]));assert.ok(!('reviewerUserId'in r.data.application));});
test('自选昵称需要明确同意，权限字段不可更改，撤销同意不再公开昵称',async()=>{const h=harness();const r=await h.call({action:'setRankingProfile',consent:true,nickname:'小橘观察员',role:'super_volunteer',permissions:['permission.assign']});assert.equal(r.ok,true);assert.match(h.state.users[0].publicContributorId,/^contributor_[a-f0-9]{32}$/);assert.equal(h.state.users[0].role,'user');assert.deepEqual(h.state.users[0].permissions,[]);assert.equal((await h.call({action:'setRankingProfile',consent:'true',nickname:'x'})).code,'INVALID_ARGUMENT');await h.call({action:'setRankingProfile',consent:false});assert.equal(h.state.users[0].rankingConsent,false);});
test('公告正文只有已发布且未删除可读，私有图片和发布人永不返回',async()=>{const prefix='cloud://example-env.example-bucket/yzym/';const h=harness({announcements:[{_id:'pub',status:'published',deletedAt:null,title:'通知',body:'纯文本\n<script>不执行</script>',publishedAt:new Date(),publisherUserId:'private',imageFileIds:[prefix+'public/announcements/pub/source/'+ 'a'.repeat(32)+'.png',prefix+'sealed/secret.png','https://attacker.test/x']},{_id:'draft',status:'draft',deletedAt:null},{_id:'deleted',status:'published',deletedAt:new Date()}]});const r=await h.call({action:'announcement',id:'pub'},{identity,user:null});assert.equal(r.ok,true);assert.equal(r.data.images.length,1);assert.deepEqual(h.assetCalls[0],[{fileID:prefix+'public/announcements/pub/source/'+ 'a'.repeat(32)+'.png',maxAge:60}]);assert.ok(!('publisherUserId'in r.data));assert.equal((await h.call({action:'announcement',id:'draft'})).data,null);assert.equal((await h.call({action:'announcement',id:'deleted'})).data,null);assert.equal((await h.call({action:'announcement',id:{$ne:null}})).code,'INVALID_ARGUMENT');});
test('榜单中国时区周一与月初边界准确，不接受用户给定时间范围',()=>{assert.deepEqual(periodWindow('week',new Date('2026-10-04T16:00:00Z')),{start:new Date('2026-10-04T16:00:00Z'),end:new Date('2026-10-11T16:00:00Z')});assert.deepEqual(periodWindow('month',new Date('2026-09-30T16:00:00Z')),{start:new Date('2026-09-30T16:00:00Z'),end:new Date('2026-10-31T16:00:00Z')});});
function rankedFixtures(){const window=periodWindow('month'),when=new Date(window.start.getTime()+1000);const users=[clone(user),{...clone(user),_id:'u_other',nickname:'可公开昵称',nicknameSafety:safetyFor('可公开昵称'),rankingConsent:true,publicContributorId:'contributor_'+'a'.repeat(32)}];const photos=['one','two','three'].map((id,i)=>({_id:id,ownerUserId:i===0?'u_test':'u_other',status:'approved',isValidContribution:true,deletedAt:null}));const events=photos.map(p=>({_id:'photo_'+p._id,photoId:p._id,ownerUserId:p.ownerUserId,eligible:true,deletedAt:null,revokedAt:null,approvedAt:when}));return{users,cat_photos:photos,contribution_events:events};}
test('个人头像单独同意公开，旧客户端保存不撤回头像选择，榜单不返回私有文件编号',async()=>{
 const h=harness();
 assert.equal((await h.call({action:'setRankingProfile',consent:false,avatarConsent:'true'})).code,'INVALID_ARGUMENT');
 const result=await h.call({action:'setRankingProfile',consent:false,avatarConsent:true});
 assert.equal(result.data.avatarConsent,true);assert.equal(h.state.users[0].rankingConsent,false);
 await h.call({action:'setRankingProfile',consent:false});assert.equal(h.state.users[0].rankingAvatarConsent,true);
 const r=rankedFixtures();Object.assign(r.users[1],{rankingConsent:false,rankingAvatarConsent:true,avatarFileId:'private-secret'});
 const ranked=harness(r);const items=(await ranked.call({action:'ranking',period:'month'},{identity,user:null})).data.items;
 assert.equal(items[0].avatarUrl,'');assert.equal(items[0].nickname,'校园观察者');assert.equal(items[0].publicContributorId,'');assert.ok(!JSON.stringify(items).includes('private-secret'));
 await h.call({action:'setRankingProfile',consent:false,avatarConsent:false});assert.equal(h.state.users[0].rankingAvatarConsent,false);
});
test('榜单昵称检查只接受服务端通过结论，异常和review不修改用户，伪造身份无效',async()=>{
 for(const result of [{errCode:0,result:{suggest:'review'},traceId:'trace'},{errCode:87014},{errCode:0},{errCode:0,result:{suggest:'pass'}}]) {
  const h=harness({}, {nicknameCheck:async()=>result}),before=clone(h.state.users);
  assert.equal((await h.call({action:'setRankingProfile',consent:true,nickname:'新昵称',nicknameSafety:safetyFor('新昵称'),openid:'forged'})).ok,false);
  assert.deepEqual(h.state.users,before);
  assert.equal(h.assetCalls[0].nicknameCheck.openid,identity.openid);
 }
 const h=harness();await h.call({action:'setRankingProfile',consent:true,nickname:'新昵称'});
 assert.deepEqual(h.state.users[0].nicknameSafety.contentHash,safetyFor('新昵称').contentHash);
 const calls=h.assetCalls.length;await h.call({action:'setRankingProfile',consent:false});assert.equal(h.assetCalls.length,calls);
});
test('历史昵称和被篡改的审核指纹不公开；通过结论与昵称完全对应才展示',async()=>{
 for(const safety of [undefined,{...safetyFor('不同昵称')},{...safetyFor('可公开昵称'),status:'pending'}]) {
  const records=rankedFixtures();records.users[1].nicknameSafety=safety;const h=harness(records);
  const result=await h.call({action:'ranking',period:'month'},{identity,user:null});
  assert.equal(result.data.items[0].nickname,'校园观察者');assert.equal(result.data.items[0].publicContributorId,'');
  assert.equal(result.data.items[0].validPhotoCount,2);
 }
});
test('昵称检查期间撤权或账号停用，最终事务拒绝保存',async()=>{
 const h=harness({}, {nicknameCheck:async(payload,state)=>{state.users[0].status='suspended';return{errCode:0,result:{suggest:'pass'},traceId:'trace'};}});
 assert.equal((await h.call({action:'setRankingProfile',consent:true,nickname:'新昵称'})).code,'ACCOUNT_UNAVAILABLE');
 assert.equal(h.state.users[0].nickname,'私有昵称');assert.equal(h.state.users[0].rankingConsent,false);
});
test('榜单头像遵守单独同意和上传绑定，签名期间撤回不返回旧头像',async()=>{
 const r=rankedFixtures(),u=r.users[1];
 const file='cloud://example-env.example-bucket/yzym/sealed/u_other/us_avatar/'+'a'.repeat(32)+'.jpg';
 Object.assign(u,{avatarFileId:file,avatarUploadSessionId:'us_avatar',avatarContentHash:'b'.repeat(64),rankingAvatarConsent:false});
 r.upload_sessions=[{_id:'us_avatar',ownerUserId:u._id,purpose:'avatar',deletedAt:null,status:'consumed',consumedByType:'user_profile',consumedById:u._id,sealedFileId:file,contentHash:u.avatarContentHash}];
 const h=harness(r),load=async()=> (await h.call({action:'ranking',period:'month'},{identity,user:null})).data.items[0];
 assert.equal((await load()).avatarUrl,'');
 h.state.users[1].rankingAvatarConsent=true;assert.equal((await load()).avatarUrl,'https://example.com/public-image.png');
 assert.equal(h.assetCalls.at(-1)[0].maxAge,60);
 const sign=h.runtime.cloud.getTempFileURL;h.runtime.cloud.getTempFileURL=async arg=>{h.state.users[1].rankingAvatarConsent=false;return sign(arg);};
 assert.equal((await load()).avatarUrl,'');
 h.state.users[1].rankingAvatarConsent=true;h.state.upload_sessions[0].ownerUserId='wrong';assert.equal((await load()).avatarUrl,'');
});
test('榜单核对照片审核和归属，去重，排除撤销、过期、未通过与停用账号',async()=>{const r=rankedFixtures();r.cat_photos.push({_id:'pending',ownerUserId:'u_test',status:'pending',isValidContribution:true,deletedAt:null});const template=r.contribution_events[0];r.contribution_events.push({...template,_id:'duplicate'}, {...template,_id:'pending',photoId:'pending'}, {...template,_id:'wrong-owner',photoId:'two',ownerUserId:'u_test'}, {...template,_id:'revoked',eligible:false}, {...template,_id:'old',photoId:'old',approvedAt:new Date(0)});const h=harness(r);const result=await h.call({action:'ranking',period:'month',ownerUserId:'u_other',startsAt:'2000-01-01'},{identity,user:null});assert.equal(result.ok,true);assert.deepEqual(result.data.items.map(i=>i.validPhotoCount),[2,1]);assert.equal(result.data.my.rank,2);assert.equal(result.data.my.validPhotoCount,1);assert.equal(result.data.items[0].nickname,'可公开昵称');assert.equal(result.data.items[1].nickname,'校园观察者');assert.ok(!JSON.stringify(result.data).includes('openid-test'));assert.ok(!JSON.stringify(result.data).includes('u_test'));h.state.users[1].status='suspended';assert.equal((await h.call({action:'ranking',period:'month'},{identity,user:null})).data.items.length,1);});
test('同数并列，榜单最多50位，我的准确排名可以在50位之外',async()=>{const r=rankedFixtures();for(let i=0;i<51;i++){const id='user_'+i;r.users.push({...clone(user),_id:id});for(let j=0;j<3;j++){const pid='photo_'+i+'_'+j;r.cat_photos.push({_id:pid,ownerUserId:id,status:'approved',isValidContribution:true,deletedAt:null});r.contribution_events.push({...r.contribution_events[0],_id:'event_'+pid,photoId:pid,ownerUserId:id});}}const h=harness(r);const result=(await h.call({action:'ranking',period:'month'},{identity,user:null})).data;assert.equal(result.items.length,50);assert.ok(result.items.every(i=>i.rank===1&&i.validPhotoCount===3));assert.equal(result.my.rank,53);assert.equal(result.my.validPhotoCount,1);assert.equal((await h.call({action:'ranking',period:{$ne:null}})).code,'INVALID_ARGUMENT');});


test('申请与反馈不要求联系方式或授权，旧客户端传入也不保存，不返回历史联系方式',async()=>{
 const h=harness(),a=application();delete a.contact;delete a.contactConsent;
 assert.equal((await h.call(a)).ok,true);assert.ok(!('contact' in h.state.volunteer_applications[0]));assert.ok(!('contactConsent' in h.state.volunteer_applications[0]));
 const reply=await h.call({...feedback(),contact:'must-not-store'});assert.equal(reply.ok,true);assert.ok(!('contact' in h.state.feedback[0]));
 h.state.volunteer_applications[0].contact='historical';h.state.feedback[0].contact='historical';
 const result=await h.call({action:'getParticipation'});assert.ok(!JSON.stringify(result.data).includes('historical'));
 const old=harness();assert.equal((await old.call(application())).ok,true);assert.ok(!('contact' in old.state.volunteer_applications[0]));
});
test('旧请求去掉联系方式后仍可幂等核对，修改其他字段仍拒绝重复用请求编号',async()=>{
 const h=harness();await h.call(application());
 const row=h.state.volunteer_applications[0];row.contact='historical';row.contactConsent=true;
 const v=require('../cloudfunctions/yzym_participation/lib/validation');const previous={...v.application(row),contact:'historical',contactConsent:true};row.requestFingerprint=v.fingerprint(previous);
 const retry=await h.call(application());assert.equal(retry.ok,true);assert.equal(h.state.volunteer_applications.length,1);assert.ok(!('contact' in retry.data));
 assert.equal((await h.call({...application(),reason:'另一原因'})).code,'REQUEST_KEY_REUSED');
});

test('贡献榜只给已由另一人确认的自审照片计数，兼容历史凭据并按首次通过的周期统计', async () => {
 const r=rankedFixtures(), photo=r.cat_photos[0], claim=r.contribution_events[0];
 photo.reviewerUserId=photo.ownerUserId;
 const h=harness(r);
 const mine=async()=> (await h.call({action:'ranking',period:'month'},{identity,user:null})).data.my.validPhotoCount;
 assert.equal(await mine(),1);
 const storedPhoto=h.state.cat_photos[0], storedClaim=h.state.contribution_events[0];
 const review={contributionReviewStatus:'approved',contributionReviewerUserId:'another',contributionReviewLogId:'log-1',fileHash:'abc'};
 Object.assign(storedPhoto,review);
 assert.equal(await mine(),0);
 Object.assign(storedClaim,review);
 assert.equal(await mine(),1);
 for (const patch of [{contributionReviewStatus:'pending'},{contributionReviewStatus:'rejected'},
   {contributionReviewerUserId:photo.ownerUserId},{contributionReviewerUserId:''},{contributionReviewLogId:''}]) {
   Object.assign(storedPhoto,review,patch); Object.assign(storedClaim,review,patch); assert.equal(await mine(),0);
 }
 Object.assign(storedClaim,review);
 for (const patch of [{contributionReviewLogId:'another-log'},{fileHash:'other'},{duplicateOfPhotoId:'copy'},{status:'withdrawn'}]) {
   Object.assign(storedPhoto,review,patch); assert.equal(await mine(),0); Object.assign(storedPhoto,photo,{duplicateOfPhotoId:null});
 }
 Object.assign(storedPhoto,review);
 storedClaim.approvedAt=new Date(0); storedClaim.contributionReviewedAt=new Date();
 assert.equal(await mine(),0);
});
