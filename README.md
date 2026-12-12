# 一职有猫

一职有猫是一套校园猫咪档案和志愿者协作工具。微信小程序支持浏览猫咪档案、校园地图和公告，以及提交照片、观察记录和新猫线索。志愿者可审核投稿并维护档案。项目使用微信原生小程序、JavaScript 和腾讯云开发 CloudBase，附有本地可运行的电脑端管理后台。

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
