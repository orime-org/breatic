# 个人与局域网部署

[English](LOCAL.md) | **简体中文**

本版本在 Cloudflare 上运行存储、上传和容器。我们另有其他云的版本，需要请联系 contact@breatic.ai。

适用：自己使用，或分享给家庭、非商业的私密小组、同一组织内的同事。主站安装在一台电脑上，其他人通过浏览器访问这台电脑。**使用发布镜像，不启动源码开发服务器。** 修改源码请看 [开发环境](DEVELOPMENT-CN.md)。

Breatic 采用 [Breatic Source-Available License 2.0](../LICENSE)。你可以自部署给自己、非商业的私人小组或本组织使用，不需要支付软件许可费。没有 Orime, Inc. 的书面授权，实例只能运行在自部署模式，`PAYMENT_ENABLED` 保持 `false`；把它作为商业平台提供给他人使用需要另行书面授权（LICENSE 第 10、11 条）。界面上保留 Breatic 名称和 Logo，见 [TRADEMARKS.md](../TRADEMARKS.md)。

## 1. 部署完成后是什么样

```text
本机 / 局域网浏览器 → 主机 Nginx → API、协作服务、后台任务
                                     ↓ PostgreSQL + Redis
浏览器上传 ────────→ 已部署的 Cloudflare Ingest Worker → R2
API / 后台任务 ────→ Ingest Worker / AI 供应商
```

主机上通过 Docker Compose 运行应用及数据库。Ingest Worker 和媒体容器正式发布到**你自己的 Cloudflare 账户**，不会因为你关闭部署终端而停止。主机和浏览器都要能连接上传服务和文件读取地址。

这不是离线部署：存储依赖 R2，生成依赖外部模型。无需为了日常使用运行 `pnpm dev`、`wrangler dev` 或监听 `8787`。安装阶段目前仍需用 Node/pnpm/Wrangler 发布一次云端组件，这是部署操作，不是开发调试。

## 2. 准备条件和版本

