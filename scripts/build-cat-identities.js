#!/usr/bin/env node
// 仅使用本机已配置凭据；不会打印密钥、原始照片或模型响应。
const fs=require('node:fs/promises'),path=require('node:path');
async function main(){
  const args=process.argv.slice(2),command=args[0]||'report',valid=['report','build','activate','deactivate'];
  if(!valid.includes(command))throw Error('用法：node scripts/build-cat-identities.js report|build [--cat 名称或ID] [--limit 数量] [--force]|activate|deactivate');
  const config=await require('../admin/lib/cloud-config').loadCloudConfig();if(config.ADMIN_MODE!=='cloud')throw Error('请先配置正式云端后台');
  const connection=require('../admin/lib/runtime').cloudRuntime(config),settings=await require('../admin/lib/qwen-config').load();
  const service=require('../admin/lib/identity-profiles').createIdentityProfiles(connection.runtime,connection.actorId,settings);
  const arg=name=>{const i=args.indexOf(name);return i<0?null:args[i+1];};
  if(command==='build'){
    const rows=await service.inventory(),target=arg('--cat');
    let selected=rows.filter(r=>!target||r.cat._id===target||r.cat.name===target);
    if(target&&!selected.length)throw Error('没有找到对应公开猫咪档案');
    const rawLimit=arg('--limit');if(rawLimit!==null){const n=Number(rawLimit);if(!Number.isInteger(n)||n<1)throw Error('limit需为正整数');selected=selected.slice(0,n);}
    let failed=0;
    for(const row of selected){
      try{const result=await service.build(row.cat._id,{force:args.includes('--force'),recheckConflicts:args.includes('--recheck-conflicts'),onProgress:p=>console.log(JSON.stringify({event:'progress',name:p.name,done:p.done,total:p.total}))});console.log(JSON.stringify({event:'built',name:result.name,cached:result.cached,...result.summary,traits:undefined}));}
      catch(e){failed++;console.error(JSON.stringify({event:'failed',name:row.cat.name,code:e.businessCode||'INTERNAL_ERROR',message:e.businessCode?e.message:'建档未完成'}));if(['AI_AUTH_ERROR','AI_NOT_CONFIGURED'].includes(e.businessCode))break;}
    }
    if(failed)process.exitCode=1;
  }
  if(command==='activate'||command==='deactivate')console.log(JSON.stringify(await service.activate(command==='activate')));
  const rows=await service.report(),dir=path.resolve(__dirname,'../verification/ai-profiles-2026-11-15');await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'catalog-report.json'),JSON.stringify({generatedAt:new Date().toISOString(),models:{build:'qwen3.8-max',embedding:'qwen3-vl-embedding',recognition:'qwen3.8-flash'},cats:rows},null,2));
  const label={ready:'参考较完整',needs_photos:'需补照片',needs_review:'需核对照片归属',not_built:'尚未建档'};
  const escape=s=>String(s).replace(/[|\n\r]/g,' ');
  const table=['# 猫咪识别档案与补图清单','','特征由模型提取，尚未进行人工身份准确率验收。新增或审核变化后可按猫咪单独更新。','','| 猫咪 | 已审核照片 | 清晰参考 | 状态 | 待补充 / 待核对 |','|---|---:|---:|---|---|',...rows.map(r=>'| '+[r.name,r.photoCount,r.usablePhotoCount,(r.needsUpdate?'待更新 · ':'')+label[r.status],[...r.missing,...r.conflictReasons].join('；')||'暂无'].map(escape).join(' | ')+' |'),''];
  for(const r of rows){table.push('## '+escape(r.name),'',...r.traits.map(t=>'- '+escape(t.description)+'（来源照片：'+t.photoId+'）'),'');}
  await fs.writeFile(path.join(dir,'补图清单.md'),table.join('\n'));
  console.log(JSON.stringify({event:'report',catCount:rows.length,photoCount:rows.reduce((n,r)=>n+r.photoCount,0),built:rows.filter(r=>r.status!=='not_built').length,needsPhotos:rows.filter(r=>r.status==='needs_photos').length,needsReview:rows.filter(r=>r.status==='needs_review').length,needsUpdate:rows.filter(r=>r.needsUpdate).length,report:path.join(dir,'补图清单.md')}));
}
if(require.main===module)main().catch(e=>{console.error(JSON.stringify({code:e.businessCode||'LOCAL_ERROR',message:e.businessCode?e.message:'操作未完成，请检查本机配置或命令参数'}));process.exitCode=1;});
module.exports={main};
