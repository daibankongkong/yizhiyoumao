# 一职有猫

一职有猫是一套校园猫咪档案和志愿者协作工具。微信小程序支持浏览猫咪档案、校园地图和公告，以及提交照片、观察记录和新猫线索。志愿者可审核投稿并维护档案。项目使用微信原生小程序、JavaScript 和腾讯云开发 CloudBase，附有本地可运行的电脑端管理后台。

## 2.1.0 更新

图鉴支持组合搜索地点和毛色，例如「食堂 橘白」。从地图选中食堂、图书馆或主操场，也能跳转到对应区域的猫咪。收藏页可以只看近七天有新照片的猫。投稿时先选照片，找不到相应档案时可以带着照片和地点转为新猫线索。

志愿者审核自己的照片并申请计榜时，照片通过后即可公开，贡献须由另一位有权限的志愿者复核后才计入榜单。升级已有环境时，请一起更新 `yzym_participation`、`yzym_volunteerGateway` 和客户端。[数据库结构](database/schema.json)列出了新增的可选字段。

开源版使用虚构地点、示例底图和角色占位图。替换底图时请同步更新小程序和后台的 `campus-atlas.svg`，并核对地图编号、版本和地点坐标。

## 运行演示

**微信小程序**。在微信开发者工具中导入本目录，使用测试号（`touristappid`），然后编译。默认的 `demo` 模式可以浏览虚构猫咪和校园示例地图。微信身份、投稿、审核和订阅提醒需要自行配置云环境。

**电脑端后台**。准备 Node.js 22 或更新版本，在本目录运行下列命令，然后打开 [本地后台](http://127.0.0.1:4318)。

```sh
npm ci --prefix admin
npm run admin
```

演示后台可编辑虚构档案，修改保存在本机的 `admin/.local/`。重置演示时，先停止后台，再移走该目录中的 `demo.json` 和 `demo.json.images/`。

## 部署与开发

- [云函数与数据库配置](cloudfunctions/README.md)
- [电脑端后台](admin/README.md)
- [QQ 群模块](modules/yizhi-campus-cats/README.md)
- [数据库结构](database/schema.json)和[索引清单](database/indexes.cloudbase.json)

```sh
npm ci --prefix admin
node scripts/install-cloud-deps.js
npm run check
npm test
```

macOS 上安装微信开发者工具后，可运行 `python3 scripts/check-wechat-templates.py`，检查 WXML 和 WXSS 编译。修改 `cloud-shared/` 后，运行 `npm run sync:cloud`，把共享文件同步到各个独立部署目录。

## 许可

主项目采用 [MIT 许可证](LICENSE)，版权署名「年糕」。QQ 群模块保留其原有 [MIT 许可证](modules/yizhi-campus-cats/LICENSE)。
