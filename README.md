# 手游更新速报

[M7 逐项验收记录](ACCEPTANCE.md) · 16 项通过，1 项部分通过，1 项待实机。

公告发现、正文清洗、重试与降级、抽取、校验、版本对比和 QQ 推送已接入同一条管线。GitHub Actions 负责轮询并保存数据，Astro 负责静态页面和 RSS，Pages 发布构建产物。

## 本地验证

使用 Node 20.20.2 和 npm 10。在项目根目录运行以下命令。

```sh
npm ci
npm run typecheck
npm run extract:fixtures
npm test
npm run pipeline -- --dry-run
npm run check:web
npm run build
npm run preview
```

开发时可使用 `npm run test:watch`。安装依赖可能需要联网，测试只使用本地文件和模拟响应，无需密钥。测试通过 HTTP 拦截器及 socket 连接保护阻止意外访问网络。涉及写入的测试在临时目录执行，不更改正式数据。

## 管线与演练

- `npm run pipeline -- --dry-run` 强制禁用 QQ 请求，覆盖环境中的实发设置。无 LLM key 时用真实样本重放，列表仍完整过滤。仅调度已采集详情的 18756、18985418、920725774150012928，其他命中计入 excluded。使用样本采集时间作为时钟。用 `--fixtures` 可在有模型密钥时也强制离线演练。
- `npm run pipeline -- --live --dry-run --game rocom` 联网抓取单个来源。可选择 all、azurlane、rocom、azurpromilia。在线演练在临时目录复制历史状态，离线演练从空库开始，结束后清理临时数据。两种演练都不会改正式 data。在线演练如果配置了模型，会调用模型。
- `npm run pipeline -- --live` 在 DRY_RUN=false 时正式写入 data 并按配置发送。无 QQ 凭证时发送标记为 skipped。在线抓取没有 LLM 密钥时仅可核对与人工样本完全一致的正文，未标注内容进入待核对。建议在首次正式轮询前配置模型，已就绪的公告不会反复请求详情。
- `npm run probe` 为真实联网冒烟命令，仅读取各源首页，输出最新三条匹配标题与时间及匹配数量。不写数据、不请求模型和 QQ，不加入定时任务。

每轮先发现，再将新记录落盘为 pending，尝试简讯。正文阶段会处理离开列表的待同步记录，间隔至少 30 分钟，从首次发现起超过 24 小时仍未就绪则降级。三个公告源每轮共享 10 次请求额度，含列表重试和正文请求。未调度项保留到后续轮次。处理正文后重新读取发送状态，保留简讯时间、失败计数及提醒标记。正文原文参与校验后不写入正式 JSON，只保留出处、结构化结果和逐字段引文。页面最多展示三段引文。

每个来源输出三行汇总，最后一行是本轮 JSON。退出码 0 表示完成，1 表示部分来源失败或 QQ 发送失败，2 表示所选来源全部失败或管线无法继续。结构错误写入 status.json 并在首页提示。14 天无新公告时输出警告，来源始终为空时从首次检查开始计时。

## GitHub Actions 与 Pages

1. 将项目根目录作为仓库根目录，默认分支使用 main。启用 Actions，允许工作流中使用的 GitHub 官方 actions。检查分支规则是否允许指定 PAT 的持有人直接推送 data 更新。建议开启 Actions 失败邮件通知。
2. 仓库 Settings → Pages → Build and deployment → Source 选 GitHub Actions。若 github-pages 环境限制发布分支，请允许 main。deploy.yml 在 main 的 push 或手动触发时构建。默认从 configure-pages 获取站点地址，包含仓库子路径。强制 WEB_FIXTURES=false，仅上传 dist。Pages 工作流不读取 QQ、模型和 PAT 凭证。
3. 在 Settings → Secrets and variables → Actions 配置下表。先保留 DRY_RUN=true，手动运行 Poll announcements，检查日志中的「QQ 首发候选」和脱敏消息。确认目标后再启用实跑。演练和缺少 QQ 配置时都不消耗首发机会。

首次启用 QQ 自动推送时，每款游戏独立选择官方发布时间最新的一条更新，同一时刻按来源顺序选第一条。正文校验通过时只发一次摘要。正文待同步且标题有明确维护开始时间时只发一次简讯，否则等待正文或降级。待核对不发，也不回退到更早的公告。旧公告保留在网站，不发简讯、补发或提醒。后续轮询只将发布时间晚于该游戏之前已收录推送范围的新 ID 纳入自动推送，同轮有多条新公告时全部保留。新公告沿用简讯和可选补发规则。

去重仍按游戏及公告 ID 生效。state.json 的 autoPush 区分首发 initial、静默历史 history 和后续更新 update，发送成功才写对应时间。切换目标群不会重置首发。保留 data/，无需手工修改状态。

