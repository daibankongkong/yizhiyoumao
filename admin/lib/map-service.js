const fs = require('node:fs/promises');
const path = require('node:path');
const maps = require('../../cloud-shared/campus-map');
const v = require('../../cloudfunctions/yzym_volunteerGateway/lib/validation');
const { createLocations } = require('../../cloudfunctions/yzym_volunteerGateway/lib/locations');
const { normalize, downloadBounded } = require('../../cloudfunctions/yzym_volunteerGateway/lib/private-image');
const { imagePreview } = require('../../cloudfunctions/yzym_volunteerGateway/lib/image-preview');
const campus = require('../../miniprogram/config/campus-map');
const pointValid = p => !!p && [p.xRatio,p.yRatio].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1);
function metadata(map) { return map ? {id:map._id || map.id,campusId:map.campusId,name:typeof map.name==='string'?map.name:'校园地图',version:map.version,widthPx:map.widthPx,heightPx:map.heightPx} : null; }
// 新图与 16 个地点都只适用于这套坐标。其他版本使用其自身登记的原图。
const { matchesAtlas } = campus;
function sameMap(a,b) {
  return a?._id===b?._id && a?.version===b?.version && a?.fileId===b?.fileId &&
    a?.widthPx===b?.widthPx && a?.heightPx===b?.heightPx;
}
function createMapService(runtime, auth, mode) {
  const locations=createLocations(runtime);
  async function reader() { const a=await auth();runtime.requirePermission(a.user,'location.edit');return a; }
  async function rows(table,filter) {
    const result=[];for(let skip=0;skip<10000;skip+=100){const page=await runtime.collection(table).where(filter).orderBy('_id','asc').skip(skip).limit(100).get();result.push(...page.data);if(page.data.length<100)return result;}
    throw runtime.fault('TOO_MANY_RECORDS','地图档案数量较多，请联系管理员分批整理');
  }
  async function list() {
    await reader();const map=await maps.currentMap(runtime);
    const [cats,current]=await Promise.all([rows('cats',{visibility:'published',deletedAt:null}),rows('cat_locations',{isCurrent:true})]);
    const grouped=new Map();for(const l of current){if(!grouped.has(l.catId))grouped.set(l.catId,[]);grouped.get(l.catId).push(l);}
    const items=cats.map(cat=>{
      const found=grouped.get(cat._id)||[],location=found[0];let point=null,pointState='unmapped';
      if(found.length>1 || (location&&(location.deletedAt!==null||cat.currentLocationId!==location._id)) || (!location&&cat.currentLocationId))pointState='needs_check';
      else if(location&&map&&location.mapId===map._id&&location.campusId===maps.CAMPUS_ID&&location.visibility==='published'&&pointValid(location)){point={xRatio:location.xRatio,yRatio:location.yRatio};pointState='mapped';}
      else if(location?.mapId)pointState='other_map';
      return {id:cat._id,name:cat.name||'待补名字',coatColor:cat.coatColor||'',aliases:Array.isArray(cat.aliases)?cat.aliases.filter(x=>typeof x==='string'):[],status:cat.status,areaName:cat.frequentLocationName||'',profileVersion:cat.profileVersion||0,locationVersion:cat.locationVersion||0,point,pointState};
    });
    const latest=await maps.currentMap(runtime);await reader();
    if(!sameMap(latest,map))throw runtime.fault('MAP_CHANGED','底图已更新，请重新读取地图');
    const dto=metadata(map || (campus.draftEnabled ? campus.draft : null));
    return {map:dto,referenceOnly:!map,mode,items,places:matchesAtlas(dto)?campus.places:[]};
  }
  async function get(id) {
    await reader();const cat=(await runtime.collection('cats').where({_id:v.identifier(id),visibility:'published',deletedAt:null}).limit(1).get()).data[0];
    if(!cat)throw runtime.fault('NOT_FOUND','档案已停止公开或不存在');
    const map=await maps.currentMap(runtime),found=(await runtime.collection('cat_locations').where({catId:cat._id,isCurrent:true}).limit(2).get()).data,location=found[0];
    if(found.length>1 || (location&&(location.deletedAt!==null||cat.currentLocationId!==location._id)) || (!location&&cat.currentLocationId))throw runtime.fault('INVALID_STATE','当前区域记录与档案指针需要核对');
    const version=require('../../cloudfunctions/yzym_volunteerGateway/lib/field-access').createAccess(runtime).version;
    const point=location&&map&&location.mapId===map._id&&location.campusId===maps.CAMPUS_ID&&location.visibility==='published'&&pointValid(location)?{xRatio:location.xRatio,yRatio:location.yRatio}:null;
    const latest=await maps.currentMap(runtime);await reader();if(!sameMap(latest,map))throw runtime.fault('MAP_CHANGED','底图已更新，请重新读取');
    return {id:cat._id,name:cat.name,locationVersion:version(cat.locationVersion),profileVersion:version(cat.profileVersion),areaName:cat.frequentLocationName||'',map:metadata(map),point,updatedAt:runtime.asIso(location?.updatedAt||location?.createdAt)};
  }
  async function image(id,reference) {
    await reader();const map=await maps.currentMap(runtime);let bytes,dimensions;
    if(reference==='1'){
      if(map||!campus.draftEnabled||id!==campus.draft.id)throw runtime.fault('MAP_CHANGED','底图状态已变化，请刷新地图');
      bytes=await fs.readFile(path.join(__dirname,'../../miniprogram/assets/maps/campus-confirmed.jpg'));
      dimensions={width:campus.draft.widthPx,height:campus.draft.heightPx};
    }else{
      if(!map||map._id!==v.identifier(id))throw runtime.fault('MAP_CHANGED','底图已更新，请刷新地图');
      bytes=await (runtime.imageDeps?.download||((file,max)=>downloadBounded(runtime.cloud,file,max)))(map.fileId,8*1024*1024);
      dimensions={width:map.widthPx,height:map.heightPx};
    }
    const clean=normalize(bytes,{maxSizeBytes:8*1024*1024,maxPixels:32000000,maxDimension:8192});
    if(clean.width!==dimensions.width||clean.height!==dimensions.height)throw runtime.fault('MAP_CONFIGURATION_INVALID','底图尺寸与登记记录不一致，请核对后再选点');
    const dto=metadata(map || campus.draft);
    const result={...imagePreview(clean),map:dto,referenceOnly:!map};
    // 矢量底图来自随安装包提供的固定文件，仍走同一授权接口，校验失败不显示任何图层。
    if(matchesAtlas(dto)){
      const atlas=await fs.readFile(path.join(__dirname,'../public/campus-atlas.svg'),'base64').catch(()=>null);
      if(atlas)result.atlasBase64=atlas;
    }
    const latest=await maps.currentMap(runtime);await reader();
    if(!sameMap(latest,map))throw runtime.fault('MAP_CHANGED','底图已更新，请刷新地图');
    return result;
  }
  async function save(payload){return locations.handle({...payload,action:'editLocation'},await reader());}
  return {list,get,image,save};
}
module.exports={createMapService,pointValid,matchesAtlas};
