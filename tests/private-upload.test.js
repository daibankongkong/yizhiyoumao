const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../miniprogram/services/cloud');
const uploader = require('../miniprogram/services/private-upload');

function mockWx() {
  let uploads = 0;
  global.wx = {
    getImageInfo: ({success}) => success({ type: 'jpeg', width: 800, height: 600 }),
    getFileSystemManager: () => ({getFileInfo: ({success}) => success({size: 1024})}),
    cloud: { uploadFile: ({success}) => { uploads++; success({fileID:'cloud://test/yzym/pending/session.jpg'}); return {onProgressUpdate(){}}; } }
  };
  return () => uploads;
}
test('上传未配置时不调用云存储', async () => {
  const uploaded = mockWx();
  const old = service.call;
  service.call = async () => ({uploadsEnabled:false});
  try { await assert.rejects(uploader.upload({filePath:'photo.jpg'}), {code:'UPLOAD_NOT_READY'}); assert.equal(uploaded(),0); }
  finally { service.call = old; }
});
test('拒绝把照片上传至云端返回的封存或旧目录', async () => {
  const uploaded = mockWx();
  const old = service.call;
  service.call = async (_, args) => args.action==='capabilities' ? {uploadsEnabled:true} : {uploadSessionId:'session',cloudPath:'yzym/sealed/session.jpg'};
  try { await assert.rejects(uploader.upload({filePath:'photo.jpg'}), {code:'INVALID_UPLOAD_SESSION'}); assert.equal(uploaded(),0); }
  finally { service.call = old; }
});
test('封存校验失败不会把上传当成提交成功', async () => {
  const uploaded = mockWx();
  const old = service.call;
  service.call = async (_, args) => {
    if(args.action==='capabilities') return {uploadsEnabled:true};
    if(args.action==='createUpload') return {uploadSessionId:'session',cloudPath:'yzym/pending/session.jpg'};
    throw Object.assign(new Error('图片无效'),{code:'INVALID_IMAGE'});
  };
  try { await assert.rejects(uploader.upload({filePath:'photo.jpg',purpose:'cat_photo',requestKey:'test'}), {code:'INVALID_IMAGE'}); assert.equal(uploaded(),1); }
  finally { service.call = old; }
});
test('压缩失败明确拒绝超过上限的照片', async () => {
  mockWx();
  wx.getFileSystemManager = () => ({getFileInfo:({success})=>success({size:3*1024*1024})});
  let attempts=0;
  wx.compressImage=({success})=>{attempts++;success({tempFilePath:'compressed.jpg'});};
  await assert.rejects(uploader.prepare('photo.jpg',2*1024*1024),{code:'IMAGE_TOO_LARGE'});
  assert.equal(attempts,3);
});

test('像素总量较小的超长照片也先压缩至服务端尺寸范围', async () => {
  mockWx();
  wx.getImageInfo = ({src, success}) => success({type:'jpeg', width:src === 'wide.jpg' ? 5000 : 2400, height:100});
  let attempts = 0;
  wx.compressImage = ({compressedWidth, success}) => { attempts++; assert.equal(compressedWidth,2400); success({tempFilePath:'compressed.jpg'}); };
  const result = await uploader.prepare('wide.jpg');
  assert.equal(result.filePath,'compressed.jpg'); assert.equal(attempts,1);
});

test('上传百分比来自真实传输，100%后仍等待云端处理完成，忽略回退及迟到回调',async()=>{
 mockWx();const old=service.call,stages=[],percentages=[];let finish,progress;
 const confirmation=new Promise(resolve=>{finish=resolve;});
 service.call=async(_,args)=>args.action==='capabilities'?{uploadsEnabled:true}:args.action==='createUpload'?{uploadSessionId:'session',cloudPath:'yzym/pending/session.upload'}:confirmation;
 wx.cloud.uploadFile=({success})=>({onProgressUpdate(fn){progress=fn;fn({progress:43.7});fn({progress:12});fn({progress:NaN});fn({progress:110});success({fileID:'private-file'});}});
 try{
  let done=false;const uploading=uploader.upload({filePath:'photo.jpg',onStage:s=>stages.push(s),onProgress:p=>percentages.push(p)}).then(r=>{done=true;return r;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(stages,['checking','preparing','creating','uploading','processing']);assert.deepEqual(percentages,[0,43,100]);assert.equal(done,false);
  progress({progress:100});assert.equal(percentages.length,3);finish({});
  assert.equal((await uploading).uploadSessionId,'session');assert.equal(stages.at(-1),'complete');
 }finally{service.call=old;}
});
test('云端处理失败不发完成状态，进度观察器故障不能中断实际上传',async()=>{
 mockWx();const old=service.call,stages=[];
 service.call=async(_,args)=>{if(args.action==='capabilities')return {uploadsEnabled:true};if(args.action==='createUpload')return {uploadSessionId:'session',cloudPath:'yzym/pending/session.upload'};throw new Error('处理失败');};
 try{await assert.rejects(uploader.upload({filePath:'photo.jpg',onStage:s=>{stages.push(s);if(s==='preparing')throw new Error('界面已离开');},onProgress:()=>{throw new Error('界面已离开');}}),/处理失败/);assert.equal(stages.at(-1),'processing');assert.ok(!stages.includes('complete'));}finally{service.call=old;}
});

test('手机压缩质量下降仍过大时继续缩小尺寸，按实际文件大小验收', async () => {
  mockWx();
  const dimensions = { 'original.jpg': [4000, 3000], '2400.jpg': [2400, 1800], '1800.jpg': [1800, 1350] };
  wx.getImageInfo = ({src, success}) => success({type:'jpeg', width:dimensions[src][0], height:dimensions[src][1]});
  wx.getFileSystemManager = () => ({getFileInfo:({filePath, success}) => success({size:filePath === '1800.jpg' ? 900000 : 3000000})});
  const widths = [];
  wx.compressImage = ({compressedWidth, success}) => { widths.push(compressedWidth); success({tempFilePath:`${compressedWidth}.jpg`}); };
  const result = await uploader.prepare('original.jpg');
  assert.equal(result.filePath, '1800.jpg'); assert.deepEqual(widths, [2400, 1800]);
});
