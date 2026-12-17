const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {demoRuntime}=require('../admin/lib/runtime');
const {createService}=require('../admin/lib/service');
const {ROOT}=require('../cloud-shared/storage-ledger');
const MAP_ID='example-campus-map';
test('矢量底图只匹配主校区已核准的版本和两档方图尺寸',()=>{
  const {matchesAtlas}=require('../admin/lib/map-service');
  const map={id:MAP_ID,campusId:'main-campus',version:3,widthPx:1254,heightPx:1254};
  assert.equal(matchesAtlas(map),true);
  assert.equal(matchesAtlas({...map,widthPx:900,heightPx:900}),true);
  for(const change of [{id:'other'},{campusId:'other'},{version:4},{heightPx:900},{widthPx:800,heightPx:800}]){
    assert.equal(matchesAtlas({...map,...change}),false);
  }
});
test('授权接口在原图通过校验后才返回同坐标矢量图，换版后不沿用旧图或建筑标注',async t=>{
  const vector=await fs.readFile(path.join(__dirname,'../admin/public/campus-atlas.svg'),'base64');
  for(const registered of [true,false]){
    const {service,runtime}=await fixture(t,registered);
    const list=await service.map.list(),image=await service.map.image(MAP_ID,registered?null:'1');
    assert.deepEqual(image.map,list.map);
    assert.equal(image.referenceOnly,!registered);
    assert.equal(image.atlasBase64,vector);
    assert.ok(image.imageBase64 && image.mimeType==='image/jpeg');
    if(registered){
      await runtime.db.runTransaction(tx=>tx.collection(runtime.tableName('campus_maps')).doc(MAP_ID).update({data:{version:4}}));
      assert.equal((await service.map.image(MAP_ID)).atlasBase64,undefined);
      assert.deepEqual((await service.map.list()).places,[]);
    }
  }
});
test('后台显示图加载失败时仅回退一次，旧后台仍能显示原图，版本不一致不可选点',async()=>{
  const js=await fs.readFile(path.join(__dirname,'../admin/public/map.js'),'utf8');
  const map={id:MAP_ID,campusId:'main-campus',version:3,widthPx:900,heightPx:900};
  const legacy={imageBase64:'jpg',mimeType:'image/jpeg'};
  const result={...legacy,map,referenceOnly:false,atlasBase64:'atlas'};
  async function load(response){
    const image={},nodes={
      mapPlane:{classList:{add(){},remove(){}},prepend(node){node.isConnected=true;}},
      mapImageState:{},retryMapImage:{}
    };
    const context=vm.createContext({
      window:{addEventListener(){}},document:{createElement:()=>image},mayNavigate(){},openEditor(){},
      feature:'map',api:async()=>response,$:id=>nodes[id],escape:String,list:{map,referenceOnly:false}
    });
    vm.runInContext(js,context);
    await vm.runInContext('mapData=list;loadMapImage(0)',context);
    return {image,ready:()=>vm.runInContext('mapImageReady',context),nodes};
  }
  const vector=await load(result);
  assert.equal(vector.image.src,'data:image/svg+xml;base64,atlas');
  Object.assign(vector.image,{naturalWidth:900,naturalHeight:900});
  vector.image.onload();
  assert.equal(vector.ready(),true);
  const fallback=await load(result);
  fallback.image.onerror();
  assert.equal(fallback.image.src,'data:image/jpeg;base64,jpg');
  assert.equal(fallback.ready(),false);
  fallback.image.onload();
  assert.equal(fallback.ready(),true);
  const broken=await load(result);
  broken.image.onerror();
  broken.image.onerror();
  assert.equal(broken.ready(),false);
  assert.match(broken.nodes.mapImageState.innerHTML,/重新读取底图/);
  assert.equal((await load(legacy)).image.src,'data:image/jpeg;base64,jpg');
  const mismatch=await load({...result,map:{...map,version:4}});
  assert.equal(mismatch.image.src,undefined);
  assert.equal(mismatch.ready(),false);
  assert.match(mismatch.nodes.mapImageState.innerHTML,/刷新地图/);
});
async function fixture(t,registered=true){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yzym-map-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const filename=path.join(dir,'data.json'),config=await demoRuntime(filename),service=createService(config);if(registered){const cloudPath='yzym/public/maps/'+MAP_ID+'/confirmed.jpg';await config.runtime.cloud.uploadFile({cloudPath,fileContent:await fs.readFile(path.join(__dirname,'../miniprogram/assets/maps/campus-confirmed.jpg'))});await config.runtime.db.runTransaction(tx=>tx.collection(config.runtime.tableName('campus_maps')).add({data:{_id:MAP_ID,campusId:'main-campus',name:'示例校园底图',version:3,widthPx:900,heightPx:900,fileId:ROOT+cloudPath,visibility:'published',isCurrent:true,deletedAt:null}}));}return {...config,service,filename,cats:(await service.list()).items};}
const event=c=>({id:c.id,expectedVersion:0,expectedProfileVersion:0,areaName:'示例食堂北门',reason:'观察确认区域',eventAt:'2026-01-01T00:00:00.000Z',mapId:MAP_ID,xRatio:.51,yRatio:.56,requestKey:'desktop_map_save_001'});
test('地图仅显示当前底图且与档案指针一致的公开区域，地点文字不推测坐标',async t=>{const {service,runtime,cats}=await fixture(t);assert.equal((await service.map.list()).items.filter(c=>c.point).length,0);await service.map.save(event(cats[0]));let view=await service.map.list();assert.equal(view.items.find(c=>c.id===cats[0].id).point.xRatio,.51);assert.equal(view.items.filter(c=>c.point).length,1);assert.equal(view.places.length,16);const row=(await runtime.collection('cat_locations').where({catId:cats[0].id,isCurrent:true}).get()).data[0];await runtime.db.runTransaction(tx=>tx.collection(runtime.tableName('cat_locations')).doc(row._id).update({data:{mapId:'old_map'}}));view=await service.map.list();assert.equal(view.items.find(c=>c.id===cats[0].id).point,null);assert.equal(view.items.find(c=>c.id===cats[0].id).pointState,'other_map');await runtime.db.runTransaction(tx=>tx.collection(runtime.tableName('cats')).doc(cats[0].id).update({data:{currentLocationId:'wrong_pointer'}}));view=await service.map.list();assert.equal(view.items.find(c=>c.id===cats[0].id).pointState,'needs_check');await assert.rejects(service.map.get(cats[0].id),{businessCode:'INVALID_STATE'});});
test('区域维护同步双版本、时间线及审计，保留原资料且固定请求可重试',async t=>{const {service,runtime,cats,filename}=await fixture(t),c=cats[0],payload=event(c);const first=await service.map.save(payload);assert.equal(first.locationVersion,1);assert.equal(first.profileVersion,1);assert.deepEqual(await service.map.save(payload),first);const detail=await service.map.get(c.id);assert.equal(detail.areaName,payload.areaName);assert.deepEqual(detail.point,{xRatio:.51,yRatio:.56});const cat=await service.get(c.id);assert.equal(cat.coatColor,c.coatColor);assert.equal(cat.frequentLocationName,payload.areaName);await assert.rejects(service.map.save({...payload,reason:'变更内容但重复编号'}),{businessCode:'REQUEST_KEY_REUSED'});await service.map.save({...payload,expectedVersion:1,expectedProfileVersion:1,mapId:null,xRatio:null,yRatio:null,requestKey:'desktop_map_clear_001'});const state=JSON.parse(await fs.readFile(filename));assert.equal(state.cat_locations.filter(l=>l.isCurrent).length,1);assert.equal(state.cat_locations[0].isCurrent,false);assert.equal(state.cat_timeline.length,2);assert.equal(state.review_logs.filter(l=>l.requestAction==='editLocation').length,2);assert.equal((await service.map.get(c.id)).point,null);assert.ok(!state.cats[0].lastSeenAt);});
test('档案编辑并发、旧底图、越界坐标和未来时间均阻止区域保存',async t=>{const {service,runtime,cats}=await fixture(t),c=cats[0],payload=event(c);for(const bad of [{xRatio:1.1},{xRatio:'0.2'},{eventAt:'2099-01-01T00:00:00.000Z'},{mapId:'old_map'}])await assert.rejects(service.map.save({...payload,...bad}));const original=await service.get(c.id);await service.save({id:c.id,expectedVersion:0,cat:{...original,coatColor:'新毛色'},reason:'资料更新',requestKey:'profile_before_map_001'});await assert.rejects(service.map.save(payload),{businessCode:'VERSION_CONFLICT'});assert.equal((await runtime.collection('cat_locations').where({catId:c.id}).get()).data.length,0);});
test('无正式底图仅返回参考图，不能在参考图写坐标；可只维护区域文字',async t=>{const {service,cats}=await fixture(t,false),view=await service.map.list();assert.equal(view.referenceOnly,true);assert.equal(view.map.id,MAP_ID);assert.ok((await service.map.image(MAP_ID,'1')).imageBase64);await assert.rejects(service.map.save(event(cats[0])),{businessCode:'MAP_CHANGED'});await service.map.save({...event(cats[0]),mapId:null,xRatio:null,yRatio:null});assert.equal((await service.map.get(cats[0].id)).point,null);});
test('底图字节与登记尺寸不符、切版或撤权时不泄露图像或区域资料',async t=>{const {service,runtime,cats,actorId}=await fixture(t);const img=await service.map.image(MAP_ID);assert.ok(img.imageBase64);assert.ok(!JSON.stringify(await service.map.list()).includes('cloud://'));await runtime.db.runTransaction(tx=>tx.collection(runtime.tableName('campus_maps')).doc(MAP_ID).update({data:{widthPx:1000}}));await assert.rejects(service.map.image(MAP_ID),{businessCode:'MAP_CONFIGURATION_INVALID'});await runtime.db.runTransaction(tx=>tx.collection(runtime.tableName('users')).doc(actorId).update({data:{role:'user'}}));await assert.rejects(service.map.list(),{businessCode:'FORBIDDEN'});await assert.rejects(service.map.get(cats[0].id),{businessCode:'FORBIDDEN'});await assert.rejects(service.map.save(event(cats[0])),{businessCode:'FORBIDDEN'});});