| 位置 | 名称 | 用途 |
| --- | --- | --- |
| Secrets | PAT_TOKEN | 正式轮询必须配置。使用仅限该仓库、Contents 读写的细粒度 PAT。通过 PAT 推送后触发 main 的部署工作流 |
| Secrets | QQBOT_APP_ID、QQBOT_CLIENT_SECRET、QQBOT_TARGET_OPENID | 启用 QQ 发送时配置，获取方式见下文 |
| Secrets | LLM_API_KEY | 在线模型抽取所需 |
| Variables | LLM_BASE_URL、LLM_MODEL | 模型 HTTPS 基址和模型名，也支持同名 Secrets |
| Variables | DRY_RUN | 默认 true。只有显式填 false 才允许正式定时运行。手动运行还须取消勾选 dry_run |
| Variables | QQBOT_TARGET_TYPE、QQBOT_SANDBOX、PUSH_FOLLOWUP、PUSH_REMINDER | 默认分别为 group、false、true、false |
| Variables | SITE_URL | 可选，覆盖 Pages 返回的站点根地址 |

poll.yml 每半小时触发，手动可选游戏或全部。poll 并发组禁止取消正在运行的任务，超时 10 分钟。工作流固定使用在线公告源，演练不提交。正式运行仅在 data 有差异时提交，抓取状态中的检查时间也属于数据变更。部分源失败时仍尝试保存成功记录和来源告警，保留任务失败状态。如果 QQ 已成功而 Git 推送失败，先核对日志和远端去重状态再重跑，以免重复通知。

## 静态站与预览

用 `npm run dev` 开发，或在构建后运行 `npm run preview`，打开终端显示的本地地址。Astro 从 `src/web` 导出首页、`/g/<game>/<externalId>/`、`/rss.xml` 和 `/status.json` 到 `dist/`。构建后自动检查 HTML 区块、状态、引用数量、推送文本和 XML。为兼容 Node 20 和 Astro 检查工具，锁定了 unifont 与 Astro 语言服务版本。

- 构建前读取 `data/games/<game>/<externalId>.json` 和 `data/status.json`，校验后只把公开字段写到临时目录 `.web-data/`。不修改正式数据和推送状态。调整数据后重新启动开发命令或重新构建。
- 本地无记录、无抓取状态、未设置 `SITE_URL` 时自动使用真实离线样本。可设 `WEB_FIXTURES=true` 强制预览样本，设为 `false` 强制使用正式数据。GitHub Actions 或指定站点地址后默认使用正式数据。
- 样本站提供 `/states/`，用真实标题演示待同步、超时、待核对及来源异常。模拟状态不写入 RSS。碧蓝航线的补充人工标注在 `scripts/web-samples.ts`，按同一证据规则校验。样本状态时间来自采集记录，请求数按离线回放统计，耗时置零。无可用上一版时省略对比。
- RSS 收录最近 30 条。已核对记录使用摘要，其他状态仅给出说明。发布时设置 `SITE_URL` 为含部署子路径的完整地址，例如 `https://example.org/game-update-report/`。本地默认使用 `http://localhost:4321/`。

## 公告发现

通过 `src/adapters/index.ts` 的 `adapters[gameId].discover()` 获取按发布时间倒序排列的公告。默认只请求每个来源的第一页。单次请求超时为 20 秒，同一来源每轮最多重试一次。此调用会访问公告网站，不写入数据，也不发送消息。

| 游戏 | 发布时间字段 | 筛选与异常 |
| --- | --- | --- |
| 碧蓝航线 | createTime，缺失时使用 ctime | 仅保留类型 1 且符合维护标题格式的公告。标题中的维护开始时间写入 extra.maintenanceStart。疑似改版的标题在警告中原样保留，全部失配时报错 |
| 洛克王国：世界 | sIdxTime | 只从腾讯公告列表发现更新，剥离 JS 赋值外壳后解析 JSON，不执行脚本 |
| 蓝色星原：旅谣 | startTime 毫秒时间戳 | 请求 notice 列表，每次请求重新签名，默认 pageSize 为 10，保留 18 位字符串 ID |

先检查响应和所有行的必要字段，再过滤。结构错误会抛出 `SourceShapeError`，网络请求失败向调用方传递异常。合法列表不含更新时返回空数组。

运行 `npm test -- tests/adapters` 可验证发现和正文获取。测试向适配器工厂注入模拟 fetch，使用 `scope: 'all'` 检查洛克与蓝原的完整分页、排序和条数一致性。正常轮询保留默认模式。

## 正文获取

每轮先调用一次 `discover()`，再用同一适配器的 `fetchBody(raw)` 读取正文。成功返回 ready、Markdown、来源名称及链接。暂未同步、网络不可用或风控返回 pending。响应结构异常会抛出阶段为 fetchBody 的 SourceShapeError。

