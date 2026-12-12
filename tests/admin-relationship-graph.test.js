const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const graph=require('../admin/public/relationship-graph');
const {demoRuntime}=require('../admin/lib/runtime'),{createService}=require('../admin/lib/service');
const cats=Array.from({length:6},(_,i)=>({id:'cat_'+i,name:'猫'+i,location:i<3?'食堂':'操场',coatColor:'白'}));
const edge=(from,to,type='partner',certainty='confirmed')=>({id:from+to+type,from,to,type,certainty});
test('单猫默认选关系最多者，筛选不丢失另一端，超过60只保留焦点和完整列表',()=>{
  const edges=[edge('cat_0','cat_1'),edge('cat_0','cat_2'),edge('cat_2','cat_3')];
  const selected=graph.select({cats,edges});assert.equal(selected.focus,'cat_0');assert.equal(selected.edges.length,2);assert.equal(graph.select({cats,edges},{mode:'ego',focus:'cat_0',query:'不存在的名字'}).graphCats.length,0);
  const filtered=graph.select({cats,edges},{mode:'overview',location:'操场',isolated:false});assert.deepEqual(filtered.cats.map(c=>c.id),['cat_2','cat_3']);
  const many=Array.from({length:80},(_,i)=>({id:'x'+i,name:'示例'+i})),all=many.slice(0,79).map(c=>edge('x79',c.id));
  const limited=graph.select({cats:many,edges:all},{mode:'ego',focus:'x79'});assert.equal(limited.graphCats.length,60);assert.equal(limited.graphCats[0].id,'x79');assert.equal(limited.edges.length,79);
});
test('家族树保留多代亲属，可显示关联伙伴，待确认父母不决定代际位置',()=>{
  const edges=[edge('cat_0','cat_1','mother'),edge('cat_1','cat_2','father'),edge('cat_2','cat_3','mother','suspected'),edge('cat_2','cat_4','partner')];
  const family=graph.select({cats,edges},{mode:'family',focus:'cat_2'});assert.equal(family.edges.length,3);assert.equal(family.cats.some(c=>c.id==='cat_0'),true);assert.equal(family.cats.some(c=>c.id==='cat_4'),false);
  const social=graph.select({cats,edges},{mode:'family',focus:'cat_2',social:true});assert.equal(social.cats.some(c=>c.id==='cat_4'),true);
  const {positions}=graph.layout(family.graphCats,family.graphEdges,{mode:'family'});assert.ok(positions.get('cat_0').y<positions.get('cat_1').y);assert.ok(positions.get('cat_1').y<positions.get('cat_2').y);assert.equal(positions.get('cat_3').y,positions.get('cat_0').y);
});
test('多条关系有独立曲线，布局只改位置，不修改关系记录',()=>{
  const edges=[edge('cat_0','cat_1','partner'),edge('cat_0','cat_1','avoid')],before=JSON.stringify(edges),layout=graph.layout(cats,edges,{mode:'ego',focus:'cat_0'});
  const a=graph.curve(edges[0],layout.positions,0,2),b=graph.curve(edges[1],layout.positions,1,2);assert.notEqual(a.path,b.path);assert.notEqual(a.x+':'+a.y,b.x+':'+b.y);assert.equal(JSON.stringify(edges),before);
  for(const point of layout.positions.values()){assert.ok(point.x>=0&&point.x<=layout.width);assert.ok(point.y>=0&&point.y<=layout.height);}
});
test('关系日期校验、服务器记录人、原请求重试与旧记录兼容',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'yzym-rel-upgrade-'));t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const config=await demoRuntime(path.join(folder,'data.json')),service=createService(config),[a,b]=(await service.relationships.list()).cats;
  const payload={operation:'save',from:a.id,to:b.id,type:'partner',certainty:'suspected',evidence:'演示观察事实',reason:'补充观察依据',expectedVersion:0,requestKey:'relationship_metadata_001',safetyConfirmed:true,observedOn:'2026-01-01',recordedByName:'伪造记录人'};
  for(const observedOn of ['2026-02-30','2100-01-01','2026-1-1'])await assert.rejects(service.relationships.save({...payload,observedOn}),{businessCode:'INVALID_ARGUMENT'});
  const result=await service.relationships.save(payload);assert.deepEqual(await service.relationships.save(payload),result);
  let state=await service.relationships.list(),saved=state.edges[0];assert.equal(saved.observedOn,'2026-01-01');assert.equal(saved.recordedByName,'演示管理员');assert.ok(saved.recordedAt);assert.equal(state.photoAccess,true);assert.equal(state.cats[0].coverPhotoId,null);
  const updated={...payload,id:saved.id,expectedVersion:1,requestKey:'relationship_metadata_002',evidence:'补充第二次观察'};delete updated.observedOn;
  await service.relationships.save(updated);state=await service.relationships.list();assert.equal(state.edges[0].recordedAt,saved.recordedAt);assert.equal(state.edges[0].observedOn,'2026-01-01');assert.equal(state.edges[0].updatedByName,'演示管理员');
  await config.runtime.db.runTransaction(tx=>tx.collection(config.runtime.tableName('users')).doc(config.actorId).update({data:{role:'volunteer',permissions:['cat.edit']}}));
  state=await service.relationships.list();assert.equal(state.photoAccess,false);assert.equal(state.auditAccess,false);
});
