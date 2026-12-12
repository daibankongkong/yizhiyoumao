# 电脑端档案后台

安装依赖后运行 `npm run admin`，访问 [本地后台](http://127.0.0.1:4318)。默认监听本机地址，读写本机虚构档案。后台支持编辑档案、处理投稿、维护公告和导出表格。

需要连接自己部署的 CloudBase 时，先按 [云端配置](../cloudfunctions/README.md)创建环境和超级志愿者，再设置 `EXPECTED_APP_ID`、`YZYM_CLOUD_ENV`、`YZYM_STORAGE_BUCKET` 及 `ADMIN_CLOUD_ENV`。在本机终端运行 `node admin/setup-cloud.js`，按提示隐藏输入环境的服务端 API Key，验证并保存操作账号。配置文件保存于 `admin/.local/`。重新启动后台后检查页面顶部的运行模式。

本机演示可用 `ADMIN_MODE=demo npm run admin` 显式启动。通过其他网络访问时需要单独配置 HTTPS、独立账号和部署环境，参见 [部署文件](deploy/README.md)。
