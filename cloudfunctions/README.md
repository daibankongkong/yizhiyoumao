# 云函数与数据库配置

本项目可用内置数据离线演示。完成以下配置后，可用自己的微信小程序 AppID 和 CloudBase 环境测试真实业务。

1. 在 [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)导入项目，在 `project.config.json` 中设置自己的 AppID。在 `miniprogram/config/env.js` 设置 `mode: 'cloud'`、自己的 `cloudEnvId` 和学校名称。客户端配置只填写公开的环境信息。
2. 在云环境中创建 `database/collections.json` 中的集合。实际名称加 `yzym_` 前缀。按 `database/schema.json` 核对字段，为每个集合使用 `database/rules/deny-client.json` 禁止客户端直读直写，并按 `database/indexes.cloudbase.json` 创建索引。
3. 在云存储配置中应用并核对 `database/rules/storage-stage3.example.json` 的规则。客户端只获得本人待核验目录的访问权限。服务端持有封存照片和经审核公开照片的存储权限。
4. 运行 `npm run sync:cloud`。按下表在开发者工具中上传各子目录，并选择云端安装依赖。使用当前支持的 Node.js 运行时。每个云函数都配置 `EXPECTED_APP_ID`、`YZYM_CLOUD_ENV` 和 `YZYM_STORAGE_BUCKET`。桶名取云存储文件 ID 中第一个点后、首个斜杠前的整段。有关资源创建与规则配置，见 [CloudBase 控制台文档](https://cloud.tencent.com/document/product/876/46905)。
5. 用小程序登录一次，确认自己的账号已写入 `yzym_users`。由环境管理员在控制台核对该账号的身份后，把该记录的 `role` 从 `user` 改为 `super_volunteer`。退出并重新打开小程序，检查志愿者中心。以后可在志愿者中心处理角色申请。

| 云函数 | 用途 | 建议超时 |
| --- | --- | --- |
| `yzym_login` | 微信身份和首次资料初始化 | 10 秒 |
| `yzym_publicData` | 档案、公开照片、地图、公告及时间线 | 30 秒 |
| `yzym_volunteerGateway` | 志愿者操作、审核和档案维护 | 60 秒 |
| `yzym_submissions` | 私有上传核验、投稿及本人的记录 | 60 秒 |
| `yzym_participation` | 公告、贡献榜、申请和反馈 | 10 秒 |
| `yzym_notifications` | 微信订阅消息授权与通知队列 | 60 秒 |
| `yzym_aiRecognize` | 识猫及本人图片权限核验 | 60 秒 |

## 按需启用

- **照片投稿。** 用两个测试账号核对存储权限，确认本人待核验照片可以上传，另一账号和客户端均无法直接读取封存文件，然后为 `yzym_submissions` 设置 `YZYM_UPLOADS_VERIFIED=true`。先完整走一遍投稿、审核和公开展示。
- **校园地图。** 用自己的地图和地点替换 `miniprogram/config/campus-map.js` 和 `campus-places.js` 中的示例配置。正式地图使用独立地图 ID。按 `database/schema.json` 登记底图，文件放在 `yzym/public/maps/<地图 ID>/`。高分辨率切片清单随具体地图生成，示例清单仅用于本地测试。
- **订阅提醒。** 在 `cloud-shared/notification-config.js` 填入自己的模板 ID 和字段映射，按需要配置通知定时触发器。运行 `npm run sync:cloud` 后重新部署受影响的函数。
- **辅助识猫。** 需要自行配置模型服务。密钥只通过云函数运行时环境变量提供。确认数据授权并在隔离环境验证后再启用客户端的 `aiEnabled`。

本草稿在本机运行了测试。请使用自己的测试环境逐项核验微信登录、私有上传、审核和通知。
