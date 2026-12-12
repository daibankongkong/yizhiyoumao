const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const name of ['yzym_publicData', 'yzym_volunteerGateway']) {
  for (const filename of ['food-campaign.js', 'food-campaign-data.js']) fs.copyFileSync(path.join(root, 'cloud-shared', filename), path.join(root, 'cloudfunctions', name, 'lib', filename));
}
fs.copyFileSync(path.join(root, 'cloud-shared/food-campaign-data.js'), path.join(root, 'miniprogram/utils/food-campaign-data.js'));
for (const name of ['yzym_volunteerGateway', 'yzym_submissions']) fs.copyFileSync(path.join(root, 'cloud-shared/image-preview.js'), path.join(root, 'cloudfunctions', name, 'lib/image-preview.js'));
for (const name of Object.values(require('../miniprogram/config/cloud-functions'))) {
  const target = path.join(root, 'cloudfunctions', name, 'lib');
  fs.mkdirSync(target, { recursive: true });
  for (const filename of ['runtime.js', 'policy.js', 'collections.js', 'storage-config.js']) fs.copyFileSync(path.join(root, 'cloud-shared', filename), path.join(target, filename));
}
for (const name of ['yzym_volunteerGateway','yzym_publicData','yzym_submissions']) fs.copyFileSync(path.join(root,'cloud-shared/campus-map.js'),path.join(root,'cloudfunctions',name,'lib/campus-map.js'));
for (const name of ['yzym_publicData','yzym_participation','yzym_volunteerGateway']) fs.copyFileSync(path.join(root,'cloud-shared/announcement-images.js'),path.join(root,'cloudfunctions',name,'lib/announcement-images.js'));
for (const name of ['yzym_volunteerGateway','yzym_submissions']) fs.copyFileSync(path.join(root,'cloud-shared/storage-ledger.js'),path.join(root,'cloudfunctions',name,'lib/storage-ledger.js'));
console.log('独立云函数的共享模块已同步。');
for (const name of ['yzym_participation','yzym_submissions','yzym_publicData']) fs.copyFileSync(path.join(root,'cloud-shared/nickname-safety.js'),path.join(root,'cloudfunctions',name,'lib/nickname-safety.js'));

for (const name of ['yzym_submissions','yzym_volunteerGateway','yzym_notifications']) {
  for (const filename of ['notification-config.js','notification-data.js','notification-queue.js']) fs.copyFileSync(path.join(root,'cloud-shared',filename),path.join(root,'cloudfunctions',name,'lib',filename));
}
fs.copyFileSync(path.join(root,'cloud-shared/notification-subscriptions.js'),path.join(root,'cloudfunctions/yzym_notifications/lib/notification-subscriptions.js'));

for (const name of ['yzym_submissions', 'yzym_volunteerGateway']) fs.copyFileSync(path.join(root, 'cloud-shared/discovery-point.js'), path.join(root, 'cloudfunctions', name, 'lib/discovery-point.js'));

for (const name of ['yzym_submissions', 'yzym_aiRecognize']) fs.copyFileSync(path.join(root, 'cloud-shared/image-normalize.js'), path.join(root, 'cloudfunctions', name, 'lib/image.js'));
// 审核网关兼有下载逻辑，仅同步其图片规范化部分。
{
  const target = path.join(root, 'cloudfunctions/yzym_volunteerGateway/lib/private-image.js');
  const image = fs.readFileSync(path.join(root, 'cloud-shared/image-normalize.js'), 'utf8');
  const existing = fs.readFileSync(target, 'utf8');
  fs.writeFileSync(target, image.slice(0, image.indexOf('module.exports =')) + existing.slice(existing.indexOf('\n\nconst https')));
}

for (const name of ['yzym_publicData','yzym_volunteerGateway']) fs.copyFileSync(path.join(root,'cloud-shared/site-information.js'),path.join(root,'cloudfunctions',name,'lib/site-information.js'));
for (const name of ['yzym_publicData', 'yzym_volunteerGateway', 'yzym_submissions']) {
  fs.copyFileSync(path.join(root, 'cloud-shared/submission-settings.js'), path.join(root, 'cloudfunctions', name, 'lib/submission-settings.js'));
}

for (const name of ['yzym_publicData','yzym_volunteerGateway']) fs.copyFileSync(path.join(root,'cloud-shared/site-information-data.js'),path.join(root,'cloudfunctions',name,'lib/site-information-data.js'));
fs.copyFileSync(path.join(root,'cloud-shared/site-information-data.js'),path.join(root,'miniprogram/utils/site-information-data.js'));

for (const name of ['yzym_publicData','yzym_participation','yzym_volunteerGateway']) fs.copyFileSync(path.join(root,'cloud-shared/cat-community-data.js'),path.join(root,'cloudfunctions',name,'lib/cat-community-data.js'));
fs.copyFileSync(path.join(root,'cloud-shared/cat-community-data.js'),path.join(root,'miniprogram/utils/cat-community-data.js'));

for (const name of ['yzym_volunteerGateway','yzym_publicData','yzym_submissions']) fs.copyFileSync(path.join(root,'cloud-shared/campus-map-tiles.js'),path.join(root,'cloudfunctions',name,'lib/campus-map-tiles.js'));
