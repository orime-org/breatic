# Architecture

breatic monorepo 的完整工程参考,合三份文档于一处:**Backend** 架构(11 package + 3 服务)、**Frontend**(`packages/web`)、**Desktop client**(`packages/desktop`)、以及全栈**函数定义编码规范**。行为 mandate(DD / TDD / 红线 / 判定题)在仓库根 [`AGENTS.md`](../AGENTS.md#rule-files);本文写"怎么做的细节"(技术栈 / 包依赖 / 数据流 / 命名 / 节点模型 / token / 函数注释格式),mandate 指向这里。

- [Backend](#backend) — 技术栈 / 11 package / 3 服务 / 画布协作 / 记忆条目 / Worker / Mini-Tool / 生成模板 / Agent tools / 配置 / 日志
- [Frontend](#frontend) — `packages/web` 技术栈 / 7 层 layered / 节点模型 / 命名规范 / 路由 / 源码布局
- [Desktop client](#desktop-client) — `packages/desktop` 的 Electron 外壳 / 品牌包 / 系统浏览器登录 / 连不上页面 / 自动更新
- [Coding standards (function definition format)](#coding-standards-function-definition-format) — 函数注释 / 显式返回类型 / 异常类型格式 + CI 强制

## Backend

### Product

面向创意团队的实时协作 AI 工作空间。全栈 TypeScript monorepo,11 个 package + 3 个运行时服务。

### Tech stack (backend)

| Layer | Tech |
|---|---|
| Runtime | Node.js 24 (24.15 or later) |
| Language | TypeScript 5.x strict |
| Monorepo | pnpm workspaces + Turborepo |
| HTTP | Hono |
| ORM | Drizzle ORM |
| DB | PostgreSQL (postgres.js driver) |
| Cache / Queue / PubSub | Redis (ioredis) + BullMQ |
| AI | Vercel AI SDK |
| Realtime collab | Hocuspocus 4.6.0 (Yjs server) |
| Validation | Zod |
| Test | Vitest |
| Logging | pino (main-thread `multistream`) |

Frontend stack: see [Tech stack (frontend)](#tech-stack-frontend).

### 11 packages

```
packages/
├── shared/   # 浏览器安全的 Zod schema、类型、常量和共享协议；space-content 子路径承载 Timeline 文档初始化与读取、Space 媒体引用提取,以及网页动画契约(Manifest、执行输入、预览 token、容器作业协议、帧就绪桥脚本)
├── core/     # 后端共享内核 barrel (@breatic/core) — 纯地基,零 AIGC 业务
│              auth/(共享鉴权内核:projectMembers.repo + projectAuth.service〔loadProjectRole〕,collab+server 共用) ·
│              db/(schema.ts 79 表) · secrets/(provider-key-box〔账号自带 key 的 AES-256-GCM 封存与开启〕/own-token〔自家 token:前缀加随机加校验位〕/recent-secret-registry〔运行时才有的密钥按值登记给遮挡器,每类留最近若干个〕) · i18n/(node 适配器 loadLocales/runWithLocale) · activity/(project-activities.repo) · asset/(asset.repo〔资产账本与 Project 素材关系的唯一 SQL owner〕/project-asset-reference.service〔登记媒体解析、关联与授权读取〕/project-media-backfill〔历史来源分页协调〕) · project/(projects.repo / project-edits.repo) · timeline/(execution-change〔执行变化写进 task-events 流,由 collab 写进执行所在 Space 的文档〕) · infra/(redis〔含 pub/sub〕/queue〔含本进程正在跑的 job 登记、暂停全部 worker、把在跑的 job 放回 wait〕/storage/session-store/control-events/rate-limiter〔多道额度一次判定的 Lua 滑窗〕/client-identity〔server 限流和 collab 连接准入共用的来源判定:回环豁免、取 nginx 的 x-real-ip、IPv6 归并到 /64〕/event-stream〔任务事件总线的 Redis Streams 发布〕/member-change-listener〔`project_members` 触发器通知的 LISTEN〕/connectivity-check〔启动时的 PG/Redis 连通检查〕/health-server〔`/healthz`〕/graceful-shutdown〔先放监听端口再整体限时收尾,期限到了没收完时交给调用方做最后一步〕/logger/mailer〔`sendMail`〕/request-context〔AsyncLocalStorage 请求上下文〕/retry〔BullMQ 重试策略〕/idle-socket-dispatcher〔任务链上 Node `fetch` 的 undici dispatcher〕/errors〔跨 library/application 边界的类型化错误〕) · config/ · app-errors
├── domain/   # server+worker 共享 AIGC 业务内核 (@breatic/domain,collab 永不碰) — asset(上传与报告登记 / 媒体回填来源 / 回收队列)· auth(studio 级鉴权:studioAuth.service + studioMembers.repo)· credit · task(含 markCompletedAndBill:任务标完成与记下扣费请求同一次提交，扣费由 credit 的 settleCharge 另行结算 + upstreamStep.repo〔`task_upstream_steps`,容器类 mini-tool 的 `container_job` 这一步、计划视频工具每一步的计划作业与消费(`miniToolPlanJob`、`miniToolConsumption`)、一次画布生成要多个结果时每个结果的结果步骤,以及 provider 之前的旧任务留下的每次上游调用〕+ upstreamClone.repo〔`studio_upstream_clones`,studio 克隆过的音色 / 人声〕)· node-history · agent(agent-config〔模型+指令+工具的唯一装配点〕/turn-finalizer/tools/model-call)· provider(instance〔provider 实例〕/provider-config-loader/account-keys.service〔Studio 付款账号带来的 key 与模型选择,只读封存文本〕/provider-keys〔一次调用用谁的 key:开启 key、交给 provider〕)· model-catalog · node-task(PR4 自 core 迁入,各域 *.repo/*.service 功能文件夹)· understand(按输入顺序读取一批媒体并按请求限制调用模型；单个超限音视频切段后组成有序批次，每批一次理解请求；Agent 与 worker 共用)· activity(project 活动写入 service)· canvas-node(节点状态事件)· mail(通知邮件的 `mail` 队列)· timeline(timeline-execution.repo〔网页动画执行行与状态迁移,运行数门禁也经它计数和放行〕/ timeline-queue〔`timeline` 队列契约〕/ 网页动画源版本 repo / 执行用量的 operation key)· mini-tool(计划视频工具的受理、冻结计划、消费、结算与交付,容器分析)· presentation(呈现钉住与派生对象的回收登记)· sweep(到期扫描一轮的内容 deadline-sweep.service + 读数据库时钟的 database-clock.repo)· notification(通知 repo)· project(Project 转让 repo 与到期写入 transfer-expiry.service)· request(邀请和申请链接用的 share-token)
├── server/   # HTTP 壳 (Hono): routes/(account/auth/byok〔BYOK 设置:存、检测、删 key,模型选上游,Project 的 key 计划〕/chat/canvas/credits/decisions/mini-tools/mini-tool-analyses〔场景切点等分析的受理与读取〕/models/projects/project-assets〔Project 素材目录(视频、图片、音频)、规范素材与 Timeline limits 读取〕/timeline〔网页动画执行(路径沿用 /timeline):接受制作、修改和导出,Motion Space 的三组列表,Timeline 选择框的结果列表,单条读取,网页源解析,取消,签预览地址〕/members/project-invitations/project-join-requests/role-upgrade-requests/notifications/annotation-notices〔`POST /projects/:pid/annotation-notices`:页面写完批注后发起的提及、回复通知;editor 起，限流 `annotation-notice`,每组收件人上限读 `config/limits.yaml` 的 `annotation_notice_max_recipients`;服务端只留 Project 成员、去掉写的人，同一人既被提到又该收回复时只发提及〕/studios/subscription/referral/payment〔这三组把会员、推广码与积分包购买的用户请求转给收款服务,经 `commerce-forward.ts`〕/tasks/text-tools/users/activities〔project 活动流读取〕/video-presentation〔读取已登记视频的呈现、修复失败的呈现准备〕/assets〔上传握手 + 删除上报〕/studio-page〔Studio 页唯一的轮询〕/internal〔后台与收款服务调的内部接口及授权表,只挂在 `internal-app.ts` 的第二个 app 上〕) + middleware/(路由层=接线员,不写业务;`rateLimitFor` 限流走 `config/rate-limits.yaml`;`runOnce(scope)` 让一次按下只执行一次——按 `Idempotency-Key` 认领一条 Redis 记录,执行中的重发答 409,执行完的重发回放存下的答复,同键不同请求体答 422,缺键答 400 并带 `error.reason: "request_shape"`,挂在十五个入口上、每个入口前面都先限流;`validate(target, schema)` 是路由校验请求的唯一入口——包一层 `@hono/zod-validator` 把它「自己发响应」变成「抛 `ValidationError`」,于是校验失败也走 `errorHandler` 这一个出口;失败里有结构类 zod 错误(缺字段、类型不对、多出的键、不认识的枚举值,或带 `REQUEST_SHAPE_PARAMS` 的 refine)时抛它的子类 `RequestShapeError`,出口在信封里加 `error.reason: "request_shape"`,web 据此判断是不是旧页面(请求体读不出来的 400 也带),取值超限、格式不对不带;解析通过后,值里任何字符串(含对象的键)有 NUL 或孤立代理字符时抛子类 `UnstorableTextError`(数据库存不下),所有路由、所有请求部位都查,转存的请求体换成真实内容后再查,答不带 `request_shape` 的 422,出口上报路径和登录用户,server 记 `request_unstorable_text` 警告;`localeMiddleware` 用 AsyncLocalStorage 钉住这次请求的语言,出口那里还读得到;`internal-signature` / `internal-auth` / `internal-errors` 只给内部 app 用:签名与随机数校验、`{ code, detail?, reason? }` 的异常出口;`rateLimitFor`、`runOnce`、`errorHandler`、internal-auth、internal-errors 的实现在 core 的 `src/http/`(core 不打日志,事件交给调用方),server 的 `middleware/` 只把它们接上自己的日志、Redis 与配置;`validate` 和 internal-signature 由路由和内部 app 直接从 `@breatic/core` 引入;`localeMiddleware` 在 server 的 `middleware/i18n.ts`) + modules/(server 私有领域,**按域分功能文件夹**,每域 service+repo+test:account/activity〔活动流写入 + 读取〕/asset/auth〔含 user.repo + recovery-code + signup-code〔启用邮件时的待验证注册,存 Redis〕〕/commerce〔收款服务的客户端、发件箱中继、内部接口背后的账号与积分包事实、订阅事实与退款步骤的写入、购买历史合并〕/conversation/credit/decision/memory/mini-tool〔`POST /mini-tools` 开跑前的判定:模型工具钉死的模型与取值、容器工具读的存储 key、积分预检额〕/notification/project〔含 projectMembers〕/project-invite〔含 project-invite-mail〕/project-join-request/recent/role-upgrade-request/studio/task〔节点任务行的开启与计数发布〕/text-tool/web-animation〔网页动画执行的接受与读取;授权表 timeline_execution_grants 只由 web-animation-grants.repo 读写,列表与单条读取共用同一个有效授权条件〕,barrel index.ts re-export) + agent/(agent 一轮对话的装配:上下文、预算、记忆整理、消息压缩、工具收尾) + utils/(通知邮件、SSE 流、after-reply 等小工具;邮件外壳在 domain 的 `mail/mail-shell.ts`,keyset 分页、请求指纹、前端地址在 core 的 `src/http/`,时区与可存储文本在 core 的 `src/util/`) + infra/(metrics) + config/(auth/credits/text-tools/limits/rate-limits/idempotency/legal/maintenance;**运行参数一律 yaml、禁硬编码**)(healthz 走独立 :3001 进程;后台内部接口走第二个监听,见下面「3 services」)
├── worker/   # BullMQ 壳: handlers/(dispatch.ts=6 路分发 + model-task / media-run〔模型任务经 provider 的单子跑:单子存在任务行上,每次取出交回 provider;旧任务留下的 `task_upstream_steps` 由 provider 转成单子;克隆缓存写进 `studio_upstream_clones`〕+ cost-wait〔上游还没报花费的任务先交付、冻结不放,延迟补查后扣费〕+ container/run-container-job〔容器类 mini-tool:向 ingest Worker 提交作业后睡下,作业状态变化的完成消息把它叫醒再读报告;一直没有消息就睡到截止前的最终查询〕+ upload-finish / url-ingest〔经 ingest Worker 建 `up_` / `ft_` 实例后睡到最终查询,结果由拉取循环按完成消息登记〕+ timeline/〔`timeline` 队列:向 ingest Worker 提交、读取网页动画的制作、修改和导出作业并结算,进度和结束经完成消息叫醒,取消由 server 在用户取消时发一次;`timeline-sweep` 定时分批走遍每一行未结束的执行,补回丢失的作业、让过了截止的 `awaiting_landing` 行结束〕+ deadline-sweep〔到期扫描:每轮告诉页面上一轮以来到期的通知、积分冻结、转让和 3D 任务行〕+ settle-charge〔任务完成、Timeline 执行和补扣按 id 结算已记下的扣费请求时共用的入口，不抛错，日志带用户和金额;按次补记的用量(usage-lookup)走 `chargeOnce`〕+ credit-charge-sweep〔定时补扣还在 pending 的扣费请求〕+ commerce-lot-mirror〔每天把有变化的付费积分包生命周期再发一次给收款服务的镜像〕+ slot-wait-sweep〔定时查排队等运行名额、太久没被闸门判过的任务:它的 job 已结束或已不在队列里,就把任务判失败、放掉积分冻结〕+ mini-tool/〔计划视频工具的执行、容器分析、交付、消费查询与 `mini-tool-settlement` 队列;`recover-planned-run` 结束 job 已丢的运行〕+ planned-run-sweep〔定时找出不会再被 job 取到的计划运行,经 `recoverPlannedRun` 结束〕+ video-presentation〔平台付费的 `video-presentation` 队列:驱动已登记视频在 ingest Worker 的呈现准备〕) + completions/(pull-loop〔每个 worker 进程一个,拉 ingest Worker 的共用完成消息收件箱:按消息里的等待方叫醒睡着的任务,上传收尾和拉链接的消息直接登记(带 `stepOutput` 的拉链接消息写进计划视频工具的模型步骤,再叫醒运行)，波形就绪的消息发给引用这段音频的每个 Project〕) + 根(index 入口 / voice-samples〔维护样音的人本地跑的入口,生成固定样音地址还缺的样音〕/ bootstrap-config) + runtime/(spawn / tempdir,样音入口跑本地 ffmpeg 用)
├── collab/   # Hocuspocus 独立进程: hooks/(auth/meta-write-attempt-log/presence/awareness-identity/presence-wiring/unload-gate〔文档离开内存前的最后一次存盘〕) + services/(persistence〔谁可以写库的唯一决定处〕/store-tracker〔有没有没存下的内容 + 一次性 arm〕/store-loop〔10 秒一轮的定时存盘,唯一的重试机制〕/store-alert/rescue-file〔存不进库时内容落本地,永不自动清理〕/stream-group-consumer〔两条跨服务流的消费组:每个实例是组里一个消费者,一条事件只到一个实例;按 key 一次一轮、只读开得了的量、失败退避后进死信流、停止时交出没做完的〕/stream-id/space-rpc/task-listener〔文档租约 + 交接记录 + 每节点版本号;`SPACE_TASKS_TYPES` 里的 Space 写变化版本号,Document 正文媒体块写 `document-upload`(`applyDocumentUpload`),这两种没有存活行的文档不打开、不写〕/space-tasks-version〔只写比文档里更新的流水 id〕/member-change-sync〔监听 `project_members` 的触发器通知,关掉这个人在该项目上的连接;每次开始监听按当前角色复查本实例全部连接〕/project-control-sync〔`activity:new`、`asset-peaks:ready`、`video-presentation:changed`、`scene-look:settled` 和 `connections:close` 五条项目控制频道〕/live-update-relay〔`live_updates` 触发器通知、`uploads:ended` 和 `chats:awaiting-read` 转成 meta 文档上的无状态消息,只发给本实例的连接〕/meta-signal〔在 meta 文档上按连接筛选发一条无状态消息〕/project-connections〔关掉本实例在某个项目上的全部连接〕/lazy-seed/lifecycle-listener/connection-registry/connection-tracking/role-recheck〔连接注册后再读一次角色,变了就按重新认证的原因关掉〕/session-revocation〔会话结束后关掉用它打开的连接:订阅 `sessions:revoked`,每次订阅确认后、按 `session_recheck_interval_ms` 定时、以及连接注册后各读一次会话〕/space-count-lock〔串行化改变 Space 数的 RPC〕/yjs-documents.repo/change-tracking〔文档改动计数挂在文档上,文档卸载即忘〕/project-space-list〔存在性判定用的 Space 名单〕/project-edit-recorder〔记项目「最近修改」,每实例按 `project_edit_touch_interval_ms` 节流〕/media-annotation-seed〔给这个功能之前存下的图片、视频、音频节点补上空的批注表 `annotationThreads`,照 `convertStoredTablesOnLoad` 加锁、重读再写〕/node-task-counts〔把任务计数事件写进 canvas 文档,只写比节点上更新的版本〕/document-schema-publisher〔把本次构建的文档编辑器词汇表写进 meta,让旧标签页知道自己过时〕/live-connections〔本实例的连接按 socket 索引〕/socket-liveness〔一次动静要一起刷的席位和在场〕/seat-handover〔降级一条连接(接管、竞争落败、失去席位)〕/with-timeout〔只给 store-alert 用的等待上限〕) + infra/(health-checks · connection-gate〔连接准入:升级阶段从原始对端地址裁决,规则是 core 的 `decideClientIdentity`(回环豁免、非回环取 nginx 的 x-real-ip 否则 403);再按地址给每条 WebSocket 计一次、超了 429;裁决本身随请求头传下去;每个文档只查封禁;鉴权失败时每条 WebSocket 第 1 次计一次,超过一个满额 project 的文档数(201)之后每次失败都计〕 · socket-ceilings〔库里几个「超了就关整条 socket」的上限,从 project 的 Space 上限(200 + meta)推导〕 · shared-throttle〔连接限流,计数和封禁在 Redis,按 IPv4 地址或 IPv6 /64 计数,落到几个实例都是同一个上限〕) + 根(index/hocuspocus 装配/bootstrap-config〔入口第一个 import,读 `process.env` 交给 `initCore`〕/config/sentry)
├── web/      # React app — see the [Frontend](#frontend) part
├── desktop/  # Electron 桌面客户端 (@breatic/desktop,别名 `@desktop`):窗口里开的是它那台服务器上的 web,不打包前端;工作区依赖只有 `@breatic/shared`。见下面的 [Desktop client](#desktop-client),规则见 [packages/desktop/AGENTS.md](../packages/desktop/AGENTS.md)
├── provider/ # 模型调用层 (@breatic/provider):负责选哪家上游、把我们的参数写成上游的字段、调用前估价、调用后的实际花费,应用层的全部模型调用都经它;不 import 任何 `@breatic/*`,自带 HTTP 模块;入口 `.` · `./pricing`(浏览器安全)· `./media`(只有 worker 用)· `./messages`(只有 ingest Worker 用:网页动画容器的 Messages 转发)。规则见 [packages/provider/AGENTS.md](../packages/provider/AGENTS.md)
├── integration-tests/ # 不构建、不部署:横跨两个以上服务的集成测试(src/__tests__/),加上所有起容器的集成套件共用的容器启动(src/test-utils/:containers 起 PG + Redis 并迁移两个库、env 把地址写进每个测试文件的 process.env)。服务源码按路径别名读,不声明 server / worker / collab
└── ingest/   # Cloudflare Worker(`wrangler`,不在上面那条依赖链上):浏览器把分片发给它,它转写 R2 的分片上传并边写边算 sha256。**字节也可以不经过任何人的手** —— 用户提交的外链和 AIGC 产出的链接都由 `ft_` Workflows 实例去拉(`POST /workflows/ft`),边拉边写边算。**超过一次请求的活都在 Cloudflare 上跑、经完成消息回来**:三个 Workflows —— `up_`(上传收尾:浏览器上传和 worker 写入的 AIGC 产出字节都经 `POST /uploads/{uploadId}/complete` 建它)、`ft_`(拉链接)、`pk_`(读音频峰值写在音频旁边,写一条没有等待方的「波形就绪」消息)—— 和各个容器 Durable Object 在状态变化时往 `CompletionOutbox` Durable Object 写一条完成消息,由我们的服务去拉(见 [3 services](#3-services));实例 id 由键算出(前缀加 SHA-256 前 40 位),同一 id 再建碰到的是原来那个,所以同一件活不会起两次,出错的实例也从不重启,由等它的一方按失败结算;三个 Workflows 的已结束实例保留一天(`default_retention`)。**下载不经过它**:画布节点菜单和文档媒体工具栏的「下载」共用 `downloadAsset`，直接打开资源地址加 `download=1`(`web` 的 `lib/download.ts`)，保留已有查询参数，不经过后端下载接口,资源域名上的 Cloudflare 响应头规则给带 `download` 参数的请求答 `Content-Disposition: attachment`,这个头是浏览器把跨域响应收进自己下载列表的唯一途径;用 `r2.dev` 地址读文件的部署配不了这条规则,那里点「下载」浏览器会直接打开文件。**它也跑容器类 mini-tool**:`POST /jobs` 提交、`GET /jobs/{class}/{id}` 读报告(都要共享密钥;作业状态变化经完成消息叫醒任务),每个作业一个 Durable Object(`MiniToolContainerStd1` / `MiniToolContainerStd4`,按实例规格分两类),容器里跑 ffmpeg(`container/mini-tool-run.ts`),源对象先整份下载、产物写回 R2;计划视频作业(`schemaVersion: 2`,`container/plan-run.ts`)经回环读取器原地读工具源,同一作业 id 带不同请求答 409;读写都经 Worker 的出站处理器、只放行作业点名的 key。**它也准备视频呈现**:`POST /video-presentation`(共享密钥)按规范 key 进 `MediaContainer` Durable Object,由它保存呈现状态、探测源、规划帧网格并发布描述文件;媒体镜像还带一个隔离的 Python 场景分析(`container/analysis-runtime.py`)。**它也跑长媒体理解的切段作业**:Agent 与画布调用 `/long-media/jobs`,切段的每次状态变化经完成消息送达;每个作业由 `LongMediaContainer` Durable Object 持有,Cloudflare Container 探测源媒体并运行 FFmpeg 切段,受限写入路径把片段登记到 R2。模型理解请求由 Node 的 domain 执行。**它也跑网页动画作业(可选)**:制作和修改每个作业一个 `WebAnimationContainer` Durable Object(独立镜像 `web-animation.Dockerfile`:Node、Chromium、DeepSeek Harness),导出每个作业一个 `WebAnimationRenderContainer`(独立镜像 `web-animation-render.Dockerfile`:HyperFrames producer、Chromium headless shell、FFmpeg),worker 经 `POST /jobs`、`GET /jobs/{WebAnimationContainer|WebAnimationRenderContainer}/{id}` 提交和读取,server 在用户取消时调一次 `POST /jobs/{WebAnimationContainer|WebAnimationRenderContainer}/{id}/cancel`,worker 对运行中作业的读或提交三次发送后仍失败、执行写成失败时也调一次(提交答 503、容器没起来的除外);容器的模型调用经 Worker 的 `model.local` 交给 provider 的 Messages 转发,按作业带来的计划依次试各家上游;Worker 不存模型 key,也不调用我们的接口:worker 每次提交制作或修改作业时读出这次运行用的 key(执行记了账号 key 行就按行读账号的 key,行已被替换或删除则提交前以 `account_key_missing` 失败;否则读部署的 key),用 `INGEST_KEY_SEAL_PUBLIC_KEY` 封成 JWE 随任务提交;Worker 用 `KEY_UNSEAL_PRIVATE_KEY` 解开后只放在任务对象的内存里,不写进存储、任务记录和日志,任务对象中途重启丢了 key 时下一次模型调用以 `key_lost_on_restart` 失败;账号 key 被上游拒绝时以 `account_key_failed` 失败,不换回部署的 key;导出不调用模型、不带 key,产物写在私有 `web-animation/` 前缀下;浏览器经签名的 `GET /web-animation/{token}/index.html` 在沙箱 CSP 下读包,字体集是静态资源。没配对应绑定(`WEB_ANIMATION` 或 `WEB_ANIMATION_RENDER`)、或制作作业不带模型计划时这几个作业路由答 501 `feature_disabled`;Worker 没配 `KEY_UNSEAL_PRIVATE_KEY`、制作作业提交没带 key 或解不开时也答 501 `feature_disabled`;部署对计划里每一家都没有 key、或没配 `INGEST_KEY_SEAL_PUBLIC_KEY` 时,worker 在提交前就以 `feature_disabled` 失败,日志写明缺的变量。**它也替 Agent 读网页**:server 调 `POST /page-reads` 起读,等待方是本进程的收件箱,读完的完成消息到了再按请求 id 调 `GET /page-reads/{id}` 取结果,用户停止时调 `POST /page-reads/{id}/cancel`(都要共享密钥);每次 `web_fetch` 调用起一个 `WebReaderContainer` 实例(`src/web-reader-container.ts`,读完或过了这次调用的截止时刻就销毁),容器里是 Chromium headless shell(`web-reader/`),它发出的每个请求都经 Worker 的出站函数 `webReaderOutbound` 重新发出:IP 字面量和 localhost 一律拒绝,`redirect: "manual"` 让每一跳都回到这里再判。
│              **零常驻状态** —— 一次上传要记住的 R2 `uploadId` 和每片 etag 由发起方持有、每次请求带回来;收尾由我们的 server 发起,它把真实字节数和 hash 答在响应里、不回调我们任何地址(机制见下面的「存储层」)
config/ locales/ skills/ (git-tracked)
```

**包依赖方向:** `shared(零依赖,前后端共用) ← core(后端共享内核) ← {domain, collab}`;`domain(server+worker 共享 AIGC 业务) ← server / worker`;前端 `web ← shared` 不依赖 core/server;桌面客户端 `desktop ← shared` 同样不依赖后端包。**`@breatic/domain`**:server+worker 共享、collab 永不碰的 AIGC 业务(资产 / studio 级鉴权 / 积分花 / 任务 / 节点历史 / agent / model-catalog / node-task)单独成包,`lint:dependency-cruiser` 的 `collab-no-domain-import` 规则守卫 collab 不 import domain(业务归属:credit/task/node-history/agent/model-catalog/node-task + 各自 repo 与通知邮件的 `mail` 队列在 domain;user.repo/邮件模板/text-tools 在 server;发信的 `sendMail` 在 core;core 是纯地基)。**严格边界**:server 不 import worker,worker 不 import server;**模块化单体**:core 只放全后端共享内核(共享鉴权 + infra + schema + 跨服务事件协议;AIGC 业务钱/任务/节点历史/agent 等已迁 `@breatic/domain`),**服务私有领域逻辑归各自服务**(server 私有业务在 `server/src/modules`,经三层边界:路由层=接线员 → 业务 service 层 → core 共享内核;`lint:dependency-cruiser` 的 `library-no-app-import` 规则守卫 core/shared 不反向 import 服务包)。collab 依赖 core infrastructure(`createRedisClient` / 日志 / 配置),production-safety 配置不 raw 实例化。鉴权 / 会话 / 成员事件这类**全后端(含 collab)必须一致**的逻辑属 core 共享内核,collab 用 core 的统一鉴权;**鉴权统一**:collab `hooks/auth.ts` 调 core 的 `getSession` + `projectAuthService.loadProjectRole`,跟 server 共用同一套原语。**DB 适配统一**:collab 不手搓 postgres.js 连接池——`yjs_documents` 的持久化(`persistence`)/ 存在性判定用的 Space 名单(`services/project-space-list.ts`,**只在本进程还没持有那份 meta 文档时经载入路径读一次**,见 Canvas collaboration 段)/ space-rpc 软删·恢复全走 **collab 本包**的 `services/yjs-documents.repo.ts`(那张表的唯一 repo 家,一表一 repo),经 core 的 `yjsDb` 单例跑 Drizzle;健康探针走 `pingDb()`、boot 连通性走统一的 core `checkInfraReady(redisClients)`(各服务传自己依赖的 Redis 单例:server/worker `{general,queue,stream}`、collab `{general,stream}`);collab `postgres` 无直接依赖。**全项目 postgres.js 驱动只在 core,Drizzle 是唯一查询适配层**;每个连接池的排队等待和新建连接都有上限(`config/database.yaml` 的 `queue_timeout_s` / `connect_timeout_s`,由 `createPgClient` 统一加上),每次超时经 core 的 `onDatabaseWaitTimeout` 由 server、worker、collab 入口记一条 `db_wait_timeout`,带主库池和 Yjs 池的 `max` 与当时连接数(`connections` 等于 `max` 且 `idle` 为 0 是连接全忙,`connections` 为 0 且 `opening` 大于 0 是数据库连不上;两个池都显得空闲的那条，来自 postgres.js 给 `listen` 单独开的连接);core 的 `db` / `yjsDb` 是 `bindToOpenTransaction` 包出来的代理:同一异步流程里有打开的事务时,经它们发的查询跑在那个事务上(事务里再借第二条池连接,并发达到池大小时整个服务拿不到数据库,直到排队超时让等待的请求失败),事务里再开 `transaction` 是一个 savepoint,事务回调结束后绑定失效,之后发出的查询走外层还开着的事务,没有就回到连接池;在事务里建好的查询对象跟 `tx` 一样属于该事务,须在回调里 await;CI 守卫 `breatic/no-postgres-outside-core`(驱动只许 core)+ `breatic/no-yjs-documents-outside-repo`(一表一 repo)+ `breatic/no-raw-sql-outside-repo`(现扫 collab,本包零裸 SQL)。**Redis 适配同理统一**:`ioredis` 驱动也只在 core(工厂 + 单例 + `pingRedis` + re-export `Redis` 类型),collab/domain 删直接依赖、`Redis` 类型从 core 拿;collab 会话查走 `getRedis()` 单例,**但订阅 / 阻塞流 / Hocuspocus pub-sub 等专用连接保持独立**(Redis 协议要求每角色独占 socket,连接数收不了,跟 postgres 单池本质不同);跨服务 stream key `:stream:task-events` 收成 core 的 `taskEventsStreamKey()` 单一来源(消灭 worker 发布侧 + collab 消费侧各造的静默断风险);CI 守卫 `breatic/no-ioredis-outside-core`。

**Package exports:** shared/core 导出 `./dist/index.js`(行业标准),本地和 Docker 统一走编译产物。路径解析通过 `MONOREPO_ROOT`(向上查找 `pnpm-workspace.yaml`)。

### 3 services

| Service | Port | 端口来源 | Responsibility |
|---|---|---|---|
| API | 3000 | `PORT` | HTTP 请求 + Agent 聊天 SSE + Text mini-tool SSE |
| Collab | 1234 | `COLLAB_PORT`(跟另两个服务端口一样在 core env schema;`collab.yaml` 只剩行为参数)| Yjs 文档同步 + PG 持久化 + Redis 跨实例 + 消费 Redis Streams 写 canvas 节点;连产品库只用自己的账号 `COLLAB_DATABASE_URL`(角色 `collab_writer`,只写 `COLLAB_WRITE_SCOPE` 列的 4 处),启动时 `checkWriteScope` 核对写权限、不符就退出;不开任何队列(`forbidQueues`、dependency-cruiser `collab-no-bullmq`) |
| Worker | — | — | BullMQ 任务执行 → 存 DB → Redis Streams publish NodeEvent → Collab 写 Yjs;另发 server 放进 `mail` 队列的通知邮件;配了 Google Ads 时上传 `ads-conversion` 队列里的转化(Data Manager API,最多尝试 5 次,结局写回 `ads_conversion_uploads`) |

三个 healthz 端口(3001 / 1235 / 9101)同样从 env 读(`SERVER_HEALTH_PORT` / `COLLAB_HEALTH_PORT` / `WORKER_HEALTH_PORT`)。**同一台机器上跑多个 worktree 时这些默认值会互撞**,尤其 BullMQ 队列共享会让一个 worktree 的任务被另一个的 worker 执行 —— 整套偏移方式见 `.env.dev` 顶部的 "Running several worktrees at once"。

**worker 实例排空**(发布时一次停一个实例):部署方向 worker 进程发 `SIGTSTP`,这个实例停止领 job、停止拉完成消息(正在挂起的那次拉取当场中止),手上正在跑的 job 照常跑完;`/healthz` 返回体的 `drain` 字段报 `state`(`running` / `draining` / `drained`)、开始时刻 `since`、各队列正在跑的 job id(`active`)和总数(`activeCount`),由 `worker/src/drain.ts` 维护。部署方读到 `drained` 再发 `SIGTERM`,进程马上退出;别的实例照常领 job。任何 `SIGTERM`(排空过或没排空)都走同一个关机流程(`worker/src/shutdown.ts`,一个进程只跑一次):先停健康检查,再在 4 秒期限内关闭各个 worker;期限到了还有 job 在跑,就把它们放回 wait(`moveToWait`,不增加重试次数),等 Redis 答复最多 `config/worker.yaml` 的 `shutdown_requeue_timeout_ms`,随后退出,别的实例立即接手;没能放回的 job 等锁过期后再被领走(锁时长是 `lock_duration_ms`,`lock_duration_per_queue_ms` 里列出的队列用它自己的值,如 `provider-sync` 的 60 秒)。

**ingest Worker 的结果经完成消息回到我们这边,Worker 从不连我们**(`config/worker.yaml` 的 `completion_pull`):Worker 上的活(上传收尾、拉链接(含 AIGC 产出的转存)、容器作业、长媒体切段、Agent 读网页读媒体)在状态变化时往 `CompletionOutbox` Durable Object 写一条消息,消息带上发起方交给它的等待方。worker 服务每个进程跑一个拉取循环(`worker/src/completions/pull-loop.ts`,不是队列任务、不占处理位),拉共用的那个收件箱:`{queue, jobId}` 等待方的消息把睡着的任务 `promote` 叫醒,上传收尾和拉链接的消息直接登记(带 `stepOutput` 的拉链接消息除外:`recordModelStepOutput` 把它写进计划视频工具的模型步骤,`derived` 是钉在运行上、不进资产账本的派生对象,`staged` 留到提交点再登记,然后叫醒这次运行)，波形就绪的消息发给引用这段音频的每个 Project;每个 server 进程启动时生成进程 id,拉自己的收件箱(`completions:server:<进程 id>`),按 key 交给本进程里等着的 Agent 回合。拉取和确认照 Cloudflare Queues 拉取接口:`POST /completions/pull` 租出一批、没消息时挂起最多 `wait_ms`,`POST /completions/ack` 只认当前租约,租约到期没确认的消息回到待取;消息一直留到被确认,超过 `completion_retention_ms` 没人确认的才删(共用收件箱删时记错误日志)。所以一个 Worker 只能接一套服务:两套服务拉同一个共用收件箱会互相拿走结果。**等 ingest Worker 上的活不靠轮询**:建好远端的活就带着截止时刻睡下,消息来了提前醒;一直没消息就睡到截止前 `final_check_lead_ms`(`config/node-tasks.yaml`)读一次远端状态,还没完再按 `poll_interval` 复查到截止;这一次读本身失败只靠 `httpRequest` 的三次发送,仍失败就按失败结算,用户重新发起。两个服务的 `/healthz` 返回体带 `completion_pull`(最近一次拉取成功的时刻和最近的错误),只展示、不影响健康状态。

**后台内部接口是 API 进程里的第二个监听**:`INTERNAL_API_ENABLED=true` 才开(默认关),绑 `INTERNAL_API_HOST:INTERNAL_API_PORT`(默认 `127.0.0.1:3002`),跑 `internal-app.ts` 建的第二个 Hono app,它的路由一条也不挂在公开 app 上。调用方是后台和收款服务:每个请求带 HMAC 签名和一次性随机数,后台用 `INTERNAL_API_SECRET`、收款服务用 `COMMERCE_API_SECRET`(轮换期间各自的 `_PREVIOUS` 签的也认),收款服务只能进 `/internal/v1/commerce/`,授权表没列的方法与路径一律 403;请求体里有数据库存不了的文字(NUL、孤立代理项)一律 422;谁连得到这个端口,由端口发布到哪里决定。开着它时,同一进程里还跑存储维护循环(`startMaintenanceLoop`),卖东西的部署再跑收款服务的发件箱中继(`startCommerceRelay`);维护循环另由 `config/maintenance.yaml` 的 `enabled` 控制，仓库里默认关。

### Explicit offline maintenance

The signed internal listener also mounts `/internal/v1/maintenance`. Queue readings use the actual BullMQ `tasks` queue and retain independent waiting, paused and prioritized counts. Reclamation accepts only explicit `storage_reclaim_queue` identities from a persisted actor-bound preview; it never expands keys by a suffix or scans a bucket for guesses.

`core/maintenance/maintenance.repo.ts` owns the maintenance preview, immutable operation/control decisions, permanent exact-key association, lease, round and physical-attempt records. The original acceptance is separate from initial progress, subsequent rounds and the latest known physical observation. History pages use the operation/round-number index in descending order, with an operation-bound round UUID cursor; the first run is always read independently. Each original enabled scope is checked again, including keys previously observed missing. Owner pause/resume uses independent idempotency keys and a version check; a no-change action saves its own receipt without changing the switch revision. Initial failed progress has a separate resume action.

Asset registration and physical admission share a transaction-scoped advisory lock on the exact key. Admission persists a registration stop before any DELETE. A later report recovers an existing canonical asset or receives `StorageKeyRetiredError`; it cannot create a live reference to the retired key. Eligibility verifies global live references, the consumed original grant, a recoverable canonical winner, the protection period and direct readability of retained objects. New reclaim entries carry `origin_storage_key`; ambiguous legacy derivatives remain deferred. A `derived` entry is eligible only when no live presentation pin references it and its canonical key's current presentation descriptor does not name it; an unreadable descriptor refuses it.

The server's internal listener runs the bounded recurring loop and drains it before closing database/queue clients. Direct signed R2 HEAD, GET and DELETE operations are limited to its maintenance storage port (GET only reads a canonical key's presentation descriptor); ordinary uploads remain write-only. Per-key leases version writeback, and every physical response is retained even when stale. Pause stops new destructive work while permitting HEAD-only recovery of an outstanding call. `config/maintenance.yaml` defaults physical execution off; API capability distinguishes configured, enabled and available. With credentials configured but physical execution disabled, preview can read retained objects and an owner may save an immutable queued acceptance; the loop neither claims work nor calls R2. Existing acceptances are preserved while deployment configuration remains off. Production enabling requires deployment verification of the exact scope and operational settings.

### Running deployment identity

The authenticated internal listener exposes `GET /internal/v1/deployment-version`. It returns the running server image’s release and full source revision, together with the expected business migration watermark from that image and the applied watermark from its database. The route returns 503 when it cannot establish those values.

### Billing service

Credit-pack purchases, memberships, refunds, referral codes, promoter applications and the purchase and refund mails run in a separate billing service that holds the Stripe account; this repository has no Stripe SDK, webhook or billing module (repo-lint `no-billing-in-product`). Two switches decide what a deployment does: `CHARGING_ENABLED` records and deducts credits (unset falls back to the old `PAYMENT_ENABLED`), and a non-empty `COMMERCE_API_URL` makes the deployment sell through the billing service (`env.SELLING`), which requires charging, `COMMERCE_API_SECRET` and the internal listener.

The product forwards the user's purchase, membership and referral requests from their existing web paths to `/v1/users/:userId/...` on the billing service, signed as `product` with the request's language (`modules/commerce/commerce-client.ts`, `routes/commerce-forward.ts`). The billing service's answers, refusals included, go back unchanged; a billing service out of reach answers `503` with `error.reason: "billing_unavailable"`, and a deployment that does not sell answers `404` (`requireSelling`). The purchase history merges the product's lot rows with the billing service's not-yet-granted payments, and the membership panel shows the billing service's prices, falling back for `catalog_cache_seconds` to the last ones it read.

The billing service calls back on the internal listener under `/internal/v1/commerce/`, signed as `commerce`: `PUT subscription-facts/:deliveryId` stores a subscription's facts and settles the tier, `POST payment-grants/:paymentId` grants a paid credit pack, `POST refund-steps/:operationId/:step` moves a lot through a refund, `POST refund-lots/facts`, `GET accounts/:userId` and `POST accounts/lookup` read lot and account facts, and `POST conversions` reports a conversion. Each write runs once per key through `commerce_requests`: the same key with the same body replays the stored answer, refusals included, and a different body answers `422 idempotency_key_reused`.

The product tells the billing service about changes through `commerce_outbox` rows written in the same transaction as the change: a payment lot's lifecycle, an account erasure, a referral binding and an influencer being enabled or disabled. The server's relay (`modules/commerce/commerce-relay.ts`, running with the internal listener when selling) sends rows to `/v1/inbox/:outboxId` in order per aggregate, retries with backoff and moves a row that keeps failing to `commerce_outbox_dead_letters`, from which `pnpm commerce:requeue-dead-letters` puts picked rows back as new rows once the cause is fixed, marking each dead letter requeued so a rerun by reason skips it; a requeued row has a new id and seq, so every event type is idempotent at the billing service ([self-host/DEPLOYMENT-CONNECTIONS.md](../self-host/DEPLOYMENT-CONNECTIONS.md#back-office-internal-api)). Whoever commits a row in the server wakes the relay after the commit (`wakeCommerceRelay`), so it goes out at once; the relay's interval is the fallback for retries that came due and rows the worker wrote. A membership checkout or a later binding first sends the account's pending binding to the inbox itself, once, under the row's own delivery id and whatever its backoff (`sendPendingReferralBinding`): a definite answer marks the row sent or moves it to the dead letters, an unavailable billing service answers 503 and leaves the row as it was; only the relay counts attempts. A pass goes on past a row it put into backoff, so one failing aggregate holds back only itself. The worker's daily `commerce-lot-mirror` job, run only where something is sold, resends the lifecycle of every bought lot changed within `lot_mirror_reconcile_window_days`, whatever its lifecycle; a lot that has not changed since is already in the mirror. Timings live in `config/commerce.yaml`.

A sign-up's referral code is checked with the billing service (`POST /v1/referral-codes/check`) before the account is created; an inactive code refuses the sign-up or is dropped as the path decides, and a code that cannot be checked is kept in the binding event for the billing service to decide. The web's referral entry points (the account menu's promoter entry, the sign-up and sign-in code field, the membership panel's referral section) show only while `REFERRAL_UI_SHOWN` in `packages/web/src/features/referral/referral-ui.ts` is true; it is false while the program is paused, and the server keeps serving the program either way.

Influencer sites are `<label>.partner.<COOKIE_DOMAIN>` hosts of the same deployment, registered and enabled or disabled by the back office through the internal listener (`POST /internal/v1/influencers`, `POST /internal/v1/influencers/:code/status`, `GET /internal/v1/influencer-operations/:key`; [self-host/DEPLOYMENT-CONNECTIONS.md](../self-host/DEPLOYMENT-CONNECTIONS.md#back-office-internal-api)). A new account records in `users.influencer_code` the enabled influencer registered on its sign-up request's `Origin` host, or `official` (`influencerCodeFor` in `modules/auth/influencer-code.ts`); every checkout carries that code in its snapshot (`takeCheckoutSnapshot`), and the billing service records it on the payment and settles each influencer's share. Every registered host, disabled ones included, is a trusted frontend origin for server CORS and collab admission (`isTrustedFrontendOrigin` in core, hosts cached for `trusted_hosts_cache_seconds` in `config/influencers.yaml`), and a status change reaches the billing service as an `influencer_status` outbox row.

### Exact credit amounts and operator grants

Credit balances, lots, holds, debts and ledger arithmetic use BigInt millionths through the shared `credit-amount.ts` contract. PostgreSQL retains `numeric(20,6)`; database and HTTP amounts serialize to canonical six-place decimal strings. Aggregates have no single-row magnitude limit. Vendor quotes remain numbers and enter one decimal coefficient/exponent half-up quantizer before whole-cent settlement; counts and cash cents remain numbers. `formatCredits` groups the BigInt integer amount and rounds its magnitude away from zero to credit cents. Chart weights alone narrow an exact ratio to a finite number.

The six public credit readers require `amountFormat=decimal-v1` before business reads or payment reconciliation. Their shared runtime schemas also parse replies in Web; designation replies use the same full lot view. A missing or unsupported marker returns 422 with `request_shape`. Existing stale-release handling offers Update only when a nonempty current build differs from a successfully read latest build. A new page rejects an old server's number-valued reply as a reading failure. Server, Node worker and Web must deploy matching contracts; a rollback retains this decimal contract when expanded amounts already exist.

Signed internal operator grants accept compensation or gift quantities from 0.01 through 99999999999999.99, with at most two decimal places. The product resolves and locks the account's personal Studio, records the immutable original operation, creates the source receipt and lot, and repays the Studio debt with the same `min(debt, lot remaining)` function purchased designation uses, all in one transaction. Gift receipts distinguish registration from operator funding; account lot and acquisition views carry `giftOrigin`.

The shared Web source formatter preserves the recorded funding facts across acquisition, assignment, refund and Studio credit views. Its five-locale categories and receipt details are:

| Recorded source | Category | Receipt detail |
|---|---|---|
| `gift`, `giftOrigin=registration` | Trial credits | Registration gift |
| `gift`, `giftOrigin=operator` | Gift credits | Operator gift |
| `compensation` | Gift credits | Compensation |
| `enterprise` | Enterprise credits | Business purchase and the original contract reference |

An unrecorded gift origin keeps the Gift credits category and has no inferred receipt subtype. Online purchases retain their Purchase label. Registration and operator grants are fixed to the personal Studio selected by their creation path. Payment and enterprise lots can be assigned to a personal or team Studio the account administers, reassigned or released; assigning them uses the same debt-repayment function. The refund view labels its published terms as online credit purchase refund rules; an enterprise row directs the user to the contract representative through `offline_contract`.

A pre-existing manual gift can be adopted only through the migration-only `legacyGiftConfirmation` option after its private receipt and current funding facts have been verified. Its source and lot identities, original amount and time, current balance, ledger and holds stay unchanged. The receipt remains `origin=operator`; `legacy_confirmation` records the current confirmation and its evidence digest while the unknown original reason, operator and operation key remain null. This branch is mutually exclusive with registration claims and newly audited operator grants. The migration uses a dedicated connection, fails closed without an exact single confirmation, and rolls all pending entries back on failure. Existing installations receive the same metadata constraint through the following migration; their previously recorded migration hashes and timestamps are retained.

### Enterprise credit purchases

Corporate payments collected under an offline agreement are entered through the signed internal listener. The request targets an account with current, complete enterprise membership. The product reads the account's current contract and membership revision before confirmation and checks them again while holding the account lock. `CHARGING_ENABLED` also controls purchase eligibility.

| Method and path | Result |
|---|---|
| `GET /internal/v1/accounts/:userId/enterprise-credit-purchases/profile` | Current account, enterprise state, revision, contract, expiry and purchase eligibility; HTTP `404` for an absent live account. |
| `POST /internal/v1/accounts/:userId/enterprise-credit-purchases` | An immutable `applied` or `refused` creation decision, both HTTP `200`. |
| `GET /internal/v1/enterprise-credit-purchase-operations/:key` | The originally stored creation decision; HTTP `404` for an unknown key. |

The strict write schema contains `credits`, a required `reason`, `expectedEnterpriseRevision` and `expectedContractNumber`. Quantities use the same two-decimal range as operator grants. The contract reference is trimmed and contains 1–128 characters; the reason is trimmed and contains 1–500 characters. Both reject NUL. The positive integer revision and contract must match the locked live agreement. The `Idempotency-Key` is `bo-<UUID>`, and the signed administrator identity supplies the original operator.

The transaction locks the original operation key, replays a matching fingerprint, and then locks the account. Reusing the key for another fingerprint returns HTTP `409 idempotency_conflict`. An applied decision creates the `enterprise` source, its `credit_enterprise_purchases` receipt, an initially unassigned account lot, its opening ledger entry and the original operation in one transaction. The result retains the contract, source and lot identities and exact initial balance. Later assignment and balance changes are read from the current lot.

An absent account, ordinary membership, missing agreement, expired membership, changed revision or contract, or disabled payments is stored as a finite refused result. Matching retries and operation lookups preserve that original decision and operator. Infrastructure errors propagate and roll back the transaction. Migration `0129_enterprise_credit_purchases.sql` extends the source-kind constraint and creates the receipt and operation tables; the deployment's read-only back office role receives SELECT on those tables through its grants. Deployment connection requirements are in [the existing connection guide](../self-host/DEPLOYMENT-CONNECTIONS.md#back-office-internal-api).

### Credit admission and monthly spend limits

A canvas run that spends credits (generation, understanding, a mini-tool) is admitted by `reserveCredits` (`packages/domain/src/credit/creditHold.service.ts`): under the Studio's debt lock it holds the run's estimate, and the charge for the delivered work releases that hold in its own transaction; every other end of the run releases it as well. Agent chat turns, text tools and Timeline web-animation executions hold nothing: `judgeBalanceAdmission` admits each one on a balance above zero, read once, and it is charged what it spent.

A team Studio's admin can set two monthly limits, both stored in `studio_spend_limits`: the Studio's total and a default per person, which an own limit for one person replaces (`studio_member_spend_limits`; an amount, no limit, or 0). They cover everyone who can spend the Studio's credits: its members and the members of its projects who are not Studio members. Both admissions judge the limits before the balance, against what was spent in the current UTC calendar month (`monthSpent`: every charge request filed against the Studio this month, pending or settled, plus every hold still held and not yet expired that no pending request has taken over). A holding run must fit its estimate within each limit; a balance admission is refused once spending has reached a limit. When both limits are passed the Studio's total is named. A refusal answers 402 with `reason: "spend_cap_reached"`, the scope (`studio` or `member`), the limit and the first instant of the next UTC month; adding credits does not lift it. The limits exist only where credits are charged (`CHARGING_ENABLED`): elsewhere the four spend-limit endpoints answer 404 and the Credits tab shows no section.

### Membership entitlements

`auth/membership.repo.ts` in core owns effective membership reads. One SQL statement loads the live account's stored tier, its live `enterprise_memberships` record, non-deleted ordinary subscription facts and `statement_timestamp()`. Studio lookups resolve the current live admin in that statement. `resolveMembershipReading` derives the effective tier, all seven limits, storage treatment and subscription-settlement protection from those facts and that instant. Quota checks, account presentation and new collaboration handshakes share this reading. Account, Studio and Project counting operations retain their existing locks on the entity whose set they count.

The four configured tiers obtain their limits from `config/membership.yaml`. Active enterprise membership obtains `team_studios`, `projects_per_studio`, `concurrent_editors`, `studio_members`, `project_members`, `storage_bytes` and `running_tasks_per_user` from the saved agreement; a save that leaves out `running_tasks_per_user` keeps the agreed value, or 10 on a first save. Zero is a real zero and count checks use `count >= limit`; `running_tasks_per_user` is at least 1. An active agreement's `storage_bytes` caps storage like any tier. Its account panel uses the negotiated-agreement presentation with `limits: null` and reads its storage ceiling from `storageLimitBytes`, while enforcement receives the saved limits.

Enterprise information contains an exclusive `expiresAt` instant, the input `entryTimezone`, a required trimmed contract number and the seven limits. Timestamps are serialized in UTC. The calling editor converts an inclusive end date to the next local day's start in the selected zone before submitting the expiry instant. At that instant the reader resolves ordinary subscription facts, including the ordinary grace period; an account with no ordinary entitlement falls back to `base`. Existing Studios, Projects, members, assets and established collaboration connections remain; subsequent capacity checks and new handshakes use the newly effective limits.

Each saved agreement carries `fallbackTier`. Saving from raw `self_hosted` captures that origin; saving from raw `enterprise` retains the live record's origin, or uses `base` when completing missing legacy information. Other raw tiers capture `base`. A self-hosted origin resolves to `self_hosted` after enterprise expiry and remains protected from ordinary subscription settlement. Active enterprise, missing legacy enterprise information and a raw `self_hosted` tier are also settlement-protected. An expired enterprise-to-`base` transition produces no ordinary PRO/Team ended notice. Ordinary manually assigned `pro` and `team` retain their existing honoured-tier behaviour: recorded lapsed subscription facts trigger ordinary subscription resolution.

A legacy account whose raw tier is `enterprise` and whose agreement information is missing keeps enterprise presentation, uncapped storage (`storageLimitBytes: null`) and 10 running tasks a person. Count-limit lookups report the unresolved account explicitly; collaboration consequently grants read-only access on a new content-document handshake. Completing its information through the management endpoint makes the negotiated limits available to consumers.

### Enterprise information management

Enterprise information is managed on the signed internal listener. The pure schemas in `auth/enterprise-membership-contract.ts` define the request, current profile, enterprise account page and stored operation result.

| Method and path | Result |
|---|---|
| `GET /internal/v1/enterprise-memberships` | A strict `{ page, pageSize, accounts, hasMore }` page of complete profiles whose effective tier is `enterprise`, ordered by account creation time and UUID descending. |
| `GET /internal/v1/accounts/:userId/enterprise-membership` | Current raw `snapshot` and effective `reading` from one membership statement; `404` for an absent live account. |
| `POST /internal/v1/accounts/:userId/enterprise-membership` | Atomic save with an immutable `applied` or `refused` result, both HTTP `200`. |
| `GET /internal/v1/enterprise-membership-operations/:key` | The originally committed result, including its original operator and raw before/after snapshots; `404` for an unknown key. |

The list query accepts optional positive decimal `page` and `pageSize`, with safe offset and probe arithmetic. Page defaults to 1. `config/limits.yaml` sets `enterprise_account_page_default: 25`, `enterprise_account_page_max: 100` and `enterprise_account_scan_batch: 100`; the loader requires the default to fit the maximum. Core reads one page inside a read-only repeatable-read transaction, fixes one database clock instant and reuses canonical membership facts and interpretation. It scans live candidates using microsecond creation timestamps and UUIDs, counts effective-enterprise matches, and takes one further match for `hasMore`. The scan batch controls each query's size; a page can scan several batches. Each HTTP page has its own snapshot. A missing agreement can still produce an enterprise reading according to the existing rules. The shared page schema checks unique account IDs, one reading instant and the relationship between page size, account count and `hasMore`. Deployment brings up this route before the consuming console version.

The save request contains `targetTier: "enterprise"`, `expiresAt`, `entryTimezone`, `contractNumber`, `limits`, `expectedStoredTier` and `expectedRevision`. The expiry is an ISO instant with an offset that parses to a finite time within UTC years 0001 through 9999. Requests that fail schema validation return HTTP `422` with `invalid_body` before the transaction. The accepted request keeps its submitted instant representation for fingerprinting; persisted timestamps are serialized in UTC. Limit keys use snake case. Six count limits are integers: `team_studios`, `projects_per_studio`, `concurrent_editors`, `studio_members` and `project_members` are non-negative PostgreSQL integers, and the optional `running_tasks_per_user` is 1–30, keeps the agreed value when absent and defaults to 10 on a first save; storage is a non-negative JavaScript safe integer. The contract number is trimmed, contains 1–128 characters and rejects NUL. `expectedRevision` is null when no live agreement record exists and otherwise matches its positive revision. The signed administrator identity supplies the operator metadata.

A transaction locks the `bo-<UUID>` operation key, replays an existing matching fingerprint, then locks the live account before checking its raw tier and revision. An applied save writes the complete agreement with the next revision, sets the raw tier to enterprise, records any tier change and stores the original result in the same transaction. A missing target or stale expectation stores an immutable `refused` result with `account_not_found` or `revision_conflict`; a differently used key returns HTTP `409`. Matching retries preserve the original operator even when another signed administrator sends them. Key ownership survives soft deletion, and infrastructure failures roll back the transaction. Current entitlement is obtained through the profile GET; historical operation snapshots stay unchanged. Financial settlement belongs to the offline contract process.

### Canvas collaboration

Canvas, Document and Motion providers (the kinds `confirmsSync` in `@breatic/shared` names) track local edits awaiting confirmation in `web/src/data/yjs/doc-sync.ts` and `doc-sync-binding.ts`. Each content provider entry owns a local version, a confirmed version, a connection epoch, handshake readiness and at most one pending receipt. A local Yjs update whose origin is not that provider advances the local version; remote and provider-origin updates leave it unchanged. The version difference is the unsynced fact. Closing or reauthenticating the connection invalidates its pending receipt while retaining that difference. Open background Space tabs continue contributing to their Project's aggregate.

The shared `SyncConfirmRequestSchema` and `SyncConfirmedResponseSchema` define the strict `{ type: 'sync:confirm', id }` and `{ type: 'sync:confirmed', id, ok }` messages with UUID identifiers. Requests travel on the content document's own provider after its earlier updates. Collab replies through that same live Connection; `ok: true` confirms application of preceding messages to the server document in memory. PostgreSQL persistence follows its own lifecycle. A successful response advances only the version captured by its matching request in the current connection epoch.

`LeaveProjectGuard` combines the current Project's unsynced Canvas, Document and Motion edits with registered browser operations and run-once presses (`stores/task-actions-in-flight.ts`) the server has not answered yet; a checkout press that is leaving for Stripe no longer counts. The connection banner requests an application refresh confirmation; ordinary route changes request a leave confirmation; browser reload and tab close use `beforeunload`, subject to the browser's user-interaction requirements. Cancelling retains the page and its edits. When both risks clear while an application choice is open, the title and description show completion and wait for the user's choice. Explicitly confirming an application refresh grants one native-navigation allowance. Deploy the receipt-capable collab service before the web build that requests receipts.

- 节点 create/delete + position 由**前端独占**;后端只能改 `data` 字段(taskCounts/content 等)
- 画布走 Yjs,Agent 聊天走 SSE。无锁:每次 mini-tool 操作在源节点下游新建结果节点(edge 连接),不覆盖源节点
- 事件总线:Redis Streams,key 由 core 的 `taskEventsStreamKey()` 单一来源给出(`${env}:stream:task-events`);载荷是一次一个节点的计数(running、其中在等空位的 waiting、done、failed、expired,有任务在等空位时另带最早那条等待所按的上限 `waitingLimit`),走到 done 那次另带内容字段,Collab 消费后写 Yjs;另一种载荷 `space-tasks-version` 只带一个 Space 文档名(类型在 `@breatic/shared` 的 `SPACE_TASKS_TYPES` 里,目前是 3D、Motion 和 Timeline),collab 把这条事件的流水 id 写进该文档的 `spaceTasks.version`,打开这个 Space 的标签页由 `pages/project/SpaceTasksWatcher.tsx` 看到版本变化就重读它的列表,不靠无状态信号,也不轮询;第三种载荷 `scene-look-picture` 带一张为 3D 对象某个部位上传、已经登记的图片(对象、部位、上传开始时部位上的图、图片资产、上传者、本次上传的 `uploadKey`),collab 用编辑器共用的 `judgeSceneLookPicture` 判断还能不能写,能写就写进那个部位,每次上传只结算一次,结果经 `project-scene-look:settled` 告诉上传者(见下文 3D 外观段);`document-upload` 和 `timeline-upload` 两种载荷带一次 Space 上传的进展(`processing`、带结果的 `completed`、带原因的 `failed`),collab 写进对应 Document 的正文块或 Timeline 的上传占位片段(见下文 document 正文的媒体上传段和 Timeline Space 段)。**collab 按消费组读**(组 `collab-task-events`,另一条流 `${env}:stream:project-lifecycle` 的组是 `collab-lifecycle`;机制在 `services/stream-group-consumer.ts`):每个实例以自己的实例 id 入组,一条事件同一时刻只在一个实例手里,确认之前留在待处理里,闲置超过 `event_claim_idle_ms` 就被别的实例接管,所以投递是至少一次;同一份文档一次只跑一轮,写文档前在 DB3 取那份文档的租约,换手时下一个持有者先等上一个留下的交接记录(状态向量)到齐,每个节点带版本号,旧事件盖不掉新的。失败的事件按条退避重试,到 `event_max_failures` 次进 `{流 key}:dead` 死信流
- 文档命名 multi-doc:`project-{id}/meta`(含 spaces 列表)+ `project-{id}/{canvas|document|timeline|3d|web_animation}-{spaceId}`(每个 Space 一个内容文档)
- 节点显示状态由 `deriveStatus` 从节点的任务计数和 `errorMessage` 折出:有 running 是 handling,有 failed 或 expired 且没内容是 error,其余 idle
- **任务时限**:每个任务的上限都是两小时(`config/node-tasks.yaml` 的 `default_budget_ms` = 7,200,000),所有任务种类一个值,不按任务估算。开行时写进那一行的 `budget_ms`;容器工具的截止时间也取这个值——worker 首次提交作业时取这个任务各条任务行 `started_at + budget_ms` 里最早的那个当 `deadlineAt`(`nodeTaskService.deadlineFor`,重试沿用同一个值)交给 Durable Object,到点销毁容器。执行链里不另设时限,`config/mini-tools.yaml` 的操作配置不收时限字段(schema 是 strict 的,写了加载即失败)。
- **节点任务表**:一个节点上并存多条任务行(`node_tasks`);3D Space 的模型上传行和生成行不挂节点(`node_id` 为空、`action` 为 `scene_import` 或 `generate`),组成那个 Space 自己的任务列表,见下文 3D 段。**状态只有 server 写**,前端读的是文档上的这几个计数。**判死不靠计时器**:每行带 `started_at` 和 `budget_ms`,有人读某个节点的任务列表时 server 先收割(到点仍 running 的改 expired;任务还在等空位的行不按期限收割,放行时从放行时刻重新计时;仍在进行的计划视频工具运行的行也不收割,由那次运行经它的 job、失败清理或 `planned-run-sweep` 一起结束)、再读行、再重数、再发计数事件,顺序固定,同一次答复里行和计数不会互相矛盾。没有人打开某个节点的列表,它到点的任务就不被判死——计数停在旧值、节点删不掉,出路是打开那张列表。**有一支不等收割**:上传的字节没送到边缘、或边缘把它们拒了的时候(收尾因此从未发起,而边缘答的是浏览器不是我们),浏览器用 `POST /canvas/node-tasks/:taskId/failure` 当场把那一行报成 failed,理由是它是这条路上唯一的见证人。**它只报这一支**——收尾答 202 之后由 `upload-finish` 作业在 worker 里结算任务行,结局经 `upload:ended` 消息到发起页面(Studio 页经它的轮询);这个作业因进程退出被队列判失败时,worker 的 `settleStalledIngest` 把授权行作废、任务行结算掉。**事件两种**:只带计数的那种失败了只记日志、照常答复;走到 done 那次另带五个内容字段,是结果到达节点的唯一通路,所以它失败就让调用方失败,交给那条腿自己的重投者——AIGC 和上传收尾都走 BullMQ(上传收尾是 `upload-finish` 作业)。**worker 重试协议**:失败只在**终态** attempt 结算(`isTerminalAttempt`),非终态结算会把行标成 failed 而重试还没来;**计费临界区前有僵尸围栏**(`verifyJobLockOwnership`:复活的 stalled 执行用 `job.extendLock(token)` 原子验活,0 = 已被判死,静默退出不碰钱)。**worker 静默死兜底**:core `createQueueEvents` 的跨进程 `QueueEvents.on('failed')` 对**终态**失败(`job.finishedOn`)把那些行结算掉;整个 fleet 都不在时,行等着被读列表时按预算判。**积分冻结**:所有入队路由(`/canvas/tasks` / `/canvas/runs` 的运行步 / `/canvas/understand` / `/canvas/transcribe` / `/mini-tools` / `/projects/:id/three-d/:spaceId/generations`)都经 domain 的 `holdRun`(`credit/run-hold.service.ts`;server 的路由经 `reserveForRun` / `reserveForRunIn` 调它),在 `credit_holds` 里按这次运行的 task id 冻结估价(模型按 `estimateTaskCredits`;容器工具按 `config/mini-tools.yaml` 里该操作的 `precheck_seconds` 和容器单价折算)。准入和扣费都先拿这个 studio 的欠账行锁(`lockDebt`),锁顺序是 `studios` → `studio_members` → `studio_credit_debts` → `credit_holds` → `credit_lots`(结算扣费请求时在这之前先锁 `credit_charge_requests` 的那一行),所以同时准入的几次运行看得见彼此的冻结。可用额只有一个算法 `positionFrom`(`packages/domain/src/credit/credit-math.ts`):积分包余额减欠账减仍计数的冻结,不欠账时不低于 0;准入、402 提示、顶栏和 Studio 积分页都用它。冻结在 `default_budget_ms`(两小时)后不再计数,不用改行;任务等空位期间,冻结剩下不到一半预算时续期,放行时续到放行时刻加预算(`renewHoldings`)。worker 标完成的那次提交里同时写下一行扣费请求(`credit_charge_requests`,`requestCharge`),随后 `settleCharge` 锁住这一行，在同一个事务里释放冻结、按真实用量从该 studio 名下的笔里先充先花地扣(可扣成欠账)、把这一行标为 settled;结算失败时这一行留在 pending,记下次数和错误，由 worker 的 `credit-charge-sweep` 按 `config/worker.yaml` 的 `credit_charge_sweep` 定时再结。Agent 聊天、记忆归纳、文本工具和按次补记的用量没有可加入的交付事务，走 `chargeOnce`:先单独提交请求行，再结算。积分三张表的触发器在提交时发 `live_updates`,collab 在这个 Studio 各 Project 的 meta 文档上发 `credits:changed`,顶栏重读;运行失败、入队失败、已扣费的重投和崩溃兜底各自释放冻结。单次运行的入队路由都先冻结、再写任务行和节点行(`holdRowedRun` / `admitSceneGeneration`;`POST /canvas/tasks` 走 domain 的 `admitGenerationRequest`),被余额或每月花费上限挡下时不留行,只回 402。提议卡片的运行(`POST /canvas/runs`)先在一个事务里写好每一步的任务行和节点行,再逐步准入(domain 的 `admitGenerationRun`,同一套门槛、冻结、存储闸口和入队);某一步被余额或每月花费上限挡下时,那一步的节点行以原因结束(`no_credits` / `credits_held` / `spend_cap_reached`),请求照样答 201。**结算到 0.01**:报价先经 shared 的 `quantizeQuotedCredits` 按微积分量化，再由 `ceilCreditMicroToCent` 结算到 0.01；冻结与扣费使用 `toChargeMicro`，显示经 `formatCredits` 从精确金额格式化。number 适配入口 `ceilToCreditCent` 委托同一精确原语;domain 的 `holdRun` 在入口进位估价,冻结和 402 原因读同一个数;worker 在 `markCompletedAndBill` 之前进位用量,任务行、节点历史、活动面板和扣费读同一个数;显示走 `formatCredits`,单个数字最多两位,Studio 积分页的金额列固定两位。`agent_usage_records` 保留原始精度。迁移 0100 把多于两位的历史余额收到两位(积分包向下截、欠款和冻结向上进),积分包和欠款的差额记成 `rounding_adjustment` 流水,Studio 流水页不显示;欠款对账因此是 amount = sum(`debt_repayment`) − sum(`debt_incurred`) − sum(`rounding_adjustment`,积分包为空)。Agent 聊天不冻结,准入先判每月花费上限、再看余额 > 0,一轮结束按实际扣。**前后端分界**:碰钱 / 密钥 / 重算力归后端,浏览器干得动的纯媒体变换可前端,两边都在同一张表上开行、同一条收割上判死。**变更入口只拦删除**:节点上有任务在跑只拦删除,第二次上传、第二次生成、用户自己改内容一律放行(冲突规则是后来的覆盖先来的,每条任务的产物留在列表里由用户挑)。
- **存储层:studio 内去重 + 票据防伪 + 只插不删** —— 四条铁律见 [AGENTS.md](../AGENTS.md#storage) 的 Storage 段,这里是机制。**六张表**:`studio_assets`(资产账本,`(studio_id, content_hash)` 部分唯一 = 去重键 + 幂等锚,另有 `storage_key` 部分索引供反查)· `project_asset_refs`(**Project 素材关系**,同一 Project 与规范 asset 的未删除关系唯一,与短期上传凭据分开)· `upload_grants`(**票据记录**,`POST /assets/upload-ticket` 每铸一个 key 写一行:user + 服务端解析的 owner studio + key + 票据失效时刻 + 这次上传落在哪个节点上(`node_id` / `space_id` / `project_id`),为 3D 部位传的图另记对象、部位和上传开始时部位上的图(`scene_object_id` / `scene_part` / `scene_start_map`,迁移 `0132`))· `storage_reclaim_queue`(**待回收清单**,去重命中时把多出来的那份登记为 `dedup_loser`;派生对象解除最后一个呈现钉住时在同一事务里登记为 `derived`,呈现派生的带上它的规范 key)· `presentation_pins` / `presentation_pin_objects`(哪次运行、分析、准备、候选或当前选定的呈现版本让哪些派生对象活着;派生对象从不进资产账本)。**key 租户中立**(`{taskType}/{date}/{时间戳}_{uuid}{ext}`,不含 user/project 前缀,hash 不进 URL),归属判定因此从「看 key 前缀」改成「查票据记录这一行是不是你的」——顺带堵死路径穿越(key 是我们铸的,伪造的不在表里)。**浏览器不直接碰存储**:server 签好票据后自己带共享密钥去 **ingest Worker**(`packages/ingest`,Cloudflare Worker,**零常驻状态** —— 一次上传要记住的 R2 `uploadId` 和每片 etag 由发起方持有、每次请求带回来)开好上传，浏览器只拿到 `uploadId` 和第一个令牌，票据不出我们的服务，所以一张票据只开一个上传(Worker 的 `POST /uploads` 不带密钥一律 401,票据验得过的那次报进错误监控;票据和令牌用同一把密钥签，校验时按载荷形状互斥，谁也冒充不了谁);开上传失败时 server 已把票据记录和任务行作废:`POST /assets/upload-ticket` 答 `openFailed`,节点上留一行失败任务可 Retry;`POST /assets/transfer-ticket` 没有节点可显示，直接抛错答 500。浏览器把分片发给 Worker,由 Worker 转写 R2 的分片上传并**边写边算 sha256**;传完**由我们自己的后端发起收尾** —— 浏览器把它手上那几样(uploadId、最后一次拿到的令牌、每片的收据)交回 `POST /assets/uploads/{uploadId}/complete`,server 在账本上取收尾许可、把收尾排进 BullMQ 的 `upload-finish` 队列(job id 就是 storage key)并当场答 202;worker 的这个任务拿共享密钥调 Worker 的 `POST /uploads/{uploadId}/complete`,Worker 核对分片清单后起一个 `up_` Workflows 实例就答 202,任务睡到截止前的最终查询。实例组装对象、算 hash、读媒体信息,把真实字节数和 hash 写进「上传完成」完成消息,worker 服务的拉取循环拉到后据此登记;任务醒来看到授权已登记或已作废就结束,没有就读一次实例状态(出错的实例按失败结算,用户重新上传)。一次上传的结局由收尾出口告诉发起它的人：登记、失败、作废每一种结束都在 `{REDIS_KEY_PREFIX}:uploads:ended` 上发这个人的这次结局(`UploadStatus`:`key`、`state`,登记成功带 `result`(`assetId`、`fileUrl` 等),失败带 `reason`),collab 在这个人自己的 meta 连接上转成 `upload:ended` 消息;页面上的等待表(`data/upload/upload-status.ts`)在票据给出 key 时、字节送出前登记，Project 页把收到的结局交给它，Studio 页没有 collab 连接，由它那一个轮询带回(见下文 Project 页与 Studio 页怎么知道变化)。Document 正文的媒体块不在这个列表里:它的结局由后端写进文档(见下文 document 正文的媒体上传)。**Worker 不请求我们任何地址**(#206),结果只留在它的完成消息里等我们来拉:它没有我们的端点、证明不了自己代表谁,所以「谁发起的、后果落在哪」由发起方的会话和票据那一行共同决定。**票据记录的三个角色**:① 授权(`storage_key` 定位到行,再核 `user_id` + 未消费)· ② 提供**权威 owner studio**(从行里读,绝不拿客户端这次报的 project_id 重推,否则跨 studio 成员可把存储成本转嫁给团队)· ③ 提供**这次上传该落到哪个节点**——Worker 只知道票据告诉它的那些,一样都证明不了,所以报告的后果全部从这一行读。**账本键的是 Worker 算的那个 hash**:浏览器声明的那个只在 ticket 那一步回答「这个 studio 已经有了吗」,一个 key 一辈子只签一次票据、只被写一次,所以同一个 key 的两次报告必然带同一个 hash。**权威 size / type 同样只来自报告**(ticket 时客户端声明的 size 只做 UX 预检 + 配额预留,不当权威门;超上限的报告 void 掉票据、把对象留给离线回收)。**type 是 Worker 读它刚落盘的字节判出来的**(#240):对象组装好、hash 算完之后,Worker 自己再读一遍 —— 签名层拿整条流、知道了就停,内容感知那层(`<svg` 根、一段纯文本)读前 1024 字节;把窗口交给签名层等于让它把窗口当成整个文件,而每个窗口大小都有一对 ID3 标签长度正好让 MP3 判不出来(实测 `file-type@22.0.1`,4100 窗口是 4089 / 4090,1024 窗口是 1013 / 1014)。**判出来既不在可上传名单上、又跟票据签的那个不同,就 415 拒收**,对象留在原地交离线回收 —— 这个 Worker 运行时零删除。后半句那条通路留给票据签的类型不在名单上的两种上传:我们自己的生成器写下的字节和它签的类型是同一句话说两遍,3D 的 `model/gltf-binary` 这种产出靠它落地;3D Space 的模型导入(`purpose: "scene_model"`)也靠它落地,server 只给这个用途签 `model/gltf-binary`(GLB)和 `application/zip`(模型包)(`isSceneModelMediaType`),类型由浏览器打包时确定。其余浏览器票据签的是从扩展名猜的,两者相符只意味着那次猜对了。**零字节不嗅探**(什么都没到),**R2 对象自己的 header 是它被打开时定的那个** —— 前两条通道是票据签的,第三条(交一个地址进来)是源响应报的,它跟账本记的那个各走各的。**这不构成问题**(user 2026-09-16 拍定):浏览器解码时读的是字节、不是这个头(实测 `2026-09-15-content-type-mismatch.mjs`:`<img>` 和 `<video>` 只认字节,家族内错配直接打开也正常),而账本那一列是真实类型的记录,要追溯一个对象到底是什么、谁传的,查那一行和它的票据。R2 自己也补不上这个头 —— 它的自动推断只对单次 PutObject 生效,分片上传没有,而我们的资产全走分片。消费一次性(CAS 防重放),且在登记**之后**(消费前该物理对象有「未消费票据」这条 in-flight 线索,消费后由账本行认领,中间无空窗)。**视频的封面在边缘就抽好了**(#209 + #210):`up_` 实例收尾时顺手起一个容器跑 ffmpeg,读出宽高时长、给视频切一帧写进 R2,把这些随「上传完成」消息一起带回来。所以登记那一刻三个数和封面都已知,history 行 / 活动流 / 节点事件一次写齐,没有任何东西要回头补。**每个登记的视频随后准备呈现**:登记(新行或去重命中)调 `ensureVideoPresentation`,排一个平台付费的 `video-presentation` 任务;worker 驱动 ingest Worker 的 `POST /video-presentation`,探测源、规划固定帧率的帧网格(`@breatic/shared` 的 `frame-grid.ts`),原件在浏览器里放不了或不能逐帧准确读取时,经 standard-4 作业写出播放文件、透明打包文件或编辑用文件,再在 `<规范 key>.video-presentation.v1.json` 发布描述文件。页面能读到的准备状态(选中版本、当前准备 job、失败码)可能由 worker、ingest 自己(读状态时记下到期)或 server(重试、读取时受理新 job)改写;worker 每次取到回到等待队列前，把这三项和 Redis 里这个存储 key 上次通知时记下的值(`{REDIS_KEY_PREFIX}:video-presentation:announced:{storageKey}`,保存一个任务时限)比较，不同就给引用这个存储 key 下任一存活行的每个 Project 发 `video-presentation:changed`,全部发出才记下;job 结束和 `abandon` 之后也各发一次。页面让这段视频的呈现查询失效重读。这些派生对象不登记为资产,只在有 `presentation_pins` 行引用时存活。浏览器经 `GET /api/v1/projects/:projectId/assets/video-presentation?url=` 读呈现,准备失败时经 `POST …/video-presentation/repair` 修复。**项目封面和 Studio 头像是例外**(#299):屏幕上没有东西等它们的宽高,所以收尾时不起容器 —— server 按票据那一行上自己写的用途(`asset_source`)给 Worker 带上 `deferMediaRead`,登记出来的那一行三个数先空着;`up_` 实例写完「上传完成」消息之后再读一次已落盘的对象(图片同时切缩略图),写第二条「媒体信息」消息,拉取循环把三个数写回那一行(只在三个都还空、行没被软删时写)。读不出来 Worker 记一条日志、不发第二条消息,那一行保持空着。只写自己这次登记出来的那一行:去重命中到别人已有的行时不碰它。项目封面和 Studio 头像这两种用途只收图片,票据那一步按声明的类型拒(422),收尾那一步按落盘字节判出的类型再拒一次(415)。3D 模型导入的 `scene_model` 用途只收 `model/gltf-binary` 和 `application/zip`(票据那一步拒,422),必须带 Space 和模型名(`label`),不带节点和 mini-tool 字段,任务行开在这个 3D Space 自己的任务列表上(`node_tasks.node_id` 为空、`action` 为 `scene_import`);账本里记成普通上传(`asset_source` 为空、`derived` 为真),收尾照普通上传读媒体信息,登记出模型那一次按模型名写一条 `asset:uploaded` 活动。**图片和视频封面另有一张缩略图**:媒体容器用 vips 把它缩到最宽 576 的 WebP,保留颜色配置,写在登记记录的 key 加 `.preview.webp` 的位置;收尾时一起写,旧图由 `scripts/backfill-previews.ts` 经 `POST /media` 补。它不登记、不去重,页面从登记记录的地址推出它(`previewUrlFor`),加载失败退回全尺寸图;画布放大到节点的设备像素宽超过这张缩略图加载后的宽度时换成全尺寸图(Document 正文图片按显示宽度同样判断);全尺寸图到达之前，缩略图藏起、骨架屏盖满内容区，全尺寸图加载失败就退回缩略图。**音频另有一份峰值文件**:Cloudflare 上每个收尾音频对象的地方(`up_`、`ft_` 实例,容器 mini-tool 的产物)都建一个 `pk_` 实例,它让媒体容器边解码边把声音折成最多 1000 个 0–255 的峰值，写在对象 key 加 `.peaks.json` 的位置(`peaksKeyFor`)。它不登记、不去重、没有人等它;已经在了就不起容器;背后没有任务行，读的截止是这一步开始的时刻加两小时预算(`config/node-tasks.yaml` 的 `default_budget_ms`,Worker 不读配置，由建实例的一方作为 `budgetMs` 带来;`up_` 第一条消息之后的延后读媒体信息同样这样计),不继承发起方的截止;读空或读到一半断开(stderr 有 `Error during demuxing`)算失败，由 `pk_` 的步骤重试(共 3 次),用完只记日志、不写消息。剪切面板的波形带子读它画图，没有它时 10 分钟以内的音频在浏览器里解码，更长的先显示灰底;峰值文件写好(或本来就在)后 `pk_` 写一条没有等待方的 `peaks_ready` 完成消息，worker 服务的拉取循环给引用这个存储 key 下任一存活行的每个 Project(`listProjectsReferencingStorageKey`,粘贴到别的 Studio 会登记同 key 的另一行)在 `{REDIS_KEY_PREFIX}:project:{pid}:asset-peaks:ready` 上发这段音频(发失败按处理出错退避重试，重复的消息再发一次)，collab 在 meta 文档上转成 `asset-peaks:ready`,等这段音频波形的剪切面板重读一次;旧音频由 `scripts/backfill-peaks.ts` 补。**带 EXIF 方向的图片在收尾时转正**:方向 2 到 8 的静态图片(JPEG、PNG、WebP),Worker 让媒体容器用 vips 转正，写在原图 key 扩展名之前插入 `_upright` 的位置(`uprightKeyFor`,如 `…_<uuid>_upright.jpg`),并在它旁边切缩略图;登记进账本的是这份转正图(key、大小、宽高都取它),`content_hash` 仍是收到的原始字节的 hash,同一张照片再传一次照样命中去重。原图留在票据那个 key 上不动。动图和方向 1 的不转。收尾被重投时，转正图已经在就直接用它答，缺缩略图就只补切缩略图。**传输文件是登记的唯一例外**:请求体超过 `config/limits.yaml` 的 `request_body_max_bytes`(1 MiB)时，粘贴、文本节点快照、Agent 聊天、Document 快照保存这四处由浏览器把整个 JSON 写成我们自己的传输文件(签名行 + 原样 JSON,类型 `application/vnd.breatic.transfer`,`packages/shared/src/upload/transfer-format.ts`),用 `POST /assets/transfer-ticket` 的票据经 ingest Worker 写到 `transfer/` 前缀下，路由只收到 `{ "transfer": key }`。Worker 收尾时落盘字节不是传输文件就 415;登记「上传完成」消息时只把票据那一行标成完成，不写 `studio_assets`、不计存储用量、不读媒体。路由前的 `acceptTransferBody` 读回它：每个引用只能用一次，同一用户同时只读一个，等锁最多 `config/storage.yaml` 的 `transfer.read_lock_wait_seconds`,超出答 429。部署时须让公开资产域名拦掉这个前缀，并给 bucket 配一条一天后删除这个前缀的 R2 生命周期规则(见 `self-host/LOCAL.md`)。其余路由收到超过上限的请求体一律 413。这个 413 带 `Connection: close`(`packages/core/src/http/close-after-refusal.ts`):服务端写完响应后先只关写方向，继续读掉剩余请求体，请求体读完或到 `config/limits.yaml` 的 `request_body_linger_seconds`(默认 30 秒，最多 300)再关闭连接，客户端先关闭时由 Node 关闭;内部 API 请求体超过 64 KiB 的 413 相同。

- **归属与去重范围 = project 所属的 studio** —— 个人与团队一条路径:`resolveOwnerStudioId(projectId)` 只查 project 的 `studio_id`,**谁操作不进入判定**,去重范围是「一个 studio 一个域」。**归属与产出人是两列**:`studio_assets.produced_by_user_id` 记「谁**第一个**把这份内容带进来」(去重命中时保留原产出者,后来传同样字节的人不改写它)。**安全模型是产品决策、不是技术收口**:一个 studio 一个去重域意味着该 studio 下任意项目的 editor 共享它的 hash 命名空间,由此带来的内容存在性探测、跨用户 dedup 投毒(账本键的是 Worker 在边缘对落盘字节算的 hash,所以这一面当前不成立)、配额消耗三条风险,**明确由发出邀请的用户承担**(邀请是信任行为)。**告知面尚未建立** —— 用户手册与服务协议都还不存在(无路由、无文案、无文档),这条告知是**待办**、不随本次交付,归 operations。读代码时别把「已决策」当成「已修复」,也别把「计划告知」当成「已告知」
- **Project 素材关系与上传凭据分开**:core 的 `asset.repo.ts` 持有 `studio_assets` 和 `project_asset_refs` 的 SQL。Space 文档按地址存我们的媒体并带上媒体信息(同画布节点);媒体进入 Project 的每个入口在本次请求里写长期关系:上传登记或去重命中、生成结果、URL 导入、Motion 导出完成(写给持有该执行授权的每个 Project,复制出的 Project 也在内)、Project 复制,以及 `POST /canvas/paste`(浏览器把我们的媒体带进 Space 的其他方式都经它:`canvasApi.paste`、Agent 提议、Document AI 回答)。有效注册媒体的关联失败向上抛出,外部地址、未登记或跨 Studio 的地址不建关系。视频封面不建关系,素材列表排除 `source = 'cover'`;视频的封面地址只认同一 Studio 的未删除封面:单个媒体经 core 的 `findCoverUrlOf` 读取,Project 素材列表(`readProjectMedia`)在同一查询里按同一条件读取。collab 不读不写 `project_asset_refs`,载入、存盘、复制 Space 只处理 Yjs bytes。历史媒体由 `pnpm db:backfill-project-media --output <new-report.jsonl>` 从 consumed grants、媒体 history、媒体 activities、generation assets 和 canvas、Document 的 Space 文档分页核验:默认生成核验报告,显式 `--apply` 才关联;首轮后从起点复核,断点取最后成功输出候选的 pass/source/cursor。报告保留逐来源依据,新增计数取真实 INSERT RETURNING;回填保留 Space bytes 和资产账本的原有内容。
- Yjs 持久化走 PG `yjs_documents` 表(collab 自己写的持久化扩展 `packages/collab/src/services/persistence.ts`);跨实例同步走 Redis pub/sub(Hocuspocus Redis extension),连接在 `REDIS_COLLAB_URL`(DB3 collab 实例间协调库,与跨服务 Streams DB2 分开,以后可整体拆到独立 Redis 实例)。DB3 里还放着:Space 计数锁(串行化新建、恢复、删除)· 每文档可写连接数 registry 和席位降级频道 · 任务事件的文档租约、等租约标记、交接记录、节点计数版本号 · 两个消费组按条记的失败次数
- **频道命名空间是 `REDIS_KEY_PREFIX`(默认 = `ENV`),不是 DB 号** —— Redis 的 `SUBSCRIBE` 是实例级的、不认 `SELECT`,所以 DB3 这层隔离对普通 key 有效、对 pub/sub 频道**无效**。两套部署共用一个 Redis 实例(典型:同机多 worktree 并行开发)必须给不同前缀,否则双方持有同 UUID 文档时会互相收到对方的更新、写进对方的库。跨服务 stream key(`taskEventsStreamKey()` 等)不走这个前缀、仍从 `ENV` 派生,因为那是三服务必须一致的契约
- **Space 生命周期只走 collab 的无状态 RPC**(`packages/collab/src/services/space-rpc.ts`,经 meta 文档上那条连接发):`space:create` / `space:delete` / `space:lock`(含解锁)/ `space:rename` 需 editor 及以上,`space:restore` 只有 owner。新 Space 的 id 由 collab 生成(`randomUUID`),随应答的 `result.spaceId` 回给前端;`space:create` 的 payload 里没有 `spaceId`(`SpaceCreatePayloadSchema` 是 `.strict()`,带了会被拒)。每个操作的顺序固定:① 校验角色和其余前置条件,不改任何东西;② 先动内容文档行(create 种下新文档、delete 软删、restore 反软删);③ 再经 DirectConnection 写 meta —— 这一步就是广播,也是提交边界,之前失败只回滚本次改过的内容行并答受控错误,之后失败记日志、照样答成功;④ 追加一行 `project_activities` 并广播 `activity:new`,失败只记日志、不让 RPC 失败。
- **Project 的风格设定也只走 collab 的无状态 RPC**(同在 `space-rpc.ts`):`documentStyle:add` / `documentStyle:update` / `documentStyle:remove` / `documentStyle:makeDefault` 需 editor 及以上,校验顺序是角色、输入、条数、重复。写 meta 文档的 `documentStyles` 数组(每条 `{ id, presetId, name, text }`;`presetId` 是名作画风的 id,`name` / `text` 为 null 表示用名作画风自己的文字;`presetId` 为 null 是用户自己写的,`name` 和 `text` 都不能为 null)和 `documentStylesDefault` map 的 `id` 键(默认风格)。最多 4 条(`DOCUMENT_STYLES_MAX`)。读法只有一处,`@breatic/shared` 的 `readDocumentStyles`:id 重复、非 null 的 `presetId` 重复、超出 4 条的条目读时丢掉,collab 下一次写风格设定时把它们删掉。这组 RPC 不写 `project_activities`。
- **成员资格变了,已打开的协作连接跟着变**:collab 只在握手时读一次 `project_members` 定角色,之后靠通知撤权。`project_members` 上的触发器 `notify_project_member_change`(迁移 `0095`)在每次增、删,以及改 `role` / `deleted_at` / `project_id` / `user_id` 时 `pg_notify('project_member_changed', {projectId, userId})`,主键变化时旧的那一对也发一条;只改 `updated_at` 不发。通知在事务提交时投递、回滚不投递,跟哪段代码写的这一行无关。core 的 `listenProjectMemberChanges`(`infra/member-change-listener.ts`)用业务库 `rawPg.listen` 开的一条专用连接收,payload 按 `CANONICAL_UUID` 校验。collab 的 `services/member-change-sync.ts` 在 `index.ts` 里先于 `server.listen()` 启动(第一次 LISTEN 失败就退出进程):收到一条就以 4403、原因 `permissionChanged` 关掉本实例上这个人在该项目的全部连接;postgres.js 每次开始监听(含断开后重连)调 `onListening`,collab 对本实例每条已登记连接按当前角色复查,不同的关掉,补上断开期间漏收的通知。collab `/healthz` 的 `postgres_member_listen` 在探测频道上发一个随机串、1 秒内收回来才算健康。
- **API → collab 的项目级控制面通知走 Redis pub/sub**(`packages/core/src/infra/control-events.ts`,连接在 stream 那个库 DB2):频道 `{REDIS_KEY_PREFIX}:project:{pid}:activity:new`(server / worker 写了一行项目活动)、`{REDIS_KEY_PREFIX}:project:{pid}:asset-peaks:ready`(一段音频的峰值文件写好了)、`{REDIS_KEY_PREFIX}:project:{pid}:video-presentation:changed`(一段视频的呈现准备有了用户看得见的变化)、`{REDIS_KEY_PREFIX}:project:{pid}:scene-look:settled`(collab 结算了一张 3D 部位图片:写上了,或为什么没写)和 `{REDIS_KEY_PREFIX}:project:{pid}:connections:close`(collab 的生命周期消费者处理完复制 / 归档 / 恢复后发,每个实例关掉自己在这个项目上的连接),collab 用 `{REDIS_KEY_PREFIX}:project:*` 一个模式订阅全部。频道构造器在 `@breatic/shared` 的 `redis-events.ts`,前缀只在 core 的 `projectControlChannelPattern` 和各个 publish 函数里注入。只是通知、不重放。collab 侧在 `services/project-control-sync.ts`(`index.ts` 启动时 `startProjectControlSync`):收到 `activity:new` / `asset-peaks:ready` / `video-presentation:changed` / `scene-look:settled`,在 meta 文档上 `relayStateless` 一条同名信号(`scene-look:settled` 只发给上传者的连接);收到 `connections:close`,按原因关掉本实例在这个项目上的全部连接。五条都只作用于本实例的连接:每个实例都订阅了这些频道;发信号用 `relayStateless`,用 `broadcastStateless` 还会经 Redis extension 再转一遍,客户端每多一个实例就多收一份。多路复用的 socket 上,这里和上一条的关闭到了浏览器是一条按文档的 CLOSE 消息,Hocuspocus provider 把它的关闭码写成 1000,**浏览器认的是关闭原因,不是关闭码**:原因落在 `@breatic/shared` 的 `COLLAB_REAUTH_REASONS` 里(成员变更、项目复制后刷新、归档、恢复、会话结束)时,`collab-socket.tsx` 在同一条 socket 上重新发令牌鉴权,`use-socket.ts` 不把它标成 `disconnected`,`use-refresh-on-reauth.ts` 让项目详情重新拉取,于是归档横幅、只读和角色随之变化;其他原因的关闭照常标成 `disconnected`。`authFailed` 只由 `authenticationFailed` 事件进入,之后一次鉴权成功会把它清掉。连接登记之后 collab 还会用 `role-recheck.ts` 再读一次角色,跟握手时读到的不一样就以「权限已变」的原因关闭,补上握手和踢连接之间的空窗。
- **复制 Project 完成前不能打开**:server 的复制事务插入新的 `projects` 行,写上来源 `duplicated_from_id`,同一事务写一条 `project:duplicated` outbox;collab 的 `lifecycle-listener` 拷完文档后写 `projects.duplicate_completed_at`(collab 在 `projects` 上只写这一列),已完成的副本再收到同一命令不再拷贝。有来源、没有完成时间就是复制中(`ProjectEntity.copying`):Studio 卡片和列表行点不开,再复制它返回 409;直接打开只显示提示和返回 Studio,不连 collab、不记录打开,缓存里是复制中时每次进入页面都重读详情;复制完成前、副本的 meta 文档还没有存档行时，collab 拒绝加载它(`lazySeedMeta` 在 `loadSeedFacts` 之后抛 `DuplicateInProgressError`),不补默认 Space;已拷进来的 meta 照常加载。
- **Project 页与 Studio 页怎么知道变化**:Project 页除 Agent 面板和版本更新检查外不轮询，规则见 [AGENTS.md](../AGENTS.md#space-task-state-lives-in-the-space-document)。结果是 Space 文档里的字段，就由后端经任务事件流写进文档(节点任务计数、`SPACE_TASKS_TYPES` 的变化版本号、Document 正文媒体块);是库表里的行，就在提交后经 collab 在 meta 文档上发一条无状态消息，页面收到后重读。**触发器**:迁移 `0136_live_update_notify.sql` 的 `notify_live_update` 挂在 `notifications`(新行、已读、删除)、`project_transfers`(新行、状态变)和积分三张表 `credit_lots`、`credit_holds`、`studio_credit_debts`(积分数字读到的那几列变了，行换了 Studio 两边都发)上，提交时在 Postgres 频道 `live_updates` 上发 `{k, u|p|s}`,只有种类和一个 id;哪条代码路径写的都会发，回滚不发。**到期**:通知和积分冻结到期、Project 转让超时、3D 任务行超过预算，库里没有一行会自己变，由 worker 的到期扫描(`handlers/deadline-sweep.ts`,按 `config/worker.yaml` 的 `deadline_sweep.interval_ms` 每 30 秒一轮)找出 `(水位线, now]` 里到期的，通知和冻结经 core 的 `publishNotificationsChanged` / `publishStudioCreditsChanged` 发同一条 `live_updates`,转让由 `expireDueTransfers` 写成过期(触发器随之发),3D 行写这个 Space 文档的变化版本号;每轮的 `now` 读数据库时钟(`readDatabaseClock`),水位线存在 Redis 的 `{REDIS_KEY_PREFIX}:deadline-sweep:watermark`、不过期，一轮做完才前移，所以失败、重启和积压都留给下一轮接着做。**转送**:每个 collab 实例用 core 的 `listenLiveUpdates` 听 `live_updates`,再订阅 `{REDIS_KEY_PREFIX}:uploads:ended` 和 `{REDIS_KEY_PREFIX}:chats:awaiting-read`,由 `services/live-update-relay.ts` 只告诉本实例的连接(`relayStateless`):通知变化给这个人在任何 Project 上的 meta 连接发 `notifications:changed`,转让变化在这个 Project 的 meta 文档上发 `project-transfer:changed`,积分变化在本实例已加载的、这个 Studio 每个未归档、未删除 Project 的 meta 文档上发 `credits:changed`,上传结束给上传者本人发 `upload:ended`(带这次上传的结局),Agent 的一轮停在读取 Space 上时在这个 Project 的 meta 文档上只给这个对话的用户发 `chat:awaiting-read`(带 `projectId`、`conversationId`)。页面在 `pages/project/use-project-live-updates.ts`(铃铛、转让、上传结束、波形就绪、视频准备有变化、读取停住)和 `pages/project/use-project-credits-refresh.ts`(`credits:changed`)里收消息，让对应的查询失效。监听断开期间提交的变化不补发，页面打开时自己会读一次;断线丢消息不在承诺内。**Studio 页**没有 collab 连接，只有一个轮询(`pages/studio/shell/use-studio-page-poll.ts`):`GET /studio-page/poll` 一次问齐铃铛(未读数和最新时刻)、当前 Studio 的转让、页面在等的上传 key 和当前 Studio 屏幕上的项目列表里还在复制中的 Project id(`copying`,一次最多 `COPYING_POLL_MAX_IDS` 个),答复带 `nextPollMs` 和 `copied`(问到的 Project 里已不在复制中的那些;页面收到后重读项目列表,并入已在进行的重取)(`config/studio-page.yaml` 的 `poll_interval_ms`,2 秒),标签页隐藏时停、可见时立即问一次;铃铛或转让跟上一次答复不同才让对应查询失效，第一次答复各失效一次;限流项 `studio-page-poll`。
- **会话结束了,用它打开的协作连接跟着关**:collab 在原生升级准入和每个文档的 `onAuthenticate` 中读取当前会话(`hooks/auth.ts` 把会话的 token 和它的 SHA-256 id 记进连接上下文)。会话结束只有一个出口:core 的 `revokeSession`(退出登录)和 `revokeAllSessions`(登出其他设备保留当前这一个;两种重置密码全删),删掉 DB0 的会话键,再在 `{REDIS_KEY_PREFIX}:sessions:revoked` 上发这批会话的 id(不发 token);发布失败不影响删除,结果交回路由记 `session_revocation_signal_failed`。collab 的 `services/session-revocation.ts` 先于 `server.listen()` 订阅成功(失败就退出进程),收到一条就以 4401、原因 `sessionEnded` 关掉本实例上用这些会话打开的连接;漏收的由三次复查补上:每次订阅确认后(含断线重连)、每隔 `session_recheck_interval_ms`(也是过期会话被关掉的途径)、以及 `connected` 钩子在连接注册后,会话已不在或换了主人的连接按同一原因关掉。浏览器收到这个原因照常重新发令牌,被拒后进入 `authFailed` 并显示重新登录横幅;「会话已结束」记在 `collab-socket.tsx` 共享 socket 那一层(整个标签页一个 cookie),之后的拒绝和全部文档被拒后 socket 空闲断开都是预期结果,不上报 Sentry,任一文档鉴权成功即清除。标记的同时页面用 `/auth/me` 重新确认 cookie 现在属于谁(见「鉴权」段的多窗口一条),页面离开自己的账号后主动断开的连接也不上报。
- **改变 Space 数的三个 RPC(create / restore / delete)是跨实例 read-modify-write**,两道守卫:「项目至少留一个 Space」和「项目最多 `MAX_SPACES_PER_PROJECT`(200)个未删除的 Space」。三者走同一把 `REDIS_COLLAB_URL` 分布式锁(`services/space-count-lock.ts`,fencing 唯一 token + Lua check-and-del,TTL 30s 兜底;拿锁最多等约 5 秒,拿不到答 `BUSY`)串行化 + 锁内读 PG 权威 Space 数(只数 `project-{id}/{canvas|document|timeline|3d|web_animation}-{id}` 这类 Space 内容文档的未删除行,规则是 shared 的 `spaceContentRowPattern`),满了 create / restore 答 `SPACE_LIMIT`、什么都不写。这个计数要等于 meta 里的 Space 数,所以存盘(`upsertDocData`)不清 `deleted_at`,复制只拷源 meta 列出的那些 Space 的内容行。前端按 meta 里的 Space 数提前把「新建」和「恢复」变暗(`aria-disabled`,仍可获得焦点,悬停和按下都说明已达上限),服务端那道检查才是准的;服务端的 `SPACE_LIMIT` 和 `BUSY` 在界面上是一行 warning toast
- **「这个 Space 现在存不存在」由本进程持有的那份 Space 名单回答** —— 内容文档握手时那道「这个 Space 还在不在 `meta.spaces`、类型对不对」的检查读的是 `services/project-space-list.ts` 的 `readListedContentDocNames`(按 meta 条目的 id 和类型拼出完整文档名,跟复制、修复脚本用同一个 core 函数 `listedContentDocNames`):先看 `onAuthenticate` 载荷里的 `instance.documents` 有没有这个 project 的 meta 文档,**没有就调 `instance.createDocument` 把它载入**,然后只读这一份。**没有第二个来源** —— 判定自己一次库都不读,唯一那次读库发生在框架的载入里(持久化扩展读 `yjs_documents`,随后 `@hocuspocus/extension-redis` 向别的实例要更新的状态)。理由是**判定的依据必须跟广播出去的依据是同一份**:`space:create` 改的是内存里那份 meta 文档、广播的也是它,客户端正是收到这条广播才来连的;而库行要等下一个 `store_interval_ms`(10 秒)的定时轮才更新 —— **不是因为创建路径没触发存盘**:`space-rpc.ts` 每条 RPC 结尾的 `conn.disconnect()` 会立刻跑框架的存盘钩子(`hocuspocus-server.cjs:1170`,debounce 0),是我们自己的闸门把它挡回去了(`services/persistence.ts` 的 `consumeTimedStoreArm`,只有定时轮和卸载闸放行),读它等于我们自己刚说「有」、转头拿另一份数据说「没有」。`space:delete` 是镜像的另一半:id 立刻离开内存,而读库会继续放行到下一个定时轮。**内存那份新不新不进入判定** —— 就算它旧,客户端看到的也是那份旧的;让它保持最新是 `@hocuspocus/extension-redis` 跨实例转发的职责。**一份名单里一个 Space 都没有,是结论不是「没有答案」**,不会因此再去载入或读库。**重连也走这条**:已经同步过的客户端本地握着 meta 文档,socket 一断一连它把 meta 和全部已打开 Space 的内容文档在同一毫秒里一起发,内容文档的握手跑在 meta 载入完成之前 —— 由「没有就载入」覆盖。**载入完读完就调 `instance.unloadDocument` 卸载**(载入和卸载配对;没有连接的文档不会自己卸载,`Server.destroy()` 会一直等文档数归零),该调用不 await —— 卸载要等 Redis 扩展的 `disconnectDelay`(1 秒),那是内部开销、不占握手。**跟 `space-rpc.ts` 里删除时那个「至少留一个」的计数不是一回事** —— 那个数要跟一个跨实例共享的下限比大小,必须取自 PG
- **collab 给 `@hocuspocus/server` 4.6.0 打了一个补丁**(`patches/@hocuspocus__server@4.6.0.patch`),改三处,esm 和 cjs 两份产物都改。第一处:文档鉴权之前到达的帧,库会先排进队列;不打补丁时排的是 `ws` 给的视图,跟这条 socket 的读缓冲(最多 64 KB)共用内存,一个几十字节的帧就能拖住整块缓冲。补丁在 esm 和 cjs 两份产物里都改成排一份复制(`new Uint8Array(data)`);`socket-ceilings.test.ts` 里「keeps only its own bytes」那条在补丁丢失时会红,`infra/socket-ceilings.ts` 的排队帧数上限按打补丁后的每帧开销推导。第二处:库原本每次调用 `getParameters` 都重新解析一遍升级请求的 URL,其中每个文档的钩子载荷各存一份解析结果(鉴权失败时删掉,鉴权成功就留到这个文档的连接关闭),一条 socket 最多同时挂着 201 个待鉴权文档,客户端放进 URL 或 Host 头的内容就跟着翻 201 倍;补丁用模块级 `WeakMap` 按 request 对象缓存解析结果,同一连接的所有钩子拿到的是同一个 `requestParameters`,所以钩子不得修改它。`socket-ceilings.test.ts` 里「request parameters of one connection」那组用例在补丁丢失时会红。第三处:crossws 的 `message`、`close`、`error` 三个钩子各接出一个可选配置回调(`receiveFrame`、`onPeerClose`、`onPeerError`,不配置时行为不变),供下一条的拆块重组使用;`message` 钩子在调用 `receiveFrame` 之前先刷新这条连接的 `lastMessageReceivedAt`,因为块不经过 `handleMessage`,不刷新的话一条传得比连接超时(60 秒)还久的分块消息会被 4408 断开。`frame-hooks.integration.test.ts` 与 `frame-assembler.integration.test.ts` 的 I11 在补丁丢失时会红
- **单帧上限与拆块重组**:collab 传给 ws 的 `maxPayload` 是 `COLLAB_FRAME_MAX_BYTES`(128 KiB,`@breatic/shared` 的 `collab-frame-chunks.ts`,两端读同一个常量)。web 的共享 socket 用 `ChunkingWebSocket`(`data/yjs/chunking-websocket.ts`):二进制消息超过 128 KiB 时,在同一次同步调用里先发文本帧 `{"type":"chunked","bytes":N}`,再发若干二进制块,除最后一块外每块恰好 128 KiB;不超过的原样发。collab 的 `infra/frame-assembler.ts` 按连接收齐后拼成一条交给 Hocuspocus,拼回的字节与原消息逐字节相同。每接受一个声明、每接受一个还没收齐的块,collab 回一个 1 字节帧 `COLLAB_CHUNK_ACK`(`[0]`):块占满浏览器上行时,浏览器自己的乓和 awareness 续期都排在块后面,这是它唯一收得到的服务端消息;provider 把收到的任何消息都算作连接还活着,而这一帧的文档名为空,不交给任何文档。重组有四层限制:每连接上限(`max_document_bytes` + 64 KiB,不低于 128 KiB;`max_document_bytes` 为 0 时取预算)、每用户份额(同一用户所有连接正在重组的字节之和不超过一条满额消息)、进程预算 `reassembly_budget_bytes`、块间空闲 `reassembly_idle_timeout_ms`。拒收以 1009(超过单帧或每连接上限)、1013(份额或预算不足)、1002(畸形)、1008(空闲超时)关闭,各记一条带 `socketId`、`userId`、`remoteAddress` 的结构化日志;四个上限在启动日志里打印。用户 id 由 `infra/upgrade-session-gate.ts` 在放行升级时按请求对象记下
- A document's **writable connection capacity** comes from the owning Studio's current admin membership reading: configured or negotiated `concurrent_editors`, with expiry resolved for each new handshake. Each writable connection occupies one seat; read-only connections occupy none, including a connection that presents `READ_ONLY_COLLAB_TOKEN` (the browser reading a Space the Agent asked for), which authentication always makes read-only. Seats are counted across instances in `REDIS_COLLAB_URL` (DB3), in sorted set `{env}:collab:seats:{docName}` with member `{userId}:{arrivedAtMs}:{instanceId}:{socketId}` (`arrivedAtMs` is when that connection's handshake for the document began) and as its score the time the connection was last heard: the moment it took the seat, then the time of its socket's latest sign of life (a pong, a ping or any message, the events crossws counts as alive). Every new member is added by one Lua script (`services/connection-registry.ts`) that prunes expired entries, compares the count with the cap and, when the document is full, may replace one of the same user's seats that arrived earlier, all in one step. Authentication only predicts: it counts the cluster-wide set after pruning, and at `count >= cap` asks whether this user already holds a seat; `yes` or an unknown answer allows the new connection to write, `no` retains read-only access and logs `connection_cap_degraded`. A writable content connection receives the ceiling as `AuthContext.seatCap` and takes its seat in Hocuspocus's `connected` hook, after its Connection has an `onClose` handler: `seated` keeps it writable, `replaced` asks the instance holding the replaced connection to demote it, `full` demotes this connection and logs `connection_cap_race_degraded`, and a Redis error lets it write and retries the arrival on its socket's next sign of life. Unregistering runs in `onDisconnect`; authentication or document-load failure therefore leaves no registered seat. Every per-connection record is keyed by socket and document, so a socket carries at most one connection per document: a second one (a session-aware client address `documentName\0sessionId`) is closed in `connected` before it records anything, logging `auth_rejected` with reason `duplicate_document_on_socket`, and its `onDisconnect` releases nothing. An unresolved membership limit grants read-only access and logs `connection_limit_unresolved`. A Redis count failure returns zero, preserving the existing fail-open behaviour. Meta documents are exempt.
- **席位由连接存活驱动**:一条连接的 score 只在**它自己那条 socket 有动静**(回乓、发来 ping 或任何消息)时前移 —— 这三种正是 crossws 判 socket 存活的事件(`node.mjs` 的 `markAlive`),判据必须跟它一致:只认乓的话,一条只发消息、从不回乓的 socket 不会被 crossws 断开,席位却过期,新来的人拿到座位,可写人数就超过上限。跑 WebSocket 的 crossws 每 30 秒 ping 一次每条连接(实测:连上之后第一个乓在 30007ms 到,第二个在 60007ms 到,两者相隔 30000ms),它在自己的钩子层把乓吞掉,但那个 `return` 只退出 crossws 自己的处理器 —— 挂在同一个 emitter 上的别的监听器照常触发,所以我们不发任何额外帧、也不开自己的定时器就听得到它。**监听器一条 socket 只挂一次**(`services/live-connections.ts`),一条 socket 上二十个文档不会一次 ping 刷二十遍;**同一条 socket 距上次处理不足半个 ping 周期的动静推迟到满半个周期再处理**,等待期间再来的直接丢掉;间隔用单调时钟 `performance.now` 量,系统时钟回拨不会把它卡住(客户端想发多少消息就发多少,RFC 6455 也允许它不请自来地发乓,每处理一次动静就要给它的每个席位跑一次脚本;推迟而不丢,是因为它可能是对一次 ping 的唯一回答,丢了会让两次续期的间隔超过过期时间)。**续约记的是这条 socket 最后一次有动静的墙钟时刻,不是续约执行的时刻**:每次动静都记下当时的 `Date.now()`,被推迟的那次续约跑的时候带上它跑之前最后一次动静的时刻,作为席位分数和在场的 `lastSeenAt`;清过期、判沉默和在场清扫仍按执行时刻算。按执行时刻记的话,被推迟的续约最多晚半个周期,刚断网的 socket 在重连判定里就显得还活着,满员时同一个人重连会替换掉他正在用的那个标签页、死座位留着。**过期 = 乓周期的两倍**,这个数来自 crossws 自己的查法:它每个周期扫一遍,同一趟里既终止那些「自上一趟以来没有任何动静」的 socket(当场 `terminate()`、不再补发 ping),又给其余的发 ping(`crossws/dist/_chunks/node.mjs`)。所以一条 socket 最后那个乓,在「给它发 ping 的那一趟」跑的时候可能已经快满一个周期了 —— 从最后一次有动静到被终止,最多两个周期,过期要盖住的就是这个数。`connection_ping_interval_ms` 一个值经 `getConnectionTimings()` 推出席位过期和在场过期两个数。**除了占座和 socket 的动静,没有任何东西写 score** —— 无条件刷新全部成员的定时器会把已经断网的 socket 的席位一直续下去;key 自己的 TTL 搭在每一次这样的写入上,所以一个 key 活到它里面最后一个还有动静的成员为止。断网的客户端约 37 秒就重连(`@hocuspocus/provider` 的 `messageReconnectTimeout` 是 30 秒),短于服务端 60 秒的席位过期,所以重连会撞上自己尚未过期的旧席位,由下面的让位规则处理。**续约也走占座脚本**:socket 有动静时成员还在就把分数写成那次动静的时刻;成员已不在(被清过期、被替换或随 key 过期)时按这条连接握手时的上限重新占座,满了就报告失去席位,本实例把这条连接降为只读并记 `connection_seat_lost`;续约从不替换别人的席位。**满员时让位**:握手只看这个人自己在这份文档上有没有席位,有就判可写;真正的替换在 `connected` 的占座脚本里一步完成,只替换这个人**比本连接更早进入**该文档的席位,再经 DB3 的一条 pub/sub 频道请求持有那条连接的实例把它降级,所以**一个人永远不会被自己的另一条连接挡在外面**;降级请求丢了,那条连接下一次有动静时发现席位已不在、文档已满,自己降只读。候选排序两层:先取分数已经不动的(那是重连,自己刚才那次闪断留下的席位),都还在答的话取 `arrivedAtMs` 最小的那条,再相同就取成员字符串较小的。**那道界线落在一个 ping 周期和席位过期之间** —— 活着的席位每个周期才被重写一次,所以刚好在下一次刷新之前,一条健康席位正好陈旧一个周期,再加上定时器晚触发、往返耗时和两个实例的时钟差;界线压在这个上限上,挑出来的就是用户正在用的那个标签页
- **协作身份由连接权威确定** —— 服务端在 `onAuthenticate` 就从凭证解出了这条连接是谁,之后**它写、浏览器不报**。三处落地:**① 在场名单**存 meta 文档的 `users`,只有 `id` / `online` / `lastSeenAt` 三个字段(**没有名字头像** —— 各端自己拿 id 去项目成员名册拉,名字改了不会有陈旧副本)。**② 光标身份**在 `beforeHandleAwareness` **逐条盖章、不判归属**:一个入站帧是一串按 Yjs client id 编键的条目,而那个键是浏览器自己取的数字,所以手工构造的帧能把条目编到别人的键上 —— 服务端**不问「这一条归谁」**,每一条都盖上这条连接在握手时认证出来的那个人。不问是因为那个问题没有可信答案:协作库的连接名单对**重连**的客户端是空的(连接的 client 集合只从 `added` 长,而文档见过的 id 之后一律归 `updated`,远端客户端的 `meta` 永不清),而 y-protocols 自己给这件事留的钩子 `modifyAwarenessUpdate` 只把状态交给回调、**故意不传 client id**。**这道规则从不删条目** —— 把一帧删空会把发送方的光标冻住:一帧什么都没落地就不发 `update` 事件、不转发给任何人,每个人手里那份就停在原地,直到他再动一次。**注意 `update` 不要求状态有变化** —— 客户端会原样重发同一份状态,按内容过滤的是 `change` 事件、不是 `update`。**服务端整个 `user` 字段说了算,只保留客户端的 `focused`**(只有浏览器知道窗口有没有焦点)。**这个模型让「验证」这件事整个消失了**:此前浏览器自报、服务端设了道守卫查它,而守卫在那一层根本做不成 —— 转发和伪造在帧里长得一模一样,它把真实用户踢下线过。 **③ 跟随表**存 meta 文档的 `following`,按连接(socket id)记 `{ userId, target, at, lastSeenAt }`,格式在 `@breatic/shared` 的 `followingEntrySchema`:服务端在 `beforeHandleAwareness` 读发送方自己声明的 `following`,内容变了才写;连接有活动迹象时跟在场记录一起刷新,断开时删(被拒的重复连接除外),超时由扫描清掉;「谁在跟随谁」浏览器之间只读这张表、不读对方 awareness 里的 `following`(隐藏标签的 awareness 会因计时器被节流而超时);对方在看哪个 Space、视口在哪,仍从 awareness 读。
- **在场状态只被断言、从不被否认** —— **写「在线」只有两处**:连接建立时,以及这条 socket 每次有动静(回乓、ping 或任何消息,与席位同一个信号、同一个限频),时间戳记那次动静的时刻,且只前移:一个人每个标签页各有一条 socket,各自续约,被推迟的那次可能晚于另一条 socket 写下的更新时刻。**socket 关闭时什么都不写** —— 一条 socket 结束不等于它的主人走了(一个人同时握着好几条连接,多实例下有些还在这台机器看不见的地方),所以「不在」从不被宣布,而是由清扫**推断**出来:一条**没有任何人在刷新**的记录才被关掉。**它跨实例正确而不需要任何协调**:记录在共享的 meta 文档里,握着连接的那台机器负责刷时间戳、刷新同步给所有实例,所以「时间戳没人碰过」就等于「全集群没有任何机器握着这个人」。**崩溃重启也不需要特殊处理**:崩溃留下的记录只是不再被刷新,重启后第一个进来的人就带动起清扫。**清扫搭在 socket 的动静上,不搭在文档载入上** —— 载入那一刻恰恰是记录最新的时候(崩溃后客户端几十秒就自动重连,幽灵看起来全是活的),而只要还有人在,文档就永不卸载、载入钩子再不会触发;搭在动静上,门槛就变成一个延迟而不是一次错过。同理,**动静会把一条已经离线的记录写回在线** —— 清扫持续在跑,可能把还连着的人翻掉(一个实例留下的记录,而握着这条 socket 的是另一个实例),动静是这个人还在的证据,必须能推翻那个推断:错误地复活会被下一轮清扫纠正,错误地离线则是永久的。**刷新挂这条 socket 的 meta 连接,不走席位索引** —— 席位表按定义不含 meta 文档、也不含只读连接,拿它去问「这条 socket 是谁的」,viewer 的在场状态永远刷不上;一条 socket 有且只有一个 meta 连接,所以一次刷新写一次。**它不挂在浏览器的定时器上**:隐藏超过 5 分钟的标签页,JS 定时器被节流到约每分钟一次,而乓由浏览器网络栈按 RFC 6455 自动回、JS 完全碰不到。门槛同样是乓周期的两倍,守卫见 `connection-timing-config.test.ts`。**meta 文档的 awareness 通道上不传光标**(光标只在 canvas / document 这类空间文档上,谁往 meta 的 awareness 上发光标都是 bug;meta 的 socket 上另跑着 `space:*` 的 stateless RPC,走别的钩子、不碰在场状态)。**定性是二类问题**:我们保障「他离线了一定能确认到」,不保障「精确在什么时刻通知别人」。
- **页面被浏览器收起来再恢复,必须把协作本地状态设回去** —— 浏览器对「暂存后恢复」的页面有两半约定:`pagehide` 拆、`pageshow` 装。协作库替我们做了前一半(它自己的 `pagehide` 处理器把本客户端的 awareness 状态**删掉**),后一半留给应用。少这一半,**这个人的光标对所有人静默消失**:`setLocalStateField` 在状态为 null 时是空操作,而它是本客户端发布光标和焦点的唯一途径;同一个条件还让 y-protocols 停掉时钟续期(它只在 `getLocalState() !== null` 时续,定时器照跑但什么都不做),于是别人那边连这个客户端的 awareness 条目本身也会过期掉。**在场名单不受影响** —— 它挂在这条 socket 的动静上(乓由网络栈回,不靠页面),而 socket 一直开着(见上面席位那两条)。**这个状态只有一处来源**:`Awareness` 构造函数最后一行 `setLocalState({})`,只在建 provider 时跑一次;恢复的页面把整个 JS 环境原样搬回来,那一行不会再跑,重连也只恢复连接、不恢复它。所以恢复动作放在统一管理 provider 的那一处(`data/yjs/collab-socket.tsx`),监听 `pageshow` 且 `persisted` 为真时,把还是 null 的那些设回 `{}`。判定题:**这个东西的初值是不是只在「创建时」设过一次?是 → 页面被恢复时它不会自己回来**。
- **协作升级前的会话准入**：`upgrade-session-gate` 在原生 HTTP upgrade 阶段调用 core `getSession(authRedis, token)`，从 DB0 读取部署 Cookie 指向的当前会话，成功后才移交 WebSocket transport。缺少、畸形或无效会话在连接可写时返回 401，读取故障或超时在连接可写时返回 503；会话准入始终启用，`throttle_enabled` 控制来源与计数扩展。拒绝时销毁 raw socket，Node `stream.finished` 确认流终止，失败记账独立结算；FIN、socket 错误和同步 `stop()` 共同进入单一终态，迟到查询保持已定结果。服务入口在关闭监听和等待消费者前同步停止待准入请求。每个文档的 `onAuthenticate` 继续复查当前会话、Project 角色和只读权限。`getSession` 把读取错误转换为独立的安全 Error，保留脱敏后的诊断白名单及 cause；准入日志用 attemptId、阶段、原因和终态关联事件，解析到非空 token 时附会话摘要。
- **Hocuspocus 钩子顺序**(`@hocuspocus/server` 的 `ClientConnection.ts`,接线在 `packages/collab/src/hocuspocus.ts`):`onUpgrade`(可选的 `infra/connection-gate.ts` 先判来源与连接计数，必经的 `infra/upgrade-session-gate.ts` 再查当前会话；两者处理原始 socket)→ `onConnect`(先于文档鉴权，`context.user` 仍为 `undefined`，可执行不依赖用户身份的检查)→ `onAuthenticate`(从凭证解出用户;只读要改入参 `connectionConfig.readOnly`,返回值里的 `readOnly` 不生效)→ 文档首次载入时 `onLoadDocument` → `afterLoadDocument`(在建 `Connection` 对象**之前**;同一文档按文档串行,在这里 await 同文档的 `openDirectConnection` 会死锁;库不替它 catch,抛出去客户端收到 permission-denied 而服务端无日志)→ 建 `Connection` 对象 → `connected` → … → `onDisconnect`。**`onDisconnect` 只对建好了 `Connection` 对象的连接触发**:鉴权被拒或载入失败的连接到不了那一步,所以每连接的外部资源(席位、计数、映射)在 `connected` 登记、在 `onDisconnect` 注销,不在 `onConnect` / `onAuthenticate` 登记
- 节点结构 + 字段归属 + 状态机详细规范跟 `@breatic/shared/types/canvas-node.ts` 类型定义保持一致

#### Space document size cap

Every loaded Space content document (canvas, document, timeline, 3d, web_animation) has a size record in `packages/collab/src/services/document-size.ts`, opened in `afterLoadDocument` after the document table conversion; a meta document has none, and `max_document_bytes` 0 creates none, so every update is admitted. The record holds `exact`, the last exact measure (`encodeStateAsUpdate(document).byteLength`, stored pending content included), and `current`, which is `exact` plus the cost of every update admitted or applied since. An admitted update's cost is also held for its connection until the update's transaction runs, or until `afterHandleMessage` finds it was never applied, so a measure taken in between still counts it. Every transaction schedules a measure, at most one per `document_size_measure_interval_ms` per document, which sets `current` back to the exact size plus the held costs. Updates that do not pass `beforeSync` (another instance's, collab's own writes, yjs's formatting cleanup) are added from `onChange` by their length.

An update's cost comes from shared `updateShape(update, store)` (`packages/shared/src/update-shape.ts`, the `@breatic/shared/update-shape` entry), which reads the update against the server's struct store before it is applied:

| Field | Meaning |
|---|---|
| `pureDelete` | the update holds no struct groups, only a delete set |
| `splitEndpoints` | delete-range endpoints that fall inside a live item |
| `beyondClockRanges` | delete ranges ending past the store's clock for their client, which yjs keeps as pending |
| `coversLive` | some delete range covers a live item |
| `wholeTypesOnly` | every live item it covers is a whole Y type, a whole map entry, or inside a type the same update deletes whole |

The cost is the update's length plus `C × (splitEndpoints + beyondClockRanges)`, where `C` is `DOC_SIZE_EVENT_BYTES` (32); a pure delete that covers only deleted content, with no split or beyond-clock range (a member's handshake SyncStep2), costs 0. The cost approximates the growth rather than bounding it, and the next measure corrects `current`.

The phase follows `current`: `warning` from `document_size_warn_ratio` of the limit, `full` from the limit; the hard ceiling is the limit plus `document_size_delete_headroom_bytes`. The gate, the first step of `beforeSync` (`hooks/document-size-gate.ts`), judges each message from a writable connection other than SyncStep1 synchronously against `current`, so connections on one instance see each other's admitted costs in queue order:

| `current` | Admitted |
|---|---|
| below the limit, or below the hard ceiling while the connection has not acknowledged `full` | any update |
| from the limit to the hard ceiling, `full` acknowledged | pure deletes |
| at or above the hard ceiling, acknowledged or not | pure deletes with no beyond-clock range that remove only whole types or whole map entries (`wholeTypesOnly`) |

In the last two rows an update with more than `document_size_max_delete_splits` split endpoints is also refused. In every phase, an update that leaves the server more stored pending content is refused after it applies: the `afterTransaction` watcher (`watchDocumentSize`) compares the clocks covered by `pendingStructs` and `pendingDs` before and after the transaction and puts the earlier pending content back.

Collab pushes the stateless `doc:size` message (`DocSizeStatusSchema`: `seq`, `bytes` = `current`, `limit`, `ceiling`, `phase`) to a connection when it connects (`limit` 0 when the document has no record), and to all of this instance's connections of the document whenever the phase or the over-ceiling state changes and after every measure; `seq` counts the document's pushes. Web answers each push with `doc:size-seen` carrying its `seq` (`DocSizeSeenSchema`), at once when the provider is synced and otherwise at `synced`, after the handshake SyncStep2 that carries what it wrote offline, and `acknowledge` sets the connection's `knowsFull` to whether the latest acknowledged push said `full`. Messages on one WebSocket are ordered and web sends the acknowledgement after everything it wrote before it handled the push (its buffered Updates and, before the handshake, its SyncStep2), so a message received before the acknowledgement is judged as below the limit; between handling the push and acknowledging it web itself refuses every write but a delete. The hard ceiling does not wait for an acknowledgement.

A refusal in `beforeSync` marks the socket and document refused in the inbound filter, closes that document's connection with `COLLAB_DOCUMENT_TOO_LARGE_REASON` and throws, so Hocuspocus applies nothing and drops the connection's queued messages. A refusal by the `afterTransaction` watcher marks and closes the same way after the update has applied: the pending content is put back, the integrated part stays, and the messages already queued behind it reach the gate and are refused there (`isRefused`, step `after_refusal`). A connection whose dial URL lacks `size_ack=1` (`DOC_SIZE_ACK_PARAM`) comes from a page that neither acknowledges pushes nor handles that reason; after its document connection is closed, its whole WebSocket is closed as well. The refusal is logged as `document_size_limit_refused` with the step that decided it (`after_refusal`, `splits`, `full`, `over_ceiling`, `pending`, `error`); an error inside `updateShape` is logged as `document_size_gate_failed` with its context and refused the same way.

The inbound filter (`infra/inbound-filter.ts`) runs on every reassembled message before Hocuspocus: per socket and document it drops Updates that arrive before the client's SyncStep2 handshake for that document, and, once a message was refused, every frame for that document until the client authenticates it again.

### Memory entries + history replayed as sent

| 部分 | 存在哪 | 每轮怎么给模型 |
|---|---|---|
| 记忆条目 | `agent_memories`,一条一行:`conversation_id` 为空是整个 Project 的,有值只属于那个会话 | 系统提示的 `Memory Entries` 索引:两种条目按 `updated_at` 合并,取最新的 `memory_index_max_entries`(200)条,每条一行 id 和标题,其余一行计数;迁移来的整块(`origin = 'migration'`)在归纳拆开之前给全文 |
| 角色 | `conversations.role_prompt`,建 Agent 时从 `locales/agent-roles/<语言>.json` 的模板复制一份,之后随用户改(`PATCH /chat/conversations/:id`,上限 `AGENT_ROLE_PROMPT_MAX_CHARS` 12,000 字);`role_preset` 记它出自哪个模板(六个:general · screenwriter · director · art_director · storyboard_artist · character),只给界面用 | `Agent Role` 一段,排在记忆条目之后、进展概要之前:先一句它在用户 Agent 栏里的名字(`conversations.title`,没名字时写明还没有),角色文字非空时再接角色,角色前写明基础提示词的规则优先于它、Project 指令也优先于它;归纳也看这份角色 |
| 进展概要 | `conversation_memories.content`,一个会话一行 | `Conversation So Far` 一段,非空时出现,上限 `memory_progress_max_chars`(2000)字 |
| Project 指令 | `project_agent_instructions`,一个 Project 一行,Owner 和 Editor 在 Agent 面板头部的全屏编辑页里读写(`GET/PUT /chat/instructions`,上限 `AGENT_INSTRUCTIONS_MAX_CHARS` 10,000 字,后存的覆盖先存的) | `Project Instructions` 一段,非空时出现,排在系统提示最后、不打缓存断点;每次组装请求(含折叠后的重新组装)现读,不写进会话历史 |

条目都限于用户自己:一个成员的条目不会进另一个成员的提示词。Project 指令相反,同一 Project 每个成员的每条请求都带它;它和记忆条目冲突时以它为准。改了指令,模型服务商的缓存从这一段起失效一次;回放哈希也覆盖它,所以改之前写的回复回放时不带思考,改回原文才恢复。标题 120 字、内容 4000 字,按码点数(`countCharacters`)。Agent 用 `save_memory` / `delete_memory` / `read_memory` 直接读写条目,不经过归纳、不花积分;什么时候用写在系统提示的 `## Memory` 规程里。删会话时它的会话条目一起软删,Project 条目不动。

**每一轮装载给模型的量由下面几道闸各管一段**,全部在 `config/agent.yaml`:

| 闸 | 键 | 默认 | 管什么 |
|---|---|---|---|
| 输入 | `user_message_max_chars` | 15,000 | 一条用户消息进得来多长(浏览器同一道闸在 10,000 字先拦一次,后端这道是真判据) |
| 输出 | `max_output_tokens` | 16,384 | **一次模型调用**答得出多长 —— 一轮可以调很多次(上限 `max_tool_iterations`),每次各受它约束;撞上它这一轮标 `truncated` |
| 归纳线 | min(`fold_trigger_tokens`, 主模型窗口 − `max_output_tokens`) | `fold_trigger_tokens` 750,000;窗口取 OpenRouter 各端点 `context_length` 最小值,拿不到用 `context_window_fallback_tokens`(1,000,000) | provider 报回的上一次调用输入 + 输出到了这条线,发下一次调用之前先归纳;provider 报上下文超限,也归纳 |
| 归纳后 | `memory_keep_tokens` | 300,000(必须低于 `fold_trigger_tokens`,否则归纳完下一次调用又到线) | 归纳取到剩余落在 min(它, 窗口 − `max_output_tokens`) − 记忆预留以下(token);记忆预留(`memoryReserveTokens`)= 2 ×(索引条数上限 ×(每行开销 + 标题上限)+ 进展上限),按一个字符一个 token 算 |


- **Turn 机制**:每条消息带 `turnIndex`(`role=user` 时递增)。**请求原样发,只有 provider 说放不下才归纳**(`turn-fold.ts`):每次调用主模型之前(回合开头、回合中途每一步,从问卷处接着跑的那一段也一样),已知 token 数 ≥ min(`fold_trigger_tokens`, 窗口 − `max_output_tokens`) 就先归纳。已知 token 数只信 provider 报的:回合中途是这一回合上一次调用的输入 + 输出;回合开头是最新一条回复行的 `endTokens`,且它标着 `endTokensFrom: "provider"`、它记的「最后一次请求」前缀哈希(`lastRequest`)跟这次重放出的同一段前缀一致;没有已知数就不检查,归纳之后已知数作废到下一次调用报回为止。调用被 provider 以上下文超限拒绝(`context-overflow.ts`,识别清单搬自 OpenCode,先拆 `RetryError`,只认 400)时不转给前端:归纳后用重组的消息加这一回合已完成各步(去掉思考)另开一个流接在同一条回复后面,步数合计不超过 `max_tool_iterations`;一回合超限归纳最多 `overflow_folds_per_turn`(2)次,能拿的全拿走也放不下或没有可拿的整轮,以 `failed` 零件带 `reason: "too_long"` 结束(不发 error 帧);超限归纳 `untouched` 或任何归纳之后重组失败,以普通 `failed` 结束。归纳规划(`planConsolidation`)只有一条规则:从这一回合之前最老的整轮起至少拿一轮,剩下 > 目标线就接着拿;目标线 = min(`memory_keep_tokens`, 窗口 − `max_output_tokens`) − 记忆预留(见上表);拿多少用 `costPerTurn`(有效覆盖的行用 provider 数,其余按字符)。**归纳把拿走的轮次写成对单条条目的增、改、删和一份新的进展概要**(`memory-consolidator.ts`,模型固定为 `consolidation_model`,不跟随用户选的主模型):它看到这些轮次、这个 Agent 的角色(`<agent_role>`;用户对这个 Agent 自己怎么工作、怎么演好角色的要求记成会话条目,作品本身的事实记成 Project 条目)、可以改的条目全文(迁移整块排最前,其余新到旧,到 `consolidation_entries_max_chars` 为止)、其余条目的标题和进展概要;答复先过 zod 结构校验再查语义(改删的 id 必须在给了全文的条目里、同一 id 不出现两次、最多 `consolidation_max_operations` 条),不合格把错误写清追加进去再问,最多 `consolidation_answer_attempts`(3)次。**水位 `last_consolidated_turn` 只在归纳写入成功时前进**:条目、进展和水位在一个事务里写,水位照 CAS(仍是读到的值才推进,否则 `superseded`),改删照乐观并发(条目未删、标题、内容和范围都仍等于归纳读到的才生效,任一条对不上整个事务回滚)。答复一直不合格、被截断、调用被拒为过长、写入失败,都是失败:什么都不写,水位不动,下次折叠重读同一段。一轮里有一次折叠没开始或失败,这一轮就不再折叠(`main-agent.ts` 的 `foldFailed`):发送前的折叠失败照常发出请求;被拒为过长后的折叠失败,或已有折叠失败后又被拒为过长,这一轮报错结束;下一轮照常折叠。每次归纳调用按自己的键扣一次:`consolidate:<会话>:<归纳前水位>:<折叠 id>:<尝试序号>`,折叠 id 每次折叠随机生成。**回复要说清它答的是哪一轮**(`MessageInput` 分两支,assistant 那支必填 `turnIndex`):存储层去读表里的最大回合号,只在「提问之后什么都没发生过」时才等于正确答案 —— 两个标签页各发一句、或者一轮比下一个提问慢,那条回复就落到别人的问题下面,而它真正答的那一轮读起来像从没被回答过
- **历史回放**：`conversation_messages.for_model` 保留模型消息的逻辑事实；文字、工具调用及其结果按已存内容重放，图片按本次能力、张数和字节预算投影。`history-replay.ts` 先确定图片，再逐行或逐步骤检查实际生成前缀及自身内容，决定思考是否保留；计量覆盖见 [Agent picture requests](#agent-picture-requests)。没有 `for_model` 的旧行从零件渲染，不隐式导入外链图片。中断时尚未被后续请求带出的步骤由 `reply-for-model.ts` 的 `inProgressStep` 重建并清除思考；以 provider 报错结束的最后一步，只有 SDK 发起下一请求后才算已送出。消息不带 Space 内容,旧行里的 `snapshot` 字段照旧能解析,不再写新的。归纳按整轮取，历史必须保留 `turnIndex`，水位线才能表示正确边界。
- **选模型**:`config/agent.yaml` 的 `chat_models` 是用户在聊天面板里能选的模型(按显示顺序),`default_model` 是没选过时的默认,必须在清单里。每个会话记自己的模型(`conversations.agent_model`),用户上次选的记在 `users.agent_model`,新会话从它开始;会话显示和使用的模型按会话列 → 用户列 → `default_model` 取,不在清单里的跳过。会话列在建会话时写入用户上次的选择(没有就是 `default_model`),之后改它的是选择(`PUT /chat/conversations/:id/model`,会话列和用户列在一个事务里写);一条消息带着页面上显示的模型(`model`)并用它回答这一轮,只在会话列为空或存的模型已不在清单里时写回,而且只在列仍是这条消息读到的值时生效,所以保存途中发出的消息不会盖掉刚保存的选择。请求带的模型不在清单里答 422。问卷答复续跑的那一段用这一轮开始时的模型,它已下架时按上面的顺序取,不拒绝。
- **消息存储**:`conversation_messages` 表,**一条消息一行**;`parts` JSONB 装这条消息内部的各个零件(`text` / `reasoning` / `tool` / `interrupted` / `failed` / `truncated`)。**一次工具调用连同它的结果是一个零件**,靠 `status` 说它停在哪儿 —— 调用和结果是同一件发生过的事,拆成两个零件就要再按 id 配对回去;线上那一侧 SDK 的部件名是 `tool-<工具名>`,跟存储这边不是同一套名字。**成功的工具零件另存一份这一轮交给模型的结果**(`forModel`,只收 `text` / `json`,不发给前端):落库前由 `packages/server/src/agent/stored-model-output.ts` 的 `withModelOutputs` 按 SDK 自己的规则算出;回放只在这一行没有可用的 `for_model`、要从零件渲染时才读它。没有这一份的旧行,字符串结果原样交回,结构化结果换成一句「这条结果已经拿不到,需要就再调一次」—— 回灌从不拿当前的工具代码去读旧版本写下的结构化答复,工具答复以后加减字段,存下的会话照常能聊。顺序即 `(turn_index, seq)`,唯一索引 `conversation_messages_turn_seq_key` 建在 `(conversation_id, turn_index, seq)` 上兜底(同一会话内一个槽位只能有一条消息)。**`role=user` 的消息**在事务内锁会话父行后取最大回合号加一(它是计费幂等键的一半,不能撞车也不能倒退),同一回合内的 assistant / tool 沿用该回合号、靠 `seq` 往后排。FK 是 `restrict`,数据库不级联,删会话时由 service 层把消息一起软删。原始消息不删除,归纳只写记忆条目和进展概要

### Agent picture requests

`buildAgentConfig` 每轮一次确定模型、图片能力和工具。`main_model_sees_pictures` 可覆盖为 `yes` 或 `no`；`auto` 查询公开模型目录的 `architecture.input_modalities`。目录缓存保留最后成功结果，共享在飞查询，失败进入短暂冷却；取消一轮的等待不取消其他轮共享的查询。归纳后只通过 `instructionsForAgentMemory` 更新记忆指令。

用户明确附带的图片、明确交给 Agent 的图片节点、搜图缩略图和节点历史图片，经同一轮的 `prepareAgentPictures` 准备。当前打开 Space 自动携带的节点仍以文字及地址表达。StorageAdapter 按 URL 的 origin 与基础路径解析本地 key，域名大小写和默认端口按 URL 语义统一，对象 key 取基础路径之后的 pathname。本地 key 必须匹配当前 Studio 的 live 资产。第三方图片先经 `userUrlSchema` 校验，再复用 editor、限速及存储额度检查，由 ingest 拉取并登记，以去重赢家的 canonical key 准备。来源地址校验失败时该项保留标签、来源和不可用原因，其余合规图片继续准备。历史回放使用已存图片事实。

供模型读取的是独立于显示预览的静态 JPEG：默认最长边 1024、质量 85，只缩小、应用 EXIF 方向、转 sRGB、透明合成白底、取首帧。`agentPictureKeyFor` 的 key 包含规格版本、尺寸和质量。server 经 `POST /media-reads` 把规格传给媒体容器(等待方是本进程的收件箱，读完的完成消息到了再按请求 id 取结果)，Worker 条件创建派生对象，命中或竞争失败均以 R2 HEAD 的实际字节和 `image/jpeg` 为准；派生对象从属于登记源，不另建资产行。图片准备使用配置的并发上限，并在本轮按来源和规格复用结果；取消停止调用端等待和后续模型请求，并调 `POST /media-reads/{id}/cancel`;容器仍受原任务截止时刻约束。

用户消息持有完整 `image/jpeg` URL 文件块，时钟在前、语言提醒在最后一个文字块末尾。图片工具把准备好的事实保存为 `agent-pictures-v1` JSON，保留原界面结果；`toModelOutput` 不再执行 IO。发送中间件把同组工具的图片放在全部连续工具结果之后的一条 user 消息中，并允许准备好的 HTTPS JPEG 直接交给 provider，Node 不下载图片字节。

`projectAgentRequest` 同时服务初次装配和 SDK 每一步。正常图片上限 `chat_pictures_max` 默认 50，至少 2；超出时从最早图片按半个上限为一批省略，同轮后续请求的硬上限为 `min(2N,100)`。JPEG 总字节上限默认 20 MiB，超出后继续按同样批次省略到半个字节预算。重复出现分别计数，未知字节数及单图超限不能作为可见图片。无图片能力时，当前消息和历史中的图片均成为保留标签、原地址和再查看方法的文字。

`for_model` 保存完整逻辑消息和可选的图片事实；投影只修改本次副本，下一轮可按新预算恢复图片。新回复的 `steps` 记录每步消息区间及实际生成前缀。每步独立检查前缀和自身内容，失配时清除该步思考及各层 providerOptions，再以变换后的前缀核对下一步；在这个新前缀上生成的后续思考仍可保持。旧行继续采用行级前缀判据。投影版本和本轮策略进入前缀种子。

计数只复用其实际覆盖的投影：可选 `countCoverage` 分别记录 `turnHash` 和 `endHash`，显式缺省表示该覆盖不可复用。某 turn 任一回复段失效或缺失时整体估算，用户消息及问卷续段各计一次；累计计数可退回更早的有效锚点。缺少有效 provider 计数时，文字沿用字符估算，图片每次实际出现按 `picture_tokens_estimate` 估算，工具 JSON 与展开后的同一张图片只计一次。原始用量和费用照常记录。

### Chat conversation ownership

**会话 ID 由客户端持有**,每个浏览器标签页各记各的。服务端不存「当前会话」—— 那是一个用户一个值,而一个用户可能同时开着两个标签页看两条会话,第二个一打开就把第一个的值盖掉,第一个标签页此后每一句都写进别人那条里。不需要并发,静态就错。

| 端点 | 行为 |
|---|---|
| `POST /chat/open` | 入参只有 `project_id`。返回这个用户在这个 project 的会话**第一页**(页大小取 `config/agent.yaml` 的 `conversation_page_size`)、后面还有没有,以及**最近交互**那条的消息;这个 project 一条会话都没有时**当场建一个空的**再返回(project 已归档时不建,答 404)。**它是唯一会自动建会话的入口**,`POST /chat/conversations` 是用户按「+」时的那条,只建不猜 |
| `POST /chat/message` | `conversation_id` **必填**,只写不建 |
| `POST /chat/conversations/:id/sync` | 显示中的会话每 `chat_sync_interval_ms` 问一次:等待区、有没有运行、有没有卡片在等;没有运行而有消息在等时开一次运行。只写不建 |
| `GET /chat/conversations/:id/stream` | 接上占着这条会话的运行,从第一帧重放;没有运行答 204。只读 |
| `POST /chat/stop` | 停下占着这条会话的运行(带运行 id 时只停那一次)。只写不建 |
| `DELETE /chat/conversations/:id/queue/:messageId` | 撤回一条还在等待区的消息;已被运行接走答 `taken`。只写不建 |
| `POST /chat/conversations` | 用户按「+」时的那条,只建不猜;project 已归档时答 404 |
| `PATCH /chat/conversations/:id` | 改 Agent 的名字、表情或角色(inner#2250)。**不动 `updated_at`**(见下) |
| `POST /chat/conversations/:id/move` | 把 Agent 移到 `before_id` 前面,`null` 移到最底;锁住这个用户在这个 project 的全部会话,整列重编为 0..n-1 |
| `GET /chat/conversations` | 一个 project 里这个用户的 Agent,按用户自己排的顺序,游标分页(见下);`project_id` 必填 |
| `GET /chat/agent-status` | 这个用户在这个 project 里每个 Agent 的状态，分三组 id(#1394、inner#2250):`running_ids` 正在跑回答，读调用者自己的 Redis 租约(DB0,`{prefix}:server:chat-running:{userId}:{projectId}`,有序集合,成员是 `会话 id:运行 id`,分数是到期时刻),读时先删掉过期成员;`awaiting_ids` 回合停在问卷或 `request_space_content` 上、等用户回答或等用户回到能读取的页面;停在读取上的另列在 `awaiting_read_ids` 里,页面据此自己去回答(inner#2258),读的是集合 `{prefix}:server:chat-awaiting-read:{userId}:{projectId}`(没有租约),读时去掉已删除或不在这个项目里的会话;`unread_ids` 最新回答的回合号大于会话的 `read_turn_index`,`POST /chat/conversations/:id/sync` 在会话既没在跑也没在等时把它推进到最新回答 |

**列表按 `(sort_order, id)` 升序,游标也是这两列一起**(inner#2250)。顺序由用户决定:新 Agent 放在最上面(当前最小 `sort_order` 减一),拖动后整列重编。编辑 Agent 不动 `updated_at`:`updateProfile` 把它设成它自己(`SET updated_at = updated_at`),压掉列上的 `$onUpdate` —— 打开聊天时落在哪条会话由 `updated_at` 决定,**改名、换表情、换角色不算「使用」**。

**为什么游标是两列而不是 offset**:新建和拖动都会改变这个顺序,offset 会漏行也会重复。第二键取会话 ID,让排序号相同的行有稳定次序;判据写成 `(sort_order, id) > (游标的排序号, 游标的 id)`,两半必须一起给 —— 只给一半是在按另一个顺序翻页。

**写入前三查,一律 404**(`conversationService.assertWritable`,`POST /chat/message` · `POST /chat/conversations/:id/sync` · `POST /chat/stop` · `DELETE /chat/conversations/:id/queue/:messageId` · `PATCH /chat/conversations/:id` · `POST /chat/conversations/:id/move` · `PUT /chat/conversations/:id/model` 走它):这条会话属于这个用户 · 属于这个 project · 没被软删。第三样不是边角料 —— 一个标签页记着会话 7、用户在另一个标签页把它删了,前两样对它都成立。三种可区分的答案会让状态码自己交代是哪一条没过,所以答案必须一样。三查都过之后,project 已归档答 409(`assertNotArchived`)。

**删除走的是另一套,还没收拢**:`DELETE /chat/conversations/:id` 用的是 `validateOwnership`,只查「存不存在」和「是不是这个用户的」(project 已归档另答 409),而且不是他的时答 403 —— 403 跟 404 的差别本身就说出了这条会话存在。归 todo,别照着它写新的读路由。

**打开时两把锁,各管一段,顺序固定**(先咨询锁后项目行锁,全仓只有这一处取那把咨询锁,不会成环):

| 锁 | 作用域 | 挡什么 |
|---|---|---|
| `pg_advisory_xact_lock(hashtext(userId), hashtext(projectId))` | 一个 (用户, project) | 同一个人两个标签页同时打开空 project,各建一条 |
| `projectRepo.lockLiveProject`(**只在要新建那条分支上取**) | 项目行 | 新建撞上归档。插入的外键只取 FOR KEY SHARE,跟归档那次行更新不冲突,不加锁就会错身而过,提交出一条挂在已归档 project 上的会话;归档一开始就取同一行的 FOR UPDATE,两边由此串行 |

普通一次打开(已有会话)完全不碰项目行,因此不跟邀请 / 转让那些事务抢锁。

### Worker 6 paths

1. **Mini-Tool delivery**(job.name="deliver-mini-tool-results" / "discover-mini-tool-deliveries")→ `runMiniToolDeliveryJob` 按任务的 SQL 交付版本发布计划运行每个已登记的产物并确认;发现任务按 `config/mini-tools.yaml` 的 `delivery.discovery_interval_ms` 逐页补投,worker 启动时由 `startMiniToolDeliveryRecovery` 安装
2. **Mini-Tool analysis**(job.name="execute-mini-tool-analysis")→ `runMiniToolAnalysisTask` 从 SQL 读取原分析身份,将 scene_cuts 交给 `runMiniToolContainerAnalysis`;载荷带 hostNodeId 却缺少原 job discriminator 时拒绝进入生成路径
3. **Planned Mini-Tool**(job.name="execute-mini-tool",`executionKind: planned`)→ `runMiniToolExecutionTask`;带 `executionKind` 而名字或来源不对的载荷直接拒绝
4. **Mini-Tool**(source="mini_tool")→ 按工具 id 查 `@breatic/shared/mini-tools` 的登记表:模型工具用钉死的模型走 provider;容器工具走 `handlers/container/run-container-job.ts`(浏览器工具不进 worker)
5. **Understand**(task_type="understand")→ 理解把图片 / 视频 / 音频读成一段文字;转写以 `params.reading="transcribe"` 读取音频 / 视频的人声,两者写进文本节点
6. **AIGC 直达**(image/audio/video/3d/tts)→ `runModelTask`,经 provider 的媒体单子跑

以上都不匹配 → 直接抛错(`has no runner`)。

**AIGC 直达发出的文字设置先清洗再判长度**:shared 的 `cleanTextParams`(`packages/shared/src/agent/extract-prompt.ts`)用 `extractPromptText` 清洗每个 `type: text` 或 `fill: editor`(歌词这类用户在自己的编辑框里写的字)的参数,和 `items` 参数每一项里 `type: text` 的字段(例如对白的说话人名字),长度按清洗后的字判。worker 的 `validateModelParams`(`packages/worker/src/handlers/model-params.ts`,在交给 provider 之前)和 shared 的 `prepareRunParams` 都调它,所以面板、服务端闸口和 Agent 提议检查估价、判上游上限时读到的就是 worker 发出的文字。目录参数可以写 `min_length`(只能写在 `type: text` 上),由 shared 的 `checkParamCombination` 判定:音频面板按下生成时拒为 `param-too-short`,提示先填上那个设置;`POST /canvas/tasks` 答 422,原因写出那个控件的名字;Agent 的提议拒为 `param-too-short`;越过这几处的作业在 worker 里不发出。

**上游的输入上限在冻结积分前说清**:上游和厂商的上限写在 `config/provider/media/*.yaml` 的 `rejects` 里,数字数、字节数或行数的那条带 `limit`(我们的参数名、按字符 / 行 / 汉字 / UTF-8 字节、最多或至少、整段或每行每项);数列表项数的(如 `$count(images)`)不带。provider 的 `inputRefusal`(`@breatic/provider/pricing`,浏览器也能用)按路由试上游的顺序问,一家都接不住时交回第一家的拒收;部署配了 gateway 的 key 时,用部署 key 的运行只按模型厂商自己的 `rejects` 判,预估价是 gateway 在 `GET /v1/pricing` 公布的规则(用到时读,每隔 `price_refresh_ms` 重读,读不到或算不出时这次运行没有预估价、照常放行),付款账号自己的 key 照旧按它那家上游判和估价;shared 的 `inputRefusalText` 把它说成用户语言的一句话:带 `limit` 的写明模型和超了哪条上限,不带的说这次设置该模型接不了。面板(`useRunCheck`,`evaluateExecute` 的 `input-refused`)按下时说这句、不发请求;`POST /canvas/tasks` 和提议卡片的运行步在冻结积分前经 domain 的生成准入(`generation-admission.service.ts`)、模型类 mini-tool 和 3D 生成经 server 的 `assertTakesInput`,都调 domain 的 `inputRefusalFor` 答 422(运行步把同一原因记在节点上),面板直接显示这句;Agent 的画布和 3D 提议检查同样拒收,用英文写给 Agent(画布上已有的节点只拒收提议带来的:domain 的 `inputRefusalsFor` 按路由试上游的顺序给出每家拒收的上游和它的全部拒收,检查取第一家,逐条跟节点原样在同一家上的拒收比,落在提议发来的字段上的、或节点原样没有的才拒收,节点原样就有的留给执行时报),按整段提示词的字符、汉字或字节计数的上限还写明被判的那段提示词有多长(拒收里的 `size`);Agent 读的模型列表写出模型厂商现行的上限,同一字段、同一度量和方向只写最严的一条,当前模式没有的参数不写;排进队列后才被所有上游拒收的,worker 把它存成 `input_refused`(带上限),所有上游都没配 key 的存成 `model_not_configured`(带缺的环境变量),节点按看的人的语言说出。各处问的都是 worker 真正发出的那一次:参数经 `wireParams` 和 `prepareRunParams`(含 `cleanTextParams`),提示词清洗过,歌词、多分镜写进的提示词、mini-tool 的前言都算在内。

**对白一句一段**(Gemini 的 tts 模型,目录里 `speakers` 声明 `replaces: "voice_id"`):台词存在 `data.prompts.tts` 这个提示词 fragment 里,每句一个段落,段落属性 `speaker` 是说话人序号;发出时由 shared 的 `dialogueText` 跳过清洗后为空的段、取清洗后的说话人名字,拼成每行一句「名字: 台词」,面板、费用预估、交给 Agent 的快照和 Agent 提议的检查都用它的结果。绑定写了 `dialogue` 的上游,由 provider 的 `dialogueTurns` 把这份脚本按行拆回上游的 `turns`(只有「名字:」的一行不发),上限检查读的也是拆出来的 `turns`;估价公式两样都读得到,3.8 在 WaveSpeed 上按整段脚本 `text`(含每行的「名字: 」)计。节点在不在对白一侧由 `dialogueSideOf` 判定,只读参数里的 `_stand_in_on` 开关;开关未设而 `speakers` 已有填全的条目时打开对白,只由写入方 `withStandInOn` 做(模板落地和提议落地)。

**画布转写**由 `POST /canvas/transcribe` 开启,使用独立的 `transcribe` 限流与幂等 scope。服务端复用 `startReading`,任务类型和来源为 `understand`,节点任务的 action 为 `transcribe`;worker 的 `runUnderstand` 根据 `reading` 选择转写问题和输出上限,模型与后端取同一份 `UNDERSTAND_PINS`。取媒体的大小、并发限制和两小时任务预算由理解与转写共用,两者的输出 token 上限分别读取 `config/understand.yaml`。模型正常以 `stop` 结束时,返回文字原样进入任务结果、节点历史和文本节点的 `data.body`,包括空字符串及模型表示没有人声的文字;本次调用的实际用量记为 `canvas_transcribe`,经既有任务结算路径扣费。识别准确度由用户判断。接口明确报告拒绝、截断或其他异常停止时按任务失败协议处理。

**逐步消费的领域事务**：视频 mini-tool 的实际消费身份与费用保存在 `task_upstream_steps.output.miniToolConsumption`，任务的待办和查询租约保存在 `tasks.result.settlement`。每项消费是一个容器作业，在提交作业前与计划一同建立；认领按步骤顺序取第一项未入账项。`recordMiniToolConsumption` 在 task 主键行锁内重读 step，将一项已确认费用的 usage、step 状态和任务待办放进同一事务；保留每项原始积分，父任务只在汇总时统一向上取整到分。`settleMiniToolCharge` 仅对计算 completed/failed、消费身份集合明确完整且费用全部 recorded 的任务认领固定金额，将 billing guard、资金账本、债务与 hold 释放放进同一事务，提交后才发布积分变化。金额未知不能当零，也不能因为待办为空而推断没有消费；已确认零费用允许记录和零结算。报告窗口结束后仍在跑、已结束但金额不合法、读报告出错的那一项不向用户收费，记已知零，`raw` 依次写明 `report_window_closed`、`amount_invalid`、`lookup_failed`，前两种记错误级日志 `mini_tool_consumption_unbilled`，读出错记 `mini_tool_settlement_failed`。消费及资金事务保留计算终态、媒体清单与原任务期限。

`claimMiniToolSettlement` 先以数据库时钟认领当前到期版本；容器项的 `confirmMiniToolConsumption` 在版本、token、原消费身份及租约仍有效时先保存实际费用，再交共同 usage 事务。只读上游查询在 SQL 事务外进行。读到尝试还在跑时经 `deferMiniToolSettlement` 保存新到期版本，排到这次尝试报告窗口结束前的最终查询（`resumeAtFor(planReportingEnd(deadlineAt), now)`）；子作业的完成消息经 `wakeMiniToolSettlement` 把它提前到现在，正在查询中（checking）时记 `wakeRequested`，租约结束时排到现在。运行的计算结束并提交后，worker 立即投递当前待查的版本（`queueMiniToolSettlement`）：各尝试都已结束时，扣费和 hold 释放跟着运行结束；仍有尝试在跑的，等它的完成消息或最终查询；投递失败由周期发现补上。过期租约也推进版本，使迟到答复失效。`config/mini-tools.yaml` 的 `settlement.lease_ms` 管理查询租约，`retry_ms` 只用于数据库出错后的等待和消费尚未全部建立时的等待，两者都不改变节点任务的两小时预算。

`listDueMiniToolSettlements` 从 SQL 发现到期 waiting 和过期 checking，包含已结束或从用户历史隐藏的任务。JSON 是续查事实的唯一来源；数据库的受限 UTC 解析函数和 partial expression index 只派生有效到期键。索引按到期时刻、task UUID 排序；查询单次取数据库时钟，用完整微秒文本和 UUID 继续分页。解析保留合法 ISO 小数的原生 PostgreSQL 舍入，固定解析配置并拒绝相对时间，不依赖调用连接的时区或日期格式。

worker 的 `lookupMiniToolConsumption` 只读取原容器完整计划报告。已确认事实直接返回；报告窗口内容器报告尚未结束时保留 pending，并给出这次尝试的最终查询时刻。已结束而没有用量的容器尝试（容器没启动，或没量到用量就消失）是 known 零费用，报告留作凭据；只缺 CPU 实测的，按 class 配置的全部 vCPU 乘墙钟时间计价（`containerCostUsd`）。完整扣费与退款按原十进制金额求和，明确的零费用仍是 known；容器按首次保存的 class 大小和单价计算，不读取当前报价，也不重启原任务。

`mini-tool-settlement` 队列只唤醒 SQL 费用周期，载荷是 taskId 与 settlementVersion；发现任务使用原精度游标逐页补投。worker 启动时先注册恢复 worker、安装持久周期调度并投一次立即扫描，失败则关闭该 worker 并让启动失败；单个实例退出不删除共享调度。一次认领最多记录一项消费，随后读取新周期再投递，known 费用跳过外部查询；已确认费用遇到 usage 写入失败仍保持 known。队列投递失败由周期扫描重发现，最终扣费后的通知失败只记应用层错误。发现周期、页大小和查询预算来自 `config/mini-tools.yaml`，队列并发统一来自 `config/worker.yaml`；这些恢复期限不替换原计算的两小时期限。

共享的 `miniToolPlannedRequestSchema` 保留完整版本化草稿、run 身份、分析引用及逐索引输出映射。七个计划工具都携带 `presentation_ref`(计划所依据的工具输入:`toolInputId` 与 `planSha256`;转场按片段输入各一条,`inputPresentationRefSchema`)及严格 recipe:抽帧的 `frame`(`frameIndex`)和分割的 `segment`(帧号的 `[start, end)` 区间)按帧网格帧号写,去背景、擦除、外扩、对口型、转场各是不带字段的 `remove-bg`、`erase`、`expand`、`lip-sync`、`transitions`;擦除的 `analysis_refs` 恰好引用一条 `video.erase` 跟踪分析,对口型恰好引用一条 `video.lip-sync` 人物识别分析,外扩不引用分析;转场的两段片段一段是节点当前的视频、一段是选来的输入。fresh 输出索引连续且有序，目标节点唯一并与源分开。`miniToolSubmissionSchema` 接受原 model/container 请求与计划请求；公共 recipe 不携带容器 storage key、命令或能力票据。

`acceptMiniToolExecution` 在首个异步步骤前复制完整请求，先查目标 Project 当前编辑权限，再按 run UUID 读取原 SQL 任务。相同 actor、Project、Space 和完整请求指纹直接回放原身份及状态，不重新读取源资产或当前配置；不同身份或正文冲突。新的计划运行核当前注册源，按 `presentation_ref.source` 取所选呈现版本的工具输入(`selectedToolInput`)，抽帧和分割再用共享帧网格 planner 逐项核对完整输出;去背景、擦除、外扩另冻结模型调用的路由,对口型按模型(对口型模型和跟踪模型)各冻结付费 key 和路由,我们的 key 付费时报价再加上模型调用的估价。容器估价复用实际规格和单价的既有换算、倍率、进位与最低额，冻结 `presentationRef`、`presentations.source`、`container`、付费方、每个产物的秒数和完整计划指纹。产物上限与预估秒数来自 executions 配置；初值沿既有作业合同与预检惯例，不代表实测吞吐。task 主键唯一约束认领胜出者；认领事务里同时取这次运行的 `execution` 呈现钉住，报价不为 0 时冻结积分，只有胜出者调用应用层节点任务与排队适配器。

一次计划运行是一个整体：全部产物登记并一次交付，或全部失败；重新运行只从工具面板整体发起，没有按产物的重试。产物在运行中只暂存在各自步骤上，不登记；全部报告后，`markMiniToolExecutionCommitPoint` 在执行记录锁内写下提交点，之后登记全部产物，由唯一一次完成提交一起交付。过了提交点，登记出错回到队列，下次取到时只登记、不再运行工具，运行不再判失败。首个最终失败的产物让整个运行失败：之后不再开新的尝试、批次、块或拼接，每个产物都带这个失败原因。每个终态都在同一事务里解除 `execution` 与 `prepared` 钉住，把仍在进行中的中间对象(请求已发出、还没有结果的容器作业的工作对象,以及已返回、还没有完成结果的模型步骤对象 `generate:<itemIndex>:<stepId>`,见 `inFlightObjectKeys`)登记回收（回收保护期长于作业截止），并作废未消费的产物授权。SQL 事务不包含应用层节点、资金或队列操作。

`POST /mini-tools` 用该联合 schema 保留原入口，计划请求先在认领 task UUID 的同一事务里冻结真实报价(`reserveForRunIn`，冻结被拒则认领回滚、不留任务行)，再经 `startPlannedMiniToolRun` 复用 `startRowedRun` 开原目标的任务行，最后按原 task UUID 排窄计划 job；consent 来自当前请求。`failMiniToolExecutionAdmission` 与计算和消费共用 task 主键锁，已完成结果保持；尚未产生消费周期的失败与空集合闭合、hold 释放同事务提交，已有提交 intent 或消费周期的任务保留原费用与 hold，不因队列回执异常猜测没有消耗。

`readMiniToolExecutionPlan` 核对原任务所属通道、Project、Space、输出映射与完整计划指纹。抽帧任务类型为 image，分割为 video。已登记结果以资产 ID 保存 receipt，重入读取仍存活的登记胜出行及封面，沿用其实际时长、MIME 和归属；展示派生失败由独立展示流程处理。

`startMiniToolExecution` 在原任务锁内校验计划与父模型、初始化完整输出槽，再进入计算。`finishMiniToolExecution` 按同一锁合并 `tasks.result.miniToolExecution`，保留其他结果字段和结算周期；一次提交只接受全部产物已登记且没有错误、或全部产物失败且带原错误两种形状，形成唯一的媒体版本；已结束的运行只接受同一结果的重放。费用身份、确认成本和 usage 记录的三个写入口在各自原事务内同步窄公共费用投影；媒体版本与费用周期独立。`readMiniToolExecution` 不加锁读取运行的父任务、冻结计划和记录，供失败清理与巡检决定它的结束。

终态提交、终态重放、迟到回执与迟到失败证明都在同一 task 锁内调用 `completeResolvedMiniToolConsumptionSet`：任务已终结，且原步骤中没有未决提交尝试或 identity 冲突时，任何工具的执行和分析都闭合调用集合；任务仍在运行或仍有未决尝试则保持未闭合，等解决最后一项的迟到回执或失败证明再闭合。闭合只看持久步骤，没有由完成字段选择的分支；金额 pending 不表示身份未齐。明确供应商失败保存原步骤失败及原话，后续读取沿原失败，不重新查询或提交。计划任务的未知内部异常公开为 `internal`，完整诊断留应用日志；明确 AppError 与供应商失败继续保留可公开的原话，原期限失败为 `expired`。

协作媒体事件可携独立 `resultOrigin`，由 run ID、计划指纹与输出索引标识同一份计划结果。Collab 在节点 `miniToolResultOrigin` 中保留首次处理的身份，包含按原 stream 次序判旧的结果；同身份重送只可推进计数，不再次写媒体或推进原媒体 stream 水位。历史恢复与后续普通媒体写保留该身份，新复制节点排除它。此身份不使用整份 manifest 的版本，也不替代 stream/deadletter 的原消息 ID。

Worker 在常规分派前识别 `execute-mini-tool` 的 `executionKind: planned`，队列只携原 task ID、来源和 consent；原 actor、Project、Space、模型及目标以 SQL 为准。等待沿 `StillRunning` 归还处理位，完成或失败的任务重放只恢复已有结果和历史，重放中的提交或通知错误不抛回队列；过了提交点的登记错误回到队列。媒体 manifest 已完成时，历史或通知错误保留完成态。跨进程失败清理按原 `finishedOn` 和 planned 标识，与计划运行巡检（队列 `planned-run-sweep`，周期、批量与宽限来自 `config/worker.yaml`）共用 `recoverPlannedRun`：过了提交点的运行重新登记后完成，未过的按 `internal` 失败，仍 pending 的经运行槽结束；费用及 hold 继续交原消费结算 owner。巡检同样结束作业已经结束或不在了的视频分析：running 的先关掉未决的 SAM3 单子再结束（`endLostAnalysis`），pending 的超过宽限后经运行槽结束。节点任务的过期收割跳过仍在进行的计划运行的行，由运行自己结束。

计划型容器的单次推进由 `advanceMiniToolPlanJob` 读取首次保存的完整请求：每次取出只读一次原作业，仅明确不存在且仍在原计算期限内才提交同一请求，提交的传输以原期限为界。读取已有作业的报告不开启新工作，上限为 `planReadUntil`：报告窗口结束（`planReportingEnd`，截止加 `report_grace_ms`）与此刻加传输层上限中较晚者；报告窗口结束时仍未终态的作业按过期结束。合法终态保留已写出的产物和实际用量，非终态通过 `StillRunning` 归还处理位、睡到这次尝试的最终查询，子作业的完成消息到达时提前唤醒；读或提交在传输层 3 次发送后仍失败按 `internal` 失败结束；合同错误不会变成正常等待，应用日志保留原异常。该推进器不分配输出、不写资产或资金，完整执行器分别持有这些持久步骤。截止后不再开新作业，也不再追加步骤；下一次尝试落在截止之后的步骤以 `expired` 结束，各工具显示自己的超时原因（抽帧、分割为 `expired`）。截止后的 pickup 仍读取截止前提交的作业、冻结账本和已完成的供应商结果，并暂存已经报告的产物；登记只在提交点之后。一次 pickup 先读完运行里所有已开的尝试，没有产物最终失败时才开新的尝试、块或拼接，或提交已开出但 ingest 没有记录的作业；报告里有超过上传上限或为空的产物，这个产物就是最终失败。

`advanceRegisteredMiniToolPlanJob` 保存原终态报告与实测用量后，逐项登记实际写出的产物；报告里有超过上传上限或为空的产物时，以该原因的 `ContainerJobFailed` 结束、不登记；原步骤缓存每个索引的 canonical assetId，重入复用报告和已登记兄弟项。分析 JSON 从该真实资产行的 canonical URL 有限读取，字节界取登记大小；读取已登记结果不开启新工作，截止后的 pickup 仍读取并交给用户，上限为 `planReadUntil`。领域装配器保留受理身份和六位微秒时间：场景结果核对完整源帧账本、原区间映射与切点。

容器分析编排器使用 SQL 冻结的源、profile 和原任务期限：场景初始作业同时产生 inspect 与 scene JSON。已读取 JSON 按原输出索引合入原步骤，后续恢复复用缓存；新作业沿首次计划的 class、limits 和期限，保留原步骤前缀。已有作业的报告、冻结账本与未缓存 JSON 都按 `planReadUntil` 读取，截止后仍读；新作业只在原计算期限内开启。ingest 在截止时结束的作业、截止后无法开启的作业和报告窗口结束时仍在运行的作业，都使分析以 `expired` 结束。空候选正常返回空列表；终态失败保留实际产物子集及消费，由外层任务生命周期持有终结与通知。

分析任务外层复用原节点任务期限、重试分类和 BullMQ 锁所有权检查：非终态等待通过 StillRunning 归还队列处理位；已持久 completed / failed 的任务重放原结果及通知,不重新执行计算。终结在同一 task 锁内由 `completeResolvedMiniToolConsumptionSet` 复核闭合条件：仍有未决提交尝试时消费集合保持未闭合，由迟到回执或失败证明再次复核。`finishMiniToolAnalysisAndNotify` 保存分析终态并发布原宿主任务计数,保留宿主媒体与历史;费用查询及父结算沿独立持久周期推进。

### 一个 AIGC 任务的执行顺序,和「不归路」

`worker/src/handlers/dispatch.ts` 里一个任务从投递到结束的顺序。**碰 worker 任何一步之前先定位「我在第几步」—— 同一个失败在第 3 步和第 5 步的后果完全相反**:

| 步 | 做什么 | 这一步失败会怎样 |
|---|---|---|
| 1 | BullMQ 投递(第 N 次尝试) | — |
| 2 | 重入守卫读任务行:`billed_at` 已设 → 上次已标完成并记下扣费请求:先结算还在 pending 的请求(没有就释放冻结),再原样返回;任务结果带 `costWait`(已交付、等上游报花费)→ 接着补查并结算(`settleCostWait`);结果带 `settledAt`(失败已结算)→ 只重放收尾;`provider_result_url` 已设而 `billed_at` 未设、也不在等花费 → 上次调过厂商但没走到标完成,标失败不再重试 | — |
| 3 | 先过每人同时运行任务数的闸门(`runningSlotService.startWithinLimit`):在这个人的 advisory 锁下数正在跑的 R 和排在前面、同一上限的等待者 W,R+W<L 才放行并从放行时刻记开始;否则抛 `StillRunning` 退回延迟队列、不耗重试,任务留在 pending、可以取消。然后调厂商,或交给 ingest Worker 跑容器作业。目录模型经 provider 的媒体单子走(`media-run.ts`):默认路由去算上充值手续费后估价最低的那家上游,估价相同按权重;OpenRouter 的同步接口(图片、配音、Lyria)由 `provider-sync` 队列上的子任务发出,tasks 这边的 job 用 `moveToWaitingChildren` 挂起等它、不占处理位(`provider-sync-wait.ts`;一次出多个结果时每一格一个子任务,全部加上后一起等),子任务拿到答复后自己写下「厂商已返回」、把产出交给 ingest Worker 存;每一步发出之前先把单子存进任务行并打上「发送中」标记,上游接下后存下它答的单子,已完成的步骤复用它的答复;重跑时没标记的单子照常续上,带标记的先找回那次发送。**每次取出对每个上游只问一次**:还没完成、查询答 5xx / 429 / 网络错误、理解读媒体的名额满,一律抛 `StillRunning`,`dispatch.ts` 的 catch 调 `job.moveToDelayed`(下次取出的时刻)+ `DelayedError` 把 job 放回队列,不消耗重试次数、不占处理位。容器作业之外,到了任务的截止时间(`taskDeadline`:任务行里最早的 `started_at + budget_ms`,没有任务行就是任务 `started_at`(放行时刻)加两小时)还没完成,改抛 shared 的 `DeadlinePassed`,任务行结算为 `expired`;截止之后不再提交任何付费调用。**容器作业**(容器类 mini-tool)的 id、截止时间和产物 key 记在 `container_job` 这一步上;截止时间是第一次打开作业时取的同一个任务截止时间(`nodeTaskService.deadlineFor`),ingest Worker 的 Durable Object 到这个时刻自己结束作业;任务提交后睡下,作业的完成消息叫醒它读报告,作业在截止时刻或之后以失败结束,或者过了截止再加 `config/mini-tools.yaml` 的 `report_grace_ms` 仍报还在跑,任务行都结算为 `expired`;跑完 → 产物已在 R2,逐个经上传那条登记路径入账,按容器报回的用量记一次费用 | **抛异常 → BullMQ 重跑整个任务**(次数取 `job_attempts`,默认 3),重跑按存下的单子续上:已提交的接着问、不再提交一次;旧任务留下的 `task_upstream_steps` 由 provider 转成单子再续;容器作业按同一个作业 id 接着读。查询答 5xx / 429 / 网络错误之外的 4xx、或答了不是 JSON 的 200,按普通异常算、消耗一次重试。**上游自己报这次 prediction 失败(`UpstreamTaskFailed`)、容器作业已失败和已过截止(`DeadlinePassed`)除外** —— 重跑得到的还是同一个答案,所以当场结算、不再重试;理解任务的读取和模型调用失败同样当场结算(只靠传输层自己的三次发送,用户重新发起)。一次重试会重复的付费调用,在它之前打一次 `provider_reinvoked_on_retry_potential_duplicate_cost`(每次重试只打一次,worker 卡死后的重投也算一次重试) |
| 4 | **厂商答复到手 —— 这一步起是「不归路」**:先打开每个输出的上传授权,把答复和授权一起写成「交接中」`result.pendingRun`,再给每个输出建 ft_(链接)或 up_(本进程里的字节)实例,全部建好后用条件写入把 `pendingRun` 转成「厂商已返回」`result.runDone` | 写 `pendingRun` 之前失败:按第 5 步结算,不扣积分。之后进程中断:下次取出(tasks job 或 provider-sync 子任务)发现 `pendingRun` 先清点:内联输出的实例都在 → 转成 `runDone` 照常交付,不再调厂商;有内联输出的实例不在(字节随进程丢了)→ 作废全部授权、清掉 `pendingRun`,重发一次(这一次的厂商费用由我们付,用户只扣一次)。一次出多个结果时,每一格的「交接中」和「厂商已返回」写在它自己的结果步骤上(`handOverCell`、`settleCellPending`),清点和重发也按格进行,其余格照常 |
| 5 | 转存到永久存储(交给 ingest Worker 拉取厂商产出在此) | **标失败 + 正常返回不抛异常 → BullMQ 不重跑**,且不扣用户积分 |
| 6 | 标完成 + 记扣费请求(`billed_at` 上 CAS,只有第一个到达者赢;同一次提交写下 `credit_charge_requests` 的一行);上游还有没报的花费时只标完成(`markCompleted`)、延长冻结、先交付,补查到花费后由 `markBilledAndCharge` 设 `billed_at` 并记扣费请求 | — |
| 7 | 结算扣费请求(`settleCharge`:锁住请求行，扣积分、释放冻结、标 settled 同一次提交) | 请求行留在 pending 并记下次数和错误，记 `credit_charge_settle_failed` 日志(带任务、用户、金额),不回滚不失败 —— 用户有权拿到结果;worker 的 `credit-charge-sweep` 定时再结 |

**第 4 步之后为什么一律不许抛异常**:厂商那边已经算完并向我们收过钱了,重跑会在第 3 步**再调一次厂商 = 我们再付一次**。所以第 5 步用 `return` 而不是 `throw`,专门掐死重试。

**两笔钱是两回事,别混**(混过一次,写出了「转存失败 → 积分已扣」这种与代码直接矛盾的话):

| 哪笔 | 谁付给谁 | 第几步花掉 | 怎么判断花没花 |
|---|---|---|---|
| 厂商成本 | 我们付给厂商 | 第 3 步,第 4 步把这个事实落库 | 看 `tasks.provider_result_url` |
| 用户积分 | 用户付给我们 | 第 7 步 | **看 `credit_charge_requests.status`**:settled 已扣;pending 还没扣，等补扣。一个任务至多一行请求(唯一键 kind + actor + reference;用量为 0 时不写，没有行就是没花),结算锁行后才扣，保证恰好一次 |

判定题:**这次失败落在第 4 步的哪一边?** 之前 → 厂商没收钱,重跑是安全的;之后 → 厂商已收钱,不能重跑,也不向用户收费。

### Studio admin and credit designations

**积分指定跟着 admin 身份走**:失去 admin 只有转让一条路可走 —— admin 退出、被移除、被直接改角色都会被拒(`leave_last_admin` / `remove_last_admin` / `cannot_change_admin_role`),部分唯一索引 `studio_members_one_admin_per_studio` 保证每个 studio 只有一个未删除的 admin;`confirmTransfer`(`packages/server/src/modules/studio/studioTransfer.service.ts`)在同一个事务里先把旧 admin 降级、释放他指定给这个 studio 的积分批(`releaseDesignations`)、再把接收人升为 admin。

### Mini-Tool (two modes)

| | 服务端工具(模型 / 容器) | Text |
|---|---|---|
| Endpoint | `POST /mini-tools`(浏览器工具不调它:图片裁剪、旋转翻转、调色、宫格切图在浏览器里出文件再上传,宫格切图的多张图走 `POST /assets/upload-ticket` 的批量形式;视频裁剪是容器工具,走这个端点;去背景、抽帧、分割、擦除、外扩、对口型和转场是计划运行,也走这个端点)。`POST /mini-tools/quote` 用受理同一套计算给计划视频运行报价、不写任何东西(限流 `mini_tool_quote`);`POST /mini-tools/analyses` 受理场景切点等分析,`GET /mini-tools/analyses/:id` 读取 | `POST /mini-tools/text`;`GET /mini-tools/text/config` 给浏览器选区和上下文的字数上限与显示速度 |
| 执行 | BullMQ Worker(异步) | API 直接 streamText(同步 SSE) |
| 结果交付 | Redis → Hocuspocus → Yjs(协作者可见) | SSE 流给请求者(私有,用户按插入或替换才写进正文) |
| 用户交互 | 等待 → 结果出现 | AI 输出对话框按 `reveal_chars_per_second` 的速度显示收到的字,落后时自动加速追上,可随时停止 |
| 积分 | 模型工具按 API cost;容器工具按容器报回的用时折算;shared `PLATFORM_FUNDED` 里的工具和分析(`video.extract-frames`,以及对口型的人物识别分析 `people`)由平台付费,面板上写 Free:付费方在受理时冻结,报价为 0,不冻结积分;已登记视频的自动呈现准备也由平台付费 | 按这次调用的花费(OpenRouter 回报的 cost,用我们的 key 时乘上 `config/provider/upstreams.yaml` 的充值手续费系数 `top_up_fee`;部署配了 gateway 的 key 时是 gateway 回报的 cost;或直连模型的价格表)扣请求体 `project_id` 所在 studio 的积分;开跑前 `precheckCredits`,停下或出错也按已记录的花费扣 |
| 并发 | Worker concurrency 控制 | 按用户限流 `text-tool`(`config/rate-limits.yaml`) |

**拼接是两个容器工具**(`video.join`、`audio.join`):把几段视频或几段音频按顺序拼成一条。入口有两个:框选后的多选右键菜单在「复制」上方多一项「拼接」,只在去掉编组节点后选中两个以上、全是有内容的视频或全是有内容的音频时出现(`joinOfSelection`,`mini-tool-slot-pick.ts`),片段按画布上的绝对位置一列一列从左到右、同一列从上到下排;视频、音频节点「工具」子菜单里的拼接只带这一段。面板(`JoinClipRow.tsx`)是一排带序号的片段格,每格写节点名和时长,悬停时预览播放,拖动排序,多于两段时可移除,末尾的添加格走槽选取,段数到 `config/mini-tools.yaml` 的 `join_max_clips`(经 `GET /canvas/limits` 交给前端)时不再出现;交叉淡化滑块的上限压到最短片段的一半(`joinCrossfadeCap`),压低时滑块下面一行写明;各段时长都已知时,底栏费用前写拼接后的预计时长。执行时列表第 1 段是请求的 `source`,其余是 `clips` 槽;`prepareContainerRun` 对每段做跟 source 同样的地址和资产种类检查(每段读一次资产行),段数不在 1 到 `join_max_clips − 1` 之间、或总字节的两倍超过容器磁盘时答 400,第 2 段起的 key 经队列作为 `extra` 交给 ingest Worker。结果节点放在绝对 x 最大那段的右侧,仍在画布上的每段各连一条线到它。容器里(`packages/ingest/src/jobs/op-args.ts`)视频拼接把各段缩放、加边到第 1 段的尺寸和帧率,没有音轨的段补等长静音,交叉淡化用 `xfade` 和 `acrossfade`;音频拼接按第 1 段的采样率和声道,交叉淡化用 `acrossfade`。

**对口型(`video.lip-sync`)和转场(`video.transitions`)是计划运行**。对口型先做人物识别:一个容器作业在锚点帧上检测人脸(`people` 分析,平台付费),用户给每段台词选人和音频;受理(`lipsync-admission.ts`)用 shared 的 `lipsyncRangeCheck` 判结果时长是否在对口型模型的秒数内、用到的源区间是否在跟踪模型(`sam3-video-rle`)的秒数内,面板用同一个函数判 Run。执行时先准备跟踪片段,每个人从锚点向前、向后各跟踪一次(SAM3)、合并跟踪,再取脸、裁片段、出音轨、调一次对口型模型,最后分块合成、拼接,各人的音轨混合后替换原音轨;报价是每人一次对口型调用和每个跟踪片段一次 SAM3 调用(由我们的 key 付费时才计),加上容器用时。转场把两段视频放到第一段的输出帧网格上(`planVideoTimeline`、`transitionOutputProfile`),重叠窗口以外的帧在 `container_class` 上分块编码,重叠窗口在 GL 容器类 `MiniToolContainerGl` 上用 headless-gl 和 `gl-transition` 渲染,着色器调用与浏览器预览(`VideoTimelinePreview.tsx`)相同;窗口块每帧在盘上写三张 RGBA 图,受理按 GL 类磁盘的原始数据份额限定每块帧数,一帧都放不下时答 400。最后流拷贝拼接各块,两段原音在窗口内交叉淡化。输出取第一段的显示尺寸和网格帧率(`transitionOutputProfile`):任一段透明时是 WebM 里的 VP9 `yuva420p`,带 alpha、奇数边保留;否则是 H.264 `yuv420p` 的 MP4,奇数边减成偶数。浏览器预览按 `transitionOutputSize` 画同样大小的帧、按 `clipFrameOnOutput` 取同样的源帧,所以预览就是导出的画面。转场长度只能落在 shared `transitionDurationBounds` 里:最短一个输出帧,最长较短一段(按输出网格数)的一半;时长框只收整百分之一秒,范围里没有整百分之一秒时这两段之间没有转场、只剩 Cut。Dialog 里修剪后由 `clampTransitions` 保留类型、把秒数收进范围内最近的整百分之一秒,收不进才变 Cut;选一段新视频和按「Apply to this video」(`rebindVideoToolDraft`,新引用与调整后的片段同一次写入、一次撤销)走 `fitTransitions`,存的秒数不在范围内就变 Cut;受理用同一个 `fitTransitions` 再判一次,会被它变成 Cut 的请求拒收。

对口型可选的模型列在 `config/mini-tools.yaml` 的 `executions."video.lip-sync".models`,每个带送进模型的人脸裁切边长 `crop_size`;模型本身是 `config/models/video/models.yaml` 里 `mode: talking_head` 的条目,上游绑定在 `config/provider/media/video.yaml`。每个模型能收的秒数取厂商写明的,写成该模型的 `rejects`(`modelSecondsRange` 读出上下限),厂商没写上限的只按下限判;厂商上限随套餐变的(`sync-lipsync-3` 按套餐 1 到 30 分钟),`rejects` 写的是我们提供的上限(300 秒)。部署配了 gateway 时这些绑定也是 gateway 目录的来源,新增对口型模型后 gateway 要按改过的文件重建目录([provider 规则](../packages/provider/AGENTS.md#the-exclusive-gateway))。对口型失败时任务行的原因:某人在本次用到的区间里没有脸是 `lipsync_no_face`,对口型模型拒收是 `lipsync_rejected`,模型那一步以其他方式结束是 `lipsync_model_failed`;三者都带这个人的识别编号 `person`,上游说了原因时带它的原话 `said`(去掉密钥),映射只在 worker 的 `handlers/mini-tool/run-failure.ts` 一处;跟踪模型那一步失败是 `tool_failed`。

Text 工具(12 个):polish / expand / shorten / summarize / translate / rewrite / custom / continue / generate / character / script / extract,模型和思考档位在 `config/text-tools.yaml`。前八个作用在选区上:发 `selection` 和选区周围的 `document`,两者超过 `selection_max_chars` / `context_max_chars` 答 422;回复用选区的语言,translate 和 custom 用请求指定的语言。extract 读整篇 document(跳过设定卡),按 `kind`(character / scene / prop / shot)列出文档里出现的每一项,分镜按故事顺序拆出每个镜头,每完成一条发一帧 SSE `item`,条目的格式是 shared `document-settings.ts` 的 `extractElementSchema`。长文档切成不超过 `extract_section_chars` 的段(能在 Markdown 标题处切就在标题处切,一个标题下的内容超长或没有标题时在行与行之间切,单行超长按字数切),逐段调用,第 2 段起的消息带标题路径、上一段末尾(`extract_context_chars`)、前面各段已有的条目和场次、镜号的接续;每段第一次调用之后在同一段对话里照 GraphRAG 的续提取循环追问漏掉的,最多 `extract_max_gleanings` 次,两次追问之间先问一句只答 Y 或 N 的「还有没有」。`item` 帧的 `section` 是调用号(每段第一次调用和每次追问各占一个),角色、场景、道具只合并来自不同调用的同名条目(shared `mergeTarget`),服务端和面板用同一条规则;任何一次调用出错整次出错。

**document 的 AI 菜单是它的入口**:浮出条的 AI 菜单有润色(polish)、扩写、缩写、翻译(五种语言)、语气(rewrite,五种语气)和自定义指令六项;分镜从正文右侧的分镜提取进(extract 的 `shot`)。`document-ai-launch.ts` 按 Plate 的 `captureTextRange` 取范围:一块之内的选区按字,跨块的扩成整块;范围整段转成 Markdown 发出(`document-ai-text.ts`,代码块里的字按代码发、按代码收),结果在 `DocumentAiDialog.tsx` 里按正文自己的 schema 画成预览。按插入放到范围最后一块的下面,按替换像粘贴一样盖住范围(Plate 的 `replaceSelection`:块拍平成「层级 + 块」再按原层级重建),各是一个撤销步骤。对话框开着时范围跟着正文的编辑走(`document-ai-range.ts`,跟未发出的批注共用 `document-local-range.ts`),范围里的字都没了就不能替换。会话的状态和按钮只由 `document-ai-session.ts` 的 reducer 决定。预览里的表格跟正文一样套 `DocumentTableScroller` 横向滚动(`frameStaticTable`)。Space tab 隐藏时面板不卸载,预览的滚动位置边滚边记在对话框里,显示时放回。表格全屏时(#1427),插入或替换写到那张表格外面,先由 `leaveFullscreenForWrite` 退出全屏,回到正文后滚到写入的起点;写在同一个格子里的照常写,不退出。

### 生成模板

**模板是一段定死的工作流**:一个 anchor 生成节点,加上其他生成节点、资源节点、文本节点和模板连线,声明用户要放的输入,以及生成之后用户自己做的步骤。模板是无环图,每个非 anchor 节点三选一:沿模板连线走得到 anchor(上游),从 anchor 沿连线走得到它(下游),或不碰任何模板连线(独立节点);注册表测试逐个模板核对。输入默认连进被喂节点的池;写了 `into` 的输入只喂一个节点,连进它那个收同类素材的槽,不进池,提示词里也就没有它的 `[📎 …]`。进池的输入可以写 `optional`:用户可以不放素材,它的每个 `[📎 …]` 单独占一段、同段不 @ 别的节点(注册表测试逐个语言核对),这段在它的节点没有图时不发。每个模板一个文件,放在 `packages/shared/src/canvas/templates/`,注册表是 `packages/shared/src/canvas/generation-templates.ts`(web 和后端共用)。每个模板服务一个创作目标(`goal`,取值列在 `TEMPLATE_GOALS`,名字是 `canvas.template.goal.<goal>`),并写明 Agent 什么时候提它(`triggers`:`asks` 是用户直接要它时会说的话,`offerWhen` 是用户没开口时这个模板也适用的情形,什么时候提由系统提示词的共创规则定;只在用户要时才提的模板 `offerWhen` 为空)。生成节点写死模式、模型和参数;资源节点是我们托管的文件(`templates/<id>/<文件>`),由 `pnpm template-resources <目录>`(`packages/worker/src/template-resources.ts`)上传到公共地址。文本节点(`role: "written"`,`type: "text"`)放写好的正文,比如剧本或歌词,让用户在节点里改;它只作连线起点,连进生成节点的池(提示词里 @ 它,文字随那条提示词发给模型)或歌词框(`into: "lyrics"`,文字就是歌词),注册表测试逐个模板核对。**文字都是界面文字,放在 `locales/*.json` 的 `canvas.template.<id>.*`**:名字和说明、anchor 的 `prompt`、其他节点的 `node.<key>.name` 和 `node.<key>.prompt`、文本节点的 `node.<key>.text`(可以有 `{✏️ …}`,不带 `[📎 …]` 和 `(💡 …)`)、输入的 `input.<key>.name` 和 `note`、步骤的 `step.<key>`。生成节点可以带镜头表(`shots`,每镜写秒数,只用在模型在该模式收镜头的节点上,落到画布就是这个模式下选了 Multi-shot):带镜头表的节点没有 `prompt`,每镜一条 `shot.<n>`(从 1 数,不是 anchor 的写在 `node.<key>.` 下),各镜秒数之和等于节点的 `params.duration`;对白节点带台词表(`lines`,每句写说话人序号):没有 `prompt`,每句一条 `line.<n>`,只写台词,不写名字和冒号。一个节点的文字在哪几个键下由 `templateNodeWords` 给出。模板可以带一组风格(`styles`):风格组定义在 `packages/shared/src/canvas/template-styles.ts` 的 `TEMPLATE_STYLE_SETS`,每组有自己的成员、可选的类别和缩略图开关、以及节点能接的部分(`parts`,第一部分用来介绍一种风格);生成节点写 `styleWords` 表示它的提示词接哪一部分(只用在写 `prompt` 的节点);每个带风格的模板只有一个节点接风格文字。电影风格组的画面部分(`still`)只接在文生图节点上(注册表测试核对),主体部分(`subject`)给文档的风格设定用,不接在模板节点上。用户在模板菜单里选一种风格才套用(模板菜单里,一个创作目标在这类面板只有一个模板时,目标那一行就是这个模板:不带风格的点它套用,带风格的指向它直接列出风格,目标名下面显示模板说明),`templateNodeWords` 带上风格时多给一个绝对键 `canvas.template.styleSet.<set>.style.<style>.<part>`,这段文字另起一段接在节点自己的文字后面,不含任何标记;Agent 用 `get_generation_template` 带 `style` 读到同样的文字,不带时读到这一组的风格列表。风格的名字、类别名和各部分文字放在 `locales/template-styles/<语言>.json`,不进主语言包;电影风格组的文字改写自 MIT 许可的第三方风格库,随前端发布的许可声明在 `packages/web/public/template-styles-third-party-licences.txt`,缩略图在 `packages/web/public/template-styles/<组>/<风格>.webp`。套用后这段风格文字是提示词里的一个段落,段落属性 `templateStyle` 记着 `{ template, set, style, part, words }`(`packages/shared/src/canvas/template-style-record.ts`,`words` 是写入时的文字)。面板在这段开头画这种风格的小图(没有缩略图的组画名字),指向它显示名字;点它列出这一组的去掉按钮(按组取名,`canvas.template.styleRemove.<组>`)和这一组的风格,换一种会改写这个节点各模式里这个模板的风格段、其余文字不动,去掉会把这些段删掉,各是一个撤销步骤。段落文字和 `words` 不一样就算改过(`templateStyleEdited`,不另存),小图上加一个点。编辑器插件 `template-style-paragraph.ts` 让风格段在用户自己的输入里始终是一段:中间回车不起作用,开头或结尾回车在它前后另起一段,粘贴或拖进来的多行用空格接成一段,删空就去掉属性;协作者的改动、撤销和程序写入原样保留。属性不进剪贴板。Agent 提议里风格段写成 `{ style, text }` 片段,domain 补全风格的身份(`proposal-style.ts`),按纯文字写的,节点带模板标记、提示词最后一段和这个节点那一部分的某种风格文字完全相同时,也认作风格段(shared 的 `matchTemplateStyle`);落地时 web 写进属性。交给 Agent 的节点快照另带 `templateStyles`,每个有风格段的模式一项(风格的身份加 `edited`),没有风格段的节点不带这个键。这个属性出现之前写下的风格段,collab 载入文档时用同一个 `matchTemplateStyle` 认出来补上属性(`packages/collab/src/services/template-style-upgrade.ts`,照 `convertStoredTablesOnLoad` 加锁、重读再写)。提示词里用户要动手的地方写成三种标记:`[📎 …]` 是要 @ 的节点,按名字绑定到输入或模板节点(`templateMarkTargets`;从 anchor 连出的池连线用模板名,因为面板套用时 anchor 保留用户自己的节点名);`{✏️ …}` 是要改写的词;`(💡 …)` 是操作面板的注意事项(落进框里是橙色底的一块,开头显示「注意事项:」,排在最前,不发给模型)。这三种标记和提议卡片用的是同一套,由 `markedSegments`(`canvas-proposal.ts`)读回成片段。文字取当前生效的语言,服务端取这次请求的语言。注册表测试逐个语言核对标记、名字和结构。模板的提示词用 `packages/web/tests/smoke/template-prompt-runs.spec.ts` 在真实应用里套用、按 Generate 出的图或视频来判断,设了 `TEMPLATE_RUN_ASK` 时改为把请求发给 Agent、生成它提议放下的节点(带 `@needs-model`,会花积分;选哪个模板、哪种语言、跑几次、用哪张角色图等环境变量写在文件头注释里),结果和用到的提示词记进输出目录的 `runs.jsonl`。

**两个入口共用 shared 的一份展开**(`packages/shared/src/canvas/template-expansion.ts`):`templateSkeleton` 给出按 key 的结构,`templateNodeDefaults` 给一个节点填模板默认值(写了的优先,模式和模型都没改时才带上模板参数),`matchTemplateInstance` 只看图(节点、连线,和每个节点的 `fills`:哪个槽填的是哪个节点),判断哪些节点属于以某个 anchor 为起点的实例。上游的 key 从 anchor 沿模板连线往回走,在它连进的全部 key 定下之后才决定;下游的 key 沿连线往前走,在连进它的全部 key 定下之后才决定;两种都合并每条连线上带本模板 tag 的节点,多于一个算多个候选,按在入边(上游)或出边(下游)里最靠前的位置排序;环上的 key 算没走到。独立的 key 取 tag 里 `anchor` 是这个 anchor 的节点。输入按被喂节点分配,依次取:带本模板这个输入的 tag、连进被喂节点或经 `fills` 填进它那个槽的节点(tag 的 `anchor` 是这个 anchor 的优先),所以同一模板的几个版本(各自一个 anchor)可以共用一个输入节点;再按声明顺序取连进来的、类型对、没被别的输入占用的节点;最后取被喂节点的 `fills` 在那个槽里点名的节点。`templateGuideNode` 给出写着模板名和编号步骤的说明文本节点,`expandTemplate` 是面板专用的展开。提议节点多两个字段:`resource` 和 `templateNode`(`{ template, key, anchor?, input? }`):anchor 以外的模板节点写它的 key,独立节点另写所属实例的 `anchor`,anchor 不带;说明文本节点写 `anchor`,指向它说明的 anchor;给输入的节点(面板补上的空节点,或 Agent 提议里给某个输入的节点)写输入的 key、`input: true` 和所属实例的 `anchor`。落到画布后,`templateNode` 存进节点的 Yjs 键 `data.templateNode`(`anchor` 由提议下标换成节点 id),随节点复制,连同 anchor 一起复制时 `anchor` 改指 anchor 的副本;面板再次应用时靠它认出已有的模板节点和输入节点;输入节点只在 `anchor` 是这次应用的节点时才算本实例放下的节点,新节点才会加入它所在的组、对齐它。

| 入口 | 做什么 |
|---|---|
| 生成面板右上角、关闭按钮左边的模板按钮(`TemplateMenu`) | 按创作目标列出这种节点的模板(`templateGoalsFor`):第一层是目标,有两个以上模板的目标显示模板数,指向它展开它的模板;只有一个模板的目标那一行就是这个模板,名字下面显示模板说明,不带风格的点它套用,带风格的指向它直接列出风格;任何一个生成节点的模型不在本部署目录里,那个模板就灰掉。点一个 → `useApplyTemplate`:用 `matchTemplateInstance` 匹配画布上已有的实例,复用匹配到的节点和已接的参考,用 `expandTemplate` 补齐缺的(缺的参考放一个空节点,提示词顶部加上它的 `note`;带镜头表的节点写成镜头表,`note` 加在第一镜顶部;带台词表的节点写成每句一段、带 `speaker` 的提示词段落,`note` 加在第一句顶部,并经 `withStandInOn` 打开对白)。进槽的输入匹配到已有内容的节点时不连线、不加 `note`,写进被喂节点的 `fills`,落地时跟提议的 `fills` 一样写进槽;匹配用的 `fills` 由 `slotFills` 从画布读出:按模板给被喂节点写的模式读那个槽,内容就是槽里那个文件的画布节点算填进去的节点,带本输入 tag 的优先。只喂给本次新放节点的输入,接到 anchor 上已经连着的第一个空闲节点,所以视频节点先连了一张图再套用时,这张图连进新放的节点,再由 `CanvasSpace` 的 `placeTemplate` 走 `placeProposalAt` 落地:新节点按流程排在当前节点左边,不避让已有节点;要加入的组里有本实例的其他节点时对齐那个节点的实际位置,否则对齐当前节点;同一列按模板定义的顺序排(anchor 和模板节点在前,输入在后,说明文本最后),删掉某个节点后再应用,补回的节点回到第一次的格子。编组按顺序取:当前节点所在的未锁组;本实例节点(含为这个 anchor 放的输入节点)所在的未锁组;都没有时,新节点两个以上自己编成一组,组名是模板名,只有一个新节点不编组。anchor 和复用的生成节点按模板重写设置和提示词,@ 用引用栏那一行的名字;复用的文本节点不改写,用户写的字留着。整批写在一个撤销批次里,写入失败时整批撤回,弹 `canvas.template.applyFailed`。当前节点或这次要重写的复用节点(`expandTemplate` 给出的 `rewritten`)上了锁时弹 `canvas.gate.locked`,复用的文本节点上锁不拦;编组上了锁、又要新建节点时弹 `canvas.template.groupLocked`。还有空节点或 `{✏️ …}` 时弹 `canvas.generatePanel.editProposalMarks` |
| Agent 的 `propose_canvas_action` | 节点可以带 `template`:`{ id }` 是 anchor,`{ id, key }` 是模板的其他节点(独立节点写 `{ id, key, anchor }`,`anchor` 是 anchor 在提议里的下标),`{ id, input }` 标出给某个输入的节点(可选;给 `optional` 输入的节点必须带)。工具说明(`templateIndex`)每个模板一行:id、目标、anchor 的节点类型、`agentNote` 和 `triggers`(`offerWhen` 写成「It also fits when」,为空时不写),并要求提议一个模板之前先用 `get_generation_template` 读它的全文。`get_generation_template` 写出节点(生成节点带模板写死的 `params`,下游和独立节点注明)、连线、输入(进槽的写出槽名)和每个生成节点的提示词、镜头表或台词表,再按本部署的价目实时算出套用一次的积分(`estimateModelCredits`,有节点没有价格或只能估下限时写「至少」,一个都没有价格时不写),再说试拍怎么做:有价格设置能更便宜、而且合起来确实更便宜时,试拍保留模板的模式、模型和时长,只在生成节点的 `params` 里写这些更便宜的设置,同时写出定稿时这些设置的值和试拍的积分,试拍排在定稿之前,用户要定稿时直接按模板的设置出;没有更便宜的设置、或这些设置合起来并不更便宜时,写明按模板设置出的试拍就是定稿。然后是怎么发:保留模板的模式和模型时,节点 `params` 里写的值优先于模板的;每个 `{✏️ …}` 片段发出前都要写成文字(按用户说的,或先问、先出几版、自己定),模板的 tweak 不原样发;节点按发出时的模式和模型写词:模型在该模式收镜头时发镜头表、不发 prompt,各镜秒数之和等于节点时长(写在 params 里的优先,没写且保留模板的模式和模型时用模板的,换了模式或模型要自己写);模型在该模式不收镜头时,把镜头表合成一段 prompt;进槽的输入有素材时放进被喂节点的 `fills`、不连线,空的连线并带 `into` 那个槽;对白节点发 `lines`(每句 `{ speaker, prompt }`,只写台词)、不发 prompt;同一模板出几个版本时,每个版本是一个带 `{ id }` 的 anchor,共用的输入节点只放一个,连进或填进每个版本。最后是写提示词的要领(`templateCraft`,按模板里生成节点的类型取画面、视频、声音那几段,角色目标另加角色那一段)。模板文本节点没写文字时拒收为 `template-no-text`,原因里附上模板的文字(`templateSegmentsText`)让 Agent 照着用用户的语言重写;节点点名了模板却没写词时拒收为 `template-no-prompt`,原因和修法按发出时的模式和模型说镜头表或 prompt(`sentWords`),连线修法里的 ref 和 note 在带镜头表的节点上说写进一镜。按节点填默认值时(资源节点的 `resource` 也在这时写上),一致性检查在 `checkResolved` 里,排在连线和编组的检查之后、生成节点的检查之前,用同一个 `matchTemplateInstance` 判断每个实例是否完整,不完整时拒收,原因用 `template-*` 系列 id:缺 key、key 重复、缺模板连线、连线的 `into` 不对、输入连线的 `into` 不是模板写的槽(`template-input-into`)、输入没给节点等。修法唯一时(缺一条连线、改一条连线的 `into`)写出路由要的 ref 和 note。实例完整之后、逐个检查生成节点之前,`checkOptionalInputs` 查 `optional` 输入:它的节点没带 `{ id, input }` 拒收为 `template-optional-input-untagged`(空节点只能靠这个 tag 跟别的输入分开),本实例的生成节点在 @ 它的那一段里还 @ 了别的节点拒收为 `template-optional-input-paragraph`(段落按 shared 的 `promptLines` 切,跟面板一致);逐个检查生成节点时,本实例生成节点 @ 的空 `optional` 输入节点照样要一条注意事项,`notes-missing` 的原因说它可选、可以留空(`notesAsked`)。通过后,`markOptionalRefs` 把本实例生成节点对 `optional` 输入的 ref 写成 `{ ref, optional: true }`,`answerFor` 给匹配到的模板节点写 `templateNode`,给各实例的输入节点写带 `input` 和所属 anchor 下标的 `templateNode`(已是某个实例的 anchor 或模板节点的不写),模板有步骤时追加说明文本节点 |

落地后,两个入口都会拉取资源节点的文件:`POST /canvas/ingest-url` 带 `template_resource`,只收模板声明过的路径,其余答 422。说明文本节点画在 anchor 左边,两者之间的距离是 `GUIDE_STEP_PX`,100% 缩放时生成面板打开后不会压住它(缩小后面板在画布上伸得更远)。提议卡片和画布读同一组排版连线(`layoutFeedsOf`),卡片上说明文字排在待办之后。落地后打开生成面板时(面板入口总会打开;Agent 入口在只有一个生成节点时打开),镜头等面板排好再移动一次(`viewportToShowPlaced`):把全部节点、它们的名字行和面板放进画布,避开左侧菜单、右下工具栏和小地图,必要时缩小,不放大。

Agent 里没有选模板的控件:用户说出 `asks` 那类话时它提这个模板;`offerWhen` 是它也适用的情形,什么时候提由系统提示词的共创规则定。Agent 提议里生成节点的提示词、镜头和台词不许留 `{✏️ …}`:模板写的和 Agent 自己写的一样,留着的拒收为 `template-tweak-unfilled`(`checkBlanks`,在 `checkResolved` 之前);文本节点的文字被生成节点 @ 到或连进歌词框时随生成发出,其中的 ✏️ 同样拒收,只作创意连线或没连的文本节点上的留给用户。**面板里提示词留着的标记不检查、不拦生成**:用户不改也照常发出去。

**可选输入的那一段由面板按节点有没有图决定发不发**:两个入口落下的 `[📎 …]` 都是带 `optional` 属性的引用块(面板的 `expandTemplate` 和 Agent 的 `markOptionalRefs` 各自标上)。它指的节点在引用栏里没有图时,`heldBackBy`(`packages/web/src/spaces/canvas/generate/optional-paragraph.ts`)判这一段不发;提示词框把这一段画成次要文字色、里面的引用块淡化去色,鼠标停留 `HOVER_OPEN_DELAY_MS` 后提示 `canvas.generatePanel.optionalParagraphHint`。读提示词的每一处都问 `heldBackBy`:发出的文字、对白台词、发出的参考(`extractAtMentionedSourceIds`)、镜头从片段直接读的文字和参考(`fragment-prompt.ts`),所以灰掉的正好是不发的。节点有了图,这一段照常发、照常显示。「添加到 Agent」时这种引用块写成名字加 ` (optional)`。

### Agent tools

**产品能力类工具的用途、时机和用法只写在它自己的 `description` 和字段的 `.describe()` 里**(MANDATORY)。整份系统提示词(`packages/server/src/agent/context.ts` 的模板加 `packages/domain/src/agent/instructions.ts` 拼的记忆和角色部分)放对所有工具都成立的规则 —— 调用工具而不是把调用写出来、读报错并照它说的做、拿不到的要说出来 —— 共创方法(`## How You Co-create`:先分辨一条消息是告知、提问、改动还是要做东西;要做的东西里,只有用户知道的先问,品味出两三版让用户挑,手艺归 Agent 并先按最低价试,步骤自带试拍做法时照它做,试拍已经在定稿的模型和全部设置上时就是定稿、不再出一次;`### Each medium in Breatic` 每种创作类型一段,写在 Breatic 里怎么做(In Breatic)和做得到什么(Reach);按 Ask / Takes / Craft / Keep 写的做法归角色,在 General 角色模板的 `### By medium`;都不写工具名),以及 `## Memory` 记忆规程:`save_memory`、`delete_memory`、`read_memory` 什么时候用,离开上下文的轮次用 `read_conversation` 读。三个记忆工具的定义只写参数和返回;其余工具(含 `search_conversations`、`read_conversation`)的用法写在自己的定义里。每条说明只有一处:产品工具可以从注册表里拆掉,说明跟着它一起走。规定在 `packages/domain/AGENTS.md#tool-guidance-lives-in-the-tool-definition` 和 `packages/server/AGENTS.md#the-system-prompt-names-no-product-tool`,守卫是 `packages/server/src/__tests__/agent/system-prompt.test.ts`(遍历 `TOOL_MAP`,整份提示词里出现三个记忆工具和两个记录工具之外的任何一个工具名即红;它还把每种 Space 类型(`SpaceTypeSchema`)和每种模型模态(`MODALITIES`)对到 `### Each medium in Breatic` 和 General 角色模板的 `### By medium` 各一段,新加的缺哪一段都红)和 `packages/domain/src/agent/tools/__tests__/tools-say-their-own-use.test.ts`。

`web_search` —— 打 Brave 的 LLM context 端点,回来的是每个来源页面正文的**摘录**(同一页可能给好几段、彼此不相连),既不是整页正文,也不是结果列表里那一行摘要。模型用 `count` 说想要几个来源,搜索回多少是多少。

`web_fetch` —— 读链接背后的整页正文(PDF 也读),一次调用最多 `web_fetch_max_urls` 个页面,经 ingest Worker 的 `POST /page-reads` 在一个容器里读完,server 进程在自己的收件箱等读完的完成消息,再按请求 id 取结果。**只读这轮对话里出现过的链接**:用户消息、附件、读到的 Space 正文里的链接,以及之前 `web_search` 或 `web_fetch` 结果里的链接(`packages/server/src/agent/page-links.ts`);模型自己写出来的地址读不了,读的是对话记下的那个写法。一次调用交给模型的正文总量是 `web_fetch_max_chars`,各页平分;页面更长时答 `next_start`,模型带上 `start` 再读下一段,段的切点不落在链接中间,每段附上这一段里出现的链接。每页有自己的状态(`READ_PAGE_STATUSES`:读到、打不开、要登录、被拒、太忙、太慢、类型不支持、太大、没有正文;工具自己再加不在对话里、太频繁、没读到三种),部分失败照常返回,一页都没读到才抛错。

**引用的编号在搜索和读取里定,不由模型定,也不由面板定**(MANDATORY)。每个来源带着自己的号回到模型手里,模型在正文里写 `[3]` 指的就是那个来源;面板把 `[N]` 画成一个圆圈,`N` 没有来源在后面就留着它原本的样子 —— 模型自己编的号不会被画成一个指向不存在的东西的标记。**一轮的号从 1 起**,这一轮之前聊过多久都不影响,所以每条回复底下那份来源自成一份。用户答完问卷后续跑的那一段重新建一套搜索和读取工具,号也从 1 起,面板上它也是单独一条回复;`web_search` 的说明告诉模型卡片之前的号在这之后指的是别的来源,要用文字交代。一轮里的搜索和读取共用一个计数器(`makeWebTools` 每轮造一次,`web_search` 和 `web_fetch` 拿同一个),它在读任何结果之前就把这一批的号占掉,并行的两次调用因此各拿一段不重叠的号;同一个页面被搜到又被读到,面板按 `pageLinkKey` 合成一行、两个号都列出。判定题:**这个号是谁给的?搜索或读取给的 —— 别处都只是把它带下去。**

**交互工具(2)**:`ask_user` 和 `request_space_content`,**都没有 `execute`**:SDK 停在这一步,调用以 `awaiting` 存下,回答稍后作为这次调用的结果交回。`ask_user` 放出一张 1–4 题的问卷卡片;`request_space_content` 让这一轮停在这一步,项目页自己读出它点名的 Space,不出卡片,把读到的内容发回(`shared_spaces`),这一轮接着跑。判据是**这个工具自己干不干活**:干活的工具(`web_search` / `web_fetch` / `search_images`)照常给每个调用方,它们找到的东西也到得了模型;只产出一份等别人画的载荷的,没有画的地方就不该给。

`search_images` 打 Brave 的图片端点，搜索和展示由一个工具完成。原结果中的缩略图、标题和来源仍经 SDK 的 `tool-search_images` 部件到前端，缩略图用于方块和大图预览；模型有图片能力时，执行阶段同时准备这些缩略图，`toModelOutput` 返回文字及 `agent-pictures-v1` JSON，由发送适配展开为图片。无图片能力时返回文字和地址，不执行准备。流式期间仍只显示最新在跑的工具自己的 `metadata.runningLine`，完成后由对应组件重建结果，刷新也可恢复。

**找到的图片可以复制到画布**:除了显示「+N」的那一格,每个方块右上角有一颗悬停才出现的复制按钮(藏在「+N」后面的图片点开大图层后用标题栏那颗),点开的大图层标题栏有一颗带字的「复制」,两颗读同一份状态(`copy-asset.ts` 的 `useCopyAsset`,建在 `copy-answer.tsx` 的 `useKeyedCopy` 上,按缩略图地址分辨是哪一张)。复制写进剪贴板的是画布自己的格式:一个图片节点,内容是缩略图地址,标 `external: true`;到画布按 Cmd+V,画布建出空图片节点、由服务端把这个地址拉进存储(见下面「画布剪贴板」条)。用缩略图是因为它是搜索服务自己的 https 副本、格式是存储收的 JPEG / PNG,原图是发布站选的格式。

**`ask_user` 的卡片由前端画,答案回到同一轮**:输入形状和答案契约在 `@breatic/shared` 的 `agent/ask-user.ts`,选项上的图片、音视频只收我们的存储地址和本会话搜图返回过的地址,建工具时传进一个运行时去查的函数。一段以通过校验、还没有结果的提问调用结束时,内层 `onFinish` 发持久 data 部件 `data-ask-awaiting`,外层把它存成 `awaiting`;这一步以模型调用出错结束时不发这个标记,调用照失败那一轮存成没运行过;暂停的这一段不带「这一轮结束了」的说明(截断等),因为答案还要接在调用后面;同一步多出来的提问记 `turned_away`,并在这一段的 `for_model` 末尾补上拒绝结果。用户点卡片提交是一次 `POST /chat/message`,请求体带 `answer`(`stores/chat-live.ts`;读取 Space 的回答由项目页的 `stores/space-read-watcher.ts` 带 `shared_spaces` 发出),服务端在会话行锁下先查后改:`awaiting` → `success`,结果追加到提问那一行 `for_model` 的末尾,然后续跑同一轮 —— 自己的组装路径(历史含被暂停的这一轮,不折叠,不改那一轮的用户行),计费键 `turn:<会话>:<轮次>:answer:<调用 id>`;卡片的结果由页面接上续跑之前重读的历史给出;抢输回 409,`error.call` 里是这次调用现在的状态和结果,答案不合题目回 422。用户打字代替提交时,存用户行的同一个事务把等待中的调用改成「发了下一条消息」,流里发 `data-ask-replied`。**调用和它的结果始终在同一行**,所以回放时每个调用后面都有结果;网页在已作答的提问处把续跑的那条消息切成两条显示(`splitAtAnswer`),刷新后读到的两行存储和它一样;续跑还没说话时,卡片下方先切出一段空的,等待点画在那里。同一轮切成几条显示时,前面几条不给复制,最后一条的复制拿整轮的文字(`joinContinued`)。**会让这一轮停下等回答的是 `AWAITS_USER` 里的这两个工具**(`packages/domain/src/agent/tools/tool-names.ts`):暂停、`data-ask-awaiting`、同一步多出来的卡片记 `turned_away`、打字代替作答、续跑的计费键都按这个集合走,每张卡的结果记在它自己的工具名下。页面画的卡片结果就是库里存下的那份 output。

**`request_space_content` 的读取在浏览器里做,不用用户同意**:每轮消息只告诉模型项目里有哪些 Space(当前 Space 排第一、其余按最新补满 `space_list_max_items`)、当前是哪个(`current_space_id`),当前是画布时再列出选中节点的 id、名字和类型(`selected_nodes`,最多 `selected_nodes_max_items` 个,另写总数),不带任何 Space 的内容;列表里读不到内容的类型(Timeline、Motion、3D)标着读不到,当前 Space 是这几种之一时再单独一节说它的内容读不到(`agent/user-turn.ts` 的 `unreadableCurrentSection`;只在列表里标注时,模型会不读就说 Timeline 是空的);页面还带着旧的 `current_space` 时按 `request_shape` 拒收。模型要内容时调用这个工具,按 Space 列表里的 id 点名,一次可以点多个,可以要整个 Space,也可以要 document 的一段块(按读入时的 `<!-- b:N -->` 编号)或 canvas 的若干节点(每个 Space 最多 `space_request_max_node_ids` 个,都在 `config/agent.yaml`)。这一轮停在这一步,Redis 记等待;这一轮以等待读取结束、`queue.settle` 放开对话之后,server(`agent/chat-run.ts` 的 `afterTurn`)先把对话写进停住列表(按「用户＋项目」记的 Redis 集合 `{prefix}:server:chat-awaiting-read:{userId}:{projectId}`;读取的回答被接受、这一轮以别的方式结束时移除,读列表时去掉已删除或不在这个项目里的对话;这一版之前以卡片停住的读取不在列表里,读列表时(每次 `GET /chat/agent-status` 都看:项目页打开、回到前台、从前进后退缓存恢复时各一次,还有 Agent 栏的状态查询;三秒一次的同步不看)也看这个用户在这个项目里其余的对话:`chat-awaiting:{会话}` 记的等待调用按存下的历史是 `request_space_content` 的,补进列表并一起返回,问卷的不算),再在 `{prefix}:chats:awaiting-read` 上发 `{userId, projectId, conversationId}`,collab 只转给这个用户在这个项目 meta 文档上的连接,消息名 `chat:awaiting-read`。项目页的读取监视(`stores/space-read-watcher.ts`,随项目页存活,不随 Agent 面板卸载,Space 列表同步完才开,Viewer 和归档项目不开)只在标签页可见(`document.visibilityState` 不是 `hidden`)时开始读历史里等待中的读取、读出点名的 Space 发回,不出卡片,标签页在后台时浏览器可能限流、冻结或丢弃它,这时等着的读取留到回到前台再读;已经开始的读取或列表查询转到后台后照常进行。时机有两类:收到这条消息(`pages/project/use-project-live-updates.ts` 转交);查一次 `GET /chat/agent-status` 的 `awaiting_read_ids`,在读取监视开起来时、标签页回到前台(`visibilitychange`,冻结后恢复的 `resume`)时、页面从前进后退缓存恢复(`pageshow` 的 `persisted` 为真)时,在后台时这些时机都不查;它不读对话的输出流,没有定时器;同一次读取调用(按对话和 `toolCallId`)这个浏览器页面最多回答一次,meta 连接断开重连、读取监视重开也不重发;只有读 Space 这一步被读取监视关闭中止的,重开后照常回答。读取:本页已同步持有的文档直接读;其余的在一条单独的 socket 上各开一个新的 Y.Doc 和 provider,出示 `@breatic/shared` 的 `READ_ONLY_COLLAB_TOKEN`,collab 据此把这条连接设为只读、不占席位,读完即销毁;等待上限是 `space_read_timeout_ms`,经 `GET /chat/stream-config` 下发。每个 Space 落在五个结局之一:`read`、`unreadable`(Timeline、Motion、3D)、`gone`、`timed_out`、`failed`。打包用 `pages/project/chat/space-context.ts` 的 `readCanvas`、`clipDocument`、`fitCanvasContent`,一次调用读到的全部内容合起来按 `space_read_max_chars` 截取(按请求的顺序,前面的用剩多少后面的用多少),按块读取保留原编号,读到的 document 另带它显示的分块(`blocks`),读到的画布另带读取记录(`canvas`,shared 的 `readCanvasSchema`):每个读到的节点的名字、锁定、素材或结果地址、文本节点正文、生成节点当前生效的设置(模式、模型、参数、各模式的提示词和歌词、分镜、对白、张数、槽位)、它的 @ 读作哪些节点名(`mentions`),另记交给模型时这个节点是否只剩名字(`partial`)、哪些字段被截断(`cut`),以及连进这些节点的连线;字段由 `canvas-node-fields.ts` 的 `nodeFieldsOf` 一处算,读画布、「添加到 Agent」和提议卡按下时的核对都用同一个读取器(`pick-for-agent.ts` 的 `pickReaders`),三处的值可以逐项比。「添加到 Agent」交进来的画布附件在 `data_snapshot.read` 带同一份记录,交给模型时去掉。回答走 `/chat/message` 的 `shared_spaces`(与 `message`、`answer` 三选一;没有「拒绝」),服务端先核合计长度,再在会话行锁下用 `spaceAnswerMismatch` 核它是否答的正是这次请求;存下的 output 只有每个 Space 的摘要,完整内容(不含分块和画布读取记录)进提问那一行 `for_model.messages`,分块按调用 id 存在同一行的 `for_model.readDocuments`、画布读取记录存在 `for_model.readCanvases`,不发给模型。`history-replay.ts` 的 `readCanvasesOf` 按顺序把这些读取和用户消息里画布附件的记录(回答进行中插进来的消息也算)叠成每个画布最近一次读到的样子:同一节点取最新一次读取,连线取最新一次读到它终点节点时的;交给 `propose_canvas_action` 检查。收到 409「对话忙」(这一轮已在别处续跑,再停在读取上时会再发一条消息)或「已回答过」不报错,「对话忙」时这次调用回到没接过的状态,再被通知时照常回答;其他拒绝,或读历史、读 Space、发送任一步出错(读取监视关闭之后才失败的发送也算),报一次错(只有正在显示那个对话的面板会弹出),不自动重试;读停住列表出错不报错,只按项目记下。对话里那一行「Reading Spaces」在这一轮不再生成之后换成 `TurnEnding.tsx` 的 `ReadGaveUpLine`(`chat.tool.readGaveUp`,警告色,只在放弃的这个页面);读不到历史按对话记下,开着的读取监视再读到这个对话的历史、或用户在这个对话里发出消息时清掉;同一对话同时只跑一次回答,回答进行中又被通知时只记下「再跑一次」,这次结束后在当时开着的读取监视上重读历史再跑;读历史失败时已记下再跑一次的不报错、不记号,由再跑的那次决定;读不到列表的记号在列表读成功、读取监视重新打开或关闭时清掉;已关闭的读取监视发出的读历史请求失败时不报错、不记号。读取留着,用户发新消息时照旧关掉它。消息只发给当时连着的页面,断线、页面关着或在后台时丢了不补,由页面打开或回到前台时的那次查询补上。

工具返回什么,SDK 的 tool part 就原样带什么到前端。

**工具失败时抛出,不返回**(MANDATORY)。返回值一律被 SDK 当成 `tool-result`,跟一份网页或一串搜索结果没有区别,模型据此认为这次调用成功了 —— 于是换个措辞再调一次。抛出的异常被 SDK 转成 `tool-error` 交给模型,这是让模型知道「失败了」的唯一途径,AI SDK · OpenAI Agents SDK · LangGraph 三家同此。**一次失败带三个字段**(`packages/shared/src/agent/tool-failure.ts` 的 `ToolFailure`):`kind` 说这是哪一种结局(`tool_failed` · `user_aborted` · `turned_away`,类型把它跟 `userKey` 绑死,「用户停止」配不上一句讲失败的话;`turned_away` 是为引导模型而拒绝的调用 —— 同一轮第二个问题、已有一个在跑时的第二个媒体理解、SDK 拒绝的参数或工具名 —— 不带 `userKey`,线上 `errorText` 是标记 `turned_away`,面板什么都不画)· `forModel` 是具体原因,**不出后端** · `userKey` 是给面板的翻译键,因为存下来的行会活得比写它时的那个语种长。判定题:**我正要在工具的 `execute` 里 `return` 一个描述失败的字符串吗?那就错了,`throw`。**

**每条给模型的原因都要以「可以怎么办」收尾**。同一个「非 2xx」下面藏着四类原因、两种下一步:5xx / 429 / 408 是对方的事、跟措辞无关(传输层对 429 和 408 一视同仁地重试过了,到工具手里的是重试完还这样的);401 / 403 / 422 是我们这边发出去的东西被拒(凭据或参数),换查询词到不了;3xx 和 404 是我们手里那个地址搬了家(请求不跟随重定向,所以 3xx 作为普通响应回到工具;路径写死在工具里,所以 404 说的是同一件事),同样换措辞到不了;其余是这个请求本身、模型写的模型能改。没有重试上限、没有熔断 —— 收手由模型读了原因自己决定,系统提示词里有引导它的那一段。

**失败路径上前端拿到的不是原样的返回值**:线上那一格带的是 `userKey`(经 `toUIMessageStream` 的 `onError`),`forModel` 只进库和进模型。

**每个工具的 `execute` 一律声明第二个参数,哪怕用不上**。框架把这一轮的取消信号放在那里,漏声明的工具永远收不到停止 —— 而一轮能停多快取决于最慢的那个工具肯不肯撒手,所以这是「用户点了停止多久才真停」的上界。交互工具没有 `execute`,守卫按名字点出这两个。守卫 `packages/domain/src/agent/tools/__tests__/tool-cancellation.test.ts` 遍历 `TOOL_MAP` 本身、逐个断言形参个数,再用一份具名清单顶住工具从注册表消失这个反方向。

**`understand_media` —— 一组有序图片、视频、音频地址加一个问题，一次理解多项**。入参为 `items: [{ url }]` 与 `question`，条数 schema 在每轮工具工厂中读取 `understand_media_max_items`，默认 10。图片以 URL 交给模型，音视频逐项下载并转 base64；每项仍检查公网地址、重定向、类型和大小，下载总额只累计音视频的实际字节，默认 20 MB。已无音视频余额时仍可检查后续图片；任何项失败都在发起模型调用前带上 Item 序号、地址和原因。普通请求按 Item 顺序组合，模型固定 `google/gemini-3.8-flash`、backend 固定 `google-vertex`，整批只记录一次服务调用。同轮一次只允许一个在飞理解调用，前一批完成后可再调用。工具说明按主模型图片能力区分直接看图和理解工具的适用情形。

Agent 与画布的单文件超限音频或视频共用长媒体路径。Node domain 将相邻源时间片段按调用方现有单次字节和条数限制组成有序批次，每批把多段作为同一次理解请求的媒体项；批次结果按源时间排序并合成一次结果。切段由 Ingest 的 Cloudflare Container 执行，理解模型调用留在 Node。图片、未超限媒体和多项请求保持现有直接路径；必需批次失败时不返回部分结果。

长媒体模型批次在发送外部请求前，先持久化一次调用 attempt。一个 operation 内每个批次只允许一次模型请求：`pending` 批次启动为 `sending`；完整响应与批次答案持久化后成为 `responded` / `ready`，恢复时复用答案；请求可能已到达模型服务但没有完整答案持久化时成为 `unknown` / `failed`，operation 转为 `blocked`，错误保留源时间区间且不含部分答案。`sending` 的 operation 恢复后按 `unknown` 处理，迟到响应不得覆盖未知状态；未知状态不会自动重发模型请求。用户另行发起理解操作时会产生新的调用。

| 持久状态 | 新请求开始 | 完整响应持久化 | 请求失败、超时、取消或保存失败 | 恢复或重试 |
|---|---|---|---|---|
| `pending` / 无 attempt | `sending`；先持久化 attempt，再调用模型 | 不可能；模型请求尚未开始 | 不可能；请求尚未获得发送授权。attempt 写事务未提交时保持 `pending`；事务结果不确定时重读持久状态 | 可开始一次请求；此前没有外部调用 |
| `sending` / attempt `sending` | 不可能；该批已有唯一 attempt | `ready` / `responded`；答案与 attempt 在同一事务持久化 | `failed` / `unknown`，operation `blocked`；外部副作用无法核实 | `failed` / `unknown`，operation `blocked`；不得重发 |
| `ready` / attempt `responded` | 不可能；只读复用 | 不可能；结果已接受，迟到写入无效 | 保持 `ready`；迟到失败无效 | 返回持久答案，不调用模型 |
| `failed` / attempt `unknown`，operation `blocked` | 不可能；等待明确的新用户操作 | 不可能；旧 attempt 已失去写入权 | 保持 `blocked` | 返回同一未知区间错误，不调用模型 |

`media_understanding_steps.active_attempt_id` 与 `accepted_attempt_id` 指向唯一批次 attempt；attempt 的 `send_authority_epoch` 与 operation 租约 epoch 对齐。读取、启动、接受响应和记录未知结果均由 `operation.repo.ts` 在数据库事务中完成；旧租约不能覆盖新租约已记录的未知状态。

**`judge_likelihood` —— 模型拿不准时,把手上的材料和一组问题交给它,它答一个带概率的判断**(#282)。打 OpenRouter 的 `/api/alpha/decisions`,经 provider 的 `llm.judge` 调用,模型钉在 `packages/provider/src/llm/upstreams/openrouter.ts`(`JEV_MODEL`,`typesafe/jev-1.13`),密钥是 `OPENROUTER_API_KEY`(没配就不进工具集,由 `llm.judgeAvailability()` 判)。请求体是 `state` 加 `questions`:`state` 形状不限;每个问题是三种之一 —— `noul` 答一个主张成立的概率,`choice` 给一组由模型自己命名的选项、答每个的概率和把握,`score` 给一串从低到高的档、答落在哪。**格式由端点自己定义**:我们只校验三种问题的形状(未声明的字段原样透传),其余交给端点,它拒收时会点名哪个字段,那句话原样带回给模型去改(`complaintOf` 只读 `error.message`,限 500ms)。答复逐个问题判能不能读,读不出的名字进 `unreadable`,其余照常返回。**拒收的分类比共用那张表多两条**:422 说的是模型写的请求体,判为可改写;拒收原文里点到我们钉的模型名,判为我们这边的配置,不管状态码。整次调用(几次投递、退避、读正文)共用 `config/agent.yaml` 的 `judge_likelihood_timeout_ms`(10 秒)。它留在 `TOOL_MAP` 里,但不在 `BASELINE_TOOLS` 里,所以 Agent 现在拿不到它(要不要用、怎么用还没定)。被提供时,失败给模型的出路是「不靠这次判断,用手上已有的材料自己决定」,不向用户宣告。

**画布能力两个(`get_canvas_capabilities` / `list_generation_models`)—— 答的是「这个画布现在能生成什么」**。前者不带参数,答三种生成节点各自能选哪些模式,再加一段说每种模式都按提示词写的风格出图出声、一段文本节点是什么、在提示词里提及一个节点会发生什么;后者带节点类型和模式,可选带 `params`(这一步要跑的设置),答那一档现在有哪些模型、每个的价钱(没带 `params` 按默认值;带了按模型收得下的那几个算,收不下的点名说没计价,逐个用 `checkParams` 判)、哪些设置会改变价钱以及最便宜的取值(`lowestAt`)、时长上限、每个参数怎么填、能进槽位或歌词框的那几种节点按它手上有没有素材从哪条路进去(只进引用池的种类不单列;句子由 `entriesFor` 生成,跟提议检查读同一份),哪个槽位、提示框要等哪个设置取什么值才出现(取自参数的 `when` 和模型的 `prompt_when`),以及这个模式下跑起来必须有哪些来源(`ModelInfo.needs`,取自 `missingSources`)。两个都只读,读的是那份目录缓存:全部模型都列,不按这个部署配了哪家的 key 筛。

**`get_model_usage` —— 答的是「这个模型具体能做什么、怎么读它的素材和提示词」**。参数 `models` 是一到四个模型名,答复每个模型一段:擅长什么、做不到什么、每个槽位或引用池的素材对它是什么、提示词能指向什么,全部原样取自模型 yaml 的 `usage`;目录里没有的名字整次拒收并点名。`list_generation_models` 的一行只用来区分模型,要不要读全文由模型按情况判断,工具说明只说这里有什么。`usage` 由加载器 `assertUsageDeclared`(`packages/domain/src/model-catalog/model-usage.ts`)把关:每个模型都要有,`strengths` / `limits` / `prompt` 三段文字不能空,`inputs` 给每个 `canvas` / `pool` 参数一条、不多不少(没有这类参数写 `{}`),来源是 https 地址;引用写法、镜头行和运镜指令不在这里写,由 `mentions`、`into_prompt`、`camera_commands` 负责;`model-usage-config.test.ts` 按目录里声明的 `mention`、`into_prompt`、`first_into_prompt` 模板,外加引号包住的素材称呼,扫全部说明。

**`get_product_guide` —— 答的是「用户在屏幕上怎么操作我们的产品」**(#260)。按节读:参数 `sections` 是要读的节名,工具说明里带着全部节的索引(`product-guide.ts` 的 `INDEX`,按所在的地方分组,每节写什么时候读),内容覆盖顶栏、Space 标签与列表、聊天面板、画布(建节点和连线、节点菜单、生成面板、mini-tool、提议卡片等)、document 里写字、评论和放进图片视频音频、Timeline 和 3D Space,以及出错时屏幕上显示什么。索引里没有的名字整次拒收并列出全部节名;一次读的几节合起来超过 `config/agent.yaml` 的 `product_guide_max_chars_per_call` 也拒收。节与节之间只按节名互指,不写「上面」「下面」,因为被指的那节不一定读过。模型看不到用户的屏幕,所以要告诉用户怎么做之前先读它、只照它说的讲。正文由 `tools/product-guide.ts` 的 `renderProductGuide()` 拼成,**界面上的每个名字一律经 `t()` 取用户当前语言的原文**,所以指南说的按钮名就是用户屏幕上那几个字。守卫 `product-guide-sections.test.ts` 守索引与标题一一对应、每种 Space 都有节、每节在每种语言下不超过 24,000 字、不按位置指别处;守卫 `product-guide-covers-the-screen.test.ts`:项目页能显示的(从 web 的 `index.tsx` 和 `ProjectPage.tsx` 沿 import 能走到的模块,不经路由表)和后端能送上屏幕的每一个界面文字 id,要么被指南引用,要么在 `NOT_QUOTED` 里写明去向(用别的话描述了,或写明为什么不进指南)。

**`get_generation_template` —— 答的是「这个模板具体怎么搭」**。参数是一个注册过的模板 id,答这个模板的节点、连线、输入、资源、生成之后的步骤、每个生成节点的提示词(用户当前的语言,写成提议要发的片段)、怎么作为 `propose_canvas_action` 的节点发出去,以及写这个模板提示词的要求(`template-craft.ts` 的 `templateCraft`,文字取自 `skills/writing-prompts/references/` 的 `picture.md`、`video.md`、`audio.md`、`character.md`:生成图片或视频的有图片那段,生成视频的再加视频那段,生成声音的加声音那段,目标是角色的加角色那段)。`propose_canvas_action` 的说明里每个模板只有一行索引,一轮只读进它打算提的那个模板的提示词。

**`get_skill` —— 答的是「这类活怎么做」**。skill 是仓库根目录 `skills/<名字>/` 下的一份 `SKILL.md`,照 agentskills.io 的格式:YAML 头写 `name`(等于目录名)、`description`、`license` 和 `metadata`(`kind` 是 `flow` 或 `method`;`asks` 必填、`offer-when` 可选,同模板的 `triggers`,流程 skill 不写 `offer-when`;流程 skill 的 `templates` 列出它提到的模板;用了第三方知识的写 `sources`,只收允许的许可证),正文下面可以带一层 `references/*.md`。流程 skill 是给 agent 按用户的情况取舍的参考做法:这类作品通常怎么做和为什么、只有用户知道的事、各部分适合哪些模板和各自适合什么情况、容易出错的地方,以及接着做之前先读画布和对话看出作品做到哪了;模板接什么、自己画什么只写在模板的定义里(读 `get_generation_template`)。做法 skill 写一类步骤的技法。skill 只写自己的做法,问什么、出几版、什么时候主动提由系统提示词的共创规则决定。测试只检查结构,不规定正文的措辞和顺序:`skill-loader.test.ts` 检查头部、流程 skill 的四个固定小节标题(`What only the user knows`、`Parts and templates`、`Where it goes wrong`、`Picking up`)、正文反引号里的模板 id 都存在且和头里的 `templates` 一致、出处的许可证、正文里没有本地路径和脚本;`cocreation-inventory.test.ts` 检查 skill 的文字里没有属于共创规则的词。工具说明每个 skill 一行索引(名字、类型、描述、用户的说法、适用情形),并写明:规划这类活之前先读合适的 skill;skill 提到的模板先用 `get_generation_template` 读,用模板做的部分从模板提议;工作规则和 Project 指令优先。`get_skill({ name })` 答正文并列出附带文件,`get_skill({ name, file })` 答一份附带文件;名字或文件不存在时抛错并列出可用的。运行时界面显示 `chat.tool.readingSkill`。`agent/skills/skill-loader.ts` 在进程里第一次用到时从 `MONOREPO_ROOT/skills` 读全部 skill 和它们的附带文件并缓存,工具每轮用缓存现建,`skills/` 读不出来时那一轮的工具集失败;运行镜像随 `config/`、`locales/` 一起拷贝 `skills/`。

**`propose_canvas_action` —— 把一条完整的流程提议给用户去放**(#229 起,形状自由归 #263)。输入是一组节点、它们之间的接线(索引指向那批节点)、这个模型是干什么的(只说用途,不写积分和执行时间)、为什么是这个形状,以及两个以上新节点时这一组叫什么。每个节点自报角色:`generate` 带着 agent 挑好的模式和模型,`source` 或者带着用户的素材(`material`,我们存储里的地址:聊天里上传的文件、`save_image` 存下来的图),或者空着留给用户放,`written` 是 agent 写下的正文;画布上已有的图片和视频不复制成素材节点,用 `existing` 点名那个节点直接引用。生成节点的提示词由片段组成:文字、`{"ref": N}`(落地时替用户 @ 好第 N 个节点)、模板留下的 ✏️ 空(生成节点上的发出前必须写成文字)和注意事项;带素材的节点要进槽位时写在生成节点的 `fills` 里,落地时直接填进那个槽,并从那个节点画一条连线到它(已有同向连线不再画;连线不改变发出的请求)。**它自己不放任何东西**:`execute` 跑一遍检查,过了就把**解析过目录事实的那一份**交回并标上 `placed: true`(用户按下卡片时目录可能还没加载,那一刻再问会猜),没过就只答一句为什么;写画布是画布那边的事(`use-node-creation.ts` 的 `placeProposalAt`),而且要等用户按下那张卡;按 Run 或 Apply and run 时写好之后,由服务器按上下游顺序生成(`POST /canvas/runs`),只生成 shared 的 `runsOnRun` 选出的节点:新的生成节点,和带 `rerun` 或改了生成设置(模式、模型、参数、提示词、分镜、对白、张数、槽位)的已有生成节点;下游不自动跟着重跑,要重跑的由提议列出并标 `rerun`。

**提议也能改画布上已有的节点和工作流**:节点带 `existing`(画布节点 id)就代表那个节点,写了的字段是改后的值、没写的保持原样;`rerun: true` 是不改设置、执行时重新生成;`remove: true` 是删掉这个节点(连同它的连线,不再带别的改动);提议的 `removeEdges` 按下标删两个已有节点之间的连线;有已有节点时 `space_id` 点名它们所在的画布。检查对照这个对话最近一次读到的这个画布(读取记录见上文 `request_space_content`),在 domain 的 `proposal-existing.ts`(`planExisting`):画布或节点没读过、节点只读到名字(`partial`)而提议要动它、要替换的字段交给模型时被截断(`cut`)的,抛转向错误让它先读;读过但不成立的拒收并写明读到的事实:节点已锁定而提议要改、重跑或删它(只引用的不看锁定,连线不受锁定限制)、类型对不上、同一个节点出现两次、要删的节点带了别的改动或还被本提议的连线、`ref`、`fills` 用到、要跑的已有节点出现在别的节点的 `fills` 里、带 `into` 连进已有节点的槽位或歌词框而那个节点不跑(要标 `rerun`)、取用一个还没有结果又不跑的已有生成节点、几个要跑的已有节点自己的提示词互相 @ 成环、提示词里把画布上的节点写成文字「@名字」而不是 `ref`、`removeEdges` 的连线不在读到的画布上。通过后每个已有节点按读到的内容叠上改动(`judgedNode`)再走新节点同一套检查和估价;它自己的提示词和提示词 @ 到的素材归执行时判,检查只判 Agent 发来的部分。答复里已有节点只带改动的字段,被改、重跑、删除的另带 `before`:检查时读到的整份读取记录(shared 的 `readRecordOf`),卡片的旧值和按下时的核对都读它;提议带上 `spaceId`、`spaceName`。估价按节点执行时的参数算,节点自己的提示词 @ 了别的节点时写「至少」。对话里一张提议卡交回之后,它改、重跑、删除的节点(以及提示词 @ 着被删节点或被删连线的节点)从读取记录里去掉(`history-replay.ts` 的 `withoutProposed`),因为不知道用户按没按,下一次提议要先重新读。

**`checkProposal` 是纯函数,规则读自目录和提议本身**(经 `entriesForNode` / `modelsForMode`;素材地址另由调用方先查好是不是本 studio 存储里的、存不存在,交进来一张表):边的两端要落在这一组里、不许自环、不许成环 · 这一组里至少有一个会生成的节点(改、删或接到画布上已有节点的提议不在此限) · 每条边的终点都要是生成节点 · 空节点不带模式、模型、参数和提示词 · 标记一律作为单独的片段发来,打成文字的 `[📎 …]` / `{✏️ …}` / `(💡 …)` 拒收 · 一种节点进一个模型的每条路只由 `entriesFor` 给出,按这个生成节点自己的参数算:参数没让面板画出来的槽位或提示框不算路,送进去拒收为 `slot-gated-off` / `prompt-box-gated-off`,原因写出它等的设置;这个节点本来就进不了那个位置时,先报那一条:引用池 `"pool"` 走连线并带一个 ref(落地时空着的再带一条注意事项)· 槽位对带素材的节点走 `fills`、对空节点走连线加注意事项,画布连不上的种类(`canConnect`)不连线、靠注意事项让用户在面板里点选 · 歌曲模型的歌词框 `"lyrics"` 由连进来的文本节点落地时 @ 好;一种节点只有一条路时 `into` 可以不写 · 每条路收的节点不超过它的容量 · 写好的文本节点不带 ref 和注意事项 · 这一组摆的来源节点(空的和带素材的都算,画布上已有的不算)不能多于这一组的生成节点收得下的位子数。**拒收原因只写错在哪、违反的规则(取自目录)和推理要用的事实(取自提议)**,由 Agent 自己改;改法只在唯一且确定时写:作用在节点上的按值点名那个节点,作用在整组上的说给整组(`proposal-refusals.ts` 的 `REFUSALS` 给每种拒收标明改法作用在节点、整组还是没有改法,类型上逼着标了的那几种给出对应位置的改法)。**用户要补几件素材,由模型自己的声明给答案**(#269):哪些参数从画布填、哪些可以空着(`optional`),以及每个模式下「这几个里至少一个要有东西」的 `source_groups`。判定只有一处:shared 的 `missingSources`,面板、server 入队前那道门、给 Agent 的模型列表读的都是它;提议检查不据此拒收,用户可以在落地后把自己画布上已有的节点点进槽位。

**卡片走 SDK 的原生 tool part 到前端**,`to-chat-message.ts` 先拿 `@breatic/shared` 的 `canvasProposalSchema` 核对存下的答复,符合当前格式的读成 `proposals`、`ProposalCard.tsx` 画成那张卡,对不上的(格式改过之前存下的)在卡片位置显示一行过期说明、没有按钮,一轮只显示一行;**按下 Run 或 Place、在画布菜单里选好画布之后**(菜单里当前画布在第一行,其次是其他画布,最后是 New Canvas),那个画布 `synced` 后从放置信箱(`stores/canvas.ts` 的 `requestProposalPlacement` / `bindProposalPlacement` / `takeProposalPlacement` / `dropProposalPlacement`,一次按下只放一次)取走这一组,`placeProposalAt` 以视野正中为起点排好这一批,中间被已有节点占着就整批只往右挪到第一个不压住任何节点的位置(已有节点按显示的大小算,含任务计数列;便签不算),写入中途出错就在同一个事务里撤掉这一次已写的、不进撤销记录;落地后镜头沿直线移过去让这一批居中,放得下保持用户的缩放、放不下缩小到刚好放得下(`place-flow.ts` 的 `shiftRightPastOccupied` / `occupiedRects` / `frameProposal`)。**卡上不显示执行时间**:`proposal-card.ts` 从目录只取模型的显示名,卡片画的是节点的形状(带素材的节点不画成空的)、用哪个模型、用户之后还要做什么。底部一行最宽 270px 居中:左边是 Run 合计(`CreditLine` 带积分星标,文案 `chat.proposal.total` / `totalAtLeast` / `totalAtMost` / `totalLeftOut`,部署上没有价格时不写),右边是两个等宽按钮:只放新节点的卡片是 Run、Place;带 `spaceId` 的卡片(点名了画布上已有的节点)是 Apply and run(有节点要生成时才有)、Apply,不弹画布菜单,直接去那个画布;会生成的那颗(Run、Apply and run)是实心的 `default`,另一颗是 `outline`。合计放不下时换到上面一行,卡片再窄时合计的文字在星标后面折行;Run、Place 的画布菜单都锚在这一整行上。会生成的那颗的整次按下在 `runOnce('proposal-run:<toolCallId>')` 里,另一颗用卡片自己的忙碌状态;两个按钮都可以再按。**每个生成节点的说明末尾有一行产品固定文案,说它的设置在哪看**(#289):那一行说提示词在节点的生成面板里显示(`chat.proposal.promptReady`);节点的 `takesPrompt` 为 `false` 或没有提示词时,那一行说的是「设置已配好」。**模型读回的不是整份提议,而是一句话加上价钱**(`toModelOutput` 调 `renderProposalForModel`):卡片已在屏幕上,再给 Run 会生成的每个节点按它执行时的参数估一次积分(`estimateModelCredits`;连进槽位的节点按个数算,按字数计价的读提示词;已有节点按读到的设置叠上改动,它自己的提示词 @ 了别的节点时写「至少」;`execute` 算好放进答复的 `prices`,卡片读同一份),最后一行是合计(有节点没价、按字数计价或只能估下限时写「至少」;只有上限时写「最多」;两种都有时两个词都不写,改说各行哪些可能更多、哪些可能更少;一个都算不进合计时没有这一行);被拒时只有那句原因。它就是发提议的那一方,把整份重复进后面每一轮等于把整个载荷再付一遍。

**改已有节点的卡片和它的按下**:卡片标题下写它在哪个画布上(`chat.proposal.where`);节点图里已有节点的小块带「On canvas」标记,要删的划掉,箭头和分隔符跟它后面的小块一起换行。`proposal-card.ts` 的 `editsOf` 对照 `before` 算出每个被改节点的一块:节点名和描边的 Locate 按钮(打开那个画布,选中并居中这个节点),名字、模式、模型、参数、槽位、张数、单镜头和多分镜各一行「旧 → 新」,只列有变化的;提示词、文本节点正文、每个分镜、对白、歌词逐词对比(`WordDiff.tsx`,标记不含两端的空格);什么都没改但要重新生成的列在「Generate again」下;要删的节点和连线列在 Delete 下(「Node: 名字」「Edge: A → B」)。按下时画布 `synced` 后先补齐音频节点的第一个音色,再在写入的同一次同步调用里跑 `edit-conflicts.ts` 的 `editConflicts`:对卡片动到的每个已有节点,用「添加到 Agent」和读画布同一个读取器(`pickReaders`)读出它现在的读取记录,按读取时的名字读它的 @,和 `before` 整份比(键排序后的 JSON,空格不计),对上了才写,就像带版本号的条件写入在资源变过之后被拒;节点被删、换了类型、被锁定(要删的节点连所在锁定组一起算)、要删的节点正在生成、换了模式或模型、或任何字段被改过,都停下,一个 toast 列出全部节点名和原因(`chat.proposal.conflicted`),什么都不写,卡片回到可按;只引用的节点只看还在不在、类型对不对;要删的连线已经不在算已完成。写入是一次 `runCanvasUndoBatch`,提议点名了画布上已有的节点(改、删、重跑或只引用)时 kind 是 `compound`,只放新节点时是 `add`,一次撤销全部撤回:新节点、已有节点的名字、模式和模型(保留它在其他模型下的记录)、参数、张数、提示词、分镜、对白和文本节点正文,新连线和按 `fills` 补的连线,提议填进或接进的槽位只留提议放的东西,最后删连线和节点(删掉的节点连同它的全部连线,写完上报删掉的素材)。已有节点不挪动,新节点按连线排在留下的已有节点旁边,不从视野正中排;落地后镜头不整批居中:要打开生成面板时带进那个节点和面板,否则有新节点时把第一个新节点带进视野。删掉的连线被下游提示词 @ 着时提示词不动:没有连线的 @ 读作空,执行时不发。卡片动到的节点和放下的新节点记上 `data.landedBy`(卡片的调用 id 和节点在提议里的下标;复制节点时不带);同一张卡落地后再按,先找这些记号:最后落在它上面的就是这张卡的节点,它们的改动和这张卡删掉的节点不算冲突,别的卡后来改过的、或这张卡放下的要生成的新节点不见了,照样停下;都通过时不再写,按节点现在的样子执行。

**`save_image` —— 把网上找到的一张图存进用户的存储**,答复里给出存好之后的地址。提议里的 `material` 只认本 studio 存储里登记过的地址(聊天上传的文件、经它存进来的图;画布上已有的图片和视频用 `existing` 引用那个节点),网上的图要先经它存进来。服务端那一半在 `packages/server/src/agent/save-to-storage.ts`:跟画布粘贴链接走同样的限流、权限和存储额度检查,再在 ingest Worker 上建一个 `ft_` 实例去拉,在本进程的收件箱等它的「拉取完成」消息并就地登记。一轮之内同一时刻只存一张,同一轮里并行的其余调用答 `turned_away`;用户停止时答「用户停止」。

**`propose_document_edit` —— 对读过的 document 提议一条批注、一次改写或一次插入,等用户去按**。输入带 `space_id` 点名文档;它只认这个对话里最近一次读到的这个文档的分块(`history-replay.ts` 的 `readDocumentsOf` 从历史各回复行的 `for_model.readDocuments` 取,这一轮开始和中途恢复时都取):读取时浏览器把 document 导出成 Markdown,每块标上序号,另附每块的 id、纯文字、类型、这一块有没有 Markdown 装不下的东西(`lossy`)和有没有被截断(`partial`)。没读过这个文档、或只读了一段而指定的块不在读到的范围里,抛出转向错误,写明先读。其余输入是块序号、`kind`(`comment` · `rewrite` · `insert` · `card`)、批注要挂的原文 `quote`(只有批注要)、正文 `body`(改写和插入是 Markdown)和标题。`execute` 只做检查:批注和改写带块序号且序号在范围内、那一块没被截断、只有批注带 `quote`、`body` 不是空的、批注的 `quote` 在那块纯文字里有字且恰好出现一次;过了就把序号换成块 id、带上那一块当时的纯文字和类型交回并标 `placed: true`,没过就答为什么不行(`quote` 不在那块里时附上那块的原文)。**它自己不写文档**,写入在 web,等用户按下卡片。`card` 提议一张设定卡(人物、场景、道具、镜头,跟 document 的提取做出来的是同一种卡):输入带 `card`(种类、名字、出场场次、这一种卡的全部字段,作品没写的留空,另可给留空字段附建议值和依据)和 `source_space_id`(内容出自这个对话里读过的哪个 document,不写就是目标文档本身),块序号是插在哪一块之后,不写插在文末;检查名字非空、字段正好是这一种卡的那几项(`extractElementSchema`)、建议只挂在留空的字段上、来源是读过的 document,答复带 `card`。

**文档提议卡和落地**:`to-chat-message.ts` 用 `@breatic/shared` 的 `documentProposalSchema` 核对存下的答复,读成 `documentProposals`,`DocumentProposalCard.tsx` 画成卡。按下后由 `stores/document-proposals.ts` 记下这次按下,`ProjectPage` 打开或切到那个 document,`DocumentSpace` 在编辑器就绪后逐张准备载荷。提交前在同一同步调用中核当前连接、缓存 handle、执行 owner 和原 pending 对象；生命周期有效时先识别已有落地，新写入再核当前权限、原文及目标位置(`document-proposal-landing.ts`)。连接权限从注册表同步读取，Space 隐藏时也按当前连接事实判断；旧异步完成不能覆盖新请求。批注走用户手动批注的同一个函数,跟用户手动加的一样不进撤销栈;改写和插入各是一个撤销步骤；新载荷先按目标当前所在位置展开格内表框，再给实际输出根块分配由提议 id 推出的追踪 id，既有正文块保持原 id。设定卡跟插入一样是一个撤销步骤，用 document 提取同一个 `newSettingCards` 做成，写着 Project 默认的风格(`cardStyleFor`，没有默认风格就不带风格)、来源 Space 和场次；锚点块在表格单元格里时插在整张表格之后(`cardAnchor`)。风格还在读取时卡片等它读完再落地，读取失败则不落地、用 toast 提示刷新(`stylesFailed`)。**落没落地由文档本身判**(`landedAt`:带这个提议 id 的批注还挂着、或由提议 id 推出的第一个块还在),刷新后只要这个 document 打开过就认得出(没打开时卡片显示成没落地,再按一次会在打开后先认出已经落地、不重复写),用户撤销改写或插入之后卡片也跟着回到可以再按。没做成的按下用 toast 告诉用户,卡片回到可以再按的样子;「在 Document 中查看」没做成时什么都没写,卡片保持已落地、不弹 toast。未落地的卡片在落地按钮前有「定位」:按下同样登记一次等待、由 `ProjectPage` 打开 document,`DocumentSpace` 只读地找提议指向的位置(`sourceAt`:批注找引用文字,改写找整块,插入找锚点块或文末;提议已落地时按 `landedAt` 显示落地处),滚过去画 2 秒框,宽表格先横向滚到引用所在的单元格;它不写正文、批注和撤销栈,也不改卡片状态,原文改过时照常定位并提示。定位或「在 Document 中查看」还在等 document 时,用户在 document 到过前台后切走,或关掉它的 tab,路由以 `left` 静默结束这次等待。表格全屏时,卡片上的每次按下(定位、「在 Document 中查看」、落地)都先退出全屏(`use-document-proposal-pickup.ts` 调 `setTableFullscreen(…, null)`),落地写正文或挂批注之前再退一次。落地后,改写和插入滚到那一块并画 2 秒框;批注在有效完成出口用一次 meta transaction 提交选择和不可变查看对象，选择插件分别广播线程 ids 和查看对象；批注栏先准备「全部」档，再展示未解决或已解决的有效目标。最终几何以查看对象识别新请求，同一批注再次查看可重新滚到表格中的目标；普通改选、草稿及关闭结束旧命令，后续手动过滤和视口在切 Space 时保持。

**上面这八个(不含 `get_skill`,它讲的是这类活怎么做,在 `BASELINE_TOOLS` 里),加上 3D Space 一节讲的 `propose_scene_generation`,单列一组,不进 `BASELINE_TOOLS`**(`CANVAS_TOOLS`,`tools/index.ts`)。判据是**这个工具答的是不是「某个人眼前的我们的产品」**:搜索那两个虽然也由面板独自画出来,答的却不是画布,所以不在其列。

**能力答复描述的是面板给什么,不是目录允许什么**(MANDATORY)。目录说得出「这个模型声明了 `camera`」,说不出「这个节点的面板画不画得出这个控件、画出来要等什么条件才算数、哪个参数由画布填而不该让人去打字」。这些事实现在由模型自己的 yaml 一词一答:每个参数写一个 `fill`(`canvas` · `pool` · `editor` · `panel` · `remote` · `storyboard` · `tool` · `none`),等什么条件写 `when`,只在哪几个模式下算数写 `modes`,模型的提示框等什么条件写模型的 `prompt_when`;画法留在面板,而两边对不上的时候 `packages/web/src/spaces/canvas/generate/__tests__/declarations-have-claimants.test.ts` 的十三条守卫会点名是哪个模型的哪个参数。判定题:**我正要让答复说一句关于「用户能不能设这个」的话吗?那句话的出处必须是那个参数自己的声明。**

**目录里那两句原样引述的散文,由目录自己证伪**。能力答复里其余每样都是投影出来的,只有模式的 `description` 和模型的 `guide` 是整句引过去的,而用户正是靠这两句挑模式挑模型(`get_model_usage` 整段引的 `usage` 另算:它的每句话取自模型方文档并在 yaml 里记着来源,由加载器查齐全,不由下面这个守卫证伪)。守卫 `packages/domain/src/model-catalog/__tests__/guides-name-what-the-model-takes.test.ts` 按节点 × 模式走遍答得出的每个模型,四条可证伪判据:点名了一个这条目没声明的槽位、卖了一个这个模式没控件的能力、说了一段跟它自己 `duration` 矛盾的秒数、自称最贵最便宜最慢最快而同模式的数字不认。**只查可证伪的** —— 「画质最好」不可证伪,而一条会判红它的规则会判红目录里五分之四的内容。判据同时写在四个模态各一份 `models.yaml` 和 `modes.yaml` 的表头上,连同强制它的那个测试的名字和它走到哪为止;3D 的 `models.yaml` 表头指向这几份。

**记录工具四个(`search_conversations` / `read_conversation` / `read_node_history` / `list_project_activity`)—— 答的是「这个用户在这个项目里已经有过什么」**。前两个读用户自己在这个项目里没删的会话和消息,后两个读节点的生成历史、节点任务和项目动态,都只读。答的是这个项目而不是眼前这个 Space,所以在 `BASELINE_TOOLS` 里,开着什么 Space 都给。工具不接触数据库:每一轮由 server 的 `projectRecordsFor`(`packages/server/src/agent/project-records.ts`)把绑定了这个用户和这个项目的 `ProjectRecords` 经 `turnToolsContext` 交给它们,每次读之前再查一次成员资格(viewer 起可读),不是成员、会话或 Space 认不出、游标对不上,都以 `RecordsRefused` 的原因交回模型。**搜索是子串匹配**(`conversation-message.repo.ts` 的 `searchMessages`,`ILIKE ALL`,每个词都要出现,最多 `records_search_max_terms` 个),**只匹配读出来看得到的那些字**:文字部分、附件名、问卷的题目和答案、其他工具调用的入参(截到 `records_tool_text_max_chars`);记录工具自己的调用、其他工具的结果不参与(问卷的答案存在 `ask_user` 的结果里,照样参与),状态为 error 的 `ask_user` 当时没画成卡片,按普通工具调用读和搜。一条消息读出来的文字由 `conversation-text.ts` 写出,每个文字部分截到 `records_page_max_chars`;`record-tools.ts` 按整轮装页,装到 `records_page_max_chars` 为止,一轮比一页长也整轮给出;版本的提示词和内容截到 `records_version_text_max_chars`,其余参数截到 `records_params_max_chars`。文字部分和版本的提示词、内容在截断处写明少了多少字,工具的入参和结果截断处以 `…` 结尾;翻页提示写全下一次要带的参数,游标绑定在产生它的那次查询上。这几个上限都在 `config/agent.yaml` 的 `records_*`。

**`web_search` 的两个旋钮走 `config/agent.yaml`**:`web_search_timeout_ms`(10 秒,上界 import 传输层导出的 `MAX_TIMER_MS`、不在配置层重写那个数字,管**一条腿**不管整次搜索 —— 三次投递各一次、最后那次之后的正文读再一次,整次的上界是它的四倍加退避)· `web_search_max_tokens`(8192,一次搜索要回多少正文)。后者两端(1024 / 32768)都是服务方自己的边界,写进 schema 是为了让越界在配置加载时就失败、不必等到每次调用都被拒。

**`web_fetch` 的旋钮也走 `config/agent.yaml`**:`web_fetch_max_urls`(一次调用最多几个页面)· `web_fetch_timeout_ms`(整次调用含冷启动的上限)· `web_fetch_page_timeout_ms`(一个页面打开的上限)· `web_fetch_settle_ms`(文档到达后页面还能继续加载多久)· `web_fetch_concurrency`(一个容器同时开几个页面)· `web_fetch_max_chars`(一次调用交给模型的正文总量,各页平分)· `web_fetch_max_bytes`(一个页面或下载文件的大小上限,PDF 也在内,超了记为 `too_large`)。容器规格在 `config/mini-tools.yaml` 的 `classes.WebReaderContainer`;按用户、按调用限流是 `config/rate-limits.yaml` 的 `web-fetch`:超了时这次调用报错;调用里有本轮已读过的页面时,那些照常返回,没读的页面记为 `too_frequent`。

**打 Brave 的请求一律钉 `redirect: "manual"`,任何 3xx 当拒绝处理**(MANDATORY)。两个工具(`web_search` / `search_images`)共用 `tools/brave.ts` 的 `braveJson`,这条钉在那一个文件里、不逐端点抄。Fetch 规范跨源只剥 `Authorization` / `Cookie` / `Proxy-Authorization` 三个标准头,自定义头会跟着跳 —— 跟随一次 301 就等于把订阅密钥送到重定向指向的那台主机上。判定题:**这个请求带着我们的凭据吗?带着 → 它不许自己跟随重定向。**

### Agent 聊天的 SSE 事件契约

**线上格式就是 AI SDK 的 UI message stream 协议**:server 用 `createUIMessageStream` 出流、浏览器用 `useChat` 收流,两端共用 SDK 的 chunk 类型。**我们自己定名字、自己定含义的 data part 有十二个**:心跳(`data-heartbeat`,transient)· 这次运行的 id(`data-run`,transient,停止时带上它)· 下一次运行已经开了(`data-next-run`,transient,收尾前最后一帧)· 归纳中(`data-memory-consolidating`,transient)· 撞到输出上限(`data-truncated`,非 transient)· 会话自动命名(`data-conversation-titled`,非 transient)· 思考用时(`data-thinking-time`,非 transient)· 停在等用户回应的卡片(`data-ask-awaiting`,问卷和读取 Space 共用,非 transient)· 卡片被打字回复关掉(`data-ask-replied`,非 transient)· 回答中途接进来的用户消息(`data-user-message`,非 transient,在下一个 step 之前写)· 用户停止(`data-interrupted`,非 transient)· 没能完成(`data-failed`,非 transient,写在 error 帧之前;内容太多时带 `{ reason: "too_long" }` 且不发 error 帧,server 停机时带 `{ reason: "shutdown" }`)。旧行另带 `data-blocked`,只读回、不再写。**回复的 id 由服务端定**:一轮开始时生成,写在回答流的第一帧 `start` 上(在改名、关卡片等帧之前),回复按同一 id 落库(`main-agent.ts`);浏览器照用它画回复,重读历史时同一条回复 id 不变——`Chat` 只在 id 对得上时替换最后一条、对不上就新推一条,所以 `start` 必须在所有写入回复的帧之前。**一轮怎么结束只由服务端说**:停止和失败的标记写在流上(`main-agent.ts`、`run-wire.ts`),也按同样的 part 落库,再由会话历史响应原样发回(`message-part-mapping.ts` 的 `toUiMessages`);每个接上这条流的页面、刷新后重读历史的页面,画的都是同一个结局;这一页的流断了,运行照常跑完,页面重新接上后读到的是它真实的结局。

**要往流上加一个我们自己的名字,在让它真正发出来的那次改动里加**。声明一个还没人发的名字,等于告诉前端去等一个永远不来的东西。它管的是 `data-*` part 的名字。模型的 reasoning 上流,但它走的是 SDK 协议自己的 part,不占我们这十二个名字里的任何一个 —— 这条规矩管不到它。**一次调用要不要 reasoning,由发起它的那处自己说**(`provider().llm.prepare` 的 `thinking`,见 [Agent 的 provider 路由](#agent-provider-routing)),没有全局开关。

**一轮属于会话的运行,不属于发起它的请求**(`agent/chat-run.ts`)。`POST /chat/message` 鉴权、三查之后把消息排进这条会话的队列(`chat-queue.service.ts`):没有运行占着会话时开一次运行,请求等运行的开头阶段做完才答复;有运行在跑时这条消息等在队列里,运行在下一个 step 之前把它接进来(写一帧 `data-user-message`),答复里是等待区。**开头阶段的次序是硬的**:核会话主人还能不能跑 → 取出等着的消息 → 把开头那条按它自己的 id 落库 → 占住运行列表 → 建这次运行的可续读流(`agent/run-stream.ts`:`resumable-stream` 在运行所在进程的内存里留下每一帧,经 Redis 发布订阅重放给任何实例上接上来的页面;运行所在的进程没了,流也就读不到了);做完才答复,所以答复到达时那条消息已经在历史里、流也已经接得上。之后才在后台读记忆、读历史、调模型,谁在读都跑到底。接进来的消息在队列的 `taken` 里留到这一轮的回复落库;进程崩溃时由下一次运行先处理它们,丢的只有这一轮已经输出、还没落库的回答。**读历史必须排除当前这一轮**(`getMessagesForLlm` 的上界参数):开头那条刚落库,读进去等于把它喂给模型两遍。**页面经 `GET /chat/conversations/:id/stream` 读这次运行**,从第一帧重放、再接着收;没有运行或流读不到答 204,等下一次 `sync`。运行所在的进程没了时,接流等 1 秒的 ack 就答 204:`patches/resumable-stream@2.2.13.patch` 让这次等待一到时间就结束(库原样时,定时器正好在第 1000 毫秒触发会让请求一直挂着,见 vercel/resumable-stream#50),`agent/__tests__/run-stream-ack-timeout.test.ts` 在补丁丢失时会红;升级 `resumable-stream` 时连补丁一起重做。**停一轮有四条路**:`POST /chat/stop`(带上流里 `data-run` 给的运行 id,按下时这一轮刚结束、下一轮已经开了的话不停下一轮)· 删除会话 · server 停机 · 账号冻结;前两条经 Redis 发布到运行所在的实例,账号冻结由统一账号 consumer 的原版本租约与精确停止确认处理。读的页面离开不停运行。**每条流的第一帧是心跳**,第二帧是 `data-run`(`agent/run-wire.ts`);两者都带 `transient: true`,SDK 交给 `onData` 之后就丢掉,不进回复(`stores/chat-sessions.ts` 的 `isAnswering`)。**会话内容不走这条流**:打开一条会话是 `POST /chat/open` 和 `GET /chat/conversations/:id` 两个 HTTP 端点的事,一次给一页(条数在 `config/agent.yaml`),流上只有这次运行自己的输出。**流里出错怎么收尾**:这一轮里的失败由 `main-agent.ts` 记一次日志(`agent_turn_failed`),先写 `data-failed`,再由 SDK 写 `error` 帧;`run-wire.ts` 兜住开这一轮时抛出的异常(记 `chat_turn_failed`,补写 `data-failed` 和 `error`)和收尾抛出的异常(记 `chat_run_settle_failed`,补写 `error`),然后都正常关流 —— 以出错结束的流让每个接着的页面都无话可说;框架对回调抛出的异常是正常关流,而正常关流在浏览器看来跟一轮答完了一模一样。

**账号冻结保留原接纳事实**:HTTP、SSE、Agent 运行及协同连接固化首次认证的 `{ userId, accessVersion }`,后续接纳使用同一 actor 锁与原版本,恢复账号不会让旧身份升级。Agent 队列消息和待回答卡片保留该版本,旧 cutoff 清理不触碰恢复后的新运行;输出在实际发送前检查本地租约。冻结停止后续模型步骤、工具接纳与旧输出,已提交的原生成和上传沿原归属完成。`save_image` 与媒体理解的原 SDK 调用编号关联 `acceptedUploads`(原上传编号与期限),停止后的工具结果不改成上传成功或失败;SQL 提交答复迟到时补写同一工具部件。普通页面离开只释放 Agent 流的 reader,不停止它的 producer。进程退出先确定 shutdown 停止原因、关闭账号 consumers,再等原 `after-reply` 工作收尾,最后停 CompletionInbox;上传 SQL 接纳到原上传收尾之间也由同一工作登记持有,不会因 Agent 的停止确认而提前释放。

**这条流每 5 秒说一次自己还活着**(`heartbeat`,`data` 为空)。一轮可能长时间什么都不产出 —— 首字慢、在等一个工具 —— 而那在线路上跟连接死掉一模一样:同样的沉默、同样开着的 socket。浏览器分不出来,所以服务端按固定节奏发这个帧,**它到达本身就是全部内容**;心跳跟其他帧一起存在流里,晚接上的页面也会重放到。客户端连着三个间隔没收到就放开这条流,向正在看的人闪一句「网络错误」,然后重读最近一页历史、重新接上(`stores/chat-live.ts`)。运行在 server 上照常跑,这一页的断线不改它的结局。

**间隔是部署配置,次数写死**:间隔在 `config/agent.yaml` 的 `sse_heartbeat_interval_ms`,经只读端点 `GET /chat/stream-config` 下发给浏览器;客户端的耐心由它乘 `SSE_HEARTBEAT_MISSES_ALLOWED`(3,写死在 `packages/shared/src/agent/heartbeat.ts`)得出:发送节奏和接收耐心是**同一个事实的两面**,一个部署只改一边,要么把健康的流判死、要么等得比自己以为的久。这跟统一 HTTP 传输层把重试次数写死是同一条理由。**每次运行占着会话,并在 Redis 里有一条运行租约**:占用在队列认领时写入、租约在开头阶段写入,每 `chat_run_renew_ms` 一起续期,运行收尾后删除;有效期是 `chat_run_lease_ms`,进程崩溃时两者在一个有效期内自己过期,下一次 `sync` 再为留下的消息开一次运行。Agent 栏读 `GET /chat/agent-status` 标出每个 Agent 的状态,有回答在跑时轮询,间隔是 `config/agent.yaml` 的 `running_poll_interval_ms`,经 `GET /chat/stream-config` 下发。**每次运行的流由 `run-wire.ts` 一份实现写出**,心跳定时器在流结束时清掉:每条结束的流留一个活着的计时器,就是往没人读的流里一直写、并把进程挂住。

### Agent 的 provider 路由

<a id="agent-provider-routing"></a>

**路由表在 `config/provider/llm.yaml`**:`routes` 按模型 id 的前缀取第一条匹配的路由,`anthropic/` · `google/` · `openai/` · `deepseek/` 四条各自把厂商官方 API 放在权重 0、OpenRouter 放在权重 1,前缀为空的兜底那条只有 OpenRouter;`understand_routes` 是读媒体用的同一种表。每家上游的地址、种类和 key 的变量名在 `config/provider/upstreams.yaml`。OpenRouter 内部交给哪家后端也在 `llm.yaml` 里定:`openrouter_backends` 把一个模型经 OpenRouter 的每次调用(含媒体理解和网页动画的 Messages 中转)钉在指定后端上、不回退到别家,作为 `provider.only` 和 `allow_fallbacks` 发出,开源模型钉在模型方自己的后端,那里是未量化的版本;钉住的模型按价格挑选时不再按量化级别过滤,因为 OpenRouter 把模型方自己的端点标成 `unknown`,`pnpm provider:prices` 也只在钉住的后端里取价。`openrouter_ignore` 按模型列出要跳过的后端,该模型经 OpenRouter 的每次调用(含网页动画的 Messages 中转)都作为 `provider.ignore` 发出,`pnpm provider:prices` 定价时也排除它们。调用方只问 provider:`provider().llm.prepare(modelId, { thinking, cache, session?, temperature?, thinkingLevel? }, route?)` 交回一个模型、一份可以直接摊进 AI SDK 调用的选项、按各家缓存写法拼好的 `system(parts)`,以及 `pendingCosts()`。

**换家的条件写死在 provider 里**:按权重从小到大试,一家没配 key、连不上、答 408 / 409 / 429 / 5xx、说没有这个模型或余额不足就换下一家;第一段内容到了就留在那家。所以一把 OpenRouter key 足够跑起**服务端的全部文本模型调用**(聊天 · 记忆归纳 · text mini-tool · nano-banana 的提示词扩写;Timeline 网页动画的模型调用在 ingest Worker 的 `model.local` 转发里,用的 key 由 worker 提交时加密随任务带过去:付款账号填了 OpenRouter key 就是那把,否则是部署的 key),而补上哪家官方 API 的 key,哪家就排到前面 —— 不改代码。部署方可以用不随仓库分发的 `config/provider/routing.yaml`(仓里是 `.template`)按模型改权重。**图片 / 视频 / 音频 / 3D 生成不在这张表里**,它们的上游写在 `config/provider/media/<模态>.yaml` 的各家绑定里。积分流水记的上游就是服务这次调用的那家的名字(`agent_usage_records.provider`)。付款账号自己填了 key 的调用只走那一家、不换家,见 [Accounts' own keys (BYOK)](#accounts-own-keys)。

**部署配了我们 gateway 的 key(`ORIME_API_KEY`,`upstreams.yaml` 里标 `exclusive` 的 `orime`)时,用部署 key 的模型调用全部只走 gateway、不换家**:文本、媒体理解、`judge_likelihood`、网页动画的 Messages 中转,以及图片、视频、音频、3D 生成;`routes` 的权重、调用方指定的上游都不再起作用,`openrouter_ignore` 也不发。花费取 gateway 回答里的 cost:文本类调用(文本、媒体理解、`judge_likelihood`、Messages 中转)回答没写的到它的 `/v1/generation` 查;图片、视频、音频、3D 生成取 `GET /v1/tasks/{id}` 里结算后的 cost,还没结算的稍后再查。付款账号自己的 key 照旧直连自己的服务商;这把 key 没配的部署按上面的规则路由。

**有偏好的调用自己说,怎么说由上游适配器决定**(`packages/provider/src/llm/upstreams/`)。各家的写法各不相同 —— 一家要 `thinking: { type }`、一家要努力档位、一家要 `thinkingLevel` —— 由各自的适配器写成自己的字段,调用方不知道自己在跟谁说话。`cache` 是提示词缓存的时长(`config/agent.yaml` 的 `prompt_cache_ttl`,聊天用 `1h`)或 `false`;`session` 只在走 OpenRouter 时作为 `session_id` 发出,两次请求间隔不到 10 分钟时让同一会话的请求落回同一家 provider、读得到上一轮写下的缓存(OpenRouter 的粘性会话 10 分钟没有调用即失效);Claude 不接受非默认 `temperature`,适配器直接丢掉。system 提示词经 `prepared.system(parts)` 发出:`buildAgentConfig` 把它按 `SYSTEM_PART_ORDER` 分成五段 —— 基础提示词(所有会话逐字相同)、项目记忆(同一用户在同一 project 的各会话相同)、这个 Agent 的角色(有文字时才有,很少改)、这条会话的记忆、Project 指令(同一 project 的所有成员相同,非空时才有);要显式开缓存的 Claude 在前两段末尾各打一个缓存断点,所以新 project 的第一个会话读得到同一请求语言的别的会话写下的工具定义和基础提示词,同一用户在同一 project 的新会话还读得到项目记忆(请求级缓存只在最后一个块写一条缓存,不写更早的位置;断点写下的条目包含排在 system 前面的工具定义,而提议工具的描述按请求语言写,所以每种语言各一份)。其余模型和不要缓存的调用照旧发一整段,内容是各段拼好的全文。

**说了就把开和关都明写,不靠「不表态」**:字段留空对每家的含义不同,而那是各家自己的默认值、它们随时可以改。**唯一的例外是 Claude 关思考**:Opus 5.5 对 `{ type: "disabled" }` 答 400,所以关的时候不发思考字段,4.x 由此不思考,5.5 落回它关不掉的自适应思考。**Claude 开思考时两条路由要的是同一档 `high`**:经 OpenRouter 发 `reasoning.effort`,它原样转给 Claude;直连发 `effort`,`@ai-sdk/anthropic` 写成 `output_config.effort`。不带 effort 时 Opus 5.5 按自己的默认档 medium 思考。**DeepSeek 开思考时两条路由要的是同一档 `max`**:直连发 `reasoningEffort: "max"`,经 OpenRouter 发 `reasoning.effort: "max"`;OpenRouter 给 Flash 1017 列的档是 max / high / low / none,发 `xhigh` 会被它换成 `high`。**其他模型经 OpenRouter 开思考时发 `reasoning.effort: "high"`**(`openrouter.ts` 的 `reasoning.on`,只有 `deepseek/` 发 `max`):MiniMax M4 在 OpenRouter 上列的档是 max / xhigh / high / medium / low,默认 max,思考关不掉(目录标 `reasoning.mandatory`),关思考的调用(记忆归纳、提示词改写)不能用它。**每处 `prepare` 调用都要说**(`thinking` 必填):聊天要 reasoning;text mini-tool 也要,并带 `thinkingLevel`;记忆归纳和 Nano Banana 的提示词改写不要。理解不经 `prepare`,拿各家的默认值。

**这里没有全局开关** —— 一个跨所有调用点的设置必然对其中一处是错的。

**从布尔到字节都有断言**(`packages/provider/src/llm/__tests__/llm-routes.integration.test.ts`):调用方传的偏好 → 适配器交回的 `providerOptions` → SDK 发出的请求体 → 认证用的 header,每家逐条走完。中间那一步差别不小 —— DeepSeek 的 `reasoningEffort` 到线上叫 `reasoning_effort`,Google 的整个对象嵌在 `generationConfig` 下,OpenAI 自己补一个 `summary`。断言只停在第二步的话,厂商换掉命名空间时它照样绿,而 reasoning 已经不再被索取。

**模型流回来的回复文字去掉 DeepSeek 的 DSML 工具调用标记**(`packages/domain/src/agent/dsml-middleware.ts`,跟 `unicodeTagMiddleware` 一起挂在 `model-call.ts` 的 `wrapLanguageModel` 上)。DeepSeek 用这种文字格式写工具调用;里面的参数不是合法 JSON 时,服务商把整段标记当正文返回,另给一个参数为 `{}` 的真调用。中间件只动文字片段:调用块开头(`<｜DSML｜tool_calls>` 或 `function_calls`)起,这一步剩下的文字全部丢弃;别处零散的标签只去标签;结尾可能变成标签的几个字符扣到下一片再判。真调用、`raw` 和其余片段原样往下传,所以那个调用照旧执行、被校验拒掉、由模型重试。规则是 `@breatic/shared` 的 `stripDsml`,聊天面板读存下的回复(`to-chat-message.ts`)和重放历史给模型(`model-messages.ts`)也经它,库里的数据不改。

### Accounts' own keys (BYOK)

<a id="accounts-own-keys"></a>

A deployment turns this on with `BYOK_ENABLED=true`, which needs the master keys below; while it is off, `providerKeyRingOf` answers no key ring, the account menu has no BYOK settings and every call runs on the deployment's keys, with the keys accounts saved kept stored. An account can save its own upstream keys in the BYOK settings dialog (`packages/web/src/features/byok/`, opened from the account menu on the Studio pages; routes in `packages/server/src/routes/byok.ts`): one key per upstream, listed side by side, each with the models it runs: the OpenRouter key runs every language model and the media models bound on OpenRouter, every other upstream's key the media models bound on it, and the account can point each media model at any of those upstreams it holds a key for. A key is stored only sealed, in `account_provider_keys` (AES-256-GCM under the master key named by `PROVIDER_KEY_SECRET_ID` in `PROVIDER_KEY_SECRETS`, `packages/core/src/secrets/provider-key-box.ts`); the model choices are in `account_model_upstreams`. With both variables blank BYOK is off and every call runs on the deployment's keys. Saving or refreshing a key asks the upstream through provider's `checkKey` whether it answers and, where the upstream says, its balance and, for OpenRouter, what the key has spent in all and this month (`usage`, `usage_monthly` of `GET /api/v1/key`).

**Whose key runs a call.** A call of a Studio runs on the keys of the Studio's current admin (`studioProviderKey` in `packages/domain/src/provider/account-keys.service.ts`; `studioKeyPlan` beside it reads the same choices for a Project's panels without opening a key): a language-model call on the admin's OpenRouter key when there is one, a media run on the upstream the admin chose for that model while that key is live, anything else on the deployment's keys. The key is opened in the process that makes the call and handed to provider for that call only (`resolveKeys` in `packages/domain/src/provider/provider-keys.ts`); a task, a Timeline execution and a usage record store the key row's id (`key_id`, `llm_key_id`), never the key, and a later step or cost lookup reads the key back by that id; a media run's costs on an account's keys name the part of the run they paid for (`part`: its media steps or its description step), so a pending one is looked up with that part's key even when both parts ran on OpenRouter. A web-animation run's keys travel sealed to the ingest Worker as described above.

**What it costs.** What an account's key pays for is neither held nor charged in credits (`packages/domain/src/provider/media-run-keys.ts`); its usage is still recorded, with the key row's id. Agent chat turns are admitted on a balance above zero whichever key runs them.

**When it fails.** A call on an account's key never moves to another upstream or to the deployment's keys ([packages/provider/AGENTS.md#moving-to-the-next-upstream](../packages/provider/AGENTS.md#moving-to-the-next-upstream)): a refusal on that key, a key row replaced or deleted since the run was accepted, or a key for none of the model's upstreams fails the run and tells the user whose key it was and what to do.

### Configuration files

| File | Use |
|---|---|
| `.env` | 运行时配置(从 `.env.dev` 或 `.env.docker` 复制) |
| `.env.dev` | 本地开发模板(localhost URLs) |
| `.env.docker` | Docker 部署模板(容器名 URLs) |
| `config/agent.yaml` | Agent 模型、归纳模型、loop 次数、闸与归纳(输入 15,000 字 / 输出 16,384 token / 归纳后留 300,000 token / 窗口回退值 1,000,000 token / 每回合超限归纳 2 次 / 归纳答复最多问 3 次)、可选的聊天模型(`chat_models`)和默认模型、记忆上限(索引 200 条 / 进展 2,000 字 / 一次归纳给全文 60,000 字 / 一次最多 50 条操作)、提示词缓存时长(`prompt_cache_ttl` 1h)|
| `config/text-tools.yaml` | Text mini-tool 模型、思考档位、选区和上下文字数上限、结果显示速度 |
| `config/understand.yaml` | 画布理解与转写共用的素材大小、并发上限,以及各自的输出 token 上限 |
| `config/worker.yaml` | Worker 并发(按队列:`tasks`、`upload-finish`、`url-ingest` 50,`mini-tool-settlement` 2,`credit-charge-sweep`、`commerce-lot-mirror` 1,其余 5)、重试、问结果与最终查询之后的复查间隔(`poll_interval`)、扣费补扣(`credit_charge_sweep`:运行间隔、请求最短搁置时间、每轮条数)、完成消息的拉取(`completion_pull`:挂起时长、每批条数、租约时长、叫醒重试与出错退避)与保留时长(`completion_retention_ms`)、Agent 读请求结果的保留时长(`request_retention_ms`)、每人同时运行任务数的闸门(`slot_wait_stale_ms` 等待者多久没被判就不再占位、`slot_wait_max_delay_ms` 两次判断的最长间隔、`slot_wait_sweep_interval_ms` 与 `slot_wait_sweep_batch_size` 排队清扫的间隔和每轮条数、`slot_lock_wait_ms` 取闸门锁的等待上限)、到期扫描的间隔(`deadline_sweep.interval_ms`) |
| `config/mini-tools.yaml` | 容器 mini-tool:单价与容器规格(含 `MediaContainer`,以及转场窗口用的 `MiniToolContainerGl` 和它的渲染速率 `render_pixels_per_second`);各操作的 `precheck_seconds`;计划视频工具的 `executions`(规格、预检秒数下限、`max_outputs`、`max_outputs_per_job`;去背景、擦除、外扩的 `model`(模型名,擦除另有帧率上限 `max_grid_fps` 与异步拒绝码 `async_rejection`,外扩另有窗口秒数、重叠秒数与模型帧率),去背景的输入准备 `preparation`,擦除的 `matte`,外扩的 `max_duration_seconds` 与 `max_target_side`,对口型的 `models`(模型名与人脸裁切边长 `crop_size`)、跟踪模型 `tracking.model`、`max_people`、`max_dialogues` 与脸部边缘羽化 `face_feather`,转场的窗口容器类 `window_container_class`);视频 mini-tool 模型调用在我们的 key 上走的上游 `model_upstream`;分块编码 `encoding`(块占比、并行块数、重试、实测编解码速率、倒放跟踪片段的解码帧缓冲 `reverse_buffer_bytes`、原始解码帧可占实例磁盘的份额 `raw_disk_share`);计划作业读回探测输出、分析输出和 stderr 尾部的字节上限 `plan_limits`;视频呈现准备 `presentation`(策略版本、帧率上限、源与打包与编辑文件的大小上限、播放与编辑编码);交付发现 `delivery`;费用查询的租约与重试 `settlement`;`quote_debounce_ms`;冻结的分析档 `analyses`(人物识别 `people`、场景切点 `scene_cuts`、跟踪遮罩 `tracked_mask`)。没有键设任务时限。加载器 `packages/core/src/config/mini-tools.ts` |
| `config/collab.yaml` | Hocuspocus debounce, throttling and document size limits. Per-document writable connection capacity comes from the current Studio admin membership reading; socket document capacity comes from `MAX_SPACES_PER_PROJECT` + 1 in `packages/collab/src/infra/socket-ceilings.ts`. |
| `config/credits.yaml` | **不随仓库分发**(见本表下方那条),`trial_grant.credits`:新账号建成个人 Studio 那一刻发多少体验积分;只在计费打开的部署发,**零是真值零**不是哨兵。加载器 `packages/server/src/config/credits.ts` |
| `config/commerce.yaml` | 跟收款服务往来的时限与节奏:转发用户请求的超时 `call_timeout_ms` 与页面等着的读 `quick_call_timeout_ms`、会员面板价格缓存 `catalog_cache_seconds`、发件箱中继的间隔、每轮条数、单次投递超时、最多尝试次数与退避上下限、每日积分包镜像对账的时刻与回看天数。只在卖东西的部署(`COMMERCE_API_URL` 非空)读,server 启动时预检。加载器 `packages/core/src/config/commerce.ts` |
| `config/membership.yaml` | Limits for `base`, `pro`, `team` and `self_hosted`, the registration default tier and `stale_after_days` for ordinary subscription grace. Counts use non-negative integers and `count >= limit`, except `running_tasks_per_user`, which is at least 1; large values remain ordinary limits. Core membership reads combine configured limits with negotiated enterprise records and subscription facts. Loader: `packages/core/src/config/membership.ts`. |
| `config/auth.yaml` | 启用邮件时注册验证码的三个旋钮:有效期 `ttl_seconds`、每个码最多比对几次 `max_attempts_per_code`、同一邮箱两次发码的最短间隔 `resend_cooldown_seconds`。加载器 `packages/server/src/config/auth.ts` |
| `config/legal.yaml` | 当前生效的使用条款版本 `terms_version`。登录和注册两张卡片底部那行条款小字之下建的每个新账号,在 `users` 上记下这个版本和建号时刻(`terms_version` / `terms_accepted_at`;migration 0089 之前建的账号两列为空)。breatic.ai 上的条款改版时改它。加载器 `packages/server/src/config/legal.ts` |
| `config/rate-limits.yaml` | 各动作的限流次数与窗口(Redis 滑动窗口)。加载器 `packages/core/src/config/rate-limits.ts`(产品经 `packages/server/src/config/rate-limits.ts` 读自己的 `config/`),中间件 `rateLimitFor(action, keyBy)` / `rateLimitForAll(specs)`(core 的 `createRateLimiting`,产品在 `packages/server/src/middleware/rate-limit.ts` 接上自己的 Redis 与日志);**key 维度(IP、IP+邮箱、user、user 加一个路由参数(`upload-complete` 按上传 id,每个上传一个桶),还是连接地址)按 action 写死在代码里**,只有次数进 yaml。IP 取法同 collab,是 core 的 `decideClientIdentity`:本机回环不计数,非回环取我们 nginx 写的 `X-Real-IP`(IPv6 归并到 /64),都没有就答 403。一个请求的几道额度一次判定(一段 Lua 脚本),任一道满了就哪道都不写。内部接口的 `internal-api` 按连接地址计,Redis 出错时拒绝(503)|
| `config/idempotency.yaml` | 按下只执行一次的那十五个请求:`running_lease_ms` 是「执行中」记录在没人续约时活多久,服务端每过三分之一续一次。执行完的答复保留多久是跟浏览器的契约,在 `@breatic/shared` 的 `IDEMPOTENCY_RETENTION_SECONDS`。加载器 `packages/core/src/config/idempotency.ts`(产品经 `packages/server/src/config/idempotency.ts` 读) |
| `config/storage.yaml` | 浏览器上传:上传大小上限、客户端的重试次数与退避基数、分片发送的空闲时限;画布批量下载每个 zip 的大小上限(`download.archive_part_bytes`,经 `GET /assets/upload-config` 带给浏览器);ingest Worker 的分片大小、票据有效期、转正图的 JPEG 质量。分片大小低于 R2 的 5 MiB 下限时加载就报错。任务链上的等待不在这里设时限,一律取任务自己的截止时刻。加载器 `packages/core/src/config/storage.ts` |
| `config/secrets.yaml` | 运行时才有的密钥按值登记给遮挡器时,每类在一个进程里留多少个:打开过的账号 key、桌面交接码、旧格式 token(见 [Secret redaction](#secret-redaction))。加载器 `packages/core/src/config/secrets.ts` |
| `config/studio-page.yaml` | Studio 页唯一那个轮询(`GET /studio-page/poll`)的间隔 `poll_interval_ms`,每次答复以 `nextPollMs` 带给页面。加载器 `packages/core/src/config/studio-page.ts` |
| `config/limits.yaml` | Pagination, canvas reference-pool size, response deadlines and other business controls, loaded by `packages/server/src/config/limits.ts`. Studio and Project member capacities come from the current Studio admin membership reading, using configured or negotiated limits. |
| `config/models/<模态>/models.yaml` · `config/models/modes.yaml` | AI 模型目录(按模态分目录):`models.yaml` 列这个模态的全部模型和我们自己的参数(名字、取值、默认值、上下限);`modes.yaml` 是模式的名字与说明。字段说明写在各文件表头 |
| `config/provider/` | 模型调用层的配置,由 `@breatic/provider` 读:`upstreams.yaml` 是每家上游的种类、地址、key 的变量名(`key_env`)、并发与充值手续费系数(`top_up_fee`,用我们 key 的调用按它乘进比价和花费,用户自己的 key 不乘),`exclusive` 标出我们的 gateway(配了它的 key,用部署 key 的调用全走它,它的媒体绑定由 `media/` 生成),`price_refresh_ms` 是重读它公布价格的间隔;`llm.yaml` 是文本模型的路由、厂商 id 与直连价格;`media/<模态>.yaml` 是每个媒体模型在各家上游的绑定(模型 id、按开关换的上游模型、我们的参数写成哪个字段、计价契约、额外步骤)和厂商自己的输入限制;`routing.yaml` 不随仓库分发,部署方按模型改权重,仓里是 `.template`。字段说明写在各文件表头 |
| `config/voice-samples.json` | 音色样音的固定公开地址 `base_url`(所有部署都从这里播,`sample_key` 是它下面的路径;读取方是 domain 的 `voice-sample-config.ts`)、每种语言念的那句话,以及个别模型要多带的参数。目录新增音色时,维护样音的人用指向这个地址的存储设置跑一次 `pnpm voice-samples`(`packages/worker/src/voice-samples.ts`),把 `config/models/tts/models.yaml` 里 `sample_key` 点名、这个地址还没有的样音生成上去;`config/models/video/models.yaml` 里 `camera_commands` 的 `sample_key` 点名的运镜指令预览片段也由这一步生成,用模型的文生视频端点拍同一个场景,再转码成 640 宽、无音轨、`moov` 在文件头的 mp4 |

**`config/credits.yaml` 不随仓库分发** —— 它写的是给新账号送多少积分。仓里跟着的是 `config/credits.yaml.template`(赠送 0),照着填自己的,赠送可以是 0。**没有 Orime, Inc. 的书面授权,实例只能运行在自部署模式,`COMMERCE_API_URL` 留空,不得出售积分或会员(LICENSE 第 10、11 条)**。**`CHARGING_ENABLED=true` 时 server 启动预检它,读不出来就退出**。价格和 Stripe 对象在收款服务那边。读生效档位时要判一条过了付费期的订阅还认不认它的档,用的 `stale_after_days` 在 `config/membership.yaml` 里:档位上限(collab 给文档定可编辑人数也要读)、`/auth/me` 与登录下发的档位、会员面板都走这一步。

### Logging

每个服务独立日志目录,主线程 `pino.multistream` 同步写文件 + 控制台(无 worker 线程),文件名 `{service}.{yyyy-MM-dd}.log`,轮转交给容器 log driver / logrotate:

| Service | Directory | Init |
|---|---|---|
| Server | `logs/server/` | 入口 `initLogger("server")` |
| Worker | `logs/worker/` | 入口显式 `initLogger("worker")` |
| Collab | `logs/collab/` | 入口 `initLogger("collab")`(已收编进 core 统一 logger) |
| Nginx | `logs/nginx/` | logrotate,30 天保留 |

每条日志双时间戳:`timestamp`(ISO 8601)+ `time`(epoch ms)。

### Secret redaction

**我们持有或签发的密钥不以原文出现在任何输出里**:日志、Sentry、存进任务行的失败文字、交给模型的文字、测试和脚本输出。遮挡器是 shared 的 `secret-redaction.ts`(浏览器也能用):`redactText` 处理一段文字,`redactValue` 处理对象(按字段名整值替换,其余文字照 `redactText`),`redactErrorText` / `redactErrorInPlace` 处理错误对象和第三方错误抄进来的参数。各规则报出要换的位置,合并后只换这些字符。

| 认什么 | 怎么认 | 范围 |
|---|---|---|
| 登记过的值 | `registerSecret` 登记原值和这些编码形式:JSON 转义一次和两次、`encodeURIComponent`、RFC 3986、表单编码、WHATWG 查询串编码、标准与 URL-safe base64(值前面去掉 0、1、2 个字节各一份) | 承诺内 |
| 自家 token | `bsess_` / `breset_` / `bshare_` 加 37 位随机加 6 位 CRC-32 校验位(core `mintOwnToken`),见前缀就校验 | 承诺内 |
| 按格式认 | Gitleaks v8.30.1 规则表(`pnpm secret-rules:generate` 从 `packages/shared/vendor/gitleaks/` 生成,正则原样保留,用 re2js 运行)、OpenRouter key、`Bearer`(同一行前 30 个字符内要有 `authorization`)、能解码成 `user:password` 的 `Basic`、网址里的密码 | 额外的一层,认不全;只保证不卡住服务、不改坏普通文字 |

登记:`initCore` 里的 `registerConfiguredSecrets` 登记部署配置里的密钥:变量名的最后一个词(开头或 `_` 之后)是 `KEY`、`TOKEN`、`SECRET`、`CREDENTIAL`(单复数都算)、`PASS`、`PASSWORD` 或 `DSN` 的值,后面可以再跟 `_PREVIOUS`(轮换时留着的旧值);值是 JSON 时,名字以 `KEYS`、`SECRETS`、`TOKENS` 结尾的密钥环里每个字符串都登记,其余 JSON 只登记字段名表明是凭据的字段;每个 `*_URL` 里的密码。运行时才有的密钥经 core 的 `recent-secret-registry` 登记:账号自带 key 在打开时,桌面交接码在签发和兑换时,旧格式的 token 在读到时;每类保留的个数在 `config/secrets.yaml`。

接上遮挡器的出口:core logger(`err` 的序列化、`msg`、其余字段,写出前整行再按登记值扫一遍);后端、ingest、桌面外壳的 Sentry `beforeSend`(shared `eventWithoutSecrets`);BullMQ 处理器抛出的失败(core `redactedProcessor`,`failedReason` 和堆栈进 Redis 之前);worker 存进任务行的失败文字(`stored-failure.ts`);交给模型的工具失败(domain `redacted-errors.ts`)。

### Error monitoring

Sentry 分四个项目:web · 后端(server / worker / collab 共用一个,事件带 `service` 标签区分)· ingest Worker · 桌面客户端外壳(所有品牌共用一个,错误事件带 `brand` 标签)。**DSN 留空就不启动**,自托管实例默认什么都不发。**后端和 ingest 的 DSN 非空但不合法时同样不上报,服务照常运行**,并记一条 error 日志点名 `SENTRY_DSN`(后端 `sentry_dsn_invalid`,ingest `ingest_sentry_dsn_invalid`;判据是 shared 的 `isSentryDsn`)。web 不做这道判断,`VITE_SENTRY_DSN` 填错时只有 SDK 自己在浏览器控制台打一行。**上报的地址只保留到路径**:请求地址和 `Referer` 的 query 与 fragment 一律去掉(shared 的 `requestWithoutQuery`,web 另外处理面包屑),路径里的 id 保留、用来定位出错的那条数据;能单独当凭据用的值不放进路径。

| 端 | DSN | release 从哪来 | 报什么 |
|---|---|---|---|
| web | `VITE_SENTRY_DSN` | `VITE_APP_VERSION` | 未捕获异常 + `ErrorBoundary` + `RouterProvider.onError` + `lazyRoute` 下载失败 + 主动 `captureMessage` |
| 后端三服务 | `SENTRY_DSN`(core env schema) | 镜像里 `/app/build-info.json` 的 `revision` | pino `error` / `fatal` 日志(`pinoIntegration`)+ 未捕获异常;server / worker 遇未处理的 Promise 拒绝先上报再退出(`strict`;SDK 写死忽略 `AbortError` / `AI_NoOutputGeneratedError`,这两类既不上报也不退出),collab 有自己的处理器(`none`) |
| 桌面客户端外壳 | 打包时的 `BREATIC_DESKTOP_SENTRY_DSN`(写进包里;发布打包为空或不合法时打包失败) | 打包时的 `GITHUB_SHA` | 主进程未处理的异常和 Promise 拒绝、主进程与网页进程的原生崩溃、主进程 `logger.error`(pino 集成)、每次启动一条会话记录;网络和证书类加载失败、更新源连不上只记 `warn`。窗口里的网页照旧由 web 自己上报 |
| ingest | `wrangler.toml` 的 `SENTRY_DSN` | 部署时 `--var SENTRY_RELEASE:<commit>` | `src/error-monitoring.ts` 的 `noteFailure` 一个出口,用户自己的输入造成的失败只写日志 |

web 的 `AppRouter` 经 `RouterProvider.onError` 将路由捕获的异常交给 `captureException`，包括组件渲染以及未在加载函数中处理的懒加载异常。React Router 内层边界会先接住这些异常并显示错误页，外层 `Sentry.ErrorBoundary` 收不到；外层边界继续负责路由之外的组件异常。回调只传原异常，不额外附带 location、路由参数或 loader 数据，仍走现有 SDK 初始化与隐私过滤。没有配置 DSN 时不发送事件。路由最外层的 `RouteErrorPage` 显示当前语言的恢复页，提供整页重新加载和返回首页；它只显示与当前原异常匹配的事件编号，不再次捕获。应用外层 `AppErrorBoundary` 复用同一恢复页。事件用 `error_boundary` 标签区分 `route` / `application`，不附加表单或凭据。没有配置 SDK 时隐藏事件编号。边界处理的是渲染/Effect 故障，不能修复任意事件回调、异步任务或尚未加载的 JavaScript 模块。

`lazyRoute` 自己捕获的页面模块下载失败不会交给 `RouterProvider.onError`，由捕获点主动上报原始异常。每个页面在当前 document 生命周期内只上报首次失败，预加载和渲染共用去重标记；不同页面独立计数。`error_boundary=route-chunk`、`chunk_stage=preload/render`、`chunk_surface=editing/ordinary` 标明捕获来源，不附加路由参数、表单或 URL 查询信息。带此来源标签的 Firefox `NetworkError when attempting to fetch resource` 不再作为泛化网络噪声过滤，仍经过请求地址和面包屑隐私处理；其他浏览器噪声过滤不变。只增加可观测性：编辑页面仍显示原来的下载失败提示，非编辑页面仍保留加载画面，不自动刷新；没有配置 DSN 时不发送事件。

协作连接的失败经 `data/yjs/collab-failure-report.ts` 的 `reportCollabFailure` 上报（`console.error` 加 `captureMessage`，标签 `area=collab`、`kind`）。**断线按连接报，不按文档报**：一个标签页的所有文档共用一条 WebSocket，`collab-socket.tsx` 在这条共享连接上监听 `close`，连上过之后断开才报一条（重连期间失败的连接尝试不报），带关闭码、服务端给的 reason（例如 Hocuspocus 超时断开时的 `Connection Timeout`）和当时挂着的文档数，level 是 warning；各文档的 `useSocket` 收到同一个 close 只更新自己的状态。**认证失败按文档报**（level error），带文档名和 reason。

后端镜像的三个服务（server / worker / collab）和它们 `package.json` 的 `dependencies` 里列出的每个工作区库包（现为 core / domain / provider / shared）构建时生成 source map，在 `pnpm deploy` 之前由锁定版本的 Sentry CLI 注入 Debug ID。构建不上传、不需要令牌；`.map` 随镜像保留，部署仓从已经固定摘要的镜像提取并上传，不能重建一套映射来配旧镜像。`scripts/backend-sourcemaps.mjs` 从这三个服务的 `package.json` 读出库包名单，检查所有 JS 与 map 的 Debug ID，并在镜像 CI 检查生产 node_modules 中的工作区包与注入后的原始产物逐字节一致。镜像不公开提供静态文件，`.map` 不经 HTTP 提供。

各端共用 `@breatic/shared` 的 `error-monitoring.ts`:release **只认 40 位小写 commit**,别的值(含 `unknown`)不设 release;environment 只用 `production` / `staging` / `development`(后端由 `ENV` 映射:`prod` → `production`,`dev` → `development`);`dataCollection` 是同一个收紧基线(不收用户信息、cookie、请求体、URL query、标识性请求头)。**用户只附 `id`**(server 的 `requireAuth`、web 的 current-user store)。不开 tracing / replay / profiling。

后端三个入口在 `bootstrap-config` 之后、`initLogger` 之前 `initSentry()`;**退出一律经各自的 `exitProcess(code)`**:先 `Sentry.flush(2000)` 再 `process.exit`,否则进程退出前那条 fatal 发不出去。入口文件里不出现 `process.exit(`,`entry-exits.test.ts` 钉住。

### Shared HTTP transport

`packages/shared/src/http/` —— 一份带重试的 HTTP 传输,**前后端共用**。走不走它只看一条:**打给谁**。打我们自己后端的(前端全站 API)继续走 web 的 axios 单例(`packages/web/src/data/api/request.ts`);打**外部**的(云存储 / vendor API / 任意网址)走这一层,前后端一致。

传输层本身对外三个符号:`httpRequest` · `HttpRetryError` · `MAX_TIMER_MS`(前两个是它做的事,第三个是 `timeoutMs` 的上界 —— 让按配置算截止时间的调用方能在加载时判定会不会超范围,而不是等到有人用的时候才发现)。它做八件事、没有第九件:发请求 · 判断该不该重试 · 等多久 · 最多三次 · 交出响应或抛异常 · 调用期间在调用方信号上至多挂一个监听、事后不持有任何东西 · 调用方中止时停下 · 带 `idleTimeoutMs` 的字节体在没有字节流动时中止。**同一个目录里另有读 body 那组**(`readWithin` / `readBytesWithin` / `BodyTooLarge` / `EmptyBody` / `reasonOf`):传输层管到响应头就交出去,按大小定读 body 的预算是调用方的事,所以它不在上面那八件里。**八件事逐条、调用方要声明什么、为什么写死那两个数,全在 [shared 的规则](../packages/shared/AGENTS.md#http-transport)**,这里不复制(两处维护必失同步)。

| 项 | 内容 |
|---|---|
| 为什么在 `shared` 不在 `core` | 浏览器上传要用,所以必须浏览器安全(零 `node:*`)|
| 调用方要声明 | `replaySafe`(重发这个请求会不会产生第二次副作用,只有调用方知道)· `timeoutMs`(可选,默认 300 秒;一个有限数,1 到 2147483647 毫秒之间,小数照收)|
| 例外:`@breatic/provider` | provider 是路由转发层,要能整个搬出本仓库,所以不用这份传输,自带 `packages/provider/src/http/request.ts`;它是 `breatic/no-naked-fetch` 在 shared 之外唯一豁免的文件。重试与退避的规则与这里对齐 |
| 写死不给配 | 最多三次投递 + 退避基数 —— 这两个这一层自己答得出来。原先 worker 和浏览器各配一份,已漂移成两种含义(`http_max_retries: 3` 是四次投递,`client_max_attempts: 3` 是三次)|
| 接入进度 | **第 1 批已接:worker 的全部直连 HTTP vendor 调用走 `httpRequest`**(litellm 经 AI SDK 模型封装发 vendor 请求、不在其列),任务链上的调用一律经 shared 的 `untilDeadline` 把任务截止信号和剩余时间一起交给传输层。**素材下载**:worker 和 core 都不在本地下载媒体 —— 视频类 mini-tool 在 ingest Worker 起的容器里跑,容器经 Worker 读源对象。**第 3 批已接:浏览器上传的分片**——经 `sendBytesToIngest` 走 `httpRequest`(`replaySafe: true`),字节停止流动超过 `upload_idle_timeout_seconds` 才断开重发;**预签名不动**,它打的是我们自己的后端、继续走 web 的 axios 单例。判据是「这是不是我们按自己约定发的 API 调用」而**不是**「这个网址指向谁」——同一个 PUT 打到哪台机器由配置决定,浏览器只拿到一个字符串、分辨不出。顺带删掉 `assetsApi.putFile`(第二个裸 `fetch`,已无生产调用方)。**第 4 批已接:agent 的联网工具**——`web_search` 此前裸 `fetch`、零重试,一次网络抖动就是一次工具失败(整条线的起因);它声明 `replaySafe: true`(纯读),原有 10 秒原样搬进 `timeoutMs`。**两个语义变化**:`timeoutMs` 管一次投递不管一跳(一跳可能被投递多次、各拿全额,所以它不再是一跳的上界);读响应正文不再受它管 —— 传输层交出响应前就把定时器清了。**这第二条后来由 PR-3 批③ 收口**:传输层加了可选的 `signal`,而合成进那次请求的信号在响应交出之后仍然连着它的 body,所以调用方说不要了、正在进行的读取跟着停(实测:对着发完响应头就装死的服务器,信号触发后 3 毫秒 `res.text()` 被拒);这条写进了 `packages/shared/AGENTS.md#cancellation-reaches-the-returned-body` 当承诺。**正文读多久仍归工具自己**:平台那个 body 超时量的是不活动,一个持续慢喂的发送方永远不触发它(实测:每 300ms 吐一个字符的正文,对着 500ms 的预算跑了 20776ms),所以 `web_search` 用 `pipeTo` 配自己的 `AbortSignal.timeout` 读,取的是同一个配置值;第 7 条那条承诺是它用来把「调用方停止」跟「预算到期」分开的。时长同批进了 `config/agent.yaml`。**第 5 批已接(收尾):`breatic/no-naked-fetch` 守卫**——全仓非测试代码的裸 `fetch` 此时只剩传输层自己那一处,这条规则把它钉死。规则按**作用域解析**判「这个名字指向平台的那个 `fetch` 吗」,不按调用形状匹配。判据只有一条:**解析到平台的 `fetch`,而且在值位置**。所以「不调用只传递」的写法(赋给变量、当简写属性、当实参)一样抓 —— 那正是裸 `fetch` 溜进第三方客户端的真实路径;三个载体(`globalThis` / `window` / `self`)的点号和计算成员两种拼法一样抓。**不抓两类**:局部同名参数(它压根不是那个 `fetch`,这是「问名字指向谁」而不是「看这行长什么样」才免费得到的),以及纯类型位置(`typeof fetch` 编译后就没了、发不出请求)。类型位置的判据是**标识符的语法父节点**,五个节点类型整份抄 ESLint 自己的 `no-restricted-globals` —— 作用域分析在这儿帮不上忙,实测 `typeof fetch` 的引用一样报 `isValueReference === true`,跟真调用没区别。**具体几种写法不写在文档里** —— 规则测试文件的用例列表就是那份清单,写个数字进文档只会过期(实际过期过两次)。**两处声明**——根配置管 web 以外的各个包,`packages/web/eslint.config.mts` 管 web,因为从 web 启动的 ESLint 根本不读根配置(`no-yjs-documents-outside-repo` 和 `schema-timestamps` 就这么在 web 里静默失效过)。同批删掉三个没有消费方的配置键(`http_max_retries` / `http_retry_base_delay` / `download.*`),并把 core 那份逐字节相同的退避副本折进 `shared/backoff.ts`(core 只留 BullMQ 那个 1 起头到 0 起头的转换)。至此五批接入完成。一批出问题不牵连别批,这正是它跟前一版(一次做完 7456 行,已关)的区别 |

### Run

用户安装与运行见 [个人 / 局域网部署](../self-host/LOCAL-CN.md)；源码调试见 [开发环境](../self-host/DEVELOPMENT-CN.md)。部署使用正式 Cloudflare Ingest 地址，本地 `8787` 仅用于调试。

```bash
# 本地:首次复制 .env.dev → .env,docker 起 PG+Redis,pnpm db:migrate;之后 pnpm dev
# Docker 全量:复制 .env.docker → .env,改域名/密钥,docker compose up -d
pnpm dev              # turbo 跑全部服务(自动先 build shared/core,再 watch server/worker/collab)
pnpm db:migrate       # 拉新 migration 后跑
pnpm db:journal-add <tag>  # 手写完 NNNN_name.sql 后加 journal 条目,`when` 由它取时钟
pnpm db:journal-repair    # 拉到迁移时间戳修正后每个库跑一次(先看报告,再 --apply)
pnpm test / typecheck / lint
```

启动时先 `checkInfraReady()` 验证 PG/Redis 可达;连不上立即退出(避免无声挂死)。Migration 是独立步骤,不绑在 dev 启动里;迁移命令跑完迁移后按 `COLLAB_DATABASE_URL` 建或更新 collab 的登录账号并授 `collab_writer`(`ensureCollabLogin`,密码只以 SCRAM 校验值发给库),再确认两条连接串连到同一个库。

## 产品镜像发布

Product-tag CI builds and tests backend/web on native AMD64 and ARM64 runners, and the five Ingest containers on AMD64 only: `breatic` (Server / Worker / Collab), `breatic-web` (self-host web), `breatic-ingest-media`, `breatic-ingest-web-reader`, `breatic-ingest-web-animation`, `breatic-ingest-web-animation-render` and `breatic-ingest-gl` (the media image plus the transition renderer, for `MiniToolContainerGl`). Tag builds push untagged content and test those exact digests before publication. After all nine builds pass, backend/web receive multi-platform indexes; each Ingest image retains its tested single-platform manifest. Schema 2 declares `imagePlatforms` per image and pins `images.ingestMedia`, `images.ingestWebReader`, `images.ingestWebAnimation`, `images.ingestWebAnimationRender` and `images.ingestGl` in the completed Release. All images contain build identity and OCI version/revision labels. The Ingest image smoke scripts exercise media processing (the GL image also checks that its renderer and Xvfb are present), local HTML/PDF reads, an offline fixed animation composition with Chromium, the shipped runtime, fonts and harness profile (no animation model call is made), and the render image's producer, headless shell and FFmpeg (no render job is submitted). PR/main builds only check. The deployment repository compiles Worker JavaScript from the same commit and bundles the exact Ingest image digests; production publication imports them into Cloudflare without rebuilding. See [versioned releases](../self-host/RELEASE.md).

## Frontend

`packages/web/` — breatic 的 React 前端 app,跑在浏览器里(后端架构见上面的 [Backend](#backend) 部分)。

> **约束 vs. 细节**:`web` 要满足的约束(TS strict / 零 `any` 在[仓库根规则](../AGENTS.md#typescript-strictness),`app → pages → spaces → features → stores → data → ui` 单向分层在 [web 的规则](../packages/web/AGENTS.md#package-boundary),关键路径 + invariant 测试、a11y、i18n〔ICU〕、设计 token 严格在 [web 的规则](../packages/web/AGENTS.md#production-standards))是 mandate;本部分写这些约束**怎么落地**(命名 / 节点模型 / token 桥接 / shadcn vendor 边界 / 各类 trap)。

### Status


### Tech stack (frontend)

| 层 | 技术 |
|---|---|
| 框架 | React 19 + TypeScript 5.6 |
| 构建 | Vite 7 |
| UI 原语 | shadcn/ui(Radix + Tailwind) |
| 样式 | Tailwind CSS 3.4 + CSS 变量(浅色 / 深色经 `data-theme` 切换) |
| 状态 | Zustand 5 + immer |
| 协作 | Yjs 13 + @hocuspocus/provider 4(同步优先,无离线模式) |
| 画布 | @xyflow/react 12 |
| 富文本编辑器 | **BlockNote**(document space 的正文)+ **TipTap 3**(画布上的文本节点正文和生成 prompt)。两者共底:BlockNote 建在 ProseMirror 上,块不互相嵌套 —— 文档是 `blockGroup > blockContainer > blockContent` 三层,缩进另开一个组。document 正文在这个形状上把引用和标题序号做成了块的属性(库自带的是一个 `quote` 块类型,我们剔掉它、改挂 `quoted`;`numbered` / `number` 同样是我们加的)。document 快照的预览和对比用 BlockNote 0.56 自带的版本控制器(`createVersioning`)和差异渲染(`DiffVersioningExtension`),装在一个单独的只读预览编辑器上(`spaces/document/document-version-view.ts`);差异渲染依赖的 `@y/y` 14 和 `@y/prosemirror` 与正文协作用的 `yjs` 13 并存，只在快照面板第一次打开时加载(`verify-chunks.mjs` 检查) |
| 音频 / 视频 | 原生 `<audio>` 与 canonical 视频的统一 `MediaPlayer` 控件；视频按 owned descriptor 使用原生 `<video>` 或 `video-animation-player` 1.0.5 的透明 surface；剪切面板的音频波形带子用 wavesurfer.js(BSD-3-Clause)只画不播 |
| 3D | Three.js r173 with native OrbitControls and TransformControls; models load through its GLTFLoader with DRACOLoader, KTX2Loader and MeshoptDecoder, ZIP packages through its bundled fflate, and declared texture sizes through image-dimensions; the licences of the decoders, the built-in figure and the pose bone-name map are in `packages/web/public/model-import-third-party-licences.txt` |
| 数据请求 | Axios + @microsoft/fetch-event-source(SSE)+ React Query |
| i18n | `intl-messageformat`(ICU)经 shared 的 `t()` + `useTranslation` hook(en / zh-CN / zh-TW / ja / ko);**web 只下载英文和用户当前那一种语言的文案**:en 静态打进入口,作为缺键时的回退;zh-CN / zh-TW / ja / ko 各是一个 `locale-<code>` 分块(`locale-bootstrap.ts`),启动时等当前语言那一份下载完再渲染,切到没下载过的语言时再下载;`tInEveryLocale` 要在每种语言里读的键(`EVERY_LOCALE_KEYS`)由构建期常量 `__EVERY_LOCALE_MESSAGES__` 带上五种写法;`verify-chunks.mjs` 检查英文在入口、其余语言不在入口,预算按入口加最大的一份语言算。模板风格文字(`locales/template-styles/<code>.json`)每种语言一个 `template-styles-<code>` 分块,打开模板菜单、套用带风格的模板、提示词里有风格段要显示小图的名字时才由 `template-style-messages.ts` 下载,切换界面语言后按新语言再下载,经 shared 的 `mergeLocaleMessages` 合进已注册的那种语言;server、worker 和 collab 启动时由 `loadLocales` 一并合入;`verify-chunks.mjs` 检查这些分块不在入口闭包。8 产品名词 + 角色名走「不翻译表」全语言英文,见 [web 的规则](../packages/web/AGENTS.md#product-terms-are-never-translated)。**每条文案必须活在命名空间里**——`locales/*.json` 顶层只许放命名空间对象,不许直接放文案(共用的进 `common`,其余进各功能自己的命名空间);**调用点同样如此**,`t('cancel')` 这种无点 id 一律当场报错。两侧都由 repo-lint 的 `i18n-keys-namespaced` CI 强制。理由是死键守卫 `i18n-no-dead-keys` 靠「在源码里找这个 key 的点分全名」判断有没有人用,**无点的 id 没有形状可找**:放宽成裸词匹配会让 `cancel` / `loading` 这类普通英文词满仓命中(`z.enum(["confirm","cancel"])` / `phase === 'loading'`)、守卫等于作废。**调用点那一半也在**,少了它源码写了无点 id 三个守卫全都不响——catalog 装不下它、死键守卫方向相反碰不到它、缺失文案守卫的形状认不出它,于是用户屏幕上直接显示 `cancel` 这串字。**判在形状上、不绕道查 catalog**:查不到虽然也能得出「错了」,但报错信息会指向 catalog(读的人会去 catalog 里加一条,而那条加不进去),而且那条推导依赖「catalog 里绝不会有无点 id」这个由另一个守卫维持的前提,那个守卫一改这里就静默失效。**「key 长什么样」在 `repo-lint/src/message-keys.ts` 一处定义**:`KEY_SEGMENT` 给段的形状(**允许数字开头** —— `canvas.nodePlaceholder.3d` 五个 catalog 都有却没有任何守卫看得见它),`spelledOutKeys()` 给「怎么在源码里找出一个文案调用、取出括号里的 id」,命名空间守卫和缺失文案守卫共用它、各自套自己的规则。**反方向的守卫是 `i18n-no-missing-keys`**:死键守卫问「catalog 里的文案有没有人读」,它问「源码点名的文案 catalog 答不答得上来」——两个方向都会坏,`t("server.error.notFound")` 这类拼错的 id 由它接住(catalog 里写的是 `not_found`)。它只认「整个参数就是写全的 id」这一种写法,拼接和变量传参一律看不见,边界写在它自己的 docstring 里。**那个边界之外的一类由测试守**:有些函数把文案键当**返回值**交给调用方、自己不调 `t()`(会话列表和活动面板各有一份 `relativeTime`,活动面板还有 `entryMessage`),这种键永远不出现在 `t("字面量")` 里、三个守卫全看不见 —— `chat.relative.isoDate` 就是这么带着「五个 catalog 都没有」发出去的。补法是 `packages/web/src/test-utils/i18n-keys.ts` 的 `expectEveryLocaleRenders`:走遍每条分支,**逐本 catalog 问两个问题** —— 键在不在(直接问 catalog,**不经过 `t()`**,因为 `resolveMessage` 找不到当前语言就回退 en、一本目录缺键会渲染成英文而看不出来),以及带参数的能不能渲染出来(经过 `t()`,因为占位符被改名会从组件渲染里抛出去)。catalog 列表来自 `test-utils/locale-catalogs.ts`,`vitest.setup.ts` 循环它注册 —— 此前那里手写四门语言漏了 `ko`,于是任何在韩文下渲染的测试都拿英文回退、绿得没有意义 |
| 路由 | React Router 7 |
| 测试 | Vitest + Playwright + @testing-library + fast-check |
| 监控 | Sentry(`@sentry/react` 11;见 [Error monitoring](#error-monitoring)) |

### Scene document format and commands

`packages/shared/src/scene.ts` defines the plain scene values and their runtime
schemas. Positions are finite Y-up metre tuples, rotations are normalized XYZW
quaternions, and per-axis scales are positive. A record's model is a built-in model,
a registered asset by its address with its MIME type and size, a camera, or a directional, point or spot light. `scene-version.ts` initializes version 2 when
both validated scene roots are empty; existing content, including unknown or
missing version metadata, is retained. Its `getSceneRootMap` validates the root
structure for initialization, projection and recovery checks. Yjs retains sequence
content when a decoded root acquires its Map constructor, so the shared check
rejects that content while preserving its encoded bytes.

The document has a `scene` root Map with `formatVersion` and the ambient light's
`ambientColor` and `ambientIntensity`, and an `objects` root Map keyed by object
UUID. Each object record is a Map of six plain current values: `name`, `model`,
`position`, `rotation`, `scale` and `locked`, plus one flat `pose.` key per posed
bone when the object has a pose (see the poses paragraph below) and one flat
`look.<part>.<field>` key per changed appearance field (see the appearance
paragraph below). A camera or light also carries its `number`, keeps a unit scale
and has no pose or look; a camera adds
`focalLength`, `frame` and `freeRatio`, and a light `color`, `intensity`,
`castShadow` and, for a spotlight, `angle`. An edit overwrites the
changed fields and skips values that are already current; deletion removes the
record. Yjs merges consecutive overwrites of one field by one client, so such edits
do not grow the stored document, while edits that switch fields or objects leave
about 9 bytes per written field. The collab copy has no UndoManager and collects
deleted content. A key left empty by a concurrent write followed by its writer's
undo reads as its default (origin, identity rotation, unit scale, unlocked; as the
name the built-in model id, `Model` for an asset, `Camera` or `Light`; for a camera
a 35 mm lens and a 16:9 frame, for a light white, its type's initial intensity,
shadow on and, for a spotlight, 30 degrees); a non-map record, a missing or invalid
model, a camera or light without a number, a value that fails its schema or a key
its kind does not carry makes a record invalid.

`packages/web/src/data/yjs/scene-document.ts` projects valid objects while
retaining invalid records and reporting their errors. Command planning checks the
whole target set, format, values, caller permission and manual locks before any
write. Duplication creates an independent identity from committed values and
unlocks the copy. Only `formatVersion` 2 is read and written; a document with a
lower version shows `spaces.threeD.unsupportedOld` with no editing chrome, and a
higher version shows `spaces.threeD.unsupported` with a reload button. Neither is
read, migrated or written. Collab writes the version into new documents, so collab
is deployed no later than web.

Each complete command, including record creation, runs in one transaction using
the caller's local origin. Personal history tracks that origin and reuses the
existing UndoManager cleanup adapter. Undo follows Yjs selective undo: it restores
the value a local write replaced unless another member wrote that field after the
last local write, and undoing a delete restores the whole record. When another
member's later write or delete voids the top local undo item, one undo reverts the
next earlier local item, which can be on another object; same-object concurrent
edits and this case are out of scope, as in canvas. The document host supplies
current write permission and owns the history lifetime.

The `3d` Space uses `project-<projectId>/3d-<spaceId>` as its content document
name. The shared Space enum drives creation validation, name parsing, content
initialization and the content variants handled by Space RPC. The server reads
scene controls, the model import budgets and the viewfinder capture parameters
from `config/scene.yaml` and returns them from `GET /projects/:id/three-d/config`
to any Project Viewer. A placed model stores the address, MIME type
(`model/gltf-binary` or `application/zip`) and registered size of the task
row's `modelFile`; the loader picks GLB or model package by that type and
checks the size against the import cap before fetching.

`OpenSpace` holds `SceneConnectionLifetime` outside its hidden Activity body.
It acquires the same named-document provider used by the other Space types.
`scene-session.ts` caches personal selection, gesture drafts and undo by Y.Doc.
Hiding cancels the draft and presence while retaining that session; closing the
Space tab evicts it. Provider release checks document identity so an old cleanup
cannot release a replacement with the same wire name. Account changes destroy
the previous transport before another account connects. Editing waits for the
first synchronization; later disconnects retain the same in-memory Y.Doc and
use normal Yjs reconnection. Scene content has no local recovery cache or export
flow. Only the personal camera position and target use account/Project/Space
scoped browser storage.

Both creation dialogs share `SpaceKindPicker`: Canvas, Document, 3D,
Timeline and Motion. Cards show an icon and name, descriptions in tooltips,
and DEV badges on 3D, Timeline and Motion. The initial 3D Space is named `3D`. The editor lazily
loads its Three.js viewport. Its left rail contains creation controls, the
bottom-center toolbar acts on the selection, and bottom-right controls toggle
one floating Properties, Objects or Tasks panel and the minimap, alongside undo
and redo. Selection changes open Properties; repeated trigger presses and the
panel close action dismiss it. Locking changes the normal header icon without
adding an active background. Annotations remain a development entry; AI
generation opens the generation dialog described with the Tasks panel below.

The left rail's Import model button opens the import dialog.
`model-import-controller.ts` keeps the dialog's input per Y.Doc like the scene
session: hiding the Space keeps it, and closing the Space tab ends it. A selection is loose `.glb` or `.gltf`
files with their resources, a folder, or one `.zip` with no model file beside
it; archiver metadata (`__MACOSX/`, `._*`, `.DS_Store`) is ignored. Several
model files ask for a main file, and Add accompanying files places each added
file at the one missing path ending in its name. The name follows the main file
until the user types one; a new selection clears it.

Each check runs in its own Web Worker. Only glTF 2.0 is read, every URI must
resolve inside the selection, and a required extension outside the GLTFLoader
r173 set, or a required WebP or AVIF format the browser cannot decode, refuses
the model. `model-loaded-resources.ts` derives the textures, images and buffers
GLTFLoader actually loads, for every combination of WebP and AVIF support that
can open the model, so a model one member registers opens for the others. The
preview parses with the viewport's GLTFLoader, Draco, KTX2 and meshopt decoders
and renders once. Original bytes are kept: a self-contained GLB is registered as
is, anything else as a stored ZIP holding `manifest.json`
(`{ "formatVersion": 1, "entryPath": "files/<main file>" }`) and the selected
files under `files/`. Import uploads it with `purpose: "scene_model"`, the
Space id and the model name; the ticket opens a Space-level `node_tasks` row
(`action = 'scene_import'`, no node, the registered asset on the row) and the
dialog closes onto the Tasks panel with that row focused. A dedup hit opens the
row already done. The upload belongs to the page (`scene-uploads.ts`), not the
dialog: it continues while the Space is hidden, holds back closing the Space tab
and asks before leaving the page while its bytes are being sent, and keeps the
File so the uploader can retry a failed row until the page reloads, when re-sending could end differently (a refusal of the file itself, such as full storage, lets the File go).
`SceneUploadProgressPublisher`, mounted by `OpenSpace` outside the hidden body,
shares its whole percent with the Space's other members through the scene
document's awareness (`sceneUploads`), at most once per `progress_publish_ms`.

The Tasks panel (`SceneTaskList.tsx`) reads
`GET /projects/:id/three-d/:spaceId/tasks`, which judges overdue running rows
expired first and answers the rows newest first with the server's clock. Each
change (a row opened, settled, expired on read or removed) writes a new change
version into the 3D Space's own document (`space-tasks-version` on the
task-events stream, as `SPACE_TASKS_TYPES` lists `3d`), and the deadline sweep
does the same when a running row passes its budget; open pages see the version
move through `SpaceTasksWatcher` and read the list again. The panel, the Space
tab's spinner and the count on the Tasks button share that one read
(`useSpaceTasks`); the count includes rows waiting for a running slot. The finish
settles the row with the registered asset and, the one time the asset is
written (also on a row that already expired), appends an `asset:uploaded`
activity naming the model. A done row, or an expired one whose model arrived
later, offers Place in scene: each press loads the model's bounds and creates
one object at the orbit target with its base on the ground; a press whose
viewport goes away before the model loads ends without a message. An editor
removes a failed row or an expired row without a model
(`DELETE …/tasks/:taskId`; a running row or one holding a model answers 409),
and the uploader reports bytes that never reached the edge with
`POST …/tasks/:taskId/failure`. Every path first proves the row is that Space's
own and answers 404 otherwise.

AI generation (`SceneGenerateDialog.tsx`) makes a model from a prompt (Text to
3D) or from one to four views in front, left, back, right order (Image to 3D);
the catalog's `three_d` bucket in `config/models/three_d/models.yaml` holds the
entries, and one front view submits the single-image entry while more views
submit the multi-view one. The settings every entry declares sit above, the
mode's own below; the shared `resolveParams` and `checkParamCombination` decide
what is sent and which value breaks a rule, in the dialog, the estimate, the
route and the Agent's tool alike. `POST /projects/:id/three-d/:spaceId/generations`
runs once per `Idempotency-Key`, holds the estimate through `admitSceneGeneration`, opens a
`generate` row on the Space's task list and queues a `three_d` task that the
worker runs on the catalog path like image and video; the worker settles the
row with the registered model, and the row offers Place in scene and, once an
object from it is in the scene, Locate in scene, which selects every such object
and frames them. An editor's expired row without a model is checked against the
queue first (`POST …/tasks/:taskId/check`): a job still running keeps the row,
one that produced a model lands it. The starter of a failed or modelless
expired row can retry, which reopens the dialog filled from that run. The Agent
proposes a generation with `propose_scene_generation`; its card in the chat
column opens the dialog of the 3D Space in front filled from the proposal, and
the run records `origin` `agent`.

The Rig skeleton switch (`rig_skeleton`, the last common toggle, off by default)
asks for an extra step after generation: each Tripo model's WaveSpeed binding
in `config/provider/media/three_d.yaml` declares an optional `tripo3d/rig` step
(`at: after`, `for_param: rig_skeleton`) run on the generated model with
`spec: vrm`. Provider's `stepRequested` decides, in the estimate and in the
run's plan alike, that the step counts only when the switch is on, and no field
of the generation's own request carries the switch. When an optional step
fails for good, or for any reason on the job's last attempt, provider passes it
over and finishes the run with the generation's model and the notice
`rig_failed`; the worker bills only the steps that produced output, logs what
the given-up step cost, and stores the notice on the task's result; `generationOutcome` reads it from the stored result and
`settle` writes it on the row (`node_tasks.notice`, migration 0123). The task list says under such a row that
a skeleton will be rigged, was rigged, or failed so the model can't be posed.

A model with bones can be posed. A pose is stored on the object record as flat
keys, one per bone: `pose.h:<VRM humanoid bone>` and `pose.t:hips` (the hips'
offset in hip heights) for a humanoid rig, `pose.n:<node name>` for any other;
`gatherScenePose` collects them into own keys, so a malformed key makes the
record invalid. `pose` commands write them (presets and Reset pose replace the
whole pose, a joint drag writes only the bones it changed); `patch` commands
never touch them. `pose-rig.ts` measures each instance at rest, both skinned
bounds included, and maps its bones through `pose-bone-names.ts` (VRM, VRoid,
Mixamo, Unreal and Mannequiny, Character Creator, 3ds Max Biped and the Rigify
torso chain, fingers included); a rig is humanoid only when every required
humanoid bone (`REQUIRED_HUMAN_BONES`) is mapped and hangs under the hips, a
mapped bone outside the hips stays unmapped, and a rig without the required set
has its named bones posed one by one. The
presets in `pose-presets.ts` are VRM rotations tuned on the built-in figure,
GDQuest's Mannequiny (`viewport/assets/figure.glb`, CC-BY, credited in
`THIRD-PARTY.md`). Skinned bounds are recomputed only for a settled pose they
do not yet describe, so a drag in progress, local or a collaborator's, skips
the vertex pass in the viewport and the minimap alike.

The Pose section of Properties offers the presets, an Adjust joints switch and
Reset pose. Joint mode draws a dot on every joint over the model, each rimmed in
the background colour and sized from its rest spacing to the nearest joint, and
puts the rotation rings on the selected one; the object tools show as not
current. A click picks the dot whose centre is nearest the ray, and a press on
another joint's dot selects it before the rings see the press. Escape cancels a
drag, then leaves joint mode, then closes the panel. Every drag (move, rotate,
scale or a joint) reaches collaborators through the scene awareness gesture
while it lasts and writes the document once on release.

A model object's appearance is changed part by part, a part being one of its
glTF materials or `d` for primitives without one. Each changed field of a part
is its own key, `look.<part>.<field>` (colour, roughness, metalness, opacity,
transmission, glow colour and strength, picture, its tiling, offset and
rotation); an absent key means the model's own value, and `gatherSceneLook`
collects the keys into the projection's `look`. `look` commands write one part,
or delete every look key of the object with a null part, and refuse a look that
would hold more than `SCENE_LOOK_MAX_PARTS` parts; `patch` commands never touch
them. A part's picture is the address of a registered PNG, JPEG or WebP image,
or `none`, which turns the model's own picture off. The runtime
(`viewport/scene-look-runtime.ts`) applies the look to each instance's own
materials and gives a triangle mesh without UVs generated ones (`look-uv.ts`).
The scene is a schematic for blocking, cameras and stills, lit by its ambient
hemisphere light, the default key light and the user's lights, with no
environment map. A picture's size is read from its file header (at most
`max_picture_header_bytes`) and kept by address in the page-wide `LookPictureSizes`
(`look-picture-size.ts`, which loads no three.js, so the eager
appearance panel uses it without pulling three.js into the project page); the
lazy viewport decodes pictures into a `LookTextureCache` kept per picture access,
built from the sizes and download the editor hands it; the page has one access, so
every 3D Space on it shares one cache. A picture past
`max_texture_edge` or the device's texture size is scaled down when decoded, and `checkLookTextures` counts each
distinct picture once against the object's `max_texture_bytes` together with
the model's own textures; a picture over the budget is not shown, the part
keeps its own colour and the scene's model notice says so. A picture uploaded from the computer goes up with the ticket
purpose `scene_look`, naming the object, the part and the picture the part
held when the upload started; the browser only sends the bytes. When the
upload is registered (by the worker's `upload-finish` job, or by the server
when the studio already held the bytes at ticket time), that service puts a
`scene-look-picture` event on the task-events stream, collab writes the
picture onto the part through `judgeSceneLookPicture` and announces the
outcome on `scene-look:settled`, and the uploader's page
(`useSceneLookSettlements`, `scene-look-uploads.ts`) ends that part's upload
and says why when the picture was not written. The write runs outside anyone's
undo history, as a canvas upload's result does.

The viewfinder (`SceneViewfinder.tsx`) takes a still of the scene for
generation. Its state lives in the editor (`viewfinder-state.ts`: off,
framing, captured, picking a canvas, sending), so it survives a tab switch,
and each capture gets a session number that a send's result must match before
it changes the state. The frame is kept inside a safe area clear of the chrome
and refitted when that area changes (`viewfinder-geometry.ts`); while it is
open the minimap and the left rail are put away and selecting an object does
not open Properties; opening it closes an open right panel, and closing it
does not reopen the panel (the panel's own buttons still open it while
framing). From Capture until Reframe or close the frame holds the still (an
object URL of the PNG) and the object toolbar is put away. The runtime hands
the editor a capture function: it renders the frame once into a 4-sample sRGB
`WebGLRenderTarget` at the capture size (`capture.long_edge_px` on the long
edge) through `PerspectiveCamera.setViewOffset`, with the grid, transform
handles, outlines and joint dots hidden for that render, reads the pixels back
with `readRenderTargetPixelsAsync` and encodes a PNG. Each destination closes
the viewfinder once the still is handed over: in the tray, written on the
canvas or on the clipboard; the tray and the canvas node show the upload and
how it ends. Add to Agent adds the still to the tray of the conversation on
screen and hands over there, while the tray uploads it as a derived image
(`uploadTrayItem`, shared with the composer). Add to Canvas works whether or
not the canvas tab is open (`place-image-on-canvas.ts`): it acquires the
canvas document, waits up to `capture.canvas_sync_timeout_ms` for its first
sync, writes an empty image node of the still's size beside the nodes already
there and begins its upload mark, and answers then. In the background it waits
for collab to confirm that write (`hasDocUnsyncedEdits` answers for the
document it holds, so a rebuilt or torn-down document reads as gone and marks
the node failed), then uploads into the node through `uploadIntoNode`, the
picker and Retry path `CanvasSpace` uses too, and releases the document once
the bytes are sent. The leave guard holds from the acquire until the upload's
own send. View on the success message goes through the `canvas-reveal` store:
the project page opens that canvas once, and the canvas, once loaded and
holding the node, cancels its queued opening fit, centres on the node and
selects it.

The director console (`SceneDirectorPanel.tsx`) is a right panel over the same
scene document: cameras and lights are scene objects (`model.kind` `camera`
or `light`, numbered per kind), and the ambient light is two values on the
scene map (`ambientColor`, `ambientIntensity`) written by the `environment`
command, all shared by everyone in the Space. The runtime decides which lights
shine and which cast shadows (`viewport/director-lights.ts`): the first
`director.max_lights` (`config/scene.yaml`) by number then id shine, and of
those, the ones whose shadow is on cast up to the shadow slots this device's
GPU allows; the plan comes back to the console, whose rows say why a light is
dark or casts no shadow. Each camera card is a monitor the runtime redraws at
most every `director.monitor_refresh_ms`, only while the card is visible and
something it shows has changed (`viewport/monitor-schedule.ts`). Clicking a
monitor looks through that camera with the viewfinder's frame at the camera's
ratio, and a drag there moves the camera itself (`viewport/scene-pilot.ts`),
written on release or `director.wheel_commit_ms` after the wheel stops. A
slider or colour press previews through the session gesture and writes once,
as one undo step, on release; the gesture's `cancelRevision` names the press,
so a cancel meant for one press never ends a later one. The ambient light has
no session gesture, so the editor holds its press itself. Display-only meshes
(camera and light icons, frustum lines, labels) live on the layers named in
`viewport/scene-layers.ts`, and a multiselect hides its nonuniform scale
handles with an empty layer mask.

The bottom of the stage is one row: the toolbar of the selected objects in
the middle and the bottom-right toolbar, whose last group holds the viewfinder
button (portalled in by `SceneViewfinder`) and the minimap switch. When the two
do not fit side by side, the object toolbar stacks right-aligned above the
other, and the minimap, the right panel's bottom edge and the viewfinder's safe
area rise with it; a still keeps the measure it was framed with, so the frame
does not move when the object toolbar is put away for it.

Opening a registered model checks its registered size, reads at most
`max_artifact_bytes`, unpacks a ZIP in the worker (a manifest, `files/` paths
only, no zip64) and parses it the same way. Texture edges are held to
`max_texture_edge` and, for the images this browser decodes, to the device's
texture size. A KTX2 image must be a Basis Universal (vkFormat 0) 2D texture.
`max_texture_bytes` bounds the cumulative texture upload, computed from the
declarations alone for every browser that can open the model, so every device
reaches the same verdict: one upload per image and per distinct filter and wrap
values (GLTFLoader shares one source per image), RGBA images at 4 bytes per pixel with their mip chain
when the min filter uses one, and KTX2 at its declared levels and 16 bytes per
4x4 block. A device with no compressed texture format decodes KTX2 to RGBA and
can exceed that estimate; colour space is not part of the count, and a cached
texture whose entries name different images counts its largest separately. A
content refusal names its cause, location and any exceeded limit in the dialog
and in the viewport's model failure banner, which offers no Retry; decoder
download, worker and transport failures stay retryable.

`SceneViewportRuntime` owns a native Three.js renderer, camera, OrbitControls,
TransformControls, model resources and the overview. React owns its visible
effect lifetime. The native transform helper renders with the world scene.
`SceneTransformControls173` adapts centre scaling and multiselect handle masks.

Scene name editing follows Canvas node and group renaming: trim and clip a
nonblank draft, commit on Enter or leaving the field, and cancel on Escape.
The scene schema supplies its existing length limit. The shared
`lib/inline-edit-exit.ts` handles composition and held-key exits;
`lib/blur-left.ts` keeps drafts when the browser loses focus or the Space hides.
The inspector submits accepted names through the same scene command owner.
`SceneEditor` owns temporary text, validation and editing state for the name and
nine transform inputs, keyed by object and field. Activity hiding releases the
floating panel while retaining that input state; explicit dismissal, another
panel or overlay, selection changes and editor disposal end the corresponding
input. The panel portals into its scene allocation so Space-tab activation
preserves field focus until Activity hides it. The editor's memory owns this
temporary interface state.

`SceneRightPanel` records permitted outside interactions for each open cycle.
When dismissal hands focus to an external control or another overlay, that
control retains focus. Explicit closure and dismissal without an external focus
target return focus to the connected opener, falling back to the scene canvas.

### Brand home links

The Studio and Project top-left brand links always navigate to `https://breatic.ai/`,
including localhost and LAN deployments. The official website handles language selection.
The URL is defined once in `lib/official-home.ts`; the deployed-host lint rule
permits only this named homepage constant, while API/WS targets remain guarded.
They open a new tab with `target="_blank"` and `rel="noopener noreferrer"`.
The original Studio or Project stays open,
so following the brand link does not interrupt editing or uploads.
The separate return-to-Studio control still navigates to `/studio`.

### Product release notes

The shared Studio and Project Help menu links to the official website's localized
`changelog/` index. The Project update notice links to `changelog/v<releaseVersion>/`
when the deployed `/app-version.json` supplies a stable display version. The target
hash and display version come from one response and are kept in one hook state;
rollback targets retain their own notes. Missing or unsupported display versions
fall back to the localized index. Update detection and tab-session postponement
continue to compare the deployment hash alone. The stale-page refusal probe keeps
its hash-only return contract.

Both entries open a separate tab with `noopener noreferrer` and leave the creative
page open. The homepage repository owns curated multilingual release content and
builds it into static pages; the product does not fetch GitHub releases at runtime.
English uses the bare path and the other supported languages use the site's locale
prefix. Destinations are derived from `OFFICIAL_HOME_URL` by `changelogUrl`.

### Media transport and source changes (#499)

`useMediaPlayer` mirrors the actual audio or owned video element; React does
not own a second playback decision. Video history restoration changes the
canonical source. Its presentation owner releases the previous source, seek
clock and resource, then binds the new native or alpha element to the same
controls. Volume and mute follow the previous actual element; playback stays
paused. Fullscreen uses the display container with the existing controls.
Canonical source URLs remain the download and downstream input; packed media
is display-only. Audio and independent native players retain their element.
The [HTML load algorithm](https://html.spec.whatwg.org/multipage/media.html#media-element-load-algorithm)
resets `paused` without requiring a `pause` event, so `emptied` and `loadstart`
must also synchronize the controls. Switching sources leaves the new resource
paused; the user can play it normally. The player component stays mounted and does not autoplay.

The hook has one state writer (`sync`) reading the current element. Its displayed
transport state is playing or paused; time and decoded duration are snapshots,
while a duration supplied by the node remains authoritative for the scrubber.

| Event | Previously paused | Previously playing |
|---|---|---|
| Toggle | Read native `paused`: play if true, otherwise pause | Same native-state decision |
| Source reset (`emptied`, `loadstart`) | Read current native transport, time and duration | Same; normally paused, time zero, decoded duration unknown |
| `play`, `pause`, `ended` | Read current native transport, not the queued event name | Same |
| Metadata, duration, time or volume event | Synchronize current element values | Same |
| Mount with a `start` state (a full-screen view going on from its source player) | Write time, mute and volume through `writePlayerState` before metadata arrives; stay paused | Same writes, then `play()` in the commit of the click that opened it |
| Play promise rejects | No optimistic state to undo; native events remain authoritative | Same |
| Unmount | Remove all listeners; no further writes | Same |

Current-frame actions read only the owner's actual presented frame and check
source and seek epochs. Missing frame notifications remain unknown; native
`currentTime`, metadata and `seeked` are transport facts rather than presented
frames. Frame counts and sampling use the selected presentation version's
fixed-rate frame grid (its fps and frame count, `frame-grid-time.ts`): the
current frame is the last presented `mediaTime` × fps, rounded, and a jump to
frame i seeks its midpoint (i + 0.5) / fps. All video tools wait for that
presentation version; transient failures offer a
source-bound repair and authoritative refresh, while unsupported content does
not offer Retry. Preview cards seek the panel's native or packed-alpha source
to the selected display interval's midpoint and capture the renderer's actual
surface, retaining alpha rather than capturing opaque packed pixels.

Node and timeline Retry actions share a canonical-source recovery operation on
the existing account query client. Failed preparation repairs the registered
source using its current content hash and one idempotent press identity, then
rereads the exact source query even when its cache is fresh. A repair conflict
rereads source facts and preserves the reported error. Local decoder and graphics
failures only rebuild their presentation resources. Recovery capabilities remain
in UI error objects, separate from the persisted descriptor and wire response.

Invariants: a queued event cannot reinstate an obsolete source's state; a click
uses native state even before React receives the event; switching one node does
not reset another node, volume, or mute. Browser tests must decode actual audio
and video, not mock `play()` or synthesize their load events.

### Frontend development commands

从仓库根目录起服务(api / worker / collab / web,web 跑在 `VITE_DEV_PORT`,默认 :8000)见 [Backend 的 Run](#run)。dev server 的 `/api` `/ws` 代理目标由 `PORT` / `COLLAB_PORT` 推导，浏览器通过web同源入口访问服务。构建与单测经根Turbo准备依赖，Playwright使用web专有脚本：

```bash
pnpm dev                                      # 根目录启动依赖构建及服务监听
pnpm test                                     # 根Turbo执行单测
pnpm --filter @breatic/web test:smoke           # Playwright端到端
pnpm build                                    # 根Turbo构建依赖及web → packages/web/dist/breatic/
```

### Layered architecture

依赖严格向下流动,下层永不 import 上层。**层序到 `ui` 为止**;它下面那四项是底部同级的一组,组内互相 import 不构成方向违规(`lib/format-relative-time.ts` import `@web/i18n` 就是这个形状)。

```
app/        Vite 入口 · 路由 · Provider 编排 · ErrorBoundary
pages/      路由页 + 页面专属子模块(chrome / chat / members / tweaks)
spaces/     Canvas / Document / 3D / Timeline / Motion(web-animation/)内容实现(open enum)
features/   真·跨页模块(credits / membership / notifications / preferences)+ 跨页共用、绑全局 store 的 hook(active-region / exclusive-overlay)
stores/     Zustand store(一文件一 store,互不 import)
data/       I/O 边界(api / yjs / stream / upload)+ 各自的数据类型与转换
ui/         跨 feature 的业务原子(BrandMark、BrandHomeLink、TopBar、StudioAvatar 等)
--- 以下同级,不分先后 ---
components/  我们自己写的共享组件(loading-screen / page-unavailable-screen);`ui/` 子目录是 shadcn 原语(vendor;ESLint 忽略)
theme/      tokens.css(单一 token 源)+ tailwind 扩展
i18n/       locale-bootstrap + useTranslation hook(引擎在 @breatic/shared/i18n)
lib/        工具(cn / format / 存储键 / toast)+ 不 import 上层的 hook
```

**web 没有纯业务逻辑层。** 状态机和权限判定跟着拥有这份状态的 store 或 feature 走;跟 I/O 绑定的类型与转换跟着它的 I/O 走。真要重开一层,在同一个 PR 里同时加它的层序位置和守卫规则。

方向由 `lint:dependency-cruiser` 的 `web-layer-*` 七条规则强制(`.dependency-cruiser.cjs` 的 `webLayerRules()` 从一份层序清单生成)。

### Timeline Space

Timeline 在现有 Project 标签中创建、打开和关闭,使用 `SpaceConnectionContext` 持有的内容 `Y.Doc`。服务端种下 `TimelineDocumentV1`;首次同步后,前端从同一份文档投影轨道、片段和源。文档格式 schema、整数帧和有理数 fps、`initializeTimelineDocument` 和读取函数（`readTimelineContent`、`readTimelineDocument`、`readTimelineSource`）定义在 `@breatic/shared` 的 `timeline/`；半开区间、编辑命令、规划、写入、片段视图和个人撤销会话在 web 的 `data/yjs/timeline-*.ts`。轨道不分种类,只有顺序:最下面一条是主轨,其上按顺序叫「轨道 N」;任何轨道都能放五种片段:视频、图片、音频、文字和网页动画副本,另有本地上传的占位片段。编辑界面支持添加(`add_media`、`add_text` 和网页副本)、移动、换轨、裁剪、分割、复制、删除、改文字(`set_text`,正文和字号)、改音量和静音(`set_audio`,视频和音频片段)和个人撤销;每个网页动画副本有自己的 clip id 和固定的源绑定。页面和播放只读片段视图(`arrangeTimelineClips`,`timeline-arrangement.ts`):读不出来的记录不进读取结果,轨道不在、源不在或源的种类与片段不符的片段(`isPresentableTimelineClip`)不画不播,比源长的片段截到源里有的帧,一帧都放不出的不进视图;同一轨道上重叠的片段按帧取舍,每帧只放开始最晚的那个,开始帧相同时取 id 较小的(`pickTimelineClipAt`)。

素材入口使用现有 Dialog、ScrollArea 和上传链,对话框按种类(视频、图片、音频)切换:Project 素材目录(`GET /projects/:id/assets?kind=video|image|audio`)先核当前 Project 成员权限,再返回 `project_asset_refs` 关联的该种类规范资产及其媒体信息;选中的素材按列表项的地址、名字(显示名,没有时取地址末段文件名,`timelineVideoName`)、类型和媒体信息写成源:视频源存地址、封面、宽高和时长,图片源存地址和宽高,音频源存地址和时长;源在文档里按地址存。视频和音频片段默认放完整个文件,图片和文字片段的初始时长、新文字的字号在 `config/timeline.yaml` 的 `media`。本地文件在确认时读出时长,立即以 `kind: "upload"` 占位片段(上传 id、文件名、种类、时长,放置字段与其他片段相同)写进文档,对话框随即关闭;页面按 Document 待上传媒体块的交接流程只负责把字节交给服务端:开凭证带 `upload_id` 和 `upload_target: "timeline"`,由按文档的 `getTimelineUploads`(`spaces/timeline/timeline-uploads.ts`)持有 File、进度和交接前的失败原因,登记为 Space 前端操作(标签转圈和关闭保护),并经 awareness 的 `uploads` 字段(`lib/upload-claims.ts`,与 Document 的待上传媒体共用)告诉协作者谁在上传。字节交给服务端以后,server 和 worker 在 task-events 流上发 `timeline-upload`(`processing`、带地址和媒体信息的 `completed`、带原因的 `failed`),collab 消费后用 `@breatic/shared` 的 `applyTimelineUpload`(`timeline-upload.ts`)以不进撤销栈的 `TIMELINE_UPLOAD_ORIGIN` 写进占位:`completed` 把这次上传的每个占位按登记出来的种类换成视频、图片或音频片段并写入一个新的源,做不出片段的标成失败;占位已被删就不写,所以同一上传的事件任意顺序、重复到达都落成同一份文档,上传者离开页面后上传照样完成。页面不写结果;占位显示上传中、处理中、失败(可重试时带重试,重试换新的上传 id)或未完成,先看 collab 写在占位上的状态,再看本页记录,最后看协作者的 awareness 声明(`use-timeline-upload-views.ts`);未完成只出现在字节没交给服务端、上传者已离开时。每次添加产生独立 clip id 和源区间;预览直接加载源地址,读取失败时在预览右上角按种类提示该轨文件读取失败并提供重试。不符合当前格式的源读作缺失源,片段不进片段视图。对话框草稿由已有 `createDocScopedCache` 按实际文档在内存持有,文档释放时销毁。协作文档保存已接受的片段和源。

预览按轨道叠放当前帧的全部画面层,每种片段一种元素:视频片段一个 `<video>`、音频片段一个 `<audio>`(都由 `media-layer-controller.ts` 管理),图片一个 `<img>`、文字一个 DOM 块(`TimelineStillLayers.tsx`;正文按文字写入,不当标记解析),每个网页副本一个播放器,界面控件采用项目的 Button 和 Slider。所有图层跟随同一个时钟(`use-timeline-playback.ts`,锚点加 `performance.now()`),全局整数帧经统一源时间换算(含片段速率);视频和音频元素各接一个 Web Audio 增益节点(`createMediaElementSource` → `GainNode`,增益为 `mute ? 0 : min(gain, TIMELINE_MAX_GAIN)`),播放头上的全部视频和音频按各自音量混合。每次检查比较元素时间和时钟应有的源时间:偏差超过 `drift_steer_seconds` 时按 `drift_steer_rate` 微调该元素的播放速率,偏差超过 `drift_hard_sync_seconds` 且比上次检查跳变超过同一值、或偏差超过 `drift_catastrophic_seconds` 时,seek 这个元素并让整个预览等它落地(规则移植自 HyperFrames)。媒体缓冲、seek、源切换、图片解码(`decode()`)和文字字体加载都经同一个等待入口冻结播放头,恢复后重建时钟锚点,没被等待的元素偏差超过 `resume_seek_seconds` 才 seek;等待中暂停保留用户的暂停意图。将在 `preview_premount_ms` 内出现的视频和音频片段提前隐藏加载并保持暂停,图片提前隐藏解码,文字提前加载字体分片。文字用 ingest Worker 静态资源里的字体集(`<INGEST_BASE_URL>/web-animation/fonts/v<font_set_version>/`,随 Timeline limits 的 `text.fontBaseUrl` 下发,与导出容器同一套):页面按字体集版本把它注册成带前缀族名的 `FontFace`(`timeline-text-fonts.ts`),每个文字片段只加载它的字符要用的分片;字体读不到时文字用后备字体照常画出,预览右上角提示并提供重试。一个图层读取失败只让这一层显示读取失败并可单独重试,其他层和时钟照常;浏览器拒绝有声播放时暂停并提示用户按播放。同步阈值和微调比例在 `config/timeline.yaml` 的 `preview`,随 Timeline limits 下发,web 拿到之前用 `@breatic/shared` 的 `TIMELINE_PREVIEW_DEFAULTS`;提前量是 `web_animation.preview_premount_ms`。隐藏或卸载内容区暂停播放。协作连接、定时持久化、关闭和重开沿用其他 Space 的共用链路,连接提示使用 Project 现有界面。

每个片段都存一个 `transform`,音频片段不画、不用它:底框是视频和图片按素材宽高(图片没登记宽高时用解码出来的)、网页副本按它的画面在画面里 contain 居中(`timelineLayerBase`),文字按渲染出来的大小在画面居中,`frameX`、`frameY` 以画面宽高的比例移动底框中心(预览和属性面板经 `timelineLayerOffsetPixels` 换成画面像素显示和输入),`scaleX`、`scaleY` 绕中心缩放,`rotation` 绕中心顺时针旋转。预览样式、命中测试和角点都来自 `@breatic/shared` 的 `timeline/layer-geometry.ts`,写入前由 `normalizeTimelineLayerTransform` 把缩放截断到 `TIMELINE_LAYER_TRANSFORM_LIMITS.scale`、把角度换算到大于 -180 且不超过 180,并按 `precision` 舍入;`set_transform` 拒绝绝对值超过 `offsetCanvasMultiple` 的 `frameX`、`frameY`(`invalid_range`)。编辑者在预览里点到最上层的可见图层即选中该片段,选中图层显示 `react-moveable` 手柄(`TimelineLayerHandles.tsx`,首次选中时按需加载):角保持比例缩放,边中点单轴拉伸,上方圆点绕中心旋转;拖动中只改本地覆盖值,松手写一次 `set_transform`,即一步个人撤销,Esc、窗口失焦和卸载都取消且不写入;吸附开关打开时吸附画面边缘和中线。属性面板的「位置与大小」字段(`TimelineTransformFields.tsx`)写同一个命令。Viewer 的预览没有操作层。

画面尺寸是 `timeline` 根表 `settings` 的 `width`、`height`,只取 `@breatic/shared` 的 `TIMELINE_FRAME_PRESETS` 七种(短边 1080:16:9、9:16、1:1、4:3、4:5、2:3、21:9);新文档按 `config/timeline.yaml` 的默认值种下,core 的配置校验只接受预设尺寸,server、worker、collab 启动时校验失败即退出。播放条右端的 `TimelineFrameRatio.tsx` 写 `set_frame` 命令,只改 `width`、`height`,个人撤销栈同时跟踪 `timeline` 根表,所以换比例是一步撤销;不在预设里的旧尺寸照常读取,控件显示实际尺寸、不勾选。预览区经 ResizeObserver 测量,`timelinePreviewFit` 把画面按比例放进预览区,图层和手柄用同一个缩放系数。因为偏移按画面比例存,换比例后图层相对画面的位置不变。

Timeline 文档的 `schemaVersion` 是 3:偏移按画面比例存,轨道不带种类,上传占位写明种类;读取接受 1、2 和 3,写入一律写 3。1 版文档里以画布像素存的偏移在 `readTimelineContent` 读取时换算,旧轨道的 `kind` 读取时去掉,没写种类的占位读作视频。`timelineDocumentNeedsUpgrade` 在文档是 1 或 2 版、有片段存着像素偏移、有轨道带 `kind` 或有占位没写种类时为真(旧页面在升级后仍可能写出这些);这时 collab 的 `afterLoadDocument` 在 Redis 锁下用 `convertStoredTimelineTransformsOnLoad`(照 `convertStoredTablesOnLoad`)调 `upgradeTimelineDocument`,在一次事务里把读取的结果存回并标成 3 版;web 的 `applyTimelineEdit` 在写入前以不进撤销栈的来源先做同样的升级;Space 大小限制写入(`full`、`resyncing`)时的删除不升级,文档版本也不变。

网页动画在自己的 Space(Motion Space,Space 类型 `web_animation`)里制作、修改和导出,Timeline 只放置它的结果副本;契约(源 Manifest、执行输入、行视图、预览 token、帧就绪桥脚本)在 `@breatic/shared/space-content`,容器作业协议在 `@breatic/shared/web-animation-job`。制作、修改和导出都经 `POST /api/v1/timeline/executions`(`runOnce("timeline-execution")`;与 Agent 聊天相同,先判每月花费上限、再看余额大于零,不冻结积分;导出另查存储余量):先按动作 id 找已有的行(输入不同答 409),导出再找同一 Motion Space 里同一源的未失败导出,有就直接答它;否则在同一事务里写一行 `queued` 的 `timeline_executions` 和本 Project 的 `timeline_execution_grants`(导出连同视频的上传授权),提交后把作业加进 BullMQ `timeline` 队列,加失败只记日志、留给 sweep。worker 对制作和修改向 ingest Worker 提交 `WebAnimationContainer` 作业(修改带上底稿的包、画面、时长和它打包时的字体集版本)后睡下,进度和结束经完成消息叫醒它读报告,按终态报告登记源版本(`timeline_web_animation_sources`,包和 Manifest 在私有 `web-animation/` 前缀下,不是 studio 资产);对导出提交 `WebAnimationRenderContainer` 作业,按源版本冻结的画面和帧数渲染出视频和首帧封面,登记成 studio 资产,并在完成时关联到持有该执行授权的每个 Project;行视图以 `resultAsset`(地址、封面地址、宽高、时长、类型、大小)回答导出结果,预览、下载和放上画布都用它;导出同样带着自己的作业作等待方提交后睡下,渲染换阶段、进度每变一个整数百分比和结束时经完成消息叫醒它读报告,不调模型所以没有收尾等待,截止加 `report_grace_ms` 后仍没结束就按过期(取消中的按已取消)结算。不论哪种作业,结束的报告都按作业自己怎么结束来结算;任务只在对运行中行的读或提交 3 次发送后仍失败、行已写成失败时发一次取消(提交答 503 说明容器没起来，不发)。运行数门禁对运行中、取消中的行按截止加 `2 × call_timeout_ms + report_grace_ms`(`timelineReportGraceMs`)计。两者都按 `timeline:<executionId>` 记用量(导出只记容器),`billed_at` 条件更新和扣费请求同一次提交，请求随后结算一次;`timeline-sweep` 每 `sweep_interval_ms` 按 id 分批走遍全部未结束的行,补回丢失的作业,并让过了截止时刻的 `awaiting_landing` 行(只有 Motion 上线前写入的旧行)过期;没等过空位的 queued 行过了截止时刻,由取件时结束。worker 取件时先过运行数门禁(`runningSlotService.claimWithinLimit`,创建、修改和导出都经 `web-animation-pickup.ts` 的 `take()`):这个人运行中的任务已到上限时,行留在 queued、记下开始等待的时刻,作业放回队列;在等空位的 queued 行不因原截止时刻过期,放行时截止时刻按放行时刻重算。用户取消时 server 改库后向容器发一次取消(只靠 `httpRequest` 的三次发送,仍失败记错误日志,容器到自己的截止停下),再叫醒睡着的作业去读报告结算。执行状态的每次变化(接受、取消、worker 的每次转换、超时清理)都经 core 的 `announceExecutionChange` 写进 task-events 流,由 collab 写进执行所在 Space 的文档(Motion Space;以前在 Timeline 里做的写进那个 Timeline)。执行列表分「已完成」「进行中」「失败」三个视图,按授权读,修改链只解析到行视图要的两层;复制 Project 时复制授权行。Timeline 从结果列表加副本,每次添加是一个独立副本。预览里每个网页副本是一个 `<hyperframes-player>`,页面来自 ingest 的签名路由(基址 `WEB_ANIMATION_PREVIEW_BASE_URL`,沙箱 CSP),宿主经帧就绪桥(`web-animation-host.ts`)让它跟随 Timeline 时钟;播放器背景透明,副本与视频一样按自己的 `transform` 摆放。实例池(`web-instance-pool.ts`)给当前可见的副本分配实例,把 `preview_premount_ms` 内将出现的副本隐藏预载,闲置实例最多留 `preview_idle_instances_max` 个,同一页面内同一源版本共用一个预览地址。Motion 新建对话框默认取 `web_animation.viewports` 里第一种可用的比例，修改对话框沿用原结果的比例。参数在 `config/timeline.yaml` 的 `web_animation`。

### Space document writes and the size cap

The web half of the [Space document size cap](#space-document-size-cap). `data/yjs/doc-size.ts` keeps each document's last `doc:size` push and derives its phase (`unknown`, `normal`, `warning`, `full`, `resyncing`) and `overCeiling` (`bytes ≥ ceiling`), which `SpaceSizeNotice` shows. Until a push arrives, or when it carries `limit` 0, the phase is `unknown` and nothing is refused. Every Space content provider answers each push with `doc:size-seen` and its `seq`, at once when synced and otherwise when `synced` fires (holding only the latest `seq`; `SpaceProvider` lets only the server SyncStep2 mark it synced, since collab answers an Update with SyncStatus even after closing that document connection), and every dial URL carries `size_ack=1` (`toAbsoluteWsUrl` in `collab-socket.tsx`).

Web never estimates a write's size: every local write to a Space document outside the ProseMirror editors goes through `writeSpaceDoc(name, { kind, notify }, write)` in `data/yjs/space-write.ts`, or `runCanvasUndoBatch`, which judges a whole canvas batch once by its strongest kind (`strongestKind`), and the kind says what the write produces in Yjs; the editors' own transactions are judged by their transaction filter (below). ESLint `breatic/space-doc-write-gateway` reports a write outside them; its exceptions, each with its reason in `packages/web/eslint.config.mts`, are three writers called on a real Space only inside an already-judged write (`writeSnapshotNodes`, `landHandlingContent`, `writeProposalPrompt`) and the throwaway copies of `history-step.ts`.

| Kind | What it writes | Refused when |
|---|---|---|
| `add` | new content: a node, block, text, reply, upload result, paste | full |
| `edit` | fields of existing content: position, size, name, params, model, mode, colour, lock, formatting, block type | full |
| `compound` | a deletion whose implementation also rewrites other content (removing a group whose members stay, one of several slot items, a storyboard shot) | full, with its own toast |
| `delete` | a pure delete of part of existing content: some characters, a plain value in an array | over the hard ceiling |
| `remove` | a pure delete of whole Y types or whole map entries: a node, edge, block, reply, or a map key (unlock, clear a slot) | never by size |

Every kind is refused while `resyncing`, without a toast. A refused write returns `{ ok: false, reason }` (`full`, `over_ceiling` or `resyncing`) without running, and toasts unless `notify` is false; a write nested inside an admitted one runs as part of it. An entry that asks the server first and writes later (a paste, an upload into an existing node, a generation, an Agent proposal, a template, a 3D model import) calls `checkAdd` before the request, which toasts the refusal; an entry that reports the refusal through its own mark calls `canAdd`, which only answers yes or no. A Document pending block's address answered on the spot, such as an address already under our prefix, is written into the block by `document-upload-controller.ts` through `writeSpaceDoc` without a toast; while the Space is full, over its ceiling or being rebuilt the write is skipped, the record stays done, and the placeholder shows `spaces.sizeCap.wait` (not while rebuilding) until a size change lets the controller write it. A result the backend hands over, a Document body block's or a Timeline upload clip's, is written by collab (`applyDocumentUpload`, `applyTimelineUpload`) and passes no page's gate.

The ProseMirror editors (the Document body, the canvas text node, prompts and lyrics) share one `filterTransaction` plugin, `features/collab-editor/space-size-gate.ts`. A transaction carrying the editor's sync key passes; a local one passes below the limit and is refused silently while `resyncing`. While full, a local transaction is refused and handed to the delete executor (`space-delete-executor.ts`), which deletes the same ranges straight from Yjs, so the update holds only a delete set: whole nodes go whole, partial text goes as a text range, and two blocks a deletion spans are never merged; it writes through `writeSpaceDoc` as `delete` or `remove`, and what it does not take is refused with a toast. Over the hard ceiling, a deletion of part of one `XmlText` is refused at once. Transactions a plugin appends after a root are refused silently while full. Below that, after a redraw of this client's own Yjs write, what plugins appended to it is written in a microtask through `writeSpaceDoc` as `add` without a toast, and the editor is re-rendered from Yjs when that write is refused; after a peer's write nothing is written, since every member's editor appends the same change. While full, Backspace in an empty block removes the block whole, without first turning it into a paragraph or merging it.

Undo and redo on the canvas, in the editors, the timeline and 3D take their kind from `nextHistoryStep` in `data/yjs/history-step.ts`, and `runHistoryStep` passes it to `writeSpaceDoc`. Below the limit the step is not judged; while full it runs on a copy of the document (`gc: false`), and what it writes there is read with `updateShape` against the real store: structs make it `add`, a whole-types-only delete `remove`, any other delete `delete`; a step that writes nothing passes, and a trial that throws counts as `add`.

Collab judges each message, so one operation's writes must leave as one. `SpaceProvider` (`collab-socket.tsx`) is created with `flushDelay: 1`, and the provider merges the updates written in that window, microtask follow-ups included, into one Update. Its `sendStateless` flushes the buffer first, so `sync:confirm` and `doc:size-seen` follow every update written before them, and `pageHide` flushes it too; `doc-sync-binding.ts` sends its receipt after the provider's flush window.

When collab closes a document's connection with `COLLAB_DOCUMENT_TOO_LARGE_REASON`, `resetDocument` in `collab-socket.tsx` takes the document out of the socket's provider map (so no CLOSE follows), destroys its provider and local document with the refused change, marks it `resyncing` and shows one toast. `OpenSpace` keys the Space by `useDocGeneration`, so it remounts and syncs a fresh copy from the server; once synced the phase returns to the last push.

### Key conventions

- **shadcn 100%** — `components/ui/` 里每个原语都是 shadcn/ui(底层 Radix)。不用 Headless UI,不用 MUI。
- **单一 token 源** — 所有设计 token(neutral / status / brand / shadcn 别名 / chrome UI 尺度)都在 `src/theme/tokens.css`。shadcn 原语直接消费标准别名,**没有独立 bridge 文件**。**设计系统第九片(落 breatic)**:纯中性 R=G=B neutral 12 级 + 离极值有界(纯中性:顶 #f5f5f5 永不 #fff / 底 #141414 高于 #121212 下限;文字/边框/ring/input/主按钮全 `var(--neutral-N)` 单一源派生)+ **七彩 palette 单一彩色真相源**:`--color-palette-{red,orange,green,blue,violet,pink,teal}` **明暗各一套取自 Radix 的定值**(#923,2026-09-16:亮色取 step 10、暗色取 step 9,配对由 user 在 demo 上看定;**零对比度公式**,user 拍「对比度计算造成貌似合理但肉眼别扭」—— 守卫从不算对比度(旧 shell 版每次运行打印一张参考表,**迁移时未保留**:没有任何东西 gate 它,而一个没人据以行动的数字只是日志噪音));每彩派生 `-bg` 14% / `-highlight` 30% / `-border` 40% `color-mix` tint(经 `var()` 引本色,dark 块只覆盖 7 个 identity、tint 与别名全自动跟;**两档淡底按「底下有没有形状」分** —— `-bg` 垫在一整个形状下面(status chip、画布组),形状自己的边界已经说清它从哪到哪;`-highlight` 垫在段落里一截文字后面,那里只有颜色在说这一段被标了,user 2026-09-19 从四档里挑的 30%);status 五组(`--color-status-*`)是**纯语义别名**(error→红 / warning→橙 / success→绿 / info→蓝 / selected→violet 紫),`-foreground` = identity 本身(方案 D 的计算文字色退役),utility 类名不变消费方零改动;**palette 必须在 `:root` 不在 `@theme`**(粉/青 tint 只经运行时拼名 `var()` 消费、无字面工具类,`@theme` 会被 Tailwind 4 tree-shake(生产构建实证);status 别名留 `@theme` 生成工具类);组背景 = 7 彩 tint + 无色(存 token 名,旧 4-status 名经 `LEGACY_GROUP_BACKGROUND_ALIASES` 归一零迁移;选择器 swatch 用 identity 实色、有色组虚线边跟同彩 40%);MiniMap 节点类型映射 `NODE_TYPE_PALETTE`(text=蓝/image=绿/audio=粉/video=紫/便签=橙);ConnectionBanner 走 status 三件套(取代旧静态 bg-red-900/amber-700);红收窄延续:全局红只有 palette-red(删除按钮 / 报错走 error 别名淡底形态);节点选中 = 自身 1px 边框染 `border-status-selected`(非 ring 外环,status 同走 border 染色);dark surface 砍 elevated 幽灵层 → 四层 background/canvas/card/popover、浮层回归工业克制(dark popover #262626);全局 hover 统一 `bg-accent`、**选中态默认也用 `bg-accent`**(同 hover 浅色,弃 `bg-muted` 凹陷;带灰色说明文字的单选卡片(Agent 角色卡、问卷选项)选中时只换 `border-active-border`,填充会让 12px 灰色说明在暗色下低于 4.5:1;会员页面上账号所在的那张档位卡是这一档 —— 整张卡填充,而它下面那张对照表一档都不标);**选中项与可 hover 的兄弟项同屏并排时选中项走 `bg-accent-strong`**(比 hover 再进一档,方向同 accent:亮 `#d6d6d6` 更暗 / 暗 `#3c3c3c` 更亮;Space 标签条 / studio rail / 类型选择器 / 语言·主题菜单 / 生成面板各 picker / Space 抽屉 / Agent 头像的表情格 / 节点历史 / 空图比例 / 积分索引等处。**选中项自己也带 hover 时,hover 要重述成 `bg-accent-strong`** —— `.hover\:bg-accent:hover` 是类加伪类,压过持有选中色的单个类,否则指针一落到选中项上它就退回 hover 色);status 必配图标 + 文字[色盲 WCAG 1.4.1];handling = info 蓝 + spinner,locked = 中性 + 锁图标)+ 字号 10 档(base 15)/ 动效 5 档 / z 阶梯 + radius 拆分(chrome 固定两档 6px / **4px** —— 后者给小到 6px 会读成圆的 chrome 元素,16px 的勾选框是唯一消费方,`components/ui/checkbox.tsx` 和正文待办共用;content sm/md/lg/xl 跟 Tweaks 滑杆走)+ 按钮阶梯 24/28/32/44(chrome)+ **表单控件 36px 共享高度 `--control-height`**(input/select + 表单/对话框主 CTA `size='form'` 齐高;表单控件零阴影)+ brand 限定 logo 一类(`--brand-logo-primary` 实心底 + `--brand-fg` 白字);chrome / canvas / studio 全 neutral。**治理三件套**:① token 唯一源(本文件)② `breatic/no-raw-design-values`(CI 硬失败)拦设计值裸写 —— `text-[Npx]` / 抓原色阶 `[var(--neutral` / `rounded-[Npx]` / 按钮阶梯 px;裸 hex 另由 `breatic/no-raw-hex-color` 拦(只豁免 logo `BrandMark`)。两条只扫 `src/**/*.{ts,tsx}`,图片内容里的固定颜色逐行加 `design-value: allow` 标记③ Playwright 视觉回归基线(`pnpm --filter @breatic/web test:visual` —— 脚本只在 `packages/web/package.json`,仓库根没有同名脚本,login/register/primitives × 明暗,本地工具非 CI gate)拦视觉漂移。**3 个刚性守卫接 CI**:repo-lint 的 `token-values`(纯中性 R=G=B + 离极值 + 七彩 palette 结构[恰 7 色 × 明暗必不同 × tint 规范 × :root 位置 × 别名接线];旧版的 `--self-test` 变异 fixture 改成单元测试,**基底仍是真实 tokens.css**、在内存里变异,所以测试不会因为 fixture 恰好漏写被测项而假过)· `breatic/one-px-border`(全边框 / focus ring 1px 实色无光晕)· `breatic/overlay-surface`(**两层浮层表面**:接管式面板 dialog/sheet/alert-dialog `bg-card` · 锚定浮层 popover/dropdown/select `bg-popover`)。非白名单处用 raw brand 另由 repo-lint 的 `no-brand-usage` 拦(chrome-baseline §F10 Monochrome Chrome Rule;逐行判、剥注释,豁免只剩 logo token 与 `brand-guard: allow` 行内标记 —— 旧守卫的 `tokens.css` 整文件豁免与 `pages/studio/` 白名单实测都是死的,前者被 logo 豁免完全覆盖、后者的过滤代码早已删除只剩注释在宣传)。
- **Yjs 单一真相源** — 画布节点数据 + space 元数据走 Yjs(`data/yjs/`)。节点归属(前端独占 create / delete / position、后端只改 `data` 字段)见 [Canvas collaboration](#canvas-collaboration)。
- **Video mini-tools** — the planned tools are remove background, extract frames, split, erase and expand. They keep independent atomic `miniToolDraft:<toolId>` scalars. Their panels use `MiniToolPanel`, with Yjs draft subscriptions and separate accepted-analysis references. The old single-source request accepts only model/container tools; planned output counts come from the complete source-frame execution plan. Source, seek and draft revisions cancel uncommitted gestures; preview frame images decode only visible rows while the output plan retains every selected frame.

- **查询缓存整份属于当前登录的那个账号** — query key 说的是「要的是什么」,从不说「谁要的」,所以 key 不必带账号 id;代价是登录的账号一换,缓存里那些答案就属于上一个人。`app/providers/QueryClientProvider.tsx` 在**账号从某个已登录状态离开时**(换人或退出登录)`client.clear()` 一次。不清的后果实测过:侧栏列的是上一个账号的 studio,新建对话框把它们摆成可选项,提交拿到 403。**它不会自己纠正** —— `staleTime` 30 秒内连挂载都不触发重取,过了也要等下一次挂载才重取,而换账号之后没有人再挂载一次(实测 150 / 500 / 1500 / 4000 毫秒四次采样,侧栏逐字都还是上一个账号的)。**一次页面加载的第一个账号不触发** —— 那是从无人变成有人,要倒掉的正是这次启动刚取回来的东西。判定题:**我正要往一个 query key 里加账号 id 吗?那就错了,缓存已经是这个账号的了。**
- **ChatPanel 是 per-user、不绑 Yjs** — agent 对话走 SSE 流、只属当前查看者;聊天内容永不进 Yjs。
- **一轮对话属于会话,不属于聊天面板** — 消息和正在跑的那一轮都在 `stores/conversation-runtime.ts`,按 conversationId 索引;面板只读它。此前一轮住在组件里(请求、正在写的那条回复的 id、以及「有一轮在跑」这个布尔,散在两个 ref 和一个 store 里),卸载时的清理会把请求撕掉 —— 折叠 Agent 列因此等于终止这一轮:用户只是把面板收起来,他正在付钱等的那个答案就不存在了,而且收回来之后屏幕上没有任何东西说它曾经存在过。**一轮属于 server**:它在后台跑完,页面只是读它的流;`stores/chat-live.ts` 让正在显示的会话按间隔 `sync`,有一轮在跑就先重读最近一页历史再接上它的流,显示后第一次 `sync` 没有一轮时也重读一次。**停一轮的只有三件事**:用户点停止(`POST /chat/stop`,带上这一页读的流报出的运行 id)· 删除会话 · server 停机。离开 Project、切到别的会话、收起 Agent 列都只放开这一页的流,心跳看门狗判定流断了也只是提示网络出错、重读历史、重新接上。**历史加载一并离开 react-query**:此前挡「过期快照覆盖正在跑的一轮」的守卫,每一个只覆盖当时想到的那个触发点;一个不会自动重拉的容器结构上没有这类触发点。分页(`loadEarlier`)前置到列表头部,跟尾部正在写的那一轮互不相干。
- **网络出错时界面什么都不动** — 用户主动做的每个动作各给一句提示(点发送、再点发送、点「加载更早」),**别的一律不动**:消息列表原来是什么就是什么,拉不回来就是空的、不加任何解释;输入框、发送按钮全都照常可用。**没有任何东西因为「打不开」而被禁用** —— **发送自己会去开一条会话**(仍然只经 `POST /chat/open` 这一个创建点)再跑这一轮,于是根本没有需要把用户挡在外面的死角。判定题:**我正要因为某个状态把一个控件关掉吗?那个状态背后是不是有个函数不肯干活?**
- **一轮的第一个事件到达之前,别的写入方也在写同一张列表** — 「加载更早」那一页是按当时的游标问的,而整表替换会把列表换成服务端的另一页。那一页回来时**回读一次游标**:当初问的那个接头点还在不在列表头部,不在就丢掉。否则它会被插进一张它接不上的列表,中间那段既不在屏幕上、游标也已越过,再也拉不回来。
- **等待从按下发送那一刻开始,到 server 答复这次发送为止** — 一次发送里有两段还没有会话可以承载这个等待:开会话,以及读聊天上限(`GET /chat/stream-config`,Space 列表和选中节点按它截取;只有第一次读是一次请求,之后读缓存)。这两段由 project 级的标记(`sendingByProject`)顶着,走同一个 `whileSendHeld`,等完之后由 `stillSendingTo` 判这次发送还发不发;之后由 `chat-live` 按会话的 `sending` 顶到 `/chat/message` 答复。面板的 `turnPhase` 只在 `use-chat-session.ts` 一处算出来。**同一个会话的发送一条接一条**(`chat-live` 的 `sendChains`),每条在按下时带上自己的 id,重发也是同一个 id,server 只收一次。
- **服务端说这一轮失败了,要有人把它讲出来** — 失败的结局由服务端写进流里(`data-failed` 加 `error` 帧,`main-agent.ts` / `run-wire.ts`),也存进回复;失败可能发生在回复有任何内容之前(读记忆、调模型这些步骤都会失败),所以这一页读的流以 error 结束时(`readRun` 返回 `failed`),`stores/chat-live.ts` 再 `tell` 一句(`chat.error.turnFailed`)。
- **一轮怎么结束的,气泡末尾有一行说出来** — 三种:用户按了停止(`interrupted`)· 这一轮出错了(`failed`)· 模型撞到输出上限被截断(`truncated`)。三种都由服务端写进流里、也存进回复:停止是 `data-interrupted`,出错是 `data-failed`(写在错误帧之前),截断是 `finishReason === "length"` 时写的 `data-truncated`,每个接上的页面据此画同一行。**「这件事会不会发生」和「发生了用户知不知道」是两回事**:模型要不要截断、网络断不断,我们决定不了;而这三件事发生之后屏幕上说不说,永远在我们手里。三者都排在气泡最后、在这一轮产出的一切之后,各跟前文隔一段的距离(`mt-[0.85em]`),画法一样:一个图标加一行字,周围不画框,颜色说明性质(出错用 `status-error`、截断用 `status-warning`、停止用中性灰)。同一位置还有一种结局:正常结束却没有正文、没有来源、没有图片、没有提议卡片也没有问卷卡片的一轮写「No reply this turn」(服务端照样存一行回复,哪怕 `parts` 是空的,刷新后还在)。停在问卷上的一轮由卡片自己说在等,不另写结局行;带 `blocked` 标记的旧行仍显示等待那一行。**这一轮里没有完成的工具步骤**在它发生的位置留一行红字(`ToolFailureLine`):写明是哪一步、为什么(15 个用户原因键 `FAILURE_LINES`,由给模型那句话的同一个分支一并给出)。整条回复仍只解析一次:`toChatMessage` 另出 `body`,在失败的位置放一个占位段落,`toolFailurePlugin` 把它换成失败行;`content` 照旧只装正文。用户按了停止、被拒以引导模型、没真正运行过(`never_ran`)、或在下一段正文之前同一工具又成功了一次的,不画(中间已经写了正文的,失败行留着);紧挨着的整句相同的几行合成一行带次数。
- **一轮有三态,中间那态屏幕上什么都不加** — `idle` / `sending` / `running`(`TurnPhase`,同一个字段而不是两个布尔)。`sending` 从按下到 server 答复这次发送:**输入框里的字还在、而且不接受输入**(编辑器 `setEditable(false)` 并标 `aria-readonly`,不是 `disabled` —— 那会连同焦点一起夺走),发送按钮换成一个不能按也不进 tab 序的等待指示,**消息列表一条不加**。这一刻这句话只存在于输入框里,而既然它已经发出去了、又还在框里,这段时间里再打进来的字就会跟它混成一句。server 答复之后输入框清空并重新收字;没有一轮在跑时,发出去的那条开出一轮、已经在历史里,有一轮在跑时它进等待区,等这一轮在下一个 step 接住或下一轮回答;答复没拿到时按同一个 id 重发,最后仍不知道结果就提示,字留在框里。`running` 是页面在读一轮的流:**停止和发送并排**,这时发送照样进等待区。按发送和按停止都把键盘交回输入框:按下的那个按钮会卸载,焦点不能落到 body 上。**清空这件事归会话做,不归面板** —— 面板可能在按下发送的下一刻就被折叠掉,住在面板里的规则会恰好在那时停摆。
- **Hover 规范** — `packages/web/src/` 里**禁用** Tailwind 的 `hover:bg-<token>/<两位数>` 透明度修饰(如 `hover:bg-accent/40`、`hover:bg-primary/90`)。透明默认的行 / outline / ghost 按钮用实色 token 切换(`bg-accent`、`bg-muted`),实色 CTA 按钮切到 `bg-primary-hover`(`Button` 的 default 变体)。**例外:`hover:bg-black/<N>` / `hover:bg-white/<N>` 放行**——black / white 是固定色(非 mode-aware token),alpha 叠加不会随 surface 混色、明暗模式读数一致,用于图片蒙层控件(如卡片缩略图上的 ⋯ 菜单)。`Button` 及其调用方的悬停写成 `hover-enabled:`(`index.css` 定义,等待中和禁用时不生效),同一条禁令对它一样适用。由 ESLint 规则 `breatic/hover-pattern`(CI 硬失败,`hover:` 和 `hover-enabled:` 都扫,放行规则在规则定义里)+ `components/ui/` 里 shadcn 原语默认值强制。理由:透明 hover 会跟底层 surface 混色、对比度随上下文变;实色切换跨 surface 视觉统一。
- **等服务器答复的按钮一律走 `Button` 的 `loading`** — 按下之后到屏幕显示出结果之前,按钮按不出第二次,并显示转圈:传了 `icon` 的,转圈替换那个图标并沿用它的尺寸;没传的,转圈加在内容左边。等待中是 `aria-disabled="true"` + `aria-busy="true"`,不加原生 `disabled`(原生禁用会把焦点丢到 body),点击被吞掉、表单也提交不了;外观跟禁用一样淡(`opacity-50` + `cursor-not-allowed`),悬停不变色(`hover-enabled:`);这层淡化排在调用方的 `className` 之前,文字本身就是要用户照做的提示时调用方可以盖掉它(桌面客户端里「请在浏览器中完成登录」那个按钮)。`loading` 优先于 `disabled`。Studio 区的七个表单(新建 Studio / Project、改名、注册设标识、修改 Slug、基本信息、邀请成员)和登录、注册、找回密码、重置密码页,请求进行中,输入框同理用 `readOnly` 保住值,不加 `disabled`:按回车提交、被服务器拒回来之后焦点还在原输入框,接着就能改。确认弹窗(`AlertDialogAction`)等待时开着,成功后关,失败留着报错;取消和 Esc 照常能关。等待从请求发出算到「显示这个结果的那次读取」回来为止,只等那一次读取。同一列表里按对象分开记等待:react-query 用 `mutationKey` + `useMutationState`,本地 Promise 用 `lib/use-pending-keys.ts`,画布任务行用 `stores/task-actions-in-flight.ts`。会产生东西或花钱的按钮(生成、理解、转写、mini-tool 运行、新建会话、会员结账或换档、新建项目、积分结账、推广码补填、推广者申请)的等待记在同一个登记里(`stores/task-actions-in-flight.ts` 的 `runOnce`),不跟着面板走:面板关掉再打开,按钮照样在等,再按不发请求。每次按下带一个 `Idempotency-Key`,请求体在按下时定下;没拿到最终答复(网络没通、执行中的 409、429、没带 `Idempotency-Status` 的 5xx)就带同一个键和请求体重发,直到拿到最终答复(带 `Idempotency-Status: done` 的答复,或执行前就被拒、不带这个头的 4xx),或到了 `@breatic/shared` 的保留时长减 600 秒的时刻停下并提示结果未知。登录账号变了,登记清空。按钮里手写转圈图标由 ESLint 规则 `breatic/no-hand-written-button-spinner` 拦下。
- **一个元素只挂一个 hover 浮层** — 同一个元素上**禁止**同时挂 `Tooltip` 和 `HoverPreview`(Radix HoverCard)。两者都从 hover 开、也都从 focus 开,叠在一起就必须有个「谁先谁后」的机制,而两种写法都不成立:**按状态换组件**会让 React 重挂触发器、焦点掉进 `<body>`;**两个都挂着再把 tooltip 按住**则 Radix 的受控状态在压制期照样被写成开,而内容一旦扣下,那个唯一会在指针离开时关掉它的内部组件就不再挂载 —— 提示条从此搁浅、弹到没人 hover 的地方,还会带走全站下一个 tooltip 的 skip-delay。**要给一个已有 tooltip 的元素加预览,就把那句提示并进预览**(`HoverPreview` 的 `emptyHint` 参数专为此:填了显内容、空着显该去做什么),别造轮流机制。判定题:**这个元素上已经有一个 hover 浮层了吗?有 → 第二个的内容并进第一个。** 跟 `title` 当 tooltip 那条一样**只能人守**:「是不是同一个元素」静态分析判不了——同一个文件里两个浮层包着两个不同元素完全合法(`ProjectActivityButton.tsx` 就是这样),任何按文件或按祖先链数的守卫都会误报它。
- **焦点环只在键盘操作后显示** — `src/lib/input-modality.ts` 在 `src/index.tsx` 启动时装上,把用户最后一次的输入方式写在 `<html data-input-modality>` 上:`pointerdown` 写 `pointer`;`keydown` 写 `keyboard`,但单独按修饰键、Ctrl / Meta 组合键、非 macOS 上的 Alt 组合键、输入法正在处理的按键(Tab 除外),以及可编辑区域里除 Tab、Esc 以外的按键,都不算;keyup、focus 事件、脚本调用 `focus()`、窗口重新获得焦点都不改它。`src/index.css` 用 `@custom-variant focus-visible` 把 Tailwind 的 `focus-visible:` 改写成同时要求 `[data-input-modality=keyboard]`,`group-`、`peer-`、`has-focus-visible:` 一起受控;`@layer base` 清掉鼠标状态下浏览器默认的 `:focus-visible` 轮廓。所以 Radix 关浮层时用脚本把焦点还给 trigger、视频进度条按下时用脚本聚焦滑块,浏览器虽然判它们 `:focus-visible`,鼠标操作后也不画环。焦点环一律写 `focus-visible:`(或 `has-focus-visible:`、`group-focus-visible:`),不写 `focus:`、`focus-within:` 或自己写 `[:focus-visible]` 的任意值变体;手写 CSS 规则要带 `[data-input-modality=keyboard]`。`src/lib/__tests__/focus-visible-guard.test.ts` 扫源码和样式表,出现这几种写法就失败。文本输入框获得焦点(鼠标点或 Tab)显示 `focus:border-active-border` 的灰色边框,不画环,这是输入框的选中状态。
- **浮层跟它挂的那个面之间留一条固定缝** — 下拉 / 弹层 / 提示浮出来时不许贴着触发面(user 2026-08-26 拍定,基准就是顶栏语言与主题菜单那条缝)。**缝隙从用户看得见的那条边算,不是从内部的 trigger 元素算** —— Radix 的 `sideOffset` 量的是 trigger,所以**看得见的缝 = `sideOffset` −(可见面的底边 − trigger 的底边)**,于是设了 6 用户只看到 1。差出来有两种形状:**① trigger 外面包着框**,那层的 `padding` 和 `border` 从缝里扣掉;**② trigger 比它所在那一行矮**,矮多少就扣多少 —— 顶栏三个控件实测:语言和主题的按钮高 32、底边 35.5,头像曾是 26、底边 32.5,同样的 `sideOffset` 8 之下前两个的缝是 4px、头像只剩 1px,而且它的面板比邻居高 3px。第二种的解法是把矮的那个撑到同行的高度(头像装进 `--btn-chrome` 的盒子里居中),三个 trigger 底边齐了,三个面板就都落在 44、缝都是 4px。往 `sideOffset` 里塞一个手算的差值是个要跟两个变量同步的魔数。四个原语各有默认值(`components/ui/`:`tooltip` 4 · `hover-card` 4 · `dropdown-menu` 6 · `popover` 8),**四个值互不相同、目前没有统一**;拿不准照 `popover` 的 8(那是用户指着说「就这个」的那一个)。下拉菜单的子菜单(`DropdownMenuSubContent`)的 trigger 是菜单里的一行,菜单面有 4px 内边距和 1px 边框,所以它默认 `sideOffset` 写成 `4 + 5`、`alignOffset` 是 −5:看得见的缝是 4px,子菜单第一行和打开它的那一行齐平。下拉菜单和子菜单默认离窗口边 8px(`collisionPadding`)。判定题:**我这个浮层的 trigger,外面还套着别的框吗?套着 → 那层的 padding + border 要加进 `sideOffset`。** 实例:文档浮出条的四个下拉,trigger 是条内的 slot、条自己有 `px-1.5 py-1` + 1px 边框,所以 `DocumentBubbleMenu.tsx` 的 `MENU_SIDE_OFFSET` 写成 `4 + 5` —— 4 是用户看得见的缝(user 2026-08-27 拍定),5 就是被那层框吃掉的量。**这条只能人守**:trigger 外面套没套框、套了几层,要顺着 JSX 和它渲染出的类名一路看,静态分析判不了。
- **菜单比它那一侧的空间高时,封顶并在菜单里滚动** — `dropdown-menu.tsx` 和 `context-menu.tsx` 的四个菜单面(`DropdownMenuContent` / `DropdownMenuSubContent` / `ContextMenuContent` / `ContextMenuSubContent`)把高度上限设成 Radix 量出来的那一侧可用高度(`--radix-dropdown-menu-content-available-height` / `--radix-context-menu-content-available-height`),行放在 `MenuRows` 里、由 `ScrollArea` 纵向滚动;放得下时整张展开、不出滚动条。**菜单面本身是一个 grid 外壳,行在它里面那一层**:调用方要改行怎么排(`flex flex-col gap-1` 这类)写在 `rowsClassName` 上,写在 `className` 上的只管外壳(宽度、`min-w` 之类)。判定题:**我要给这个菜单加的类,管的是行之间怎么排,还是菜单整体多宽?前者 → `rowsClassName`。**
- **自绘控件优先 = 禁浏览器/OS 原生渲染的交互控件** — 创作类产品各引擎(Chrome/Safari/Firefox)画同一原生控件长得不一样 = 致命;凡视觉皮肤由浏览器/OS 绘制的交互控件(`<input type=color/date/time/range>`、裸 `<select>`、原生滚动条、`<audio/video controls>`、文本框没写 `autoComplete` 时浏览器弹的历史输入下拉、`title` 当 tooltip、原生表单校验气泡)一律禁,必须自绘(primitive 登记表:`Slider` / `Select` / react-colorful 取色 / `ScrollArea` / `MediaPlayer`;缺的先在 `components/ui/` 建)。**这是下面滚动条 + toast/tooltip 单点守卫的总纲**,把「原生渲染=各引擎不一致」泛化,新原生控件机械挡而非每次 review 逮。ESLint 规则 `breatic/no-native-rendered-ui`(注册在 `packages/web/eslint.config.mts`,CI 硬失败;判的是 AST,所以注释里写出被禁的形态天然不算违规)机械挡可 grep 子集(color/date/time/range/裸 select/同行 media controls/没写 `autoComplete` 的文本 `<input>` 与 `<Input>`),逃生舱同行 `native-ui:allow`+理由;`title`/校验气泡 grep 太吵 = mandate-only(人守)。判定题:**这 UI 的样子是浏览器画的吗?是 → 自绘**。完整 mandate + 登记表在 `packages/web/AGENTS.md#no-native-rendered-controls`。
- **滚动条 = 唯一 Scroller 组件** — 全站每个可见滚动容器(纵向 + 横向)一律走 `components/ui/scroll-area.tsx`(我们的组件,Radix scroll-area 仅作引擎),**禁止裸 `overflow-*` 滚动容器与任何组件级滚动条样式**(`::-webkit-scrollbar` / `scrollbar-width` / `scrollbar-color` 重声明),由 ESLint 规则 `breatic/no-inline-scrollbar`(CI 硬失败)强制;要隐藏滚动条写 `[scrollbar-width:none]`;它能生效的前提是下面那条全局兜底待在 `@layer base` 里 —— 层叠层先于特异性排序,未分层的规则赢过所有分层的,而 Tailwind utilities 全在 `@layer utilities`。行为契约(全部组件自有、零浏览器依赖——CSS Scrollbars L1 只标准化粗细 + 两静态色,hover 交互是 UA 私有且随浏览器构建漂移):滚动时、或指针进入滚动器时出现(150/300ms 透明度过渡)、**这一轴不再可滚时当帧消失且不走过渡**、overlay 零布局占位、hover / 拖拽中只变色不变形(thumb 40%→60%)、指针恒 default 箭头、**滚动条交互永不扰动输入态**(焦点 / 选区 / IME,不分哪个键;主键的 pointerdown 被 preventDefault、兼容 mouse 事件因此不产生,次级键与中键各自的 mousedown 也被 preventDefault)、**拖拽自研**(Radix 原生拖拽混用屏幕/布局坐标,在 CSS transform 缩放祖先〔ReactFlow 画布〕内按下即跳——thumb 相对拖动 + 轨道跳位全在布局空间计算、指针距离 ÷ 实测环境缩放)。每轴可滚动性门控(Root 的 `data-scrollbars` 选轴;每根 rail 自带 `data-scrollable` 说自己那一轴可不可滚)。**可滚是被看见的前提,三条显示路一条都不例外**:指针在滚动器里(`data-revealed`)、Radix 自己的滚动状态机(`data-state`——`type='scroll'` 让它在滚动时亮起,停手后约 700ms 灭:先把 `SCROLL_END` 防抖 100ms 进 idle,再起 `scrollHideDelay`(600ms) 的隐藏定时器;指针不在也亮)、拖拽进行中(`data-dragging`);这一轴不再可滚时三条全不生效,**而且当帧消失、不走那 300ms 淡出** —— 滑块长度是「视口 ÷ 内容」,比值到 1 就等于轨道全长,任何一条还亮着都是在没东西可滚的地方画一根满格的条(2026-08-29 实测:指针那条撑 272ms、状态机那条撑 690ms)。**接收指针事件另要「可滚」与「指针在滚动器里」两个都成立**;竖向滚动器内层 wrapper 强制 `display:block` 修 truncate 断链(嵌套横向滚动器经双 child-combinator 免伤);Radix viewport 内层 `display:table` 自动高度会塌陷 `h-full` 垂直居中 —— **居中空态放 ScrollArea 外面**(StudioRecentPage 模式);`flex-1` 的 ScrollArea 只在那条 flex 列自己有确定高度时成立 —— 列只由 `max-height` 封顶时 flex item 的 `height` 仍是 `auto`,viewport 的 `h-full` 解析成内容高度,于是不滚而是被 Root 裁掉(2026-09-14 实测:`max-h` 下 viewport 209 装 209、零可滚,`height: 200px` 下 129 装 209、可滚 80),这种父容器要用 `grid-rows-[auto_minmax(0,1fr)]`。**对话框的高度是两层**(user 2026-09-13):外层 overlay 自己是这个 Scroller、`grid place-items-center` 居中、**primitive 不设 `max-height`**(会把有内在最小尺寸的表单挤没),Content 在流里靠 `mx-auto` 居中(Radix 在 viewport 与 children 之间插的包裹层带 inline `min-width: 100%`,`place-items-center` 的横向那半因此失效);内层由每个对话框按自己的内容逻辑决定 —— 高度跟着数据长的(`MembersModal` 的名单、`CreditsOverlay` 的消费记录)自己钉高度 + 内部划 ScrollArea 把页眉页脚留在屏幕上,内容固定的什么都不设。overlay 那根 rail 的 thumb 走 `thumbClassName` 换成白色:它在遮罩上而不在我们任何一个表面上,`muted-foreground` 合成出来只有 1.31:1(浅)/ 1.92:1(暗),白色同样 40% 不透明度是 3.48:1 / 3.75:1(2026-09-14 取像素实测)。`@layer base { * { scrollbar-width: thin; scrollbar-color: ... } }` + 主题根 `color-scheme`(tokens.css)作为未包裹处(根文档)的原生兜底;**一条普通的 utility 声明能盖过这条兜底,靠的就是它待在 base 层**(层叠层的比较发生在普通声明之间;`!important` 走另一套顺序,项目里不用它)。画布连接桩热区优先级高于滚动条(可遮挡,user 拍板)。
- **统一类型节点** — 每种模态一个节点:`text` / `image` / `audio` / `video` / `3d` / `web`(6 种内容类型)外加 `annotation`(独立的协作便签)和 `group`(容器节点,见下条)。不再分 asset / generator。`@` 引用是边关系 + 快照副本,**不是**一种节点类型。生成功能在节点右键菜单的「生成」项(改当前节点),点开后面板经 ReactFlow 的 `NodeToolbar` 浮在节点下方;mini-tool 在节点右键菜单的「工具」子菜单(编辑类在前,一条分隔线,模型类在后),点开后参数面板同样浮在节点下方,跟生成面板占同一个面板位、互斥;结果落在新建的下游节点上,不覆盖源节点。不按 Cmd/Ctrl/Shift 单击、点完后节点是唯一选中(便签不算)时,同样打开生成面板,并在节点上方用 `NodeToolbar` 放一条工具条:「工具」子菜单的前 5 项加「更多」;拖动、框选、点在节点内控件或连接手柄上都不算单击(`spaces/canvas/panels-on-select.ts` 的 `clickPicksNode`、`panelsOnNodeClick`),画布不移动。两样各有一个开关,在快捷键对话框底部「选中节点时」一行,默认开,按账号存在浏览器里(`useCanvasStore` 的 `generatePanelOnSelect`、`toolsOnSelect`)。图片裁剪在节点内画裁剪框(`spaces/canvas/crop/`)。音频和视频节点菜单的「转写」位于「理解」下面,打开共用面板位的转写面板。保留口头禅开关默认开启,选择保存在页面会话内;执行后在源节点右侧创建 `TRANSCRIBE-源节点名` 文本节点并连线,共用一次撤销,选中并按需移入视口,随后关闭面板。提示元素标记当前语言,韩语按完整单词换行。
- **文本节点正文 = `Y.XmlFragment` + TipTap** — text 节点的正文存 `data.body`(不可解析的 `Y.XmlFragment`,建节点时就种下),经 TipTap 的 `Collaboration` 绑定编辑,**字符级合并**:两人同时在一个节点里打字互不覆盖(此前正文是 `data.content` 纯字符串、后写覆盖先写 = 丢字)。远端光标经 `CollaborationCaret` 显示对方名字 —— 名字是各端拿光标上的 user id 去项目成员名册查的,**不走线**;而那个 id 是**服务端**按连接凭证盖上去的,浏览器不自报(见 collab 段「协作身份」条)。`useCollabCaretPresence` 只发 `focused` 标记让失焦的光标变暗 —— 那是浏览器唯一有资格说的事。**打字不引起别的节点重渲**:节点的视图投影(`node-view.ts` 的 `toNodeView`)**刻意不含 `body`**,正文订阅(`use-text-body.ts`)只在真正需要正文的地方(节点自身 + 复制 / 副本 / 生成面板参考列表)按节点 id 单独订阅。进编辑态三个入口(双击 / 选中按 Enter / 空节点占位符按空格)统一走 `startEdit`,它一处判全部前提(节点锁 · handling · viewer 只读 · 引用拾取会话进行中)。类型定义在 `@breatic/shared` 的 `canvas-node.ts` **只有注释没有字段**——活的协作对象不是 wire 数据,而这个接口描述的是线上走的东西,同 `prompts` 的处理。(shared 依赖 yjs,而正文这三个函数住在 `@breatic/shared/canvas/text-body` 这个 subpath 入口里,不把 yjs 带进每个用户的首屏下载。barrel 上也有 import yjs 的模块,它们进不进首屏由 `packages/web/verify-chunks.mjs` 判,不靠读代码 —— 判据见 `packages/shared/AGENTS.md#barrel-or-subpath`。)**比这个功能更老的节点正文还在旧字段里,一律不迁移**(pre-launch 老数据不服务),打开它得到一个干净的空白起点。`annotation` 便签的正文仍是纯字符串、有同样的丢字问题,单独排期。
- **节点创建入口 + 名字头** — 空节点经两入口建:左浮动菜单「节点库」下拉(4 类型)+ 画布空白处右键(`onPaneContextMenu` → 光标处)。节点库按钮在 chrome、在 `ReactFlowProvider` 外拿不到坐标 → 经 `stores/canvas.ts` 的「待建信箱」把类型传进画布,画布落在视口中心(+ 阶梯防重叠);右键直接落光标处。两入口共用 `CreatableNodeMenuItems` + 创建核心 `useNodeCreation`(工厂 `node-factory.ts` 造空节点 → 前端独占 `addNode`),建完自动选中。每个内容节点带「名字头」(模态图标 + 名,双击改名写回 Yjs;`ContentNodeFrame` 统一套在节点体上方)。viewer 只读经 `SpaceBodyProps.readOnly`(源自项目 `myRole`、经 `SpaceOutlet` 下传)在画布拦创建 / 拖拽 / 连线(ReactFlow `nodesDraggable` / `nodesConnectable` = `!readOnly`)。**前端这个 `readOnly` 只回答「他是不是 viewer」,不回答「这条连接能不能写」** —— 后者还有一个来源:文档的可写连接已满(见上文席位那条),此时一个 editor 的连接也是只读的。这两件事在前端是分开的:`SpaceOutlet` 把角色**同时**下传给 Space 体和 `SpaceReadOnlyNotice`,后者说出「连接被降只读」这件事。**角色是那条提示的判据之一,不是装饰** —— 服务端把三个原因(这是 meta 文档 / 这人是 viewer / 文档满了)压成同一个只读标志发下来,wire 上不带原因,所以提示必须从前端已知的信息里把另外两个排除掉:角色由 outlet 给,meta 由构造排除(提示只按 Space 自己的文档名解析),被拒由 `authFailed` 分开。**只在「角色可写、连接却只读」时才出声** —— 对 viewer 说「你的编辑被拿走了」描述的是一件从没发生的事。剩下两个原因(席位满、上限取不到)**故意不区分**:从用户那儿看是同一件事、同一个应对。**提示已有,把这个状态兑现到各个写入口(上传、生成、编辑)还没做** —— 那意味着一个被降只读的 editor 当前仍点得动上传和生成,而它们走 HTTP 不走 Yjs、会真花钱(待办)。**前端 readOnly gate 只是纵深 + UX**(避免本地拖动后被服务端拒再弹回);**真正的写入边界在 collab 后端**——viewer 连接 = 连接级 readOnly(`hooks/auth.ts` 必 mutate 入参 `connectionConfig.readOnly`、不能靠 hook 返回值,Hocuspocus 在协议层拒每个 sync-update;**所有文档的写入边界都只靠连接级 readOnly**,没有按字段 gate 的东西:canvas / document / timeline 按角色判,**meta 文档对所有客户端无条件只读** —— 它是项目的目录,改它每一项都带规则(判角色 / 建内容行 / 记账本 / 不许删最后一个),客户端可以选择不执行的规则不算规则,所以一律走 `space:*` RPC)。**选中 / 拖拽是 per-user 本地态**(镜像 Yjs 时按节点 id 保留,不进文档;选中另经 awareness 让协作者看见,见下面三条画布在场)。
- **画布在场 · 发布端** — 画布往 awareness 上发三个字段:`pointer`(画布坐标)、`activeNodeIds`(这个人此刻握着哪些节点)和 `gesture`(鼠标正在改的几何:节点 id → 绝对画布坐标,宽高只由正在被拉伸的组带上,另带 `root` 说明这条是这个节点自己的还是跟着组进来的),**一次 `setLocalState` 写完三个** —— awareness 每写一个字段都重发整份状态,分开写就是同一件事发几遍。**`gesture` 是「过程中看得见」的全部来源,它一个字都不进文档** —— 一次鼠标手势自己的几何在它结束时才落库(#2010),所以协作者看到的移动和文档里存的值是两条路。**握着什么由两个本地来源合成**(`active-node-ids.ts`:选中集 · 引用拾取会话):**拾取会话压过选中**,因为拾取期间画布整体关掉选中(`elementsSelectable`),`selectedIds` 停在拾取开始那一刻、不再描述现在。**节流两层**(`publish-throttle.ts`):一帧一次,再加最短 33ms —— 前者折叠橡皮筋框选那种每次移动都真的换一批节点、按值比较压不掉的高频,后者封顶速率,33ms 是 Excalidraw 的 `CURSOR_SYNC_TIMEOUT` 和 tldraw 的 `COLLABORATIVE_MODE_FPS` 落的同一个数。**必须送达的撤回直接写、不进节流**:指针静止时节流排的是一个动画帧,而隐藏的文档拿不到动画帧(HTML 规范的 update-the-rendering 跳过 `visibilityState === 'hidden'` 的文档),排上去的那一帧永不到来、节流自己那道「已经排了就别再排」的闸还会吞掉之后每一次 —— 所以窗口失焦(`blur`,它同时覆盖切应用 / 切窗口 / 切标签页)当场把 `pointer` 写成 null,组件卸载当场把三个字段都写成 null —— 切走窗口不代表放开了手里的节点,占用照旧。**第四个顶层字段 `activity` 另有写入方和生命周期**:它是这个人在这个 Space 里点下去之后、拿到答复之前的节点和动作(上传和跑工具等服务器答复,读文件等浏览器提取完),答复到了、失败了、被下一次开始换掉或服务端工具的按下被放掉(换账号、超过服务端记住它的期限),那一条就撤;唯一写入方是跟着 Space 标签页挂载的 `CanvasActivityPublisher`(`use-publish-activity.ts`,挂在 `OpenSpace.tsx` 里、`React.Activity` 外面),所以切到别的 Space 时这个字段照样留着,关掉标签页整个撤;离开页面时 provider 在 `pagehide` 发的删除被 Hocuspocus 丢掉,服务端在这条连接上登记过这个 client 时关连接当场删,否则跟断开一样,在最后一次续期之后约 30 秒清掉(每 3 秒检查一次);上面那个画布组件卸载时不碰它。**在场只描述、不限制** —— 看见别人在动某个节点不会让谁的操作被拦下,画布上没有任何一处读 awareness 来做门控。
- **画布在场 · 读取端** — `use-awareness-slice.ts` 是唯一的订阅点:传进收集函数和比较函数,产出一张表,值没变就把上一次那个引用原样交回(`useSyncExternalStore` 要求快照稳定,否则每帧新对象会打无限循环)。四个消费方 —— **节点占用表**(`use-canvas-occupants.ts` + `node-occupants.ts`)、**指针表**(`canvas-pointers.ts`)、**手势几何表**(`use-remote-gesture.ts` + `gesture-table.ts`)和**协作者动态表**(`use-peer-activity.ts`,经 `node-activity.ts` 的 `collectPeerActivity`,每个节点取 `at` 最晚的别人,经 `PeerActivityContext` 交给空节点的 `NodePlaceholder`)。手势表按 `speaksFor` 判每条还算不算数:一条跟着组进来的记录,在文档已经把这个成员移出那个组之后就什么都不代表了(它描述的是组内的一个位置,而那个位置文档从没有过),**画什么、算不算被人握着、能不能成组或被吸收,一律不认它**。占用表**按节点比集合、按人比顺序**:那个顺序就是名字标签的排布顺序,换了位就是另一张图;而每个节点的持有者在收集时按 `userId` 排序(名字要到渲染时才解析,这里排的是 id),免得谁被折进 `+N` 取决于 awareness 的到达顺序。**身份只认服务端盖的那个 id**(`awareness-user.ts` 的 `readUserId`,类型对不上就不画),名字各端拿 id 去项目成员名册查、不走线(同上文 collab 段「协作身份」条)。指针表另按 Yjs client id 分条,所以一个人开两个标签页是两个箭头。
- **画布手势 · 渲染缓冲不是文档(#2010)** — 协作者的手势跑起来之后,渲染缓冲里那个节点的坐标是**这一端屏幕上的**,文档从来没有过它。所以**每一条把缓冲几何变成文档写入的路径,都要先过 `doc-geometry-view.ts` 那道门**(组长大包住成员 · 拉伸吸收散节点 · 新建组定尺寸 · 复制副本撑大落进的组),门把远端手势换回文档值再交出去;要判「这批里哪些是我能写的」另有 `landingCandidates`。**判据是「有没有经过这道门」,不是「在不在某张调用点清单上」** —— 新写一条路径而没走它,是漏了一次调用,不是漏登记一个名字。**这一端自己正握着的节点是例外**:drag-stop 提交的正是指针松开的那个位置,把它换回去等于写下拖动开始的地方,所以 `settled` 只替远端、不替本端(`use-buffer-access.ts` 的具名读法各自说清自己给的是哪个参照系)。**手势结束落库那一步同样有两个参照系**(屏幕 / 文档),`planDragStop` 是唯一决定哪个视图喂哪个参数的地方,抽在那里是因为它在画布组件里的时候没有任何测试够得着。**方向键移动走同一步落库**(`CanvasSpace.tsx` 的 `commitMove`):xyflow 在本地移动选中的节点,`use-keyboard-nudge.ts` 在外层监听的捕获和冒泡阶段比较位置认出被移动的那些,等这次移动渲染之后再写 —— 被移动的组的成员要等 xyflow 重新接收节点才有新的绝对位置。按住连发并进这次按住写下的那一步撤销,认的是撤销栈顶那一项本身,中间夹进别的写入就另起一步。
- **画布在场 · 画到节点上** — 占用表经 `attach-occupants.ts` 挂进渲染缓冲里节点的 `data`,键名只有那个文件知道;节点渲染器 `flow-node-types.tsx` 用 `readOccupants` 读出来。名单经 context 到 `NodeOccupantTags`,画在节点名字**上方且脱离锚点的流**(在流里会把节点的点击热区顶高,协作者一到场热区就变了);一行最多两个名字,其余折成 `+N`。标签用身份色做实底,底上的字走 `--color-on-palette`(palette 七色是按彩色文字调的,明主题里深、暗主题里浅,所以能过 4.5:1 的字色在两个主题里正好相反)。
- **所有浮层在外面按下时就关** — Popover、Dialog、Sheet、AlertDialog、DropdownMenu、ContextMenu、Select 一律在 `pointerdown` 落到浮层外面的那一刻关闭,不等松开。Radix 的 `react-popover` 和 `react-dialog` 1.1.23 在传给 `DismissableLayer` 的参数里写死了 `deferPointerDownOutside: true`(等 `click` 才关),而 `react-menu` / `react-select` 没有,同一种「点外面」两种手感;`patches/@radix-ui__react-popover@1.1.23.patch` 和 `patches/@radix-ui__react-dialog@1.1.23.patch` 把这两处改成 `false`。补丁按版本号挂在根 `package.json` 的 `patchedDependencies` 上,**升级这两个包时要连补丁一起重做**,并跑 `components/ui/__tests__/popover.test.tsx` / `dialog.test.tsx` 里「按下就关」那两条。
- **AI 输出对话框的逐字显示打着一个补丁** — `patches/use-smooth-text@0.1.1.patch` 让 `prefersReducedMotion` 一律返回 false,每个用户看到的显示速度一样(动效是产品的一部分,见 `packages/web/AGENTS.md#locked-colours-and-motion`);esm 和 cjs 两份产物都改,升级 `use-smooth-text` 时连补丁一起重做。
- **document 正文打着两个 ProseMirror 补丁** — 根 `package.json` 的 `pnpm.overrides` 钉 `prosemirror-view` 1.42.6 和 `prosemirror-model` 1.25.12:1.42.6 要求 model `^1.25.12`,不钉会装进两份 model。`patches/prosemirror-view@1.42.6.patch` 改三处:`localPosFromDOM` 在点落在包着内容元素的元素上(表格的包裹层、代码块的 `pre`)时按偏移判前后,拖选停在表格上沿的内边距里不会把整张表算进去;`skipIgnoredNodesBefore` / `skipIgnoredNodesAfter` 走到块节点的内容元素边界就停,待办开头按 ← 不再越过复选框;`focusPreventScroll` 拿焦点后一律把每一层滚动位置写回去,WebKit 认 `preventScroll` 仍会把可编辑元素滚到选区处。`patches/prosemirror-tables@1.8.5.patch` 改两类:一类是选区,文字选区只在两端都在同一张表的格子里时才规整成格子选区(`isTextSelectionAcrossCells`),在格子里按下、拖动中指针离开表格就放开格子选区(`handleMouseDown`);另一类是短一格的行,两人同时加行和加列会让某行缺格,表格地图在缺格的位置记 0(恰好也是第一行的偏移),库里每个读地图的地方都把 0 当作没有格子跳过:`TableMap.nextCell`、`cellsInRect`、`CellSelection.content`、整行整列选区的两端(`cellSlotFrom`)、整表选区的最后一格、`rowIsHeader` / `columnIsHeader`、`cellsOverlapRectangle`、`handleDecorations`,`updateColumnsOnResize` 每列取地图里第一个真实格子的宽度。我们自己读地图的地方(`holdColumnWidths`、`drawnColumns`、`canDragFrom`、`edgesOf`)按同一条规则跳过 0;缺格画成不可编辑的占位格,Tab 和表格菜单的命令执行前先补齐(`squareTable`)。补丁按版本号挂在 `patchedDependencies` 上,**升级这三个包时要连补丁一起重做**,并跑 `spaces/document/__tests__/` 下的 `document-pos-at-dom`、`prosemirror-skip-ignored`、`document-focus-keeps-scroll`、`document-table-selection-drag`、`document-table-short` 五个测试。
- **yjs 的撤销打着一个补丁** — `patches/yjs@13.6.33.patch` 在 `redoItem` 的父项链加两处检查，照 yjs/yjs#818 原样：多人协作时，撤销要恢复的项所在的父项被对方删除、文档又把它回收了，父项链走到的要么是 `GC` 结构，要么是内容已成 `ContentDeleted` 的 `Item`，库原样时后面的列表追溯、Map 右侧链或 `keepItem` 读这些结构没有的字段，抛 `TypeError`，这一步撤销整个失败(yjs/yjs#809);补丁让这一项按与对方改动冲突跳过，同一步里其余的项照常撤销，与库对 Map 键冲突的处理一样。`src/structs/Item.js`、`dist/yjs.mjs`、`dist/yjs.cjs` 三份都改。补丁按版本号挂在 `patchedDependencies` 上，**升级 yjs 时连补丁一起重做**(#818 发版后删掉补丁)，并跑 `packages/web/src/data/yjs/__tests__/yjs-redo-collected.test.ts` 和 `timeline-sources-lifecycle.property.test.ts`(首个样例是 Timeline 上找到的那组操作)，补丁丢失时两者都会红。
- **document 表格全屏(#1427)** — 表格自己的手柄菜单第一行「全屏」把编辑区铺满窗口,只显示这张表格;正文的其余块还在同一个编辑器里,由 `index.css` 的 `[data-table-fullscreen]` 规则藏起来,大纲和批注栏用 `<Activity mode="hidden">` 让开(折叠、收起和批注草稿都保留)。状态只在常驻插件 `document-table-fullscreen.ts` 里:进出全屏和「回到哪」都由它的 `apply` 在引起变化的那个事务里写下,所以隐藏的 Space 回来时也知道往哪滚(`use-table-fullscreen-shell.ts` 的 `scrollBack`)。**全屏期间,本地写到这张表格外面的事务被 `filterTransaction` 拒掉**(协作者经 Yjs 来的改动照常进),光标和选区由 `appendTransaction` 拉回表格,拖到正文上的东西(文件、别的应用的内容、块和文字)一律不接,表格自己的行列拖动照常落下;所以要写到表格外面的功能必须先退出全屏 —— AI 的插入和替换调 `leaveFullscreenForWrite`,Agent 提议卡的每次按下都先调 `setTableFullscreen(…, null)`。Esc 只在没有更上层的东西接它时退出(输入法刚结束的那一下、BlockNote 的建议菜单(`SuggestionMenu`)、链接工具条、AI 对话框都先接);右上角的退出按钮跟图片全屏的关闭按钮一样离角 16px,表格从正文右侧留白那么宽(`--doc-body-gutter`)的位置往下开始。
- **画布媒体节点的批注** — 图片、视频、音频节点的批注线程存在节点自己的 `data.annotationThreads`(BlockNote `YjsThreadStore` 的格式,写入经 `documentCommentAuth` 和大小门),随节点删除、随撤销删除回来,复制节点不带它(剪贴板的 `NOT_COPIED`)。建节点时播种空表,更早的节点由 collab 载入时补上(`services/media-annotation-seed.ts`)。每条线程的 `metadata.mediaAnchor`(`@breatic/shared` 的 zod schema)记写批注时节点的 `content`、时间点或区间、钉、图形和图形所在的帧;对话框和节点上的批注标记只看 `media` 等于当前 `content` 的线程,换图后旧线程留着,从历史恢复旧图时一起回来。交给 Agent 的节点快照(`attach-nodes.ts` 的 `snapshotOfPick`)把全部线程放在 `annotations` 里,每条标 `current`。批注对话框在 `spaces/canvas/media-annotation/`,视频经 `MediaPlayer` 的接口播放和读状态,不直接拿底下的元素。
- **document 批注的锚有两种** — 批注在字上时,锚是那段字上的 `comment` mark(记线程 id);批注在图片、视频或音频上时,正文不加任何标记,线程的 metadata 在建线程时写下那个块的 id(`{ mediaBlockId }`,之后不再改)。线程在不在、在哪,每次都从正文读:`document-comment-media.ts` 的 `commentPositions` 把字上的位置表和按 id 找到的媒体块合成一张表,批注栏的顺序、卡片和计数都读它;卡片引用、选中后滚过去(`commentedElement`)、正在读的媒体的画框(`use-media-comments.ts`)、给 Agent 读的 `lossy`(`anchoredMediaIds`)也都按这个 id 找块。块删了,线程就没有位置,撤销会写回同一个 id;复制、粘贴和复制式拖动都换新 id,所以副本不带批注,移动式拖动保留。每条线程各写自己的 metadata,两个人同时批注同一张图片都留得住。
- **document 正文的媒体上传**(#1574) — 媒体块的地址、宽高和上传状态都是正文 Yjs 文档里的字段，由后端写、collab 落进块，照画布节点的做法:插入待上传块时一并写 `uploadId` 和 `uploadHome`(这个 Document 的文档名);开凭证带 `upload_id` 和成对的 `upload_target`(`document`;Timeline 上传片段用 `timeline`,事件换成 `timeline-upload`、写进 Timeline 文档),地址拉取带 `upload_id`(只有 Document 用),记在票据那一行的 `space_upload_id` 和 `space_upload_target`;完成请求入队、地址拉取入队后 server 发 `document-upload` 的 `processing`,去重命中当场发 `completed`,收尾由 `announceUploadTerminal` 发 `completed` 或 `failed`(带内容的这两种发不出去时收尾抛错：上传收尾任务由队列重跑，地址拉取任务只跑一次、不重跑，去重命中、入队失败这些请求直接失败、由页面显示失败);collab 的 `applyDocumentUpload`(`@breatic/shared`)只写 `uploadId`、`uploadHome` 都对得上、`url` 还空着的块，写入不进任何人的撤销栈、不过客户端大小闸门。浏览器把字节交给服务端以后不轮询、不写结果，只留着这次上传的记录和来源供重试，块落了地址后放掉记录，块上写了不能重试的失败后放掉来源；块的显示读块上的 `uploadState`、`uploadFailure`、`uploadRetryable`;超时同画布节点由服务端判定，页面不计时，块在结束事件到达前一直是处理中。重试给块换新 `uploadId` 并清掉这几个属性；页面判断块属不属于这个 Document 用的是 collab 的同一规则(`uploadLandsIn`,`uploadHome` 等于文档名),不属于的块显示「上传没有完成」,粘到别的 Document 也不粘进去，提示 `spaces.document.media.stillUploading`。
- **document 正文的公式** — 公式是两种不含文字的叶子节点：块级 `mathBlock` 和行内 `math`，LaTeX 源码存在节点的 `source` 属性里（`@breatic/shared` 的 `document-schema.ts`），正文的光标、选区和删除都把公式当一个整体。节点视图在 `spaces/document/document-math.tsx`：公式用 KaTeX 画（选项与聊天共用 `lib/katex-options.ts`），点公式打开它下方的编辑框，框里的源码随打随写回 `source`。公式在纯文本和 Markdown 里写成 `$$源码$$`（行内）和 `$$` 独占首尾两行（块级）：写出走 BlockNote 的 `htmlToMarkdown`（`patches/@blocknote__core@0.56.0.patch` 改了它的行内分支），读入由 `document-math-markdown.ts` 先用 remark-math 摘出公式，再交给 BlockNote 解析。正文和聊天之间传的 HTML 里，公式是带 `data-math` / `data-math-block` 属性（值为源码）的元素（`lib/formula-source.ts`）：聊天回复的复制（`pages/project/chat/copy-formula-source.ts`）这样写，正文复制和拖块写的 `blocknote/html`、拖选区写的 `text/html` 也这样写（`document-math.tsx` 的 clipboard serializer）；正文复制和拖块写给别的应用的 `text/html` 走 `toExternalHTML`，是 KaTeX 的 MathML（带 TeX 注解）。粘贴时两个节点的解析规则认 `data-math*`、KaTeX 的输出和带 TeX 注解的 MathML。正文自己拖出的内容（HTML 同时带 `data-pm-slice` 和 `data-content-type`）与复制写的 `blocknote/html` 是同一份剪贴板 HTML，`document-paste-read.ts` 的 `readTransfer` 按同一条切片路径读，所以拖放和粘贴落下的结果一样
- **document 正文的斜杠菜单** — 光标停着、没选中内容时，在行首、空格后或 Shift+Enter 换出的行首打 `/`（全角斜杠、顿号也算）弹出插入列表。触发和查询跟踪用 BlockNote core 的 `SuggestionMenu` 扩展，`patches/@blocknote__core@0.56.0.patch` 改了它的 `apply`：光标离开这一块、进了代码块、触发字符已不在原处，或查询起点映射不回来时关菜单。能不能打开只看 `document-slash-trigger.ts` 的 `slashMayOpen`（光标前一个字是行首、空白或硬换行）；选区上打的触发字符按普通字符替换选区。输入法打出的触发字符在 `compositionend` 之后补开，组字从选区上开始的不开。菜单本身（定位、键盘、筛选、选中）是 `DocumentSlashMenu.tsx`，键盘在编辑器 DOM 的捕获阶段接、焦点一直留在正文；列表和画灰跟加号菜单、「在下方插入」共用 `document-insert-entries.ts`（`insertReach`）。选中时 `document-slash-pick.ts` 先删掉斜杠和查询，再走 `fillEmptyRow` 或 `insertBelow`，两步放在同一个撤销步里；媒体等文件落下时才删。表格外框（`DocumentTableScroller`）在自己的 React 根提交时才把 `<table>` 挪进滚动框，挪动会把落在表格里的页面选区端点收拢到表格前面，ProseMirror 又会把页面选区读回来，所以 `document-table-nodes.tsx` 的 `moveKeepingSelection` 在挪之前记下选区，有一端在表格里就原样放回；正文有焦点时新建的表格（斜杠菜单插入、撤销恢复）光标和选区因此留在原处。
- **活动区域(键盘与剪贴板归谁,#168)** — project 页分两个区域,根节点挂 `data-region`:`ProjectPage` 的 `<section>` 是 `space`(标签条加它下面那个 space),`AgentColumn` 的根是 `agent`。**活动区域存在 `stores/ui.ts` 的 `activeRegion`**(初始 `space`,换 project 回到 `space`),写入只经 `features/active-region/use-track-active-region.ts` 的 `claimRegion(region)`(交给 `space` 时顺带清掉不在 space 里的文字高亮),两个调用方:同文件的 tracker —— `document` 捕获阶段的 `pointerdown` · `focusin` · `drop` 共用一个 handler(捕获阶段是硬要求:`suppressTooltipFocusOpen` 在 focus 事件上 `stopPropagation`;`drop` 单列是因为从桌面拖文件进来既不按下指针也不移焦点)。以及画布接下一次粘贴的时候(`CanvasSpace` 的 `onPaste`:粘贴出来的节点被选中,随后的撤销 / 删除 / Escape 归画布)。焦点去顶栏、进浮层、出窗口,以及滚轮,都不改它。**读的一侧是 `features/active-region/keyboard-scope.ts` 的 `regionOwnsKeyboard(target, region)`,它只回答区域归属**:祖先链不经过任何 `data-region`、又不是 `<body>` 的目标不归任何人(portal 到 `<body>` 的浮层、顶栏、**两列之间那个可聚焦的拖动手柄** —— 它 `tabIndex=0`、住在两个区域之间,Tab 顺序是 agent 列 → 手柄 → space 区,聚焦在它身上时按 Delete / Cmd+C 落回浏览器默认),其余交给 `activeRegion`;`regionOf` 是读 `data-region` 的唯一处。**光标在字段里归谁由各出口自己问** —— 撤销重做 · 粘贴 · 复制 · 编组 · 复制副本 · 删除各加一句 `isEditableTarget`(这六个键在字段里由字段或浏览器回答),两个 Escape 出口不问(Escape 在普通编辑器里没有原生行为,而 prompt 框和裁剪浮层都在 space 区域内)。**删除键从 xyflow 接管**:`deleteKeyCode={null}` 一个监听都不注册,画布自建 handler 照搬库的语义(带修饰键不删;按住只删一次而每次重复仍 `preventDefault`,所以 `preventDefault` 排在重复检查前)。**Ctrl/Cmd+A 由 `lib/use-block-select-all.ts` 在光标落不下去的地方吞掉**(放给浏览器就是全选整页),判据认 `event.key` 或 `event.code === 'KeyA'`(非拉丁布局那个键送别的字母而浏览器按位置触发),字段与 document space 各留各的;它挂在 project 页、随页卸载。**屏幕上**:当前 space 标签的文字和 Agent 列头部的文字跟着区域走(活动侧 `foreground`、闲置侧 `muted`),当前标签的填充不动 —— 它回答的是「哪个 space 是当前的」;非当前标签的 hover 文字同样跟随。
- **Agent 列的宽度(可拖,#169)** — project 页的两列是 `react-resizable-panels` 的 `Group`,Agent 列 `320..640`、space 区最低 `420`(user 2026-08-28 定;能量出来的是「必须有个下限」——画布工具条 317px 不缩、离右边 16px,所以 333 以下撤销按钮开始被切,320 时切掉 13px),中间那根手柄 1px,**它带 `z-10`** —— 它接指针的那 9px(透明 `::before` 左右各 4px)向右伸进 space 区,而画布的 `.react-flow__pane` 是 `position:absolute; z-index:1`,不抬起来右半边就被画布盖住:在那几像素上按下,DOM 认作点画布(画布开始框选并抓走指针捕获)、库仍认作拖手柄(它自己在 document 上算 hit rect,不看层叠),松手时 `pointerup` 去了手柄,画布等不到自己的结束事件,选框就一直画下去(#184 实测,`agent-column-handle.spec.ts` 钉住)。**手柄是 Group 的 flex item 而不是 panel**,所以两列真正分的宽度是 `Group.clientWidth` 减掉它 —— 库把各 panel 的份额算成百分比,少减这 1px 会让还原出来的像素值一直偏。**页面底线 `320 + 1 + 420 = 741` 恒定**:窄于它,project 页在自己的横向 `ScrollArea` 里滚(顶栏跟着一起滚,只在 project 页这一层),两列都不再让步。**恒定这件事是承诺的一部分** —— 折叠 Agent 列不降低它,身份从 editor 变成 viewer 也不降低它:这两样都会在页面开着的时候变,底线跟着变就等于页面在用户脚下改形。**宽度是两个独立的事实,不是一个**:用户拖到的那个值(`use-agent-column-width.ts` 的 `setWidthRef`,同时进 localStorage,**一个全局值、不分 project**),和此刻渲染出来的那个值(`agent-column-width.ts` 的 `resolveWidth` 从前者推)。库只存一个 layout 并按约束覆写它,所以被窄窗口挤过的列会永久丢掉用户设的宽度(实测:设 640 → 窄到 900 → 再拉宽,停在 579)。**只有 `meta.isUserInteraction` 那一支写用户设定值**,其余每一次(窗口缩放、约束重算、挂载)都是库自己到达的宽度,合规就接受、不合规就 `panel.resize` 推回去;两支都从库交回的 layout 里读宽度,不问 `panel.getSize()` —— 布局变更是同步报的,那时 React 还没重渲,键盘连按会存下上一次的值。
- **Space 标签条与每个 Space 的相机(#2165)** — 开着哪些 Space、什么顺序、当前显示哪个,加上每个 Space 的画布相机(`x` / `y` / `zoom`),一起存在这台浏览器里(`STORAGE_KEYS.projectTabs`),**不进服务器**。唯一读写点 `src/lib/project-tabs-storage.ts`,按 **userId → projectId → spaceId** 寻址 —— 同一台机器上两个账号访问同一个 project 各看各的,同一个账号换一台机器也各管各的。首访(这台浏览器在这个账号下没来过这个 project)从 `createdAt` 最新的那个 Space 开始(`@breatic/shared` 的 `initialOpenTabIds`),之后打开的是上次离开时那条。**相机在它被放到位之后才存,而自动取景也算一次放置** —— 一个只是被打开过的 Space 会留下取景给它的那个相机,下次开在那上面。要挡的窗口更窄:画布开在恒等变换上、要等节点量完才自动取景(61 个节点实测 118ms),在这个窗口里离开会把原点当成用户选的视角存下去,而一个存了相机的 Space 从此不再自动取景。判据因此是 ReactFlow 报没报过 `onMove` —— 它为自己的取景和用户的手势都报,且早于被延后 150ms 的那个结束事件;**空画布取景时什么都没动、也就什么都不报**,所以画布上没东西的 Space 存不下相机、照旧 `fitView`。要重新取景的用户用工具条的「适应视图」。读回来的相机要过校验(有限数 + 缩放落在画布允许的范围内),**一个通不过的相机只让那一个 Space 回到取景,标签条照常还原**。
- **Space 标签任务提示** — `pages/project/chrome/tab-bar/use-space-task-status.ts` 汇总当前浏览器已有的 Space 前端操作、Canvas waiting 标记、Generate/Understand/Transcribe/mini-tool 请求、任务行 Retry、共享节点 `taskCounts.running` 和现有协作者 activity，Motion Space 另读本 Space 进行中的执行数(`useMotionRunning`),3D Space 另读本 Space 的任务列表(`useSpaceTasks`,有 running 行就算忙),两者都在 Space 文档里的变化版本号一变时重读,不按定时器读,本地文件的后台上传作为 Space 前端操作计入;任一来源忙时在标签最左侧显示一个 loading。共享计数和协作者活动按本端收到的状态读取。标签观察位于内容 `React.Activity` 外，切换 Space 后继续更新；`data/yjs/use-canvas-task-state.ts` 观察 canonical 文档，`collab-socket.tsx` 的 `useDocProvider` 只读订阅现有 provider 身份，连接仍由原 acquire/release 管理。标签提示随各来源既有生命周期变化，关闭保护继续读取原前端 operation 引用。
- **切走的 Space 只隐藏、不卸载** — 每个打开的标签是一个 `pages/project/OpenSpace.tsx`:连接(`SpaceConnection` 调 `useSocket`)从打开到关标签一直挂着,不管它在不在屏幕上;正文第一次显示时才挂,之后切走用 React 19.3 的 `<Activity mode="hidden">` 隐藏,切回来跟离开时一样(相机、框选、节点组件、面板、编辑器的光标和撤销、草稿、正文滚动位置);关标签才卸载。canvas 和 document 走同一套。隐藏时 React 跑 effect 清理、显示时重跑,而 DOM、state、ref 都留着,所以**正文里的代码要按这个前提写**:清理里拆掉的东西,显示时要能重建;effect 重跑不能把用户的东西当成依赖变了而重置(用上一次的值比较,只在真变了时重置);在 effect 之外建的监听和库实例照样活着。几条已定的做法:ReactFlow 隐藏时不 `reset()` store(`patches/@xyflow__react@12.11.2.patch`);画布会话状态按 Space 存在 `stores/canvas-session.ts`,关标签时 `drop`、离开 project 时 `clear`;画布里的提示词和文本节点编辑器存在 `spaces/canvas/kept-editors.ts`,不随组件卸载销毁;全屏打开的文本节点和提示词用各自的键,由持有全屏状态的一方结束(文本节点是 `TextNodeFullscreen.tsx` 的关闭,提示词是面板容器调 `useEndFullscreenEditor`),框随关闭一起卸载,所以结束不挂在框组件上;BlockNote 找拖放落点时跳过看不见的编辑器(`patches/@blocknote__core@0.56.0.patch`);隐藏中被关掉的标签不会再跑一次清理,所以比组件活得久的东西挂在拥有它的缓存上释放:document 快照面板的预览编辑器隐藏时照样留着，面板关闭时由组件清理释放，隐藏中关标签时随正文编辑器被逐出一起释放(`document-editor-cache.ts` 的 `onEvict`)。**隐藏的 Space 还在页面上,只是看不见** —— 读整页状态(DOM 选区、`document.querySelector`)的代码要判断对象看不看得见:画布复制处(`CanvasSpace` 的 `onCopy`)把锚点看不见的非折叠选区当作没有选区。切回来时光标放回离开时那个框:`SpaceOutlet` 外层 `onFocusCapture` 记下最后获得焦点的元素,经 `lib/use-focus-return.ts` 放回(`preventScroll`),文档正文、文本节点、提示词这几个编辑器各自调它。
- **画布剪贴板(组感知 + 带全部内容 + 居中)** — **系统剪贴板单一来源**:`paste` 标记载荷(`node-clipboard.ts` 的 `CLIPBOARD_MARKER`,第 `CLIPBOARD_VERSION` = 2 版)→ 克隆;document 正文里复制的、只有图片 / 视频 / 音频的内容(剪贴板 `text/html`,`document-media-paste.ts` 的 `documentMediaPaste`)→ 对应的媒体节点:一个就是一个节点,名字取说明文字、没有就取文件名(截到 `MAX_NODE_NAME_LEN`);多个就进一个新组「N files」,每行四个(跟多文件拖放共用 `drop-layout.ts` 的 `batchLayoutAt` / `batchGroupName`);标着 `data-upload-pending` 的块(复制时还在上传)不粘,由 `spaces.document.media.stillUploading` 的 toast 计数;这些节点在载荷里标 `original: true`,克隆时不加 `COPY-` 前缀、保留内容;其余文字(含夹着文字的正文媒体)→ 文本节点。**复制带上除历史以外的全部内容**:`captureClipboard(targetIds, allNodes, dataOf, allEdges, source)` 经 `dataOf` 读每个节点存储里的完整数据(`data/yjs/node-data-snapshot.ts` 把 Yjs 树转成普通 JSON),**组感知**——选中组连成员一起捕获(成员解算成绝对坐标 + `parentId` 链回组、去重),两端都在载荷里的连线、以及从没被复制的上游节点连进被复制节点的连线一并带上(克隆时两端都被复制的重建,上游那条只在粘贴回原 Space 且上游节点还在时保留(`keepUpstreamFor`),其余丢掉);`cloneForPaste(payload, createdBy, offset, options)` 克隆时去掉 `NOT_COPIED`(`locked` · `taskCounts` · `taskResultEventId` · `miniToolResultOrigin` · `errorMessage` · `landedBy`,副本一律不锁;另加 `RETIRED_NODE_FIELDS`,即 `packages/shared/src/types/canvas-node.ts` 里的 `focusImages` · `focusUploads`,已删除的焦点裁剪留在旧文档里的数据,同样不进「添加到 Agent」的快照和粘贴进 Agent 输入框的卡片),没有内容的节点另去掉 `NODE_MEDIA_KEYS`(六个媒体字段;节点还没有内容时它们描述的是这次运行预计的结果,不是内容),父在载荷内 → 重挂克隆出的新组 · 父是载荷外已存在组 → 回原组(`externalParentAbs`,锁定组跳过 → 副本顶层)· 都不在 → 顶层;**`COPY-` 前缀**只加在「根」克隆。提示词、歌词、分镜里的 `@` 引用:指向一起复制的节点 → 改指向新节点;指向保留了连线的上游节点 → 保留;其余 → 变成写着原名字的普通文字。**资源和历史由服务端按落点处理**:`paste-addresses.ts` 收集副本里每一个指向我们存储的地址(视频与封面成对),`pastePayload`(`use-node-creation.ts`)发 `POST /canvas/paste`,`pasteAssets.service.ts` 按目标 Studio 登记——目标 Studio 已有同一份内容(按 hash)就用那一条、不新增,没有才按源账本行在目标 Studio 新建登记;任何账本都找不到的地址不登记、原样保留;只有需要新建登记且目标 Studio 存储已满时才答 507(文案同上传的存储已满),一行都不写。只给了视频地址、没给封面的(正文块只存视频地址),服务端用账本里 `coverKeyFor(视频的 key)` 那一条封面,别的 key 下的封面一律不认;一次粘贴的全部地址由 `findByStorageKeys` 一次查出(账本行一次查询，视频封面一次联查)。答复是 `CanvasPasteAnswer { map, media }`:`map` 是旧地址 → 目标 Studio 的地址,`media` 是目标 Studio 账本里每个新地址的媒体信息(`materialFacts`);前端先把地址替换回副本,再由 `fillMissingMedia`(`paste-addresses.ts`)只补副本缺的媒体字段,然后**一次写进画布**,节点历史缺的封面和媒体信息同样从账本补;每个有内容的副本写节点历史:内容地址在账本里找得到的图片 / 视频 / 音频是一条「上传」,结果条里其他完成的结果各再一条「上传」(`historyItems`),正文不为空的文本是一条「快照」;组、空节点和地址找不到登记的副本不写。粘贴和复制副本不开上传任务、不写项目活动。**节点放置统一居中**:创建(库 / 右键 / 拖放 / 文本粘贴)经 `useNodeCreation` 让节点中心落目标点(`centerToTopLeft` + `EMPTY_NODE_SIZE` 288×192);Cmd+V 粘贴节点由 `pasteOffsetFor` 定基准落点:载荷来自当前 Space 且包围盒**跟真实视口相交** → 落旁 +24;否则包围盒**中心**落视口中心;右键粘贴把包围盒中心落在光标处。**每一次粘贴都避开已占的位置**:唯一入口是 `useNodeCreation` 返回的 `stepPaste`(`pastePayload` / `pasteTextAt` 和 `processFiles` 的粘贴模式都经过它);判据是粘贴生成的每个节点的左上角,只要有一个跟当前 Space 已有节点的左上角横竖都相距不到 24,整批往右下挪 24,直到没有一个重叠;已有节点的位置由 `readNodePlacements` 从 Yjs 文档读(组内成员加上组的位置)。复制副本(`duplicateTargets`)= 同一套捕获 + `pastePayload`,落旁 +24,进已有组时组自动扩展保 24px(`planDuplicateGroupGrowth`)。**粘贴出来的副本被选中、在屏幕上、拿到键盘**:Cmd+V、右键菜单粘贴、复制副本、文字和图片粘贴都经 `CanvasSpace` 的 `selectPasted(ids, sources)`;选中后 `focusFirstCopy` 逐帧等——焦点还在菜单里(菜单关闭动画期间)就等、只看仍被选中的副本(这批不再被选中就停)、等 xyflow 量完全部副本——副本没有整块在视口里就经 `panToFrame` 保持缩放、`interpolate: 'linear'` 300ms(`FRAME_PAN_MS`)平移过去(`framedBox`:副本整体放得进视口就框整体并尽量连原件一起框,放不进就框第一个副本;`frameBuiltNode` 判要不要动),然后聚焦第一个在页面上、可见、与画布可见区域重叠的副本(`preventScroll`)。方向键沿用 xyflow 自带处理(焦点在节点或多选框上才移动)。**右键「粘贴」**经 `lib/read-clipboard.ts` 的 `readClipboardItems()` 读 `navigator.clipboard.read()`(在点击里调,Safari 要求用户手势;Chromium 上带 `unsanitized: ['text/html']`,拿到的 HTML 保留 `data-*`):`image/png` → `processFiles` 的粘贴模式落在右键处;其余文字连同 `text/html` 走与 Cmd+V 相同的分发。**粘贴进 Agent 输入框**得到与「添加到 Agent」逐项相同的卡片(`pick-for-agent.ts` 的 `pickForAgent`,画布上没有这些节点时从剪贴板快照建一个临时文档读)。`copy`/`paste` **事件对称用 `clipboardData`**。监听挂 `CanvasSpaceInner`,依次问 `readOnly` · `canvasTakesPaste(target, text)` · `isEditableTarget`(见「活动区域」条)—— `canvasTakesPaste` 在 space 持有键盘时放行,另外**带画布标记的文字**在目标属于任一区域或是 `<body>` 时也放行(目标在浮层 portal 里时不放行),接下后经 `claimRegion('space')` 把键盘交给画布。**载荷里标了 `external: true` 的图片节点**(Agent 列复制搜到的图片时写的,内容是外部地址):`cloneForPaste` 建空图片节点、不带 `COPY-` 前缀也不写内容,`pasteOffsetFor` 让它落在视口中心,`pastePayload` 随后对每个节点调 `canvasApi.ingestUrl`(`POST /canvas/ingest-url`)由服务端拉进存储后写回地址,被拒时按状态码弹存储已满 / 上传失败的 toast(`ingestRefusalToastKey`);copy 在这几条之前先让路给任何活的文字选区。
- **节点分组 group(Figma-Frame)** — `group` 是容器节点,**自有权威尺寸**(`data.width`/`height` 存 Yjs)。**创建路径**:框选 ≥2 散节点 `Cmd/Ctrl+G` / 浮动菜单成组 / **一次交进来 ≥2 个文件自动成组**(`CanvasSpace.tsx` 的上传编排,同走 `planGroupCreation`,成员一个都没被选中)/ **落地一份提议时新节点 ≥2 个自动成组**(`use-node-creation.ts` 的 `placeProposalAt`:Agent 提议用提议里的 `groupName`,套用模板用模板名;成员只有新节点,当前节点已在未锁组里或本实例节点在未锁组里时改为加入那个组,规则见「生成模板」一节);`Cmd/Ctrl+Shift+G` / 菜单「取消编组」只释放成员、删组框;菜单「删除编组」连成员一起删(`groupDeletionIds` 级联)。**成员归属经 ReactFlow `parentId`**(成员存相对父组坐标),渲染前 `topoSortByParent` 拓扑排序父先于子,组压成员之下(zIndex 0);**拖组带成员由 ReactFlow `parentId` 原生跟随**(不再 `moveGroup`-delta)。**手动 resize**:选中未锁组渲 `GroupResizer`(8 个 `NodeResizeControl`,4 边 + 4 角),每控件按成员包围盒翻成一个 `minWidth/minHeight`(`groupResizeBounds`)→ ReactFlow **原生几何夹**硬停在「成员 + 24px」、快拖不越界(替掉早期 `shouldResize`+commit 钳位补丁)。**只扩不缩**:成员超框 / drag-stop 时 `expandGroupToWrap` 自动长大保 24px、永不自动缩(`group-geometry.ts` 纯函数)。**入组判定中心点**:节点 drag-stop(`planGroupDragStop`)/ 组 resize-stop(`planResizeJoin`)散节点中心落框 → 进组。组属性:7 彩 palette 背景色(+无色;旧 status token 名零迁移归一)+ 双击改名(手动建的默认 `Group`,**上传批次建的开局带一个随机 tint 和 `N files` 名字,落地提议建的带一个随机 tint 和提议的组名**(`groupBackgroundFor` 从 `GROUP_BACKGROUND_TINTS` 等概率抽,让同一点上的两批不是同一个框画两遍),之后颜色和名字都归用户;`useInlineRename` 共用 hook,`displayName` 经 `lib/use-held-name.ts` 的 `useHeldName` 桥接 commit→Yjs 回流空窗免闪老名;项目页的 Space 标签、顶栏项目标题、Agent 列会话标题用同一个 hook,保存被拒时回到原名)。组保持平铺不嵌套;创建 `GROUP_PADDING=24`、`GROUP_MIN_SIZE=40`。**画布锁语义(两作用域)**:① **节点自身锁**(`data.locked`)冻结该节点一切 —— 内容编辑 + 删除 + 改名 + **移动**;内容突变门(编辑 / 生成 / 上传 / 重置空图)读节点自身 own-flag(`isNodeLocked` fresh)。② **group 锁**只冻成员**几何**(移动 `draggable=false`)+ **结构**(增删成员、禁解组、拒拖入新成员、整组移 / 删)+ **组身份**(组名 / 位置 / resize),**不冻**成员内容 / 名字 / 生成 / 上传(那些各走成员自己的 own-flag)。删除守卫 `onBeforeDelete` + `filterGatedDeletion`(veto 锁节点 ∪ 锁组成员 ∪ handling 节点;`lockedNodeIds` = own-locked ∪ 锁组成员,喂移动冻结 + 删除两处)。**边永不锁门控**(节点锁 group 锁都不锁 —— 边是逻辑关系非几何,`onConnect` + 剪刀 `deleteEdge` 皆 ungated)。**复制副本不被锁挡**(副本始终 unlocked)。**撤销不被锁挡**(per-user `Y.UndoManager` 在锁守卫之下);后端不检测(前端 gating)。全部经 Yjs 协作同步。
- **画布右键菜单** — 5 场景自定义右键菜单,**范围 A**:画布表面(pane / node / group / selection / edge)`preventDefault` 系统菜单 + 出对应自定义菜单;文字输入区(Chat 输入 / 文本节点编辑态 / Project 标题 / 改名 input)**不拦、保留系统菜单**(`onNodeContextMenu` 经 `isEditableTarget(event.target)` 放行)。菜单项:空白处=新建节点(4 模态)+ 粘贴;单节点=生成 / 上传 / 替换(image·video·audio·text,在画布上点选同类节点,用它的内容替换;旧内容和新内容先经 `POST /canvas/paste` 记进节点历史再写入,`replace-content/replace-node-content.ts`) / 重置为空图(仅 image) / 历史(image·video·audio·text) / 保存快照(text) / 下载(image·video·audio) / 理解(image·video·audio) / 转写(video·audio) / 工具(子菜单,列出这个节点能跑的 mini-tool;节点还没有内容时整行置灰) / 复制 / 复制副本 / 改名 / 锁定 / 添加到 Agent / **删除节点**;单组=**复制 / 复制副本** / 取消编组 / 改名 / 锁定 / 添加到 Agent / **删除编组**(组的复制 / 副本连成员整组克隆);多选=编组 / 复制 / 复制副本 / 添加到 Agent / **删除选中**。**添加到 Agent 是倒数第二项、自成一组**,上面一条分隔线、跟删除之间再一条 —— 删除单独一组。一次点击把选中的这片画布作为一项挂进聊天输入框上方那一栏;连线=删除。组件 `CanvasContextMenu` / `NodeContextMenu` / `SelectionContextMenu` / `EdgeContextMenu`(全用 vendored `dropdown-menu` + 零尺寸光标锚)。**删除文案按目标区分**(`deleteNode` / `deleteGroup` / `deleteSelection` locale 键);**所有删除统一走 `gateBlockedDeletion` 守卫**(`onBeforeDelete` pre-veto → `filterGatedDeletion`;由 `lockBlockedDeletion`/`filterLockedDeletion` 改名)+ **级联**(框选 / 组删经 `selectionDeletionIds` / `groupDeletionIds` 连成员删),锁定项被拦弹 toast,read-only 不被绕过;**边永不锁门控**(删边只跟随端点是否真删,防悬空)。复制 / 粘贴走 `navigator.clipboard`(同 Cmd+C/V),失败弹 toast;复制副本 = `duplicateTargets`(`CanvasSpace` 经 `captureClipboard` + `pastePayload`,组扩展走 `planDuplicateGroupGrowth`,**组感知 + 落旁 +24 + COPY- 前缀**,见画布剪贴板条);**复制副本不被锁挡**(锁定节点 / 组也能复制、副本 unlocked)。改名经 `pendingRename` store 信箱 → `NodeIdContext` → `useInlineRename` 认领(触发推迟到菜单 `onCloseAutoFocus` 避开 Radix focus trap)。**快捷键提示平台感知**(`format-shortcut.ts`:mac `⌘C/⌘D/⌘V/⌫` · Windows `Ctrl+C/Ctrl+D/Ctrl+V/Del`);复制副本接 `Cmd/Ctrl+D` keydown(`matchDuplicateShortcut`,双平台)。**viewer(read-only)右键不出任何菜单**。
- **localStorage key 集中 + 统一前缀** — 所有浏览器持久化(localStorage / sessionStorage)key 走集中注册表 `src/lib/storage-keys.ts`(`STORAGE_KEYS.*`),全部带 `breatic.` 前缀(防同源下跟浏览器扩展 / 未来兄弟应用静默撞键)。callsite 引 `STORAGE_KEYS.*`、不硬编码裸 key 字面量;新 key 加进注册表。唯一例外:`src/index.html` 的 pre-React inline 主题脚本(模块图加载前跑、无法 import 注册表)硬编码 `breatic.theme` 字面量,前缀仍受守卫检查。值一律存纯值(字符串原样,布尔 / 数字存 JSON),按账号分的偏好放在一个键里按账号 id 分:`breatic.projectTabs`(账号 → project → 标签条、镜头、Agent 面板是否打开)与 `breatic.userPreferences`(账号 → Agent 列宽、Studio rail 分区、画布小地图与吸附、document 标题大纲开合),两者经 `lib/account-record.ts` 读写;项目页在 `ProjectWorkspace` 挂载前用 layout effect 把 Agent 面板开关、画布小地图与吸附、document 标题大纲开合装进 store。旧版本写过、现已不读的键列在 `RETIRED_STORAGE_KEYS`,应用启动时删除。由**两半**强制(CI 硬失败):`.ts/.tsx` 走 ESLint 规则 `breatic/storage-key-prefix`(AST 判定,比旧正则多抓 `localStorage['key']` 括号取值、无插值模板字面量、同行两处访问算两条;测试文件豁免——测试传给 hook 的 key 是测试输入、不是产品持久化 key);`index.html` 走 repo-lint 的 `storage-key-prefix-html`,因为 **ESLint 结构上看不到 html**——而那段 inline 脚本恰好是唯一「结构上无法 import 注册表」的调用点,也就是最可能手写裸 key 的地方。

### Naming conventions

| 文件类型 | 命名 | 例 |
|---|---|---|
| 有一个主组件的 `.tsx`(其余导出是它的配套) | `PascalCase`(= 主组件名) | `AppRouter.tsx` `SelectionBubbleBar.tsx` |
| 没有主组件的 `.tsx`(一组零件、context、编辑器节点、路由) | `kebab-case` | `section-chrome.tsx` `canvas-context.tsx` `routes.tsx` |
| React hook `.ts/.tsx` | `use-foo-bar`(导出名 `useFooBar`) | `use-project-members.ts` `use-socket.ts` |
| 其他 `.ts`(util / data / config / store) | `kebab-case` | `mini-tools.ts` `base-path.ts` |
| 测试 | 跟被测对象同名 + `.test`,**放被测对象同级的 `__tests__/` 目录**(不与源码平铺) | `data/__tests__/use-project-members.test.tsx` |
| 目录 | `kebab-case` | `data/yjs/` `features/active-region/` `spaces/canvas/mini-tool/` |

**测试文件位置(MANDATORY)**:所有 `*.test.{ts,tsx}` / `*.spec.{ts,tsx}` 一律放**被测对象同级的 `__tests__/` 子目录**,禁止与源码平铺 colocated。判定题:**这是测试文件吗?是 → 放同级 `__tests__/`,没有第二个位置**。`breatic/test-file-location` CI 强制(web 以外各个包 + web + `eslint-rules` + `repo-lint` 的源码树里,出现任何 `__tests__/` 外的测试文件即 fail;规则的保障是它自己的单元测试 —— 旧守卫那个 `--self-test` 第二入口随 shell 脚本一起删了,被测物不再兼任裁判)。命名(`.test` 后缀)与位置(`__tests__/`)是两个正交维度,都强制。

### Routing

- `/` → 重定向 `/studio`
- `/studio/*` — studio layout route(`StudioLayout`):常驻左 rail + 顶栏挂一次,子路由出 `<Outlet/>`,切 studio 不重挂 rail(chrome 改造片)
  - `/studio`(index)— 跨 studio「最近」落地页(`StudioRecentPage`;per-user,无独立分享 URL,没有 `/studio/recent`)。走 `GET /api/v1/studios/recent`(挂复数 `studios` app,非 `/studio/:slug`,避 `:slug` 撞;`project_last_opened` 表按 **本人最后打开时间**倒序、访问过滤=仍是项目成员才返〔有 active `project_members` 行,跟能不能打开项目是同一个条件〕,被移出 / 软删 / 已归档的不返),wire `RecentItem` 经 `recent-mapper` 派生成卡片视图,卡片链到 `/project/{slug}-{uuid}`。空态被动(无创建 CTA,rail 才有创建入口)。页面进入按账号、Project及路由激活持有稳定visitId，并请求 `POST /api/v1/projects/:id/opened`。首次准入经`assertAccess('viewer')`，访问回执与`project_last_opened`在同一事务内记录服务端确认时刻；原编号重放保留原时刻和Recent顺序。确认后刷新Recent及Studio项目列表，原回执恢复沿下文Durable account activity协议处理。**建项目落点 = 跳进项目页**(decision B:`useCreateProject` onSuccess `navigate('/project/{slug}-{uuid}')`,进页即记一次打开,新项目自然入「最近」)
  - `/studio/:slug` 与 `/studio/:slug/:tab/*` — studio 容器(`StudioContainerPage`)。**分区在地址里,不在组件状态里**:每个分区各有自己的地址(默认分区 projects 的地址就是 `/studio/:slug` 本身、不带段),所以某个分区可以单独发链接、刷新停在原处、前进后退在分区之间走。**分区条是 `<nav>` 加 `<Link>`,不是 ARIA tabs 控件** —— tabs 控件按方向键会边移焦点边激活,接上导航之后扫一遍就要按同样多下后退才出得去;链接把「移动焦点」和「去」分开(Tab 移动、回车才走),顺带拿回中键新标签页打开与右键复制链接,当前项标 `aria-current='page'`。资源存在与否由第二段 slug 的详情接口判定；第三段及之后的未知后缀保留原地址并显示默认分区，不触发 404。已知分区照常解析；访问当前角色不可见的已知分区仍 `replace` 回 `/studio/:slug`;判定与地址构造都从 `STUDIO_TABS` 派生,单一真相源在 `studio-tabs.ts`。按 `myStudioRole` 分叉:**成员**(非 null)按 `STUDIO_TABS` 的顺序看到项目 / 已归档 / 作品 / 成员 / 积分 / 设置,其中已归档和积分只有 admin 看得到(admin 6 个、其他成员 4 个;作品是空壳;个人 studio 同样如此[成员 tab 个人=只读单成员、A 方案];**team studio admin 管理成员**(片3:邀请按邮箱建立账号邀请或邮箱邀请(独立 `studio_invitations` 表):账号邀请建立铃铛通知,未注册邮箱在启用邮件时接收邀请注册邮件、验证同一邮箱后原行转换并建立通知;被邀请人经统一确认页接受才入伙(完整生命周期见 [Email invitations](#email-invitations))(admin 在成员 tab 见「邀请中」pending、可撤销),accept CAS 串行化(铃铛+邮件双路只生效一次)、镜像转让握手但真相源是 invite 行非通知 / 移除单事务级联清本 studio 全项目访问+owner 项目转 admin(Project 换 Owner 的两条路径——转让被接受、旧 Owner 离开或被移出——都经 `onProjectOwnerChanged` 把挂着的加入申请和角色升级申请改发给新 Owner)/ 改角色 creator↔member / 转让管理员两段式握手经站内通知确认+过期期限读 `config/limits.yaml` 的 `decision_window_days`、不收积分));**非成员**(null,decision A 公开门面 200+null)= 无 tab + 作品空态(`NonMemberView`,不下发私货)。项目 tab 走 `GET /studio/:slug/projects`(studio 成员看到这个 studio 全部未归档的项目,每项带自己在项目上的角色,不是项目成员的为 null;点这种项目弹 `JoinProjectDialog` 申请加入,不跳页)、已归档 tab 走同一个接口加 `?archived=true`(只有 admin 能取,其他人一律 403)。两个列表都按 keyset 分页(每批默认 50、上限 100,`config/limits.yaml`),`?sort` 选排序(项目:最近打开 / 最近修改 / 名称 / 创建时间;已归档:归档时间 / 名称 / 创建时间;排序和列表不配回 422),`?cursor` 是上一页的 `nextCursor`(时间以 epoch 微秒整数携带,读不了的游标按第一页处理并记一行 warn),名称按请求的界面语言选 ICU 排序规则;总数只在第一页返回。「最近打开」按当前用户自己的打开记录算;「最近修改」读 `project_edits`(collab 在 Space 存储和 Space 改动后写、server 在改名 / 改简介的事务里写;换封面在封面落到 Project 的那次事务里写:新上传的封面在上传登记时由 worker 处理「上传完成」消息时写(`landPicture`),去重命中已有图片时由 server 在开票据那一步写(`pointAtPicture`)),没有记录时取创建时间。前端排序和网格 / 列表视图按 studio、按标签记在浏览器里;两张列表的每张卡片都带服务端按 `projectGovernance.projectPermissions` 算好的 `canManageMeta` / `canDuplicate` / `canArchive` / `canRestore` / `canLeave`,卡片 ⋯ 里显示哪几项只看这五个标志;还在复制中的 Project(`copying`)卡片和列表行显示转圈和「Copying」,点不开、没有 ⋯(`canLeave` = 未归档且自己是这个 project 的 editor 或 viewer,点下去走 `DELETE /projects/:id/membership` 退出;owner 先转让才能退,归档后成员不能变动)、成员 tab 走 `GET /studio/:slug/members`(JOIN 各成员个人 studio 显示名;admin viewer 另带 pending invitations)+ 片3 写端点(`POST/DELETE/PATCH /studio/:slug/members` + `POST /studio/:slug/transfer-admin`,`requireStudioRole('admin')` 守门);通知系统(`notifications` per-user inbox,`expires_at` + **23 live type**〔3 access role-upgrade(request/approved/rejected)+ 4 studio(invite_request actionable+TTL / invite_accepted / transfer_request actionable+TTL / transfer_approved)+ 7 project(invite_request/accepted / transfer_request actionable+TTL / transfer_approved〔owner 转让,migration 0039〕/ join_request actionable+TTL / join_approved / join_rejected〔加入申请,migration 0082〕)+ 3 membership(ended / upgrade_incomplete,migration 0056;subscription_settled,migration 0151)+ 1 storage(quota_exceeded,migration 0060)+ 3 credit(refund_completed / refund_rejected / refund_restored〔积分包退款的结局,与收款服务调来的退款步骤(`refund-steps`)同一事务写入〕,migration 0094)+ 2 annotation(mention / reply,migration 0160;payload 存 Space、批注位置和摘录，操作人身份读取时解析;铃铛行只有「打开」,标为已读后带着位置进 Project 打开那条批注);**死类型 member_invited(0033)/ member_joined(0032)已删**〕+ 铃铛只指路不决策:每条等答复的行带 `share_token`,点开进 `/decision?token=`,studio 顶栏接 project `BellMenu`〔已移 `features/notifications`;标题行有「全部已读」,只标普通通知、等答复的行保留(shared `REQUEST_NOTIFICATION_TYPES`,后端 `markAllRead` 排除同一批类型,并用 `FOR UPDATE SKIP LOCKED` 跳过别的事务正锁着的行);**actor-first 标题:每条 payload 冗余操作人名+@handle,名字可点跳 `/studio/{handle}`、实体名跳 `/project/{slug}-{id}` / `/studio/{slug}`,新标签页打开**〕);**答复统一走** `POST /decisions/view`(读链接指向什么)+ `POST /decisions/respond`,token 放在请求体里、不进请求日志〔落地页 `/decision?token=`,需登录;六个流同一套〕,另有 `DELETE /studio/:slug/invitations/:id`〔admin 撤销〕;建项目限 admin/creator(studio 积分共享)。**团队 studio 创建**:`POST /api/v1/studios`(`createTeamStudio` 一事务原子建 studio + 创建者 admin / slug 全局唯一 `409` 兜底〔`studios_slug_idx`〕/ per-user 限速 10 个每小时 + 每用户 ≤50 个 team studio 软上限〔按**当前 admin 角色**计数、随转让流动,**非**不可变 `created_by`〕)+ `GET /api/v1/studios/slug-available`(实时查重 `checkStudioSlug`,per-user 限速 60 每分);抽取共享 `rateLimit` middleware(`keyBy: 'ip'|'ip+email'|'user'|'socket'|{ userAndParam }`;auth 8 个入口按 ip 计,其中登录 / 找回 / 恢复码重置另加一道 `ip+email`;上传收尾按 user 加上传 id 计,另加一道按 user 的)。前端 rail「新建 Studio」按钮 → `NewStudioDialog`(名称 + slug 两独立必填框、无 type radio)。**四处 slug 输入共用 `SlugField`**(新建 Studio / 新建 Project / 设置里修改 Slug / 个人注册设标识 `SlugSetupPage`):输入框下方只有一行提示,按 `SlugCheck` 的五态切换 —— 空 = 灰色说明(用途 + 长度 + 字符规则)、检查中 = 灰色、不合规或已被使用 = 红色原因、通过 = 绿色、检查请求本身失败(`unverified`)= 灰色「暂时无法检查」,按下照常提交、由服务器判断;按提交时才发现的原因(空、形状不对)用红字盖住这一行,改输入框后消失。Project 的 slug 选填:跟着名称实时生成(`itemSlugFromName`),用户改过就不再跟随,提交时为空就按名称生成;合规时这一行显示说明、不变绿。Studio 三处的检查是共享 `useSlugAvailability`(`useDebounce` 300ms + React Query queryKey 含 slug 防乱序 race + 即时输入≠debounce 时 checking 的 skew 守卫,直接返回 `SlugCheck`);Project 的 slug 不要求唯一,`useItemSlugCheck` 只做防抖后的本地形状检查。提交返回 `409` 时经 `slugFieldShowsConflict` 重新问一次可用性(`409` 也可能是团队 Studio 数量上限):已被占用且该 slug 框仍显示着提交的值时由提示行报出(两个对话框用 `useSlugFieldShown` 记录;注册页的框在提交期间锁住、页面不会关,直接视为显示着),否则走原出口(表单错误行 / toast);未登录受保护路由实测返 `401`(非 404)
- `/project/:projectId/*` — 项目页(Agent 列 + Space outlet;Space 是 Project 内的 type / 模板,**不是**路由段)。项目详情接口答 403(studio 成员、但不是这个项目的成员)时,地址不变,页面显示 `ProjectJoinGate`:空白页上盖着申请加入的对话框
- 资源 404：业务前端复用现有 Studio / Project 详情查询；接口返回 404 时保留当前地址并显示当前语言的 `NotFoundScreen`，不跳转 `/studio` 或独立错误地址。Project 在资源查询成功后才挂编辑器与协作连接；非法 UUID 在 GET 路由返回 404。权限隐藏策略仍由后端决定，不追加存在性探测。网络 / 5xx 等加载失败显示重试，已有数据的后台查询失败保留内容。SPA 文档请求通常仍为 200，404 来自资源接口；站点静态缺页的 HTTP 404 由部署 Worker 处理。未知顶层业务路由也显示本地化 404。语言与主题继续使用 `breatic.locale` 和 `breatic.theme`。
- `/choose-slug` — 注册第二步:选 slug → 建个人 studio(已登录但豁免个人-studio 闸门;显示文案仍叫「网址标识 / Handle」,只 URL 路径改名)
- `/desktop/sign-in` — 桌面客户端经系统浏览器登录时浏览器那一侧(包在 `ProtectedRoute` 里),见 [Desktop client](#desktop-client)
- `/login`、`/register`、`/forgot-password`、`/reset-password`、`/decision` — auth + 决策落地页(`/decision?token=`,需登录;六个等答复的流〔两个邀请 / 两个转让 / 角色升级 / 加入申请〕的两条通道〔邮件 / 铃铛〕全汇聚此页)

### Source layout

```
packages/web/
├── public/                  # 原样提供的静态资源
├── src/
│   ├── app/                 # 入口 + provider + error boundary
│   ├── pages/               # 路由页 + 页面专属子模块
│   ├── spaces/              # Canvas / Document / 3D / Timeline / Motion
│   ├── features/            # 跨页 feature
│   ├── stores/              # Zustand store(一文件一 store)
│   ├── data/                # api / yjs / stream / upload + 各自的类型与转换
│   ├── ui/                  # 业务原子
│   ├── components/          # 我们自己写的共享组件(全屏等待屏 / 页面没能加载)
│   │   └── ui/              # shadcn 原语(vendor)
│   ├── theme/               # tokens.css(单一 token 源)
│   ├── i18n/                # locale-bootstrap + useTranslation(引擎在 @breatic/shared/i18n)
│   ├── lib/                 # 工具(cn 等)
│   ├── test-utils/          # 只被测试 import 的脚手架
│   ├── App.tsx · index.tsx · index.css · index.html
├── tests/                   # Playwright 端到端
├── components.json          # shadcn 配置
├── vite.config.mts · dev-ports.mts · proxy-targets.mts · tsconfig.json
└── package.json
```

### External browser translation and recovery

The product HTML declares `translate="no"` and `class="notranslate"` before React mounts. Body-mounted portals and editable document content inherit the declaration; the existing five-language switch remains the interface translation mechanism. External translation replacing React-owned text nodes can invalidate DOM insertion/removal relationships. This declaration asks compatible translators to leave them intact; extensions can ignore it. Recovery uses full-document navigation, with no patched DOM methods or swallowed exceptions. See [verification and scope](dd/2026-10-10-frontend-error-recovery-verify.md).

### Login and registration build label

Login and registration cards (including the signup-code step) show their build identity at the right of the title row. Production builds with a readable `VITE_RELEASE_VERSION` show `Beta vX.Y.Z` (or the existing release-candidate suffix); Vite development, missing versions and the build pipeline's `0.0.0-dev` marker show `Dev`. Other account-recovery cards do not opt into the label. The value is injected into the bundle at build time from the same source that generates `app-version.json.releaseVersion`; the JSON's `version` identifies the source commit, not the readable product version. Using the running bundle's identity avoids relabeling a still-open older page when a newer deployment replaces the JSON. No version request is added to the login flow.

### Environment variables

所有 `VITE_*` 变量从 monorepo 根 `.env` 读。前端经相对 URL(`/api/*`、`/ws`)跟后端通信;一个反向代理(生产用 nginx、dev 用 Vite dev proxy)把它们路由到 api / collab 容器。构建产物里不写死任何 host。

| 变量 | 用途 |
|---|---|
| `VITE_APP_VERSION` | 构建提交标识；是 40 位小写 commit 时同时作 Sentry 的 release，与产品可读版本号不同 |
| `VITE_RELEASE_VERSION` | 打包时的产品可读版本（如 `0.0.6`）；与 `app-version.json.releaseVersion` 同源，供登录/注册卡片显示 Beta 版本。开发或缺失时显示 `Dev` |
| `VITE_SENTRY_DSN` | Sentry DSN(可选;留空不启动 Sentry)。environment 取 Vite 的 `MODE`,不是 `production` / `staging` / `development` 之一记作 `development` |
| `VITE_AMPLITUDE_API_KEY` | Amplitude 项目 key(可选;留空不加载浏览器产品分析)。与 `VITE_GOOGLE_ADS_TAG_ID` 都空时构建常量 `__ANALYTICS_CONFIGURED__` 为假,横幅与分析代码不进产物 |
| `VITE_GOOGLE_ADS_TAG_ID` | Google tag id `AW-…`(可选;留空不加载 Google tag) |
| `VITE_GOOGLE_ADS_CONVERSION_LABELS` | JSON,转化名到转化标签;读不出时只关浏览器转化 |
| `VITE_CONSENT_COOKIE_DOMAIN` | `breatic_consent` cookie 写在哪个域;空为当前主机。页面与 API 分在两个子域时设成两者共同的父域(如 `example.com`),后端 `COOKIE_DOMAIN` 仍留空。cookie 由横幅库用脚本写入,受浏览器对脚本 cookie 的保存上限 |

产品分析与广告转化的同意、事件、出口见 [self-host/DEPLOYMENT-CONNECTIONS.md](../self-host/DEPLOYMENT-CONNECTIONS.md#product-analytics-off-by-default)。

鉴权基于 cookie — 后端在登录 / 注册完成(启用邮件时是验证码输对那一刻) / OAuth 时种一个 httpOnly 的 session cookie;前端不在 JS 里读或存任何 token。会话存在 Redis DB0(`{env}:session:{token}`,30 天);退出登录、账号菜单里的「登出其他设备」(`POST /auth/logout-others`,保留当前会话,按地址和按账号各限一道)、两种重置密码都经 core 的 `revokeSession` / `revokeAllSessions` 结束会话,collab 随之关掉这些会话打开的连接(见上文「会话结束了」一条)。**cookie 名是部署级的**(`breatic_session_{REDIS_KEY_PREFIX}`;设了 `COOKIE_DOMAIN` 时是全站凭证 `breatic_site_session_{REDIS_KEY_PREFIX}`,带 `Domain`,官网和所有网红站点共用,旧名字不再认、见到就让它过期;两个名字都只在 core 的 `infra/session-store.ts` 构造:`sessionCookieName()` 给当前凭证,`hostOnlySessionCookieName()` 给设了 `COOKIE_DOMAIN` 后 server 要让它过期的旧 host-only 凭证;server 和 collab 必须配同一个 `COOKIE_DOMAIN`),因为 **cookie 不按端口隔离**(RFC 6265 §8.5)—— 同机跑两套部署时端口分得开服务、分不开 cookie jar,同名就会互相顶掉登录态。服务端环境变量 `COOKIE_DOMAIN` + `EMAIL_BACKEND` 见 [Configuration files](#configuration-files) 段(后端)。

**一个浏览器只有一个会话,别的窗口换了账号,这个页面就停下**:登录、注册(启用邮件时是验证码输对那一刻)、Google 回调和桌面端换取会话都经 server `routes/auth.ts` 的 `startSession`,它先用请求带来的旧 cookie 调 `authService.logout` 结束那个会话(和新会话是同一个时不动),再种新 cookie。web 侧,本页登录或退出时 `stores/current-user.ts` 的 `signIn` / `signOut` 经 `BroadcastChannel('breatic-account')`(`data/session/account-channel.ts`)告诉同源的其他页面;页面回到前台(`visibilitychange`、`focus`、从往返缓存恢复的 `pageshow`)或 collab 报会话结束时,`app/AccountWatcher.tsx` 用 `/auth/me` 重新确认 cookie 现在属于谁,确认在途时其他请求先等着,确认在途期间会话被 collab 报结束、回答又是本账号时再问一次。状态在 `data/session/account-switch.ts`(`matching` · `switched` · `reSignedIn` · `ended`,只由 `applyAccountEvent` 写),离开 `matching` 后 axios、SSE、Agent 的续读和 collab socket 都不再发出(`accountGateOpen` · `onAccountLeft`),本页的退出也不再广播;页面由 `AccountSwitchDialog` 盖住,不能关,只能点按钮:换了账号或退出时整页重新加载,同一账号重新登录时走 `reloadForUpdate` 带上 Agent 草稿。共用 `COOKIE_DOMAIN` 的其他子域上的登录收不到广播:有协作连接的页面(Project 页)在 `startSession` 结束旧会话后由 collab 以 `sessionEnded` 关掉连接,随即重新确认而立刻停下;没有协作连接的页面(Studio 页)靠回到前台时的确认发现。

**邮箱不分大小写**:一个收件箱只对应一个账号。所有收邮箱的接口(注册、登录、两种找回、两种邀请)都用 `@breatic/shared` 的 `emailSchema`,它去掉首尾空格、整段转小写;Google 登录在 `google-login.service` 里对 ID token 的邮箱做同一次 `normalizeEmail`。`users.email` 只存归一化后的地址,CHECK `users_email_normalized` 拒绝其余写入,`users_email_idx` 因此就是不分大小写的唯一索引。建号统一走 `auth.service` 的 `createAccount`,两个注册同时撞上唯一索引时答 409「邮箱已注册」。

## Desktop client

`packages/desktop`(`@breatic/desktop`)是 macOS、Windows、Linux 的 Electron 外壳。窗口打开 `{服务器}/studio`,内容就是那台服务器上的 web,客户端不打包前端,web 发版后客户端下次打开就是新版。

**每个安装包都写定一台服务器,没有通用包。** 一个品牌是一个目录里的 `brand.json`(`id` · `productName` · `appId` · `serverUrl` · `icon` · `logo`),官方品牌在 `packages/desktop/brands/breatic/`,合作方品牌放在公开仓库之外,打包时用 `BREATIC_BRAND_DIR` 指过去。`brand.mjs` 校验品牌并派生各平台的名字(deb 包名、安装包文件名和 Linux 的可执行文件取 `id`,数据目录和 macOS、Windows 的可执行文件取 `productName`,两个品牌装在同一台电脑上互不覆盖);`serverUrl` 只收 `https:` 和本机回环的 `http:`,打包时 `BREATIC_DEFAULT_SERVER_URL` 非空就覆盖它。回跳协议名取 `appId` 的小写(官方是 `ai.breatic.desktop`)。合作方品牌的启动画面多一行「powered by Breatic」,由代码按 `id` 判定,配置关不掉。客户端源码里不出现官方产品名,文字一律用 `{product}` 参数(`no-fixed-brand.test.ts` 扫描)。

| 环节 | 做法 |
|---|---|
| 进程边界 | 所有窗口 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`;preload(`src/preload/app.ts`)只暴露 `window.breaticDesktop`(类型在 shared 的 `desktop-bridge.ts`),主进程的每个 `ipcMain.handle` 先核对调用方框架的 origin |
| 窗口与导航 | 可开多个窗口(菜单「新建窗口」、新窗口链接);窗口内只留服务器上的应用页面(shared 的 `APP_ROUTE_PREFIXES`)和 Stripe 付款流程,服务器上的其余路径和别的地址交给系统浏览器;新窗口请求带 `download=1` 的在客户端里下载(`navigation.ts`);出错页和 404 页的「返回首页」在客户端里指向 `/studio`(web 用 `getDesktopBridge()` 判断是否在客户端里);最后关闭的窗口的大小和位置记在数据目录的 `window-state.json` |
| 下载 | 主进程 `downloads.ts` 保存这次运行的下载列表和下载框是否打开,列表一变就向停在服务器页面的窗口发不带数据的 `download:changed`,页面收到后调 `listDownloads()` 读整份列表(`webContents.send` 和 `invoke` 的回复走不同管道,先后不保证);保存路径只留在主进程,页面按编号请求「在文件夹中显示」,主进程先异步检查文件,不在了就把这一行标为已移走。图标进度:Windows、Linux 按窗口 `setProgressBar`,macOS 经一个隐藏窗口设程序坞进度。web 的 `features/desktop-downloads/DownloadPanel.tsx` 显示下载框:默认位置由页面放的 `DownloadPanelAnchor` 决定,按住标题栏可拖动,位置按账号存在 `user-preferences-storage`。有下载进行中时,退出、「立即重启」和 Windows、Linux 上关最后一个窗口先确认(macOS 关掉所有窗口后客户端和下载都继续运行,不问;`quit-guard.ts`:一个「已确认退出」状态三处共用,判断最后一个窗口时不算正在关的窗口) |
| 启动画面 | 本地页面(`src/splash/`),服务器还没答复时就能显示;第一个窗口首次加载结束时(最晚启动后 4 秒)关掉,至少停 1 秒,随后显示第一个窗口(`index.ts` 的 `reveal`、`splash.ts`) |
| 连不上 | 主框架加载失败、Chromium 提交了出错页时,主进程往这个出错页写入我们的「连不上」页面(`src/unreachable/`,颜色和按钮尺寸照 web 的 `tokens.css`,`render.test.ts` 核对);自动重试从 5 秒起每次翻倍、最长 60 秒,网络恢复时立刻重试一次,用户也可以点「重试」;页面加载成功或用户离开出错页就停止并重置间隔(`unreachable.ts`) |
| 登录 | 邮箱登录就在窗口里。Google 不让嵌入式网页登录,所以走系统浏览器:客户端生成 verifier 和它的 SHA-256(challenge),打开 `{服务器}/desktop/sign-in?challenge=…`;用户在浏览器里点「继续」后,页面 `POST /auth/desktop-handoff` 拿到绑定 challenge 的一次性码,跳到 `{协议名}://sign-in?code=…&challenge=…` 把码交回客户端;客户端窗口里的页面再带 verifier `POST /auth/desktop-exchange` 换成自己的会话(RFC 8252 加 RFC 7636)。Redis 只存码的 SHA-256,兑换用 GETDEL,第一次使用即作废;码的有效期是 `config/auth.yaml` 的 `desktop_handoff.ttl_seconds`,浏览器那次会话结束时码也失效。回跳协议名由服务端的 `DESKTOP_APP_SCHEME` 决定(合作方部署设成自己品牌的协议名),页面不用地址里带来的协议;它必须是反向域名,网站能注册的协议名启动即拒 |
| 自动更新 | electron-updater,更新源是打包时的 `BREATIC_UPDATE_BASE_URL` 下按品牌 `id` 分的目录;Mac 和 Windows 只有签了名的包才写更新源。启动后检查一次,之后每 4 小时一次,菜单里可手动检查;后台下载,下载完问用户立即重启还是下次退出时安装 |
| 发版 | `.github/workflows/desktop.yml`:每个改到桌面包的 PR 先在真实服务器上跑 Playwright `_electron` 用例;三台机器各出各平台的安装包(macOS `.dmg` 和 `.zip`、Windows NSIS、Linux AppImage 和 `.deb`),有证书就签名;打 `desktop-v{version}` 标签时版本号必须等于 `package.json` 的 `version`,上传 source map 后按「安装包在前、`latest*.yml` 在后」的顺序传到更新源。随包的第三方许可声明 `resources/third-party-licences.txt` 由 `pnpm --filter @breatic/repo-lint licences` 生成,repo-lint `notice-travels-with-the-bundle` 核对 |

本地运行:`pnpm --filter @breatic/desktop start` 连 `http://localhost:8100`(`BREATIC_SERVER_URL` 可改,只在未打包的开发构建里生效);`test:e2e` 需要本机先跑着 `pnpm dev`。

## Email invitations

Project Owner 和 Team Studio Admin 可邀请已有账号或未注册邮箱。已有账号的邀请与通知在同一事务提交,邮件是补充渠道;未注册邮箱只有在部署启用邮件时才可邀请,先建邮箱邀请并将邀请注册邮件入队。邮件关闭时拒绝未注册邮箱且不建行。两类 pending 邀请都不占成员席位,发起时预检容量,本人显式接受时在对象锁后再次检查容量并写成员。

`project_invitations`、`studio_invitations` 的 `invited_user_id` 与规范化的 `invited_email` 恰好一个非空。邮箱转换保留原行 id 和 `share_token`,填用户、清邮箱、写 `claimed_at`,同时建立并挂接通知。创建、转换、确认、撤销和邮件失败结算共用对应 Project 或 Studio 的对象锁;创建和转换在取锁后重读账号、验证标记及两类邀请,按同一收件人判重。两类 pending 各有部分唯一索引;过期 pending 在重邀前结为 `failed/expired`,释放索引槽。

已验证账号创建后、已验证账号登录建会话时,以及邮箱邀请提交后的账号复查,会尝试转换同邮箱的有效邀请。验证码注册验证邮箱;Google 只对权威邮箱设置已验证标记。未验证账号或其他邮箱不能转换。转换逐行独立提交,单行失败记日志并继续,后续登录可重试。转换仍需本人确认,不会自动加入。邀请初建和转换后的答复期均取 `config/limits.yaml` 的 `decision_window_days`;转换重给答复期,其他已存截止时间保持。邀请仓库 SQL 的有效性判断使用 PostgreSQL 执行时钟;转换写入的起点和截止时间使用同一语句时间。项目归档对 pending 的结算在执行时区分 `expired` 与 `invalidated`;已撤销、已过期或已失效的邮箱行不会转换。

邀请注册邮件入队后按本次原邀请 id 重新取锁结算:仍有效的邮箱行在入队成功时返回 `pendingSignup=true`,失败时条件撤销并报错;已转换且通知提交的有效邀请返回普通邀请成功。已接受或已拒绝且通知存在时保留已完成结果,即使随后项目归档也不由邮件结果改写。原行已关闭则返回 404,结算不作用于重邀生成的新行。这里确认的是入队结果,SMTP 投递由 `mail` 队列处理。

邮件链接 `/register?invite=<share_token>` 通过匿名限流接口 `GET /auth/invitation?token=` 读取预览:有效邮箱行返回 `open` 与邀请摘要,账号行返回 `claimed`,关闭邮箱行返回 `closed`,未知 token 返回 404。注册页预填邮箱,允许改成其他邮箱并提示匹配要求;提交后保存本次地址,后续预览变化不清除验证码步骤的地址。安全站内 `next` 经登录、验证码及 Slug 设置保留,回到原 `/decision?token=`。邀请关闭时仍允许正常注册。Project Owner 与 Studio Admin 的待处理列表区分待确认和等待注册,均可按行撤销;Project 分享列表支持悬停或 Tab 聚焦身份区域查看完整邮箱,再 Tab 到撤销按钮。

两条发邀请接口共用按用户的 `invite` 额度,匿名预览使用按 IP 的 `invite-preview` 额度,数值只在 `config/rate-limits.yaml` 配置,超限答 429 并记日志。实现入口为 server 的 `modules/invitation/`,账号转换由 `claim-email-invitations.ts` 调度,两类邀请仓库各自持有对应表的 SQL。

## Account restrictions and membership sources

Account management uses the signed internal listener. `routes/internal/account-management.ts` delegates profile, authoritative list, history, immutable operation reads and commands to `modules/account-management/`. The command transaction takes the account actor lock and users row lock, validates the independent restriction or grant revision, and commits the account fact with its immutable decision. Replays bind the same key, account, original operator and request fingerprint. Post-commit cleanup persists monotone sessions/tasks/agent/connections progress; operation GET reads it, and an explicit replay advances pending effects.

`users.frozen_at`, `freeze_reason`, `access_version` and `account_revision` hold the current restriction. Freeze increases both versions; restore increases the revision and retains the access version. Sessions, HTTP/SSE readers, native collaboration, Agent runs and queued work keep their original `{userId, accessVersion}`. New admission compares that identity under the shared actor lock. Freeze closes old consumers and cancels work that has not started; already accepted generation and upload work completes with its original ownership and usage. A restored account signs in for a new session. Client document facts consume native authentication closes into the shared authentication-failed state; current observers and remounted Documents read that state.

`ordinary_membership_grants` retains one row per account through expiry and revocation. With that row present, ordinary entitlement reads take the higher of a valid ordinary subscription and an active manual Pro/Team grant; with neither active they read base. Accounts without that row retain the existing resolver branch. Enterprise and self-hosted sources retain their existing interpretation. Profile, list, Studio capacity and quota readers compose the same facts at their reading time. Subscription settlement notifications persist `membership.subscription_settled` with the subscription situation, effective tier, surviving sources and `asOf` from the same transaction; the bell and email consume that snapshot.

A text tool run registers its own consumer with the account: a freeze aborts the model run exactly as a departure does, and the run settles what it used.

## Durable account activity

`account_activity_events` is an append-only first-party interaction history in the product database. Its five kinds are `project_access`, `generation_started`, `project_action`, `agent_started` and `project_edit`. All application writers use `accountActivityRepo.recordActivity`; automatic worker completion, memory consolidation and deferred usage lookup do not create new user activity. Generation admission, upload-grant admission, Project metadata and governance mutations, and accepted card answers record their events within the corresponding product-database transaction. Upload dedup and paste record the accepted user command before their downstream registration and content updates. Space RPC events describe the accepted user command across the separate Yjs database.

A Project page entry sends a stable UUID as `visit_id` to `POST /api/v1/projects/:id/opened`. The original activity row is also its receipt, unique on `(user_id, visit_id)`. Only its insertion updates `project_last_opened`; retries preserve the original timestamp and order. POST keeps `ok: true` and returns `account_id`, `visit_id`, `project_id`, `occurred_at`. The authenticated `GET /api/v1/projects/:id/opened/:visitId` reads that account's historical binding even after Project access is lost, returning `recorded` with its receipt or `unconfirmed` with the three identities. It returns no Project data. SQL renders receipt timestamps as UTC text to preserve microseconds. Shared request and receipt schemas live in `project-visit-contract.ts`.

The current client owns a visit for each account, Project and router activation. Effect replay and temporary loading reuse that identity; navigation and bfcache restoration allocate a new one. For pending or unconfirmed visits, successful Project refetches and completed reauthentication query the original receipt through the mounted visit handle. Account logout or switching retires that account's handle and stops its later requests; in-flight results stay attached to their original identity. The opened request schema also accepts an omitted `visit_id` for legacy clients, for which the server creates a new visit identity.

The collab native `beforeSync` hook first runs the Space document size gate ([Space document size cap](#space-document-size-cap)); a message the gate refuses there records nothing. It then records authenticated writable content `SyncUpdate` frames containing structs or a delete set, before apply. It excludes meta documents, handshake frames, empty updates and presence. Persistence failures retain their original error in application logs and throw into Hocuspocus's existing document-close path; this closes the document connection, not the entire multiplexed WebSocket.

`account_activity_coverage` starts empty. After all required server and collab collectors are deployed and checked, an operator explicitly opens contract version 1 with `pnpm db:activity-coverage open --version 1 --operator <operator-id>`. Suspend it with the corresponding `close` command. Both operations use the server clock and log the operator and persisted result. A per-version transaction lock and unique open index prevent concurrent opens; intervals cannot overlap history or end before their start. A later reopening preserves any closed gap. Never open coverage merely because the migration or one service has deployed.

## Coding standards (function definition format)

本节是 breatic 全栈(`core` / `server` / `worker` / `collab` / `shared` / `web`)的**函数定义格式规范**:一个函数定义"长什么样"——它的文档注释、参数描述、返回类型、异常类型该写在哪、怎么写。规范由 ESLint 在 CI 强制(error 级,违反即 fail)。

这是 [AGENTS.md](../AGENTS.md#function-definition-format) 函数定义格式段的细节展开。AGENTS.md 写 mandate(红线),本节写完整规则 + 理由 + 示例 + 强制点。

### 核心原则

> **类型信息归签名(代码,显式);功能描述归注释;签名表达不了的那一件事(异常类型)也归注释。**

一个函数定义由两部分组成,各管各的、互不重复:

1. **签名(signature)** —— 携带**全部**类型信息(参数类型、返回类型、生成器 yield/next 类型),全部**显式**写在代码里。TypeScript 能静态检查、能随重构自动跟随,是类型的唯一真相源。
2. **文档注释(TSDoc)** —— 携带**功能描述**(这函数做什么、为什么、每个参数代表什么),外加**唯一一件签名表达不了的类型信息:异常类型**(TS 没有 checked exception,编译器不追踪 `throw` 的类型)。

把类型写进注释(如 `@param {string} name`)是被**禁止**的:类型已经在签名里了,注释里再写一遍就是两个真相源,重构改了签名、注释不改 → "代码 ↔ 注释"长期漂移。注释只做签名做不到的事。

### 信息归属表

| 信息 | TS 签名能表达吗? | 写在哪 | 强制规则 |
|---|---|---|---|
| 参数类型 | 能 | **签名**(显式) | `jsdoc/no-types`(注释里禁写类型) |
| 返回类型 | 能 | **签名**(显式) | `explicit-function-return-type` + `jsdoc/no-types` |
| 生成器 yield / next 类型 | 能(`Generator<Y, R, N>` / `AsyncGenerator<Y, R, N>`) | **签名**(显式) | `explicit-function-return-type`;`require-yields-type` / `require-next-type` 关闭(同返回值,不在注释写) |
| **异常类型** | **不能**(无 checked exception,编译器不追踪) | **注释** `@throws {ErrorType}` | `require-throws-type`(带花括号,error) |
| 功能描述(做什么 / 为什么 / 每个参数含义) | 不能 | **注释** 摘要行 + `@param name - desc` / `@returns desc` | `require-jsdoc` / `require-description` / `require-param` / `require-returns` |

一句话:**能被 TS 签名表达的类型,一律进签名、不进注释;唯独异常类型签名表达不了,进注释 `@throws {ErrorType}`。**

### 5 条规则

#### 规则 1 — 显式返回类型(explicit return type)

每个**命名函数单元**(见「适用范围」)必须在签名里**显式写返回类型**,不依赖 TS 推断。生成器写 `Generator<Y, R, N>` / `AsyncGenerator<Y, R, N>`(yield/next 类型也由此携带)。

```ts
// ✅ 正确:返回类型显式
function computeCredits(usage: Usage): number { ... }
const toEntity = (row: CreditRow): CreditBalance => { ... };
async function* streamTokens(prompt: string): AsyncGenerator<string> { ... }

// ❌ 错误:返回类型靠推断
function computeCredits(usage: Usage) { ... }
```

**内联匿名回调豁免**(`allowExpressions: true`):`arr.map(x => x * 2)`、事件 handler 等不是命名 API 表面,强制反而是噪音。

#### 规则 2 — 文档注释(TSDoc block)

每个命名函数单元必须有 TSDoc 块,且块内必须有**一行摘要描述**(说清这函数做什么)——不能只有 `@param`/`@returns` 标签没摘要(`require-description`,规则只有 0/1,摘要不留"可选"口子)。**不分导出 / 私有**:私有 helper 跟导出函数一样需要文档(不按可见性把同类切两半)。

```ts
/**
 * Deduct credits for one AIGC task, idempotent on refKey.
 *
 * @param userId - owner whose balance is charged
 * @param amount - credits to deduct (must be > 0)
 * @param refKey - idempotency key; a repeat call with the same key is a no-op
 * @returns the balance remaining after deduction
 * @throws {AppError} INSUFFICIENT_CREDITS when balance < amount
 */
async function deductOnce(userId: string, amount: number, refKey: string): Promise<number> { ... }
```

#### 规则 3 — 注释里禁写类型(no-types)

`@param` / `@returns` 只写**描述**,不写类型——类型已在签名里。

```ts
// ✅ 正确
/** @param name - the user's display name */
/** @returns the remaining balance */

// ❌ 错误:类型重复进注释,制造 code↔comment 漂移源
/** @param {string} name - the user's display name */
/** @returns {number} the remaining balance */
```

#### 规则 4 — 异常类型带花括号(`@throws {ErrorType}`)

异常类型是签名表达不了的唯一一件类型信息,所以**写在注释里,且带花括号**结构化标注。

```ts
// ✅ 正确:异常类型签名携带不了,带花括号写进注释
/** @throws {AppError} NOT_FOUND when the project does not exist */

// ❌ 错误:只写散文、没有结构化的异常类型
/** @throws when the project does not exist */
```

这是与规则 3 的**刻意反差**:`@param`/`@returns` 禁类型(签名有),`@throws` 必须有类型(签名没有)。两条规则方向相反,但同一个判定标准——**签名能不能表达**。

#### 规则 5 — 生成器类型不进注释(yields/next 关闭)

`@yields` / `@next` **不要求**写类型,因为 yield/next 类型由 `Generator<Y, R, N>` 签名携带,跟返回值同理(规则 1 已覆盖)。`require-yields-type` / `require-next-type` 关闭。

### 适用范围

#### 命名函数单元(必须遵守)

- 函数声明 `function f() {}`
- 类方法 `class C { method() {} }`
- 类声明 `class C {}`(`require-jsdoc` 要求类有文档)
- 变量赋值的箭头函数 / 函数表达式 `const f = () => {}` / `const f = function () {}`
- 类字段赋值的箭头 / 函数表达式 `class C { f = () => {} }`

#### 豁免

| 豁免项 | 理由 |
|---|---|
| 内联匿名回调(`arr.map(x => ...)`、event handler、`Promise` executor 等) | 父节点是 `CallExpression` 而非 `VariableDeclarator`,不是命名 API 表面;强制是噪音 |
| 测试代码(`*.test.{ts,tsx}` / `*.spec.{ts,tsx}` / `__tests__/`) | 项目既有的 test-fixture 豁免 |
| shadcn vendor(`web` 的 `components/ui/`) | 第三方原语,不按本项目规范改(vendor 边界,见 [Frontend](#frontend)) |

### CI 强制

规范由 ESLint(error 级)在 `pnpm lint` 强制,违反即 CI fail。两套配置分别覆盖:

| 配置文件 | 覆盖包 | ESLint 版本 |
|---|---|---|
| 根 `eslint.config.ts` | `core` / `server` / `worker` / `collab` / `shared` | 根 ESLint |
| `packages/web/eslint.config.mts` | `web` | web 自带 ESLint 9 |

两套配置启用**同一组规则**:

- `eslint-plugin-jsdoc` 的 `flat/recommended-typescript-error` 预设(给 TS 项目:关闭 `require-param-type` / `require-returns-type`、开启 `no-types`)
- `jsdoc/require-jsdoc`:全量(`publicOnly: false`),覆盖上述全部命名函数单元;内联回调经 `contexts` 选择器排除
- `jsdoc/require-description`:`error`——每个块必须有一行摘要描述,不只是标签(规则 2)
- `jsdoc/require-throws-type`:`error`(规则 4)
- `jsdoc/require-yields-type` / `jsdoc/require-next-type`:`off`(规则 5)
- `@typescript-eslint/explicit-function-return-type`:`["error", { allowExpressions: true }]`(规则 1)

这一组规则取代了原先 `eslint-plugin-tsdoc` 单一的 `tsdoc/syntax: warn`(all-or-nothing,挡不住低质量注释)。

### 反例速查

| 反例 | 为什么错 | 改成 |
|---|---|---|
| `function f(x: number) { return x; }`(无返回类型) | 返回类型靠推断 | `function f(x: number): number` |
| `const f = () => {}`(无文档) | 命名函数单元缺 TSDoc | 加 `/** ... */` |
| `/** @param {string} name */` | 类型重复进注释 | `/** @param name - ... */` |
| `/** @throws on error */` | 异常类型没结构化 | `/** @throws {AppError} ... */` |
| 只给导出函数加文档、私有 helper 裸奔 | 按可见性切同类(违反 0/1 原则) | 私有 helper 一样补文档 |

### 文件头:版权 + 许可声明

每个**首方源文件**(含测试)顶部必须有两行 SPDX 文件头:

```ts
// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
```

`LicenseRef-Breatic-Source-Available-2.0` = Breatic Source-Available License 2.0(见仓库根 `LICENSE`;不在 SPDX 许可列表里,按 SPDX 规范用 `LicenseRef-` 前缀);保留 Breatic 名称、标识与声明是许可第 12 条的条件,品牌规则见仓库根 `TRADEMARKS.md`。

- **豁免**:shadcn vendor(`web` 的 `components/ui/`)—— 第三方 IP,不挂 Orime 版权。
- **CI 强制**:`breatic/no-missing-license-header`(扫 `eslint.config.ts` 列出的 collab、core、domain、integration-tests、provider、shared、worker 的 `src`,server 的 `src`,web 的 `src`(`packages/web/eslint.config.mts`),以及 `eslint-rules/src`、`repo-lint/src` 的 `.ts`/`.tsx`,排除 vendor;新文件缺头即 fail)。repo-lint `no-previous-licence-header` 扫全部已跟踪文件,出现旧许可的 SPDX 行即 fail。**双行都校验** —— 版权行与许可行都得在、都得在最前两行且顺序正确;只认第一行的话,写错许可证的文件能过。
- **一次性补全**:`pnpm lint:fix`(规则自带 fixer,幂等——已有头的文件不动)。头文本只在规则里定义这一处 —— 许可证字符串存两份必漂,而漂的那份不会有任何东西报错。

## Deployment connection configuration

See [Frontend and managed Redis connections](../self-host/DEPLOYMENT-CONNECTIONS.md) for build-time API/WS endpoints, allowed frontend origins, host-only cookies, and authenticated TLS Redis URLs.