- 碧蓝航线从原始标题生成 WIKI 页名。清除模板和分类，保留段落、强调、章节与礼包名称。missingtitle 等待下轮。
- 洛克王国核对官网详情，图片不参与抽取。专栏候选需至少 300 字，版本更新只匹配版本更新，停机和停服维护归为同类。按与官网发布时间的绝对差筛选，含前后 72 小时边界，取最近一篇。无匹配时保持 pending。正文依次尝试现代容器、旧容器和初始状态中的正文 JSON。
- 一轮内共用一次 B 站列表请求。适配器实例保留列表缓存至少 10 分钟，请求起点间隔至少 2 秒。遇到 -509、-352、-412 后停止本轮 B 站请求，下一轮 discover 恢复。
- 蓝色星原使用字符串 ID 生成详情签名，从返回的官方 HTTPS 地址下载正文。保留小节、时间与原始数量符号，不填入示例中的额外补偿和截止时间。

`src/pipeline/fetchBody.ts` 中的 `fetchPendingBody` 判断单条记录是否到达重试时间。距离上次尝试不足 30 分钟则跳过，从首次发现起超过 24 小时仍待同步则标为 degraded。它返回新状态与结果，调用方负责持久化，不会修改推送时间。

## 抽取与校验

`npm run extract:fixtures` 只读本地样本，不使用环境中的密钥，不写正式数据，不发送消息。它重放三源发现和正文请求，将清洗后的正文交给 Fixture Provider，并单独验证洛克专栏。出现意外审核状态时命令以失败退出。

调用 `extractUpdate(raw, body, options)` 处理已就绪的正文。可传入 provider、同游戏历史记录 history、抓取状态 state 以及测试时钟 now。返回经过 Zod 校验的 UpdateRecord，交由管线调用方持久化。正文保留在内存以供核验，不要直接将整个对象发布到公开站点。

- 默认由 `createExtractionProvider()` 读取进程环境。没有 LLM_API_KEY 时只使用与游戏、外部 ID 和正文都一致的标注。未登记的公告或不同版本进入待核对。不会随机选用其他公告。
- 使用在线模式时，在环境中同时配置 LLM_API_KEY、LLM_BASE_URL 和 LLM_MODEL。基址应包含服务要求的 API 版本路径，程序追加 `/chat/completions`。兼容接口须支持 temperature 0 和严格 JSON Schema。只提交正文和填表指令。模型异常、拒答或结构无效均进入待核对，不记录响应体或密钥。
- 替换 Provider 时实现 `src/providers/types.ts` 的 ExtractionProvider。返回值为 unknown，校验器不调用模型。每条事实使用精确字段路径绑定连续原文，如 `events[0].end`。仅归一化空白后定位引文。检查完整数字、时间和物品数量对应关系。摘要优先使用原句，无法确认的改写需人工复核。
- 时间保留原始引文，程序用 Luxon 按上海时区解析。未写年份按发布年处理，12 月开始、次年 1 月结束的跨年区间按规则处理。允许的日期为发布日前 30 天到后 180 天，含两端。只有日期时保留日精度，不添加午夜。没有时长时不计算时长。
- unknowns 收集未填的关键字段名称。人工样本是局部标注，未填不等于已证明原文完全没有提及。抽取结果不能代替回查原文。validation.refs 统计有有效证据支持的字段数，同一引文可对应多个字段。
- 校验失败时保留公告标题、来源和问题清单，丢弃未通过的抽取内容。低置信度即使证据检查通过也标为 needsReview。摘要发送前调用 `dispatchCheckedDigest`，待核对记录不会调用发送函数。该检查不代替后续渠道与去重策略。
- diff 选取同游戏、不同 ID、发布时间严格更早的最近一条 ready 记录。任一侧待核对则不生成对比。摘要按内容比较，忽略重排与重复。唯一匹配的同句数值变化归为调整，无法唯一配对的内容按新增或移除列出。

## 数据约定

- `src/schema/update.ts` 定义公告和模型填表结果。外部 ID 保持十进制字符串，源时间由 Luxon 解析，入库时间统一使用带 +08:00 偏移量的 ISO 8601。
- `src/schema/state.ts` 使用 gameId:externalId 作为键。简讯、摘要、提醒的发送时间分别保存。新状态文件为空对象。
- `src/schema/status.ts` 区分正常、结构异常和暂时不可用。结构变化由 SourceShapeError 表示。
- `src/config/env.ts` 从环境变量读取配置，默认 DRY_RUN=true。无需填写 .env.example，禁止将真实密钥写入仓库。
- `src/lib/files.ts` 对 JSON 对象递归排序，数组保持原顺序。内容不变时不覆写，变更先落入同目录临时文件再重命名。

## QQ 官方机器人

### 一次性配置