- 主机安装并启动 Docker Engine / Docker Desktop，带 Compose v2。已发布的 v0.0.3 及更早版本仅支持 AMD64。本份源码准备 v0.0.4，必须等该 GitHub Release 正式完成后再用于部署。Apple Silicon / ARM64 原生运行需确认所选 Release 的 schemaVersion 2 清单对 backend/web 声明双架构，并使用该版本的 Compose。Docker 根据主机自动选择同一标签下的架构；旧标签不会自动获得 ARM64 支持。Windows 在启用 Docker Desktop 集成的 WSL2 终端执行。
- 能访问 GitHub、GHCR、Docker 镜像源、Cloudflare 和所需模型服务。
- Cloudflare 账户已开通 R2，并订阅 Workers Paid 计划：上传服务要运行 Containers（Free 计划没有额度）和 Workflows（Free 计划的上限低得多）。按 [Cloudflare 前置条件](https://developers.cloudflare.com/containers/get-started/) 确认账户计划及计费。
- 准备自己的模型 API 密钥和额度。至少配置文本模型才能使用 AI 聊天，媒体生成还需对应供应商。也可以只用一个 [Orime 网关](https://token.orime.ai)密钥调用全部模型。
- 发布云端组件的机器安装 Node.js 24（24.15 或更新，即 `package.json` 里 `engines` 的范围）和 pnpm 9.15.0。它可以是应用主机，也可以是另一台电脑；构建媒体容器时 Docker 必须运行。
- 单机首次体验使用 `http://localhost`；局域网共享使用固定内网 IP 和所有客户端信任的 HTTPS 证书，见第 7 节。

检查：

```bash
docker version
docker compose version
node --version
npm install --global pnpm@9.15.0
pnpm --version
```

Docker 应有 Server 信息，Node 应为 `v24...` 且不低于 24.15，pnpm 应为 `9.15.0`。当前仓库没有经过验证的硬件最低配置承诺；启动后用 `docker stats` 检查内存和 CPU，按实际并发和媒体任务增加资源。

下载某个已发布版本的源码（下面的 `v0.2.0` 仅为示例）并进入根目录：

```bash
git clone --branch v0.2.0 https://github.com/orime-org/breatic.git
cd breatic
cp .env.docker .env
```

也可以下载该 Release 的源码 ZIP，进入同时包含 `docker-compose.yml`、`Dockerfile` 和 `package.json` 的目录。后续命令均在仓库根目录执行。已存在 `.env` 时不要覆盖。

**版本要配套**：主站镜像、Ingest 源码和配置使用同一发布版本。从 `v0.0.2` 起，正式版本源码里的 `docker-compose.yml` 已写明该版本的镜像（候选版本 `-rc` 的源码写的是即将发布的正式版本），下载哪个版本的源码就运行哪个版本；`v0.0.2` 之前的版本按其源码自带的 LOCAL 文档填写 `BREATIC_TAG`。发布与版本查询见 [版本发布](RELEASE-CN.md)。

## 3. 配置主站

打开 `.env` 编辑原有条目，每个键只定义一次。首次仅本机 HTTP 使用：

```dotenv
WEB_BIND_ADDRESS=127.0.0.1
ENV=dev
COOKIE_DOMAIN=
ALLOWED_ORIGINS=http://localhost
CHARGING_ENABLED=false
EMAIL_BACKEND=disabled
REDIS_KEY_PREFIX=personal
```

这里的 `ENV=dev` 是现有代码中允许 HTTP 会话 cookie 的运行配置，**不表示启动开发服务器**；容器仍运行编译产物。切换 HTTPS 后使用 `ENV=prod`。积分扣费关闭不会免除外部模型费用；`disabled` 不发邮件：注册不需要验证码，注册后显示恢复码。真实邮件、Google 登录和搜索可按模板另行配置。没有 Orime, Inc. 的书面授权，实例只能运行在自部署模式，`COMMERCE_API_URL` 留空、不出售积分或会员（LICENSE 第 10、11 条）。

保留容器内部连接地址：

```dotenv
DATABASE_URL=postgres://breatic:breatic@postgres:5432/breatic
YJS_DATABASE_URL=postgres://breatic:breatic@postgres:5432/breatic_yjs
COLLAB_DATABASE_URL=postgres://breatic_collab:<your password>@postgres:5432/breatic
REDIS_URL=redis://redis:6379/0
REDIS_QUEUE_URL=redis://redis:6379/1
REDIS_STREAM_URL=redis://redis:6379/2
REDIS_COLLAB_URL=redis://redis:6379/3
```

`COLLAB_DATABASE_URL` 是 collab 在 `DATABASE_URL` 同一个数据库上的专用账号，密码自己定。`migrate` 服务会建好这个账号，每次运行都把密码同步成这条连接串里的值；没有它 collab 不会启动。

**不能把这些地址改成 `localhost`**：在应用容器里，localhost 是容器自身。保留模板里的应用内部端口。主站默认只监听本机；数据库、Redis 和 API 的主机端口也只绑定回环地址，不向局域网开放。局域网用户只通过 Nginx 访问。

自带的 Nginx 拒收超过 1 MiB 的请求体（`docker/breatic-locations.conf` 的 `client_max_body_size 1m`），与 `config/limits.yaml` 的 `request_body_max_bytes` 是同一个上限，两处要一起改。

供应商密钥必须替换为自己的有效值；不使用的密钥留空。配置 `OPENROUTER_API_KEY` 可以为未配置厂商直连密钥的文本模型提供调用入口，也能跑绑在 OpenRouter 上的媒体模型，具体仍受模型可用性和账户额度限制。每家上游读的环境变量名写在 `config/provider/upstreams.yaml` 的 `key_env`；图像、视频等生成模型至少要配上它在 `config/provider/media/<类型>.yaml` 里列出的一家上游的密钥，例如 `WAVESPEED_API_KEY` 或 `OPENROUTER_API_KEY`。`ORIME_API_KEY` 是 [Orime 模型网关](https://token.orime.ai)的密钥，可不填；填上后，用部署密钥的全部模型调用都只经网关，不管还配了哪些密钥，用户自己的密钥（BYOK）照旧直连各自的服务商。这把密钥不含 Agent 的网页搜索和图片搜索：要用搜索就配 `BRAVE_SEARCH_API_KEY`，并保持 `ORIME_SEARCH_ENABLED=false`，因为网关的搜索只收官方密钥。

要让用户填自己的上游 key（账号菜单里的 BYOK 设置），按 `.env.docker` 的说明设置 `BYOK_ENABLED=true`，并配置 `PROVIDER_KEY_SECRET_ID` 和 `PROVIDER_KEY_SECRETS`；用户保存的 key 用主密钥加密后存储，设置了 `BYOK_ENABLED=true` 却没配主密钥时服务拒绝启动。用某个主密钥加密的 key 还在库里时，这个主密钥要一直留在列表里，否则那些 key 无法再解开。`BYOK_ENABLED` 不是 `true` 时，账号菜单里没有 BYOK 设置，所有调用都用上面配置的密钥；用户已保存的 key 保留，重新开启后照常使用。

<a id="cloudflare"></a>
## 4. 正式部署 Cloudflare 上传服务

### 4.1 创建存储和公开读取入口

在 Cloudflare R2 创建专用 bucket，例如 `creator-assets-personal`，并创建限定到该 bucket 的 **Object Read & Write** S3 凭据。保存 Access Key ID、Secret Access Key 和 S3 endpoint。不要共用另一套实例的生产 bucket。

在 bucket 设置中启用 Public Development URL，取得 `https://pub-....r2.dev`，供本机试用读取文件。这个地址名称里的 Development 不表示运行本地 Worker；它是 Cloudflare 提供的公开读取入口。长期稳定使用应绑定自己的资产域名，`r2.dev` 有使用限制，见 [公开 bucket 文档](https://developers.cloudflare.com/r2/buckets/public-buckets/)。

画布节点菜单的「下载」打开的是文件自己的地址加上 `download=1`。使用自己的资产域名时，在 Cloudflare 给这个域名加一条响应头转换规则：查询参数里有 `download` 时，把 `Content-Disposition` 设为 `attachment`，浏览器就会把文件存下来，文件名取地址的最后一段。`r2.dev` 地址配不了这条规则，在那里点「下载」会在新标签页直接打开文件。

当前资产通过公开 URL 读取；Breatic 实例私有并不自动使 R2 文件私有。不要把需要私密访问控制的素材放入这套公开读取配置。

一次请求装不下的大段文字（很长的粘贴文本节点、它的历史快照、带大附件的 Agent 消息、长 Document 的快照）会作为临时传输文件上传到 `transfer/` 前缀下，由服务端用 S3 凭据读回。在 bucket 上加一条 R2 生命周期规则：前缀 `transfer/` 的对象 1 天后删除。使用自己的资产域名时，再加一条 Cloudflare WAF 自定义规则，拦掉路径以 `/transfer/` 开头的请求；`r2.dev` 地址配不了这条规则。参考 [对象生命周期](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)。

网页动画（动画空间及其在时间线上的副本）是可选功能，默认关闭，开启方法见 [packages/ingest/README.md](../packages/ingest/README.md#web-animation)。它的源包存放在私有的 `web-animation/` 前缀下，只能经 Worker 的签名预览路由读取。在自己的资产域名上开启时，再加一条 Cloudflare WAF 自定义规则，拦掉路径以 `/web-animation/` 开头的请求；`r2.dev` 地址配不了这条规则。

在 bucket 的 CORS 设置中保存：

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

R2 的 GET CORS 用于读取、裁剪图片。读取不带凭证，文件本来就公开，所以允许任意来源读取；同一条规则对所有站点和所有缓存副本都适用。上传 Worker 有自己的来源配置（`wrangler.toml` 的 `ALLOWED_ORIGINS`）。操作参考 [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/)。

### 4.2 准备正式发布配置

在发布机器的同版本仓库中执行：

```bash
pnpm install --frozen-lockfile
pnpm --filter @breatic/ingest exec wrangler login
pnpm --filter @breatic/ingest exec wrangler whoami
```

确认登录到 bucket 所在账户。**创建** `packages/ingest/wrangler.toml`，使用以下仅供正式部署的配置，替换账户 ID 和 bucket 名。文件已被 Git 忽略；如果原来用于开发，先备份它，不要把开发配置和本配置合并。

```toml
name = "creator-ingest-config"
main = "src/index.ts"
compatibility_date = "2026-03-10"
compatibility_flags = ["nodejs_compat", "enable_request_signal"]
account_id = "YOUR_CLOUDFLARE_ACCOUNT_ID"

[env.production]
name = "creator-ingest-personal"
workers_dev = true

[env.production.vars]
ALLOWED_ORIGINS = "http://localhost"

[[env.production.r2_buckets]]
binding = "BUCKET"
bucket_name = "creator-assets-personal"

[[env.production.containers]]
class_name = "MediaContainer"
image = "./Dockerfile"
image_build_context = "../.."
max_instances = 5

[[env.production.durable_objects.bindings]]
name = "MEDIA"
class_name = "MediaContainer"

[env.production.exports.MediaContainer]
type = "durable-object"
storage = "sqlite"

[[env.production.containers]]
class_name = "MiniToolContainerStd1"
image = "./Dockerfile"
image_build_context = "../.."
instance_type = "standard-1"
max_instances = 3

[[env.production.containers]]
class_name = "MiniToolContainerStd4"
image = "./Dockerfile"
image_build_context = "../.."
instance_type = "standard-4"
max_instances = 1

[[env.production.durable_objects.bindings]]
name = "MINI_TOOL_STD1"
class_name = "MiniToolContainerStd1"

[[env.production.durable_objects.bindings]]
name = "MINI_TOOL_STD4"
class_name = "MiniToolContainerStd4"

[env.production.exports.MiniToolContainerStd1]
type = "durable-object"
storage = "sqlite"

[env.production.exports.MiniToolContainerStd4]
type = "durable-object"
storage = "sqlite"

[[env.production.containers]]
class_name = "MiniToolContainerGl"
image = "./Dockerfile"
image_build_context = "../.."
instance_type = "standard-4"
max_instances = 1
image_vars = { VARIANT = "gl" }

[[env.production.durable_objects.bindings]]
name = "MINI_TOOL_GL"
class_name = "MiniToolContainerGl"

[env.production.exports.MiniToolContainerGl]
type = "durable-object"
storage = "sqlite"

[[env.production.containers]]
class_name = "LongMediaContainer"
image = "./Dockerfile"
image_build_context = "../.."
instance_type = "standard-4"
max_instances = 2

[[env.production.durable_objects.bindings]]
name = "LONG_MEDIA"
class_name = "LongMediaContainer"

[env.production.exports.LongMediaContainer]
type = "durable-object"
storage = "sqlite"

[[env.production.containers]]
class_name = "WebReaderContainer"
image = "./web-reader/Dockerfile"
image_build_context = "../.."
instance_type = "standard-2"
max_instances = 3

[[env.production.durable_objects.bindings]]
name = "WEB_READER"
class_name = "WebReaderContainer"

[env.production.exports.WebReaderContainer]
type = "durable-object"
storage = "sqlite"

[[env.production.durable_objects.bindings]]
name = "COMPLETIONS"
class_name = "CompletionOutbox"

[env.production.exports.CompletionOutbox]
type = "durable-object"
storage = "sqlite"

[[env.production.workflows]]
name = "creator-ingest-personal-upload-finish"
binding = "UPLOAD_FINISH_WORKFLOW"
class_name = "UploadFinishWorkflow"
default_retention = { success_retention = "1 day", error_retention = "1 day" }

[[env.production.workflows]]
name = "creator-ingest-personal-fetch"
binding = "FETCH_WORKFLOW"
class_name = "FetchWorkflow"
default_retention = { success_retention = "1 day", error_retention = "1 day" }

[[env.production.workflows]]
name = "creator-ingest-personal-peaks"
binding = "PEAKS_WORKFLOW"
class_name = "PeaksWorkflow"
default_retention = { success_retention = "1 day", error_retention = "1 day" }

[[env.production.workflows]]
name = "creator-ingest-personal-media-measure"
binding = "MEDIA_MEASURE_WORKFLOW"
class_name = "MediaMeasureWorkflow"
default_retention = { success_retention = "1 day", error_retention = "1 day" }

[env.production.assets]
directory = "./assets"
```

`compatibility_flags` 必须有：缺了 `nodejs_compat`，Worker 加载失败（`No such module "node:async_hooks"`）；`enable_request_signal` 让网页动画的容器断开请求时，那次模型调用跟着停下。上面每个容器类、完成消息 DO 和四个 Workflows 也都必须有：缺了 `MEDIA`、`MINI_TOOL_STD1`、`MINI_TOOL_STD4`、`LONG_MEDIA`、`WEB_READER`、`COMPLETIONS`、`UPLOAD_FINISH_WORKFLOW`、`FETCH_WORKFLOW`、`PEAKS_WORKFLOW`、`MEDIA_MEASURE_WORKFLOW` 任何一个绑定，或缺了 `INGEST_SHARED_SECRET` 密钥，Worker 对每个请求都回 500 并写出缺的名字。只有 `MINI_TOOL_GL` 这个容器绑定可以不配：它的类 `MiniToolContainerGl` 用同一个 Dockerfile 的 `gl` 变体构建（`image_vars = { VARIANT = "gl" }`，少了这行就构建成标准镜像），负责渲染 Transitions 导出时两段重叠的部分；没有它时 Worker 对这类作业回 503 并写出绑定名，Crossfade 和 Wipe 的导出都会失败，Cut 照常可用。在加这些行之前建的配置，下次部署前要补上：升级时把 `COMPLETIONS` 绑定、`[env.production.exports.CompletionOutbox]` 条目和四个 `[[env.production.workflows]]` 块抄进已有的 `wrangler.toml`。Workflows 的已结束实例保留一天，`default_retention` 照原样保留。`max_instances` 是每个类同时运行的实例上限，同时使用的人多就调大；`LongMediaContainer` 除外，它保持 `config/understand.yaml` 里 `container_max_instances` 的值。`[env.production.assets]` 也必须有：它在 `/web-animation/fonts/` 下提供每个带文字的 Timeline 预览都要读的字体集，不论是否开启网页动画；`deploy:worker` 部署前先把字体集放进 `assets/`。在加这一段之前建的配置，下次部署前要补上，并且先带着它发布 ingest Worker，再发布 web。不需要配置错误上报；没有 `SENTRY_DSN` 时 Worker 什么都不上报。

每套应用都要有自己的 Worker：每套的 `worker` 服务都从 Worker 唯一的共用完成消息收件箱拉取，两套共用一个 Worker 会互相拿走对方的上传和生成结果。同一 Cloudflare 账户安装多套实例时，为每套使用不同的 production `name`、Workflow `name`、bucket 和密钥；不要覆盖已有 Worker。正式配置没有 `[dev].port`、`remote=true` 或 `.dev.vars`。

生成一份随机共享密钥并安全保存：

```bash
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
```

设置到 Cloudflare，命令提示时粘贴刚生成的值：

```bash
pnpm --filter @breatic/ingest exec wrangler secret put INGEST_SHARED_SECRET --env production
pnpm --filter @breatic/ingest deploy:worker
```

首次设置 secret 若询问是否创建尚不存在的 Worker，确认名称是你本次的新实例后创建。首次发布会构建并上传媒体容器和网页读取容器，最后输出 Worker HTTPS 地址。使用输出的实际地址，例如 `https://creator-ingest-personal.YOUR_SUBDOMAIN.workers.dev`，不要猜账户子域名。有关发布行为见 [Cloudflare Containers 部署说明](https://developers.cloudflare.com/containers/guides/deploy/)。

如果账户未开通 Containers、镜像构建或发布失败，先解决错误；不要通过禁用媒体容器来宣称上传链路完整。

### 4.3 连接主站

在应用主机根目录 `.env` 填写：

```dotenv
CLOUD_PROVIDER=cloudflare
R2_BUCKET=creator-assets-personal
R2_ACCESS_KEY=YOUR_R2_ACCESS_KEY_ID
R2_SECRET_KEY=YOUR_R2_SECRET_ACCESS_KEY
R2_S3_ENDPOINT=https://YOUR_ACCOUNT_ID.r2.cloudflarestorage.com
UPLOAD_BASE_URL=https://pub-YOUR_PUBLIC_BUCKET_ID.r2.dev
INGEST_BASE_URL=https://creator-ingest-personal.YOUR_SUBDOMAIN.workers.dev
INGEST_SHARED_SECRET=YOUR_GENERATED_SECRET
```

替换全部 `YOUR_...`。共享密钥必须与刚设置到 Cloudflare 的完全相同，bucket 必须一致；公开读取地址和 S3 endpoint 不能互换，URL 不带末尾 `/`。不要把密钥提交到仓库。

开启网页动画时，再把 `WEB_ANIMATION_PREVIEW_BASE_URL` 设为提供 Worker 预览路由的 HTTPS 地址，最好是单独的域名；生成一对密钥，公钥填 `INGEST_KEY_SEAL_PUBLIC_KEY`，私钥用 `wrangler secret put KEY_UNSEAL_PRIVATE_KEY --env production` 放进 Worker（生成方法见 `.env.docker`）。Worker 不存任何模型 key：每次运行用的 key 加密后随任务带过去，所以模型 key（如 `OPENROUTER_API_KEY`）只配在应用的 `.env` 里，由 worker 每次提交时读取，不配进 Worker。

Cloudflare Worker 不需要回调你的本机主站：上传收尾、拉取链接、生成的结果都存成完成消息，由 `server` 和 `worker` 服务从 Worker 拉取。因此个人使用不需要端口映射、内网穿透或公网主站域名。

## 5. 启动主站

确认第 3、4 节已完成，主机的 80、443、5432、6379、3000 端口没有被其他服务占用，再执行：

```bash
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps -a
docker compose logs --tail=100 migrate
```

启动顺序是基础设施健康 → 迁移两个数据库 → API / 协作 / 后台任务 → Web。`migrate` 成功退出（`Exited (0)`）是正常状态；它不是常驻服务。其他服务应处于运行状态，API、collab、worker、postgres、redis 应健康。

用浏览器打开 **http://localhost**，注册自己的账号并完成个人 Studio 设置。`EMAIL_BACKEND=disabled` 时注册没有验证码，请保存注册后显示的恢复码。首次迁移失败时不要绕过 `migrate` 启动应用。

如果原有 PostgreSQL 数据卷缺少第二个数据库，在确认不存在后执行：

```bash
docker compose exec postgres psql -U breatic -d postgres -c '\l'
# Only when breatic_yjs is absent:
docker compose exec postgres psql -U breatic -d postgres -c 'CREATE DATABASE breatic_yjs;'
docker compose up -d
```

已有数据库密码由初次初始化决定，后改模板不会修改数据库用户密码。

## 6. 完整验收

- [ ] `docker compose ps -a` 显示迁移退出 0、所有常驻服务运行且探针健康。
- [ ] 注册、退出、登录成功，能创建并重新打开项目。
- [ ] 在同一项目中创建一个文档空间和两个画布空间，分别命名并切换。在文档中写一段剧本，在两个画布中分别添加内容；刷新后确认各空间的内容独立保留。
- [ ] 上传图片，刷新后仍显示，并完成一次裁剪。
- [ ] 上传短视频，得到封面、媒体信息且能播放。
- [ ] 在两个标签页或两位获授权用户的浏览器中打开同一个空间，一边编辑另一边同步；分别检查画布空间和文档空间。
- [ ] 使用已配置的文本模型收到回复；使用一个已配置的媒体模型完成生成，结果保存在画布上。
- [ ] 重启应用后，项目、上传素材和生成结果仍然可读。

这里没有本机 `8787` 验收项。主站探针健康也不代表云端存储和模型已经可用，必须做真实上传与生成。

## 7. 让局域网内其他人访问

使用同一套容器，不需要每位用户安装应用。先给主机固定一个内网 IP，例如 `192.168.1.50`。其他设备不能用 `localhost` 访问它，因为那会指向设备自己。

### 7.1 配置可信 HTTPS

局域网 IP 的 HTTP 页面不享有 localhost 的安全上下文例外，剪贴板等浏览器能力会受限。局域网使用可信 HTTPS，不把“忽略证书警告”当作完成配置。

家庭或小团队可以按 [mkcert 官方安装说明](https://github.com/FiloSottile/mkcert) 安装 mkcert，使用本地 CA：

```bash
mkcert -install
mkdir -p docker/certs
mkcert -cert-file docker/certs/cert.pem -key-file docker/certs/cert.key localhost 127.0.0.1 ::1 192.168.1.50
mkcert -CAROOT
```

将示例 IP 换成主机实际固定 IP。`mkcert -install` 只使当前电脑信任 CA，其他客户端也要按其操作系统/浏览器要求安装并信任该目录里的 **`rootCA.pem`**，随后验证浏览器无证书警告。**不要分发 `rootCA-key.pem` 或站点私钥。** 组织环境应使用组织签发且客户端已信任的证书。证书必须包含实际访问的 IP / 域名，地址变化时重新签发。

### 7.2 同步访问地址

主站 `.env` 改为：

```dotenv
WEB_BIND_ADDRESS=0.0.0.0
ENV=prod
COOKIE_DOMAIN=
ALLOWED_ORIGINS=https://192.168.1.50,https://localhost
```

`0.0.0.0` 监听主机所有 IPv4 网卡；在主机防火墙中仅允许可信局域网访问 80/443，不做路由器公网端口转发。如果只需一个网卡，也可以将 `WEB_BIND_ADDRESS` 设为该网卡内网 IP。

在 `wrangler.toml` 的 `[env.production.vars]` 中把 `ALLOWED_ORIGINS` 更新为同样的来源列表并重新执行 `pnpm --filter @breatic/ingest deploy:worker`。R2 CORS 已允许任意来源读取，不用改。域名、协议和端口要精确一致，没有末尾 `/`，不需要把每位用户电脑的 IP 加进去。

让容器读取新 `.env`，并让 Nginx 重新选择证书配置：

```bash
docker compose up -d --force-recreate server collab worker web
```

所有人访问 **https://192.168.1.50**。在第二台电脑上重复第 6 节的登录、上传、裁剪和协作验收。证书续期后执行 `docker compose restart web`；修改 `.env` 要重建相关容器，仅 `restart` 不会重新读取 Compose 环境变量。

## 8. 日常运行、备份与升级

停止：`docker compose stop`。再次启动：`docker compose up -d`。Docker 及主机需要持续运行；睡眠时局域网用户无法访问。停止本机不会停止云端 Worker，也不会删除 R2 文件。

不要执行 `docker compose down -v`：它会删除数据库卷。不要随意更换仓库目录名或 Compose 项目名，否则会连接一套新的空卷。

升级前先让用户退出、等待进行中的生成完成，再停止应用写入并备份两个数据库：

```bash
docker compose stop web server worker collab
mkdir -p backups
backup_stamp=$(date +%Y%m%d-%H%M%S)
docker compose exec -T postgres pg_dump -U breatic -Fc breatic > "backups/business-${backup_stamp}.dump"
docker compose exec -T postgres pg_dump -U breatic -Fc breatic_yjs > "backups/yjs-${backup_stamp}.dump"
```

确认每个命令成功，另行保存 `.env`、云端配置/密钥、证书、源码版本、两个镜像 digest 和 R2 文件备份。数据库备份不含 R2 对象或队列中的未完成任务；不要在任务执行中声称获得一致性快照。`backups/` 不应提交到 Git。

读取目标版本的升级说明，取对应源码和配置，保留自己的配置；发布配套 Ingest 后再执行：

```bash
docker compose pull
docker compose up -d
docker compose ps -a
```

重复第 6 节验收。回滚涉及数据库时，应在停止应用后恢复**配套的两个数据库、应用版本、Ingest 版本及配置**；只切换旧镜像不能保证兼容。首次恢复请在隔离实例验证备份，不覆盖仍在使用的数据。

## 9. 排错

| 现象 | 处理 |
| --- | --- |
| 镜像不存在或没有匹配的平台 | 确认前后端标签均存在且发布支持该 CPU 架构；不要用不同版本混搭，也不要声称未发布架构受支持 |
| Web 502 / 启动失败 | `docker compose logs --tail=100 web server collab`；核对 API 服务名为 `server`，镜像是否与当前源码版本匹配 |
| migrate 非零退出 | 查看 migrate 日志，检查两个库、凭据、版本和迁移文件；不要绕开迁移依赖 |
| 本机可打开，别的设备打不开 | 检查主机 IP、`WEB_BIND_ADDRESS`、防火墙、主机休眠及客户端证书信任 |
| HTTPS 登录循环 | 使用受信证书，`ENV=prod`，`COOKIE_DOMAIN` 留空，统一访问地址 |
| 上传 401 | 主站与 Cloudflare 的共享密钥不一致；重新配置并重建主站容器 |
| 上传跨域失败 | 更新正式 Worker 的来源并重新发布；局域网地址不能仍填写 localhost |
| 图片 404 或裁剪失败 | 核对 R2 bucket、公开读取地址和 GET CORS；上传 CORS 无法代替读取 CORS |
| 视频无封面 | 检查 Cloudflare 媒体容器发布、运行及日志，不要禁用容器 |
| 上传或生成一直在跑直到超时 | 确认 Worker 发布时带了 `COMPLETIONS` 和四个 Workflows，并在 `docker compose logs worker` 里查 `completion_pull_failed`，在 `docker compose logs server` 里查 `completion_inbox_pull_failed` |
| AI 报错 | 核对所选模型供应商、密钥、额度及网络；积分扣费开关（`CHARGING_ENABLED`）不解决供应商问题 |
| 收不到邮件 | `disabled` 和 `console` 都不投递（`console` 只在日志里记每封邮件的收件人和主题）；真实发送需 SMTP |

Cloudflare 日志可在发布机器运行 `pnpm --filter @breatic/ingest exec wrangler tail --env production` 查看。分享日志前删除密钥、cookie 和签名令牌。

## Google 登录（可选）

创建 Google OAuth「Web 应用」Client，在「已获授权的重定向 URI」里每个部署登记一个：设了 `COOKIE_DOMAIN` 时是 `<ALLOWED_ORIGINS 第一项>/api/v1/auth/google/callback`，没设时是每个要用 Google 登录的来源各一个 `<来源>/api/v1/auth/google/callback`（API 单独一个主机时，用 `API_PUBLIC_URL` 代替 `<来源>/api/v1`）。本地部署登记 `http://localhost/api/v1/auth/google/callback`。在 `.env` 设置 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET`，两项都只给服务端读，两项都设了登录页和注册页才显示按钮。

Google 登录经服务端整页跳转，改这两项只需重启服务端，不用重新构建前端。Google 不接受裸 IP 作重定向地址（localhost 除外），请用 localhost 或 HTTPS 域名。Google 不可达时仍可用邮箱登录。
