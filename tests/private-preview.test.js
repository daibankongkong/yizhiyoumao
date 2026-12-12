const test = require('node:test');
const assert = require('node:assert/strict');
const preview = require('../miniprogram/services/private-preview');
function setup() {
  const calls = [], timers = [];
  const manager = {
    getFileInfo({success}) {success({size:3});},
    readdir({success}) {success({files:['yzym-private-preview-old.png','personal-photo.png','yzym-private-preview-../unsafe']});},
    unlink({filePath,success}) {calls.push(['unlink',filePath]);success({});},
    writeFile({filePath,data,encoding,success}) {calls.push(['write',filePath,data,encoding]);success({});}
  };
  global.wx = {env:{USER_DATA_PATH:'/app-private'},getFileSystemManager:()=>manager,getImageInfo({src,success}){success({path:'/resolved-preview.png'});},previewImage({current,urls,success}) {calls.push(['preview',current,urls]);success({});}};
  const oldTimer = global.setTimeout;
  global.setTimeout = (fn,delay) => {timers.push({fn,delay});};
  return {calls,timers,restore(){global.setTimeout=oldTimer;}};
}
test('本人图片在本地预览，限定清理本程序缓存且两分钟后清理新文件', async () => {
  const h=setup();
  try {
    const localPath = await preview.show({mimeType:'image/png',imageBase64:'YWJj',sizeBytes:3});
    const write=h.calls.find(c=>c[0]==='write');
    assert.match(write[1],/^\/app-private\/yzym-private-preview-[a-zA-Z0-9_-]+\.png$/);
    assert.equal(write[3],'base64');assert.equal(localPath,write[1]);assert.equal(h.timers[0].delay,120000);
    assert.equal(h.calls.filter(c=>c[0]==='unlink').length,1);
    assert.equal(h.calls[0][1],'/app-private/yzym-private-preview-old.png');
    await h.timers[0].fn(); assert.equal(h.calls.at(-1)[1],write[1]);
  } finally {h.restore();}
});
test('拒绝链接、超大内容与不一致长度，预览失败清理已写入文件', async () => {
  const h=setup();
  try {
    for (const image of [{url:'https://long-lived.example'}, {mimeType:'image/png',imageBase64:'YWJj',sizeBytes:4}, {mimeType:'image/png',imageBase64:'YWJj',sizeBytes:2097153}]) await assert.rejects(preview.show(image),/暂时无法查看/);
    assert.equal(h.calls.length,0);
    wx.getImageInfo=({fail})=>fail(new Error('preview failed'));
    await assert.rejects(preview.show({mimeType:'image/png',imageBase64:'YWJj',sizeBytes:3}),/preview failed/);
    assert.equal(h.calls.at(-1)[0],'unlink');assert.equal(h.timers.length,0);
  } finally {h.restore();}
});

test('多张内联预览并存，单独关闭只清理本程序的指定临时照片',async()=>{
 const h=setup();try{const image={mimeType:'image/png',imageBase64:'YWJj',sizeBytes:3};const first=await preview.show(image,{keepExisting:true}),second=await preview.show(image,{keepExisting:true});assert.ok(h.calls.filter(c=>c[0]==='unlink').every(c=>c[1]==='/app-private/yzym-private-preview-old.png'));assert.notEqual(first,second);await preview.remove(first);assert.deepEqual(h.calls.at(-1),['unlink',first]);const count=h.calls.length;await preview.remove('/app-private/personal-photo.png');await preview.remove('/outside/yzym-private-preview-other.png');assert.equal(h.calls.length,count);}finally{h.restore();}
});

test('私有缓存仅复用未过期且存在的本程序临时文件，清理立即失效',async()=>{
 const h=setup();try{
  const image={mimeType:'image/png',imageBase64:'YWJj',sizeBytes:3};
  const first=await preview.show(image,{keepExisting:true});assert.equal(await preview.available(first),true);
  assert.equal(await preview.available('/app-private/personal-photo.png'),false);
  await preview.remove(first);assert.equal(await preview.available(first),false);
  const second=await preview.show(image,{keepExisting:true});await h.timers.at(-1).fn();assert.equal(await preview.available(second),false);
  const third=await preview.show(image,{keepExisting:true});await preview.cleanup();assert.equal(await preview.available(third),false);
 }finally{h.restore();}
});

test('空间超限仅清理遗留预览并重试一次，保留当前照片和其他文件',async()=>{
 const h=setup();try{
  const image={mimeType:'image/png',imageBase64:'YWJj',sizeBytes:3};
  const first=await preview.show(image,{keepExisting:true});
  const manager=wx.getFileSystemManager();let writes=0;
  manager.readdir=({success})=>success({files:[first.split('/').at(-1),'yzym-private-preview-stale.jpg','personal-photo.png']});
  manager.writeFile=({success,fail})=>{writes++;if(writes===1)fail({errMsg:'writeFile:fail the maximum size of the file storage limit is exceeded'});else success({});};
  const start=h.calls.length,second=await preview.show(image,{keepExisting:true});
  assert.equal(writes,2);assert.equal(await preview.available(first),true);assert.equal(await preview.available(second),true);
  assert.ok(h.calls.slice(start).filter(c=>c[0]==='unlink').every(c=>c[1]==='/app-private/yzym-private-preview-stale.jpg'));
 }finally{h.restore();}
});

test('空间持续不足停止重试并返回中文提示，清理失败的半成品',async()=>{
 const h=setup();try{
  const manager=wx.getFileSystemManager();let writes=0;
  manager.writeFile=({fail})=>{writes++;fail({errMsg:'writeFile:fail the maximum size of the file storage limit is exceeded'});};
  await assert.rejects(preview.show({mimeType:'image/png',imageBase64:'YWJj',sizeBytes:3},{keepExisting:true}),e=>e.code==='LOCAL_PHOTO_STORAGE_FULL'&&/缓存空间不足/.test(e.message));
  assert.equal(writes,2);assert.equal(h.calls.at(-1)[0],'unlink');assert.equal(h.timers.length,0);
 }finally{h.restore();}
});
