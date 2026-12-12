#!/usr/bin/env node
const readline=require('node:readline/promises'),{spawn}=require('node:child_process'),path=require('node:path');
async function main(){
 const config=await require('./lib/cloud-config').loadCloudConfig();if(config.ADMIN_MODE!=='cloud')throw Error('请先配置正式云端后台');
 const {runtime,actorId}=require('./lib/runtime').cloudRuntime(config),settings=await require('./lib/qwen-config').load();
 const service=require('./lib/identity-profiles').createIdentityProfiles(runtime,actorId,settings),rows=await service.report();
 console.log('\n猫咪识别档案 · 更新特征\n');
 rows.forEach((r,i)=>console.log(String(i+1).padStart(2)+'  '+r.name+'  '+r.photoCount+'张照片  '+(r.needsUpdate?'待更新':r.status==='needs_review'?'照片归属待核对':r.status==='needs_photos'?'待补图':'已建档')));
 console.log('\n更新会将所选猫咪新增或变更的已审核公开照片发送给千问。已有有效特征会复用，不会修改猫咪身份或审核结果。');
 const rl=readline.createInterface({input:process.stdin,output:process.stdout});
 const answer=(await rl.question('输入猫咪编号单独更新；输入 all 更新全部变化；直接回车退出：')).trim();rl.close();if(!answer)return;
 const index=Number(answer)-1;if(answer!=='all'&&(!Number.isInteger(index)||!rows[index]))throw Error('编号无效，未开始更新');
 const args=[path.join(__dirname,'../scripts/build-cat-identities.js'),'build',...(answer==='all'?[]:['--cat',rows[index].catId])];
 await new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{cwd:path.join(__dirname,'..'),stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code?reject(Error('部分档案未完成，请查看上方原因；成功部分已保存，可再次运行')):resolve());});
 console.log('\n补图清单：'+path.resolve(__dirname,'../verification/ai-profiles-2026-11-15/补图清单.md'));
}
main().catch(e=>{console.error(e.businessCode?e.message:'更新未完成，请检查本机配置或输入编号');process.exitCode=1;});