1. 登录 [QQ 开放平台](https://q.qq.com/)，创建机器人。从开发设置获取 AppID 和 ClientSecret。只在当前进程环境变量或 GitHub 仓库的 Settings → Secrets and variables → Actions 中配置，命令不自动读取 .env。
2. 群聊时把机器人拉进群。群主从群成员列表打开机器人的设置，开启「机器人主动在群聊内发言」。单聊时添加机器人为好友。使用沙箱时先将测试群或测试账号加入沙箱配置。
3. 设置 `QQBOT_APP_ID` 和 `QQBOT_CLIENT_SECRET`。群聊使用默认 `QQBOT_TARGET_TYPE=group`，单聊设为 `user`。只在需要联网获取标识的终端临时设 `DRY_RUN=false`，执行 `npm run qqbot:whoami`。沙箱加 `-- --sandbox`。此命令只鉴权、接收事件，不发送群聊或单聊消息。
4. 等待提示后在指定群 @机器人 发送一句话，或在单聊模式下给机器人发消息。只在本地运行，避免将完整标识输出到公共日志。脚本读取首个匹配的 group_openid 或 user_openid 后退出，等待上限两分钟。将获取的值设置为 `QQBOT_TARGET_OPENID`，群号和 QQ 号均不能替代它。恢复 `DRY_RUN=true`。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| QQBOT_APP_ID、QQBOT_CLIENT_SECRET | 空 | 鉴权必填 |
| QQBOT_TARGET_OPENID | 空 | 发送必填，使用对应机器人和环境的标识 |
| QQBOT_TARGET_TYPE | group | 群聊 group 或单聊 user |
| QQBOT_SANDBOX | false | 使用沙箱 API，命令行 --sandbox 只对当次生效 |
| PUSH_CHANNELS | qqbot | 逗号分隔，本项目仅实现 QQ，未包含 qqbot 时跳过 |
| PUSH_FOLLOWUP | true | 简讯成功后，正文核对通过再补发一次摘要 |
| PUSH_REMINDER | false | 在维护开始前一小时内按核对过的确切时刻提醒一次 |
| DRY_RUN | true | 只打印脱敏目标、完整纯文本载荷或跳过原因，不请求 QQ、不改推送状态 |

### 本地命令

以下演练在 PowerShell 下执行。第二条需要对应记录已经入库。

```powershell
$env:DRY_RUN = 'true'
npm run push:test -- --message "测试"
npm run push:qqbot -- --record azurlane:18756
```

实发需要明确设置 `DRY_RUN=false`。测试命令会直接发送一条自定义文本，打印返回的 messageId，不改公告状态。补推命令只读取指定的本地记录和状态，不抓取公告或调用模型，仍会检查校验、置信度和历史发送标记。不要与定时任务同时补推，执行前后同步最新的 data/state.json。

### 发送与排错

- 管线每轮创建一次 `createPushSession()`，把新发现的 pending 记录和完成抽取的记录分阶段交给返回的函数。每阶段合并多条通知，超出 600 字容量的公告留待下轮，未包含的记录不记成功。每轮现取 token，仅在内存中缓存。正式发送缺少配置时返回 skipped。
- 只有标题明确给出维护开始时间才发简讯。简讯和超时通知使用 pushedFlashAt，摘要和补发使用 pushedDigestAt，提醒使用 remindedAt。同游戏同 ID 的修订沿用原有标记。QQ 仅使用 msg_type=0，移除正文中的链接、Markdown 标记和 emoji，再单独附上 SITE_URL 指定的 HTTPS 站点首页。轮询默认使用仓库的 GitHub Pages 地址。收到 40054010 时移除链接重试一次。
- 失败增加 failCount，成功后清零。40034105 提示群主开通主动发言，permissionFails 达三轮后停止自动尝试。退群或下线时以 blockedCode 标记，检查群成员或机器人状态后可手动补推。禁言留待下轮，频控退避 30 秒，服务异常或超时退避 2 秒，重发至多一次。其他错误与动作见规格书第 4.5 节。
- 若 Actions 出口 IP 被白名单拒绝，先核查开发设置。仅限自用且未上线的机器人可按平台允许的选项调整限制。必须保留白名单时，在已授权固定 IP 主机上执行补推命令。

## 测试边界

见 [样本清单](fixtures/manifest.json) 和 [采集说明](fixtures/README.md)。测试检查原始样本及清洗后 Markdown 的人工标注。官网 18985418 无合规匹配，真实专栏 cv54413874 的正文容器用于独立清洗和抽取。成功匹配路径使用单独构造的官网测试条目。在线模型协议和发送回调均由离线模拟测试。样本目录不属于 Astro 静态资源目录，不得直接执行采集的 JS 或在页面嵌入原始 HTML。

规格与原型见 [spec.md](spec.md)、[sources.md](sources.md) 和 [prototype.html](prototype.html)。原型只作页面参考，事实依据以当次采集的公告正文为准。
