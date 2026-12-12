const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const mp = path.join(root, 'miniprogram');
for (const filename of ['food-campaign.js', 'food-campaign-data.js']) {
  for (const name of ['yzym_publicData', 'yzym_volunteerGateway']) {
    if (!fs.readFileSync(path.join(root, 'cloud-shared', filename)).equals(fs.readFileSync(path.join(root, 'cloudfunctions', name, 'lib', filename)))) throw new Error('活动共享模块未同步：' + name + '/' + filename);
  }
}
if (!fs.readFileSync(path.join(root, 'cloud-shared/food-campaign-data.js')).equals(fs.readFileSync(path.join(mp, 'utils/food-campaign-data.js')))) throw new Error('活动客户端校验未同步');
let checks = 0;
function assert(ok, message) { if (!ok) throw new Error(message); checks++; }
const ignoredDirectories = new Set(['node_modules', '.git', '.local', 'output', 'verification']);
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return ignoredDirectories.has(entry.name) ? [] : walk(file);
    return entry.isFile() ? [file] : [];
  });
}
const sourceDirectories = new Set(['admin', 'cloud-shared', 'cloudfunctions', 'database', 'miniprogram', 'scripts', 'tests']);
const files = fs.readdirSync(root, { withFileTypes: true }).flatMap(entry => {
  const file = path.join(root, entry.name);
  if (entry.isDirectory() && sourceDirectories.has(entry.name)) return walk(file);
  return entry.isFile() ? [file] : [];
});
for (const file of files) {
  if (file.endsWith('.json')) { JSON.parse(fs.readFileSync(file,'utf8')); checks++; }
  if (file.endsWith('.js')) {
    const result = spawnSync(process.execPath,['--check',file],{encoding:'utf8'});
    assert(result.status === 0,'语法错误：'+file+'\n'+result.stderr);
    for (const m of fs.readFileSync(file,'utf8').matchAll(/require\(['"](\.[^'"]+)['"]\)/g)) {
      const target = path.resolve(path.dirname(file),m[1]);
      assert(fs.existsSync(target)||fs.existsSync(target+'.js')||fs.existsSync(path.join(target,'index.js')),'模块缺失：'+file+' → '+m[1]);
    }
  }
}
const app = JSON.parse(fs.readFileSync(path.join(mp,'app.json'),'utf8'));
// 与开发者工具 IMAGE_AND_AUDIO_LIMIT 一致：统计全部资源之和，而非单文件。
const mediaExtensions = new Set(['.jpg','.jpeg','.png','.svg','.webp','.gif','.flac','.m4a','.ogg','.ape','.amr','.wma','.wav','.mp3','.mp4','.aac','.aiff','.caf']);
const mediaFiles = walk(mp).filter(file => mediaExtensions.has(path.extname(file).toLowerCase()));
const mediaBytes = mediaFiles.reduce((sum,file) => sum + fs.statSync(file).size,0);
assert(mediaBytes < 200 * 1024,'图片和音频资源合计超过 200 KB：'+(mediaBytes / 1024).toFixed(1)+' KB。请压缩资源，原图放在 miniprogram 外。');
const draftMap = require('../miniprogram/config/campus-map').draft;
assert(fs.existsSync(path.join(mp,draftMap.imageUrl)),'校园校对底图缺失：'+draftMap.imageUrl);
console.log('图片和音频资源：'+mediaFiles.length+' 个，合计 '+(mediaBytes / 1024).toFixed(1)+' / 200 KB。');
assert(new Set(app.pages).size === app.pages.length,'路由重复');
assert(app.tabBar.list.map(t=>t.text).join('|') === '首页|地图|公告|我的','底部导航不符合要求');
assert(Object.values(require('../miniprogram/config/routes')).every(r=>app.pages.includes(r.slice(1))),'路由未登记');
for (const route of app.pages) {
  for (const ext of ['.js','.json','.wxml','.wxss']) assert(fs.existsSync(path.join(mp,route+ext)),'页面文件缺失：'+route+ext);
  const config = JSON.parse(fs.readFileSync(path.join(mp,route+'.json'),'utf8'));
  for (const target of Object.values(config.usingComponents||{})) {
    for (const ext of ['.js','.json','.wxml','.wxss']) assert(fs.existsSync(path.join(mp,target+ext)),'组件缺失：'+target+ext);
    assert(JSON.parse(fs.readFileSync(path.join(mp,target+'.json'),'utf8')).component === true,'组件配置错误：'+target);
  }
}
for (const tab of app.tabBar.list) {
  assert(app.pages.includes(tab.pagePath),'tab 未登记');
  for (const icon of [tab.iconPath,tab.selectedIconPath]) {
    const buf=fs.readFileSync(path.join(mp,icon));
    assert(buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && buf.length<40960,'图标格式或大小错误');
  }
}
for (const file of files.filter(f=>f.endsWith('.wxml'))) {
  const text=fs.readFileSync(file,'utf8');
  for (const m of text.matchAll(/src="(\/assets\/[^"{]+)"/g)) assert(fs.existsSync(path.join(mp,m[1])),'资源缺失：'+m[1]);
  let script=fs.readFileSync(file.replace('.wxml','.js'),'utf8');
  if (script.includes('../../utils/field-page')) script+='\n'+fs.readFileSync(path.join(mp,'utils/field-page.js'),'utf8');
  if (script.includes('../../utils/review-detail-page')) script+='\n'+fs.readFileSync(path.join(mp,'utils/review-detail-page.js'),'utf8');
  if (script.includes('../../utils/my-records-page')) script+='\n'+fs.readFileSync(path.join(mp,'utils/my-records-page.js'),'utf8');
  if (script.includes('../../utils/page-experience')) script+='\n'+fs.readFileSync(path.join(mp,'utils/draft-page.js'),'utf8');
  if (script.includes('../../utils/page-experience')) script+='\n'+fs.readFileSync(path.join(mp,'utils/submission-retry.js'),'utf8');
  if (script.includes('../../utils/page-experience')) script+='\n'+fs.readFileSync(path.join(mp,'utils/submission-attempt.js'),'utf8');
  if (script.includes('../../utils/submission-availability')) script+='\n'+fs.readFileSync(path.join(mp,'utils/submission-availability.js'),'utf8');
  for (const m of text.matchAll(/\b(?:bind:[a-z]+|bindtap|bindinput|bindchange|catchtap)="([a-zA-Z_$][\w$]*)"/g)) assert(new RegExp('\\b'+m[1]+'\\s*(?:\\(|=\\s*(?:async\\s+)?function\\s*\\()').test(script),'事件缺失：'+file+' → '+m[1]);
}
const schema=JSON.parse(fs.readFileSync(path.join(root,'database/schema.json'),'utf8'));
for (const name of ['yzym_volunteerGateway','yzym_submissions']) assert(fs.readFileSync(path.join(root,'cloud-shared/storage-ledger.js'),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions',name,'lib/storage-ledger.js'),'utf8'),'存储登记共享文件未同步');
const names=JSON.parse(fs.readFileSync(path.join(root,'database/collections.json'),'utf8'));
assert(schema.collections.map(c=>c.name).join('|')===names.join('|'),'集合清单不一致');
assert(['users','cats','cat_photos','observations','announcements','cat_locations','cat_timeline','new_cat_reports','ai_results','volunteer_applications'].every(n=>names.includes(n)),'缺少要求集合');
for (const c of schema.collections) {
  assert(c.clientRules.read===false && c.clientRules.write===false,'集合客户端权限未关闭');
  assert(c.fields.every(f=>f.name&&f.type&&f.description),'字段说明不全');
  assert(new Set(c.fields.map(f=>f.name)).size===c.fields.length,'字段重复：'+c.name);
}
for (const name of Object.values(require('../miniprogram/config/cloud-functions'))) for (const file of ['runtime.js','policy.js','collections.js','storage-config.js']) assert(fs.readFileSync(path.join(root,'cloud-shared',file),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions',name,'lib',file),'utf8'),'共享文件未同步');
for (const name of ['yzym_volunteerGateway','yzym_publicData','yzym_submissions']) assert(fs.readFileSync(path.join(root,'cloud-shared/campus-map.js'),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions',name,'lib/campus-map.js'),'utf8'),'地图共享文件未同步');
for (const name of ['yzym_volunteerGateway', 'yzym_publicData', 'yzym_submissions']) assert(fs.readFileSync(path.join(root,'cloud-shared/submission-settings.js'),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions',name,'lib/submission-settings.js'),'utf8'),'投稿开关共享文件未同步');
for (const name of ['yzym_participation','yzym_submissions']) {
  assert(fs.readFileSync(path.join(root,'cloud-shared/nickname-safety.js'),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions',name,'lib/nickname-safety.js'),'utf8'),'昵称安全共享文件未同步');
  assert(JSON.parse(fs.readFileSync(path.join(root,'cloudfunctions',name,'config.json'),'utf8')).permissions.openapi.includes('security.msgSecCheck'),'昵称安全云调用权限未声明');
}
assert(fs.readFileSync(path.join(root,'cloud-shared/nickname-safety.js'),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions/yzym_publicData/lib/nickname-safety.js'),'utf8'),'公开记录昵称安全共享文件未同步');
for (const name of ['yzym_publicData','yzym_participation','yzym_volunteerGateway']) assert(fs.readFileSync(path.join(root,'cloud-shared/announcement-images.js'),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions',name,'lib/announcement-images.js'),'utf8'),'公告图片共享文件未同步');
for (const name of ['yzym_submissions','yzym_volunteerGateway','yzym_notifications']) {
  for (const file of ['notification-config.js','notification-data.js','notification-queue.js']) assert(fs.readFileSync(path.join(root,'cloud-shared',file),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions',name,'lib',file),'utf8'),'订阅消息共享文件未同步：'+file);
  assert(JSON.parse(fs.readFileSync(path.join(root,'cloudfunctions',name,'config.json'),'utf8')).permissions.openapi.includes('subscribeMessage.send'),'订阅消息云调用权限未声明');
}
assert(fs.readFileSync(path.join(root,'cloud-shared/notification-subscriptions.js'),'utf8')===fs.readFileSync(path.join(root,'cloudfunctions/yzym_notifications/lib/notification-subscriptions.js'),'utf8'),'订阅登记共享文件未同步');
for (const name of ['yzym_submissions', 'yzym_volunteerGateway']) assert(fs.readFileSync(path.join(root, 'cloud-shared/discovery-point.js'),'utf8') === fs.readFileSync(path.join(root,'cloudfunctions',name,'lib/discovery-point.js'),'utf8'), '投稿地图标记共享文件未同步');
console.log('静态检查通过：'+app.pages.length+' 个页面、'+schema.collections.length+' 个集合、'+checks+' 项检查。');
