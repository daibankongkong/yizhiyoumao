# 不同网络访问的部署版本

此目录提供独立云服务器上的单实例部署方式。用户在不同电脑上通过同一个 HTTPS 域名登录，原电脑可以关机。小程序继续使用现有 CloudBase 环境，管理后台使用现有维护事务和每位登录人的权限。

目前只是已准备的部署代码和无密钥源码包；没有创建服务器、购买域名、开通新计费资源或公布正式网址。

## 运行条件

- 一台有持久磁盘的 Linux 云服务器，已安装 Docker Engine 和 Compose v2；当前开发电脑没有 Docker，本轮不能声称镜像已构建通过。
- 自己控制的后台域名，DNS 指向该服务器。HTTPS 由 Caddy 申请和续期证书；实际部署地域、域名接入要求和费用应按所选服务商确认。
- 从服务器可以访问现有 CloudBase 环境与所选千问接口。后台当前是单进程内存会话，不启用多副本或水平伸缩。
- 公网入口只开放网关的 80/443。4318 仅在容器网络内使用，不能额外发布到服务器公网。

服务器需要承担应用、图片处理和备份的内存，千问模型推理仍由API服务提供。资源规格与费用应在选定服务器后确认，本包不会自动购买。

## 一次性初始化

将无密钥源码包解压到服务器自己的目录后，在该目录运行：

```sh
cd admin/deploy
cp .env.server.example .env.server
chmod 600 .env.server
```

在服务器本地编辑 `.env.server`，填写域名、证书联系邮箱、已有 CloudBase 环境、已有管理员编号和该环境的服务端 API Key。还需填写与云函数相同的 AppID、环境 ID 和存储桶名。不要将真实内容粘到聊天、写进示例文件、打进镜像或放进源码包。千问可先留空，后续使用向导配置。

任何将当前电脑的服务端凭据迁往服务器的操作，都需先明确服务器和传输范围；本轮没有复制真实凭据或账号文件。

以下命令中的 `--env-file` 必须保留，用于给 Compose 本身提供域名等变量。使用 `config --quiet` 验证结构，避免将解析后的真实环境变量输出到日志。

```sh
docker compose --env-file .env.server config --quiet
docker compose --env-file .env.server build admin
docker compose --env-file .env.server run --rm --no-deps -it admin node admin/setup-account.js
docker compose --env-file .env.server up -d
```

账号向导从现有志愿者中选择绑定人，先验证权限，再由本人设置12–128位密码。没有默认账号和默认密码；密码只在服务器终端隐藏输入。必须先建立有效账号，在线服务才允许启动。首次配置失败不会退回免登录或演示模式。

访问 `https://自己的后台域名/`，确认正常证书、登录页与独立账号。使用不同网络的第二台电脑验证登录与读取档案；正式写入只能在用户明确指定的真实变更上验收。

需要千问时，在服务器终端执行：

```sh
docker compose --env-file .env.server run --rm --no-deps -it admin node admin/setup-qwen.js
```

密钥和来源仍由用户在服务器本地确认、隐藏输入。若选择通过环境变量提供千问密钥，则配置文件向导不会覆盖优先级更高的环境变量；两种方式选一种。服务器没有代理取得或生成的真实密码/密钥。

## 已实现的在线边界

- 在线入口必须明确设置 `ADMIN_ACCESS=remote` 和唯一的 `ADMIN_PUBLIC_ORIGIN=https://域名`，不能通过转发头改变允许的来源；没有配置账号则停止服务。
- 只响应配置域名，写请求继续校验 Origin、CSRF 和会话。外部链接的正常顶层导航可以打开登录页，跨站业务调用仍拒绝。
- 登录使用 Secure、HttpOnly、SameSite=Strict、Path=/ 的 `__Host-` Cookie；登录和退出轮换/撤销会话。所有请求保留 CSP、no-store 和在线 HSTS。
- 每次请求检查本机账号有效性，每次业务操作检查真实云端角色和权限；操作记录不接受浏览器传入的身份。
- 在原每账号失败次数限制之外，远程登录限制同时4项密码计算、全实例每5分钟60次尝试。其状态在内存中，重启会重置；不是跨节点的持久风控系统。
- 账号、备份及图片索引位于独立持久数据卷；源码镜像不包含当前电脑的 `.local`、环境文件、个人照片或备份。服务以非root用户运行，应用根文件系统只读，仅数据卷与临时目录可写。
- 只读 `/healthz` 用于容器健康检查，不返回数据库、用户名或凭据。启动仍核对现有操作人的云端连接；撤销该初始操作人的权限后，应同步更新服务器初始化配置再重启。

## 更新和停止

更新源码包后重新构建并启动：

```sh
docker compose --env-file .env.server build admin
docker compose --env-file .env.server up -d
```

镜像重建会保留命名数据卷，但会清空进程内登录会话和未完成识图任务，使用者需要重新登录。更新前应先结束未完成的保存和识图任务。`docker compose down` 不删除数据卷；不要对正式环境使用 `down -v`。备份仍应额外保存到另一处，不能将容器卷本身视为异机备份。

## 部署前验证

`tests/admin-remote.test.js` 使用独立演示数据库，核对强制登录、Host/Origin/CSRF、Secure Cookie、正常外链导航、登录节流、事务署名、版本冲突、配置丢失时关闭访问，以及源码包没有私有配置。此前的本机测试仍保持。

生产部署前应在独立测试环境完成依赖审查、镜像构建、Caddy 配置、DNS 和证书验证，以及持久卷重启恢复。

官方依据：[Caddy HTTPS](https://caddyserver.com/docs/automatic-https)、[反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)、[Compose网络](https://docs.docker.com/compose/how-tos/networking/)、[Compose服务配置](https://docs.docker.com/reference/compose-file/services/)。
