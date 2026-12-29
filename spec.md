# spec.md — 手游更新速报 · 最终规格书 v2

> 更新日期：2026-12-28。v2 在 v1 基础上**新增 QQ 官方机器人推送（主渠道）**，其余沿用已实测结论。  
> 阅读顺序：本文件（架构 / 数据模型 / 管线 / 推送 / 页面 / 部署 / 验收）→ `sources.md`（三个公告源的实测接口规格）→ `prototype.html`（界面原型）。

---

## 0. 交付物与范围

| 文件               | 作用                                                     |
| ---------------- | ------------------------------------------------------ |
| `spec.md`        | 本文件，最终实现依据                                             |
| `sources.md`     | 碧蓝航线 / 洛克王国：世界 / 蓝色星原：旅谣 的公告源实测规格（接口、参数、字段、坑、真实 ID 用例） |
| `prototype.html` | 界面原型：首页卡片流、版本详情页、推送消息预览（示例数据）                          |

- 技术栈：TypeScript（strict）+ Node 20；页面用 Next.js（`output: 'export'`）或 Astro 静态导出；npm；vitest。
- 运行方式：GitHub 公开仓库 + Actions 每 30 分钟定时运行 + GitHub Pages 托管；无数据库、无后端服务、无公网回调服务器。
- 游戏：`azurlane`（碧蓝航线）、`rocom`（洛克王国：世界）、`azurpromilia`（蓝色星原：旅谣）。
- 非目标：用户系统 / 评论 / 投稿 / App；搬运官方图片；推送卡池、概率公示、违规处罚等非更新类公告；第三方 QQ 协议框架（NapCat 等）。

---

## 1. 目录结构

```text
.
├─ spec.md / sources.md / prototype.html
├─ src/
│  ├─ adapters/{types.ts, azurlane.ts, rocom.ts, azurpromilia.ts}
│  ├─ pipeline/{run.ts, discover.ts, fetchBody.ts, extract.ts, validate.ts, diff.ts}
│  ├─ push/{types.ts, index.ts, qqbot.ts, wecom.ts, feishu.ts, bark.ts}
│  ├─ schema/update.ts            # zod：Extracted / UpdateRecord
│  ├─ lib/{http.ts, time.ts, markdown.ts, state.ts, log.ts}
│  └─ web/                        # 页面（Next.js app router 或 Astro pages）
├─ scripts/{probe.ts, qqbot-whoami.ts, push-test.ts}
├─ fixtures/<game>/               # 真实响应离线样本
├─ data/
│  ├─ games/<game>/<externalId>.json
│  └─ state.json
├─ tests/                         # vitest，全部离线
└─ .github/workflows/{poll.yml, deploy.yml}
```

---

## 2. 数据模型

### 2.1 公告源接口（详见 `sources.md` §0.1）

```ts
type GameId = 'azurlane' | 'rocom' | 'azurpromilia';

interface RawAnnouncement {
  gameId: GameId;
  externalId: string;
  title: string;
  publishedAt: string;   // ISO 8601，必须带 +08:00
  url: string;           // 给玩家看的原文/官方页
  extra?: Record<string, string>;
}

interface SourceAdapter {
  gameId: GameId;
  discover(): Promise<RawAnnouncement[]>;   // 仅返回过滤后的更新类公告，按发布时间倒序
  fetchBody(raw: RawAnnouncement): Promise<
    | { status: 'ready'; markdown: string; sourceUrl: string; sourceName: string }
    | { status: 'pending'; reason: string }
  >;
}
```

### 2.2 站点数据：`data/games/<game>/<externalId>.json`

```ts
interface UpdateRecord {
  schemaVersion: 1;
  gameId: GameId;
  externalId: string;
  title: string;
  publishedAt: string;              // ISO +08:00
  updatedAt: string;
  urls: { official: string; bodySource?: string };
  bodyStatus: 'ready' | 'pending' | 'degraded';
  body?: { markdown: string; sourceName: string; sourceUrl: string; fetchedAt: string };
  extracted?: Extracted;            // 仅 ready 时存在
  validation: { ok: boolean; refs: number; issues: { field: string; reason: string }[] };
  review: 'ok' | 'needsReview';     // needsReview：页面展示但标「待核对」，不推送
  diff?: { added: string[]; changed: string[]; removed: string[]; against: string };
  firstSeenAt: string;
  lastTryAt?: string;
  tries: number;
}
```

### 2.3 抽取结果（LLM structured output，固定 schema）

```ts
interface Extracted {
  version?: string;
  maintenance?: {
    start?: string; end?: string; durationText?: string;
    kind?: '停机维护' | '不停机更新' | '赛季更替' | '港区改建' | '版本更新';
    regions?: string[]; note?: string;
  };
  compensation: { name: string; qty: string; note?: string }[];
  tldr: string[];                                    // 3–5 条
  highlights: { title: string; detail: string }[];
  events: { name: string; start?: string; end?: string; rewards?: string; note?: string }[];
  balanceChanges: { target: string; before?: string; after?: string; note?: string }[];
  qol: string[];
  fixes: string[];
  unknowns: string[];                                // 官方没写的，显式列出
  quotes: { field: string; quote: string }[];        // 关键字段的原文片段
  confidence: 'high' | 'medium' | 'low';
}
```

### 2.4 去重与推送状态：`data/state.json`

```jsonc
{
  "<gameId>:<externalId>": {
    "firstSeenAt": "2026-12-24T19:05:00+08:00",
    "bodyStatus": "ready",
    "tries": 0,
    "lastTryAt": "2026-12-24T19:05:00+08:00",
    "pushedFlashAt": "2026-12-24T19:05:02+08:00",
    "pushedDigestAt": "2026-12-24T19:35:10+08:00",
    "remindedAt": null,
    "failCount": 0
  }
}
```

规则：去重键 = `game:externalId`；同一公告修订不改 key、不重复推送；`externalId` 变化才视为新公告。

---

## 3. 管线（每轮 30 分钟）

```text
discover(3 源) → 过滤 → 未见过的 key 入库(pending) + 简讯推送
      → 对 pending 记录 fetchBody（每轮重试，最长 24h）→ ready
      → LLM 抽取(带 quote) → 程序校验 → diff → 写 data/
      → 校验通过且非 needsReview：推送摘要；失败：仅上站标「待核对」
      → degraded（超 24h 无正文）：只展示标题/维护时间/原文链接，仍推送一次
```

1. **发现**：每源 1 次请求，失败重试 1 次；返回结构不符预期 → 抛 `SourceShapeError`，页面显示「数据源待修复（游戏名）」，不显示空列表。
2. **新公告**：写入 `pending` 记录；若标题能解析出维护开始时间 → 立即推「简讯」（`flash`）；否则等正文就绪直接推摘要。
3. **正文**：`pending` 记录每轮重试 `fetchBody`；碧蓝 WIKI 缺页、洛克 B 站未匹配、蓝原接口失败都走 `pending`。超 24 小时 → `degraded`。
4. **抽取**：模型只做「读原文 → 填表」，不计算、不换算时区、不补全；temperature 0，JSON Schema 强约束。
5. **校验（纯程序，不经过模型）**：
   - `quotes` 必须能在正文 markdown 中逐字定位（空白归一化后 substring）；
   - 抽取结果中出现的数字必须能在原文找到；
   - 日期用日期库按 `+08:00` 解析；无年份的活动时间按发布年份补全，跨年（12 月 → 1 月）结束年 +1；结果须落在 `[发布日-30 天, 发布日+180 天]`，越界标 `needsReview`；
   - 不取整、不"纠正"官方时间（如 `03:59`、`04:00`）；
   - 缺失字段进入 `unknowns`，页面显式展示「官方未说明」。
6. **diff**：与同游戏上一条 `ready` 记录比较，产出 `added / changed / removed`（仅摘要级，不要求字段级）。
7. **写入**：按 key 排序序列化，`tmp + rename` 原子写；无变化不提交。
8. **日志**：每源固定 3 行（请求数 / 耗时 / 最新条目标题+时间 / 过滤后数量）；结尾输出本轮 JSON 摘要。
9. **退出码**：0 全部成功；1 部分源失败；2 全部源失败（让 Actions 标红作为告警）。

---

## 4. 推送：QQ 官方机器人（主渠道）

### 4.1 方案选择

- 使用 **QQ 开放平台官方机器人**（`q.qq.com`）：合规、免费、不需要服务器（推送是出站 HTTP 请求，不需要公网回调地址）。
- 仅做「机器人主动发消息到指定群（或单聊）」，不做被动回复与指令交互。
- 不使用 NapCat / LLOneBot 等第三方个人号框架（封号风险、需常驻设备）。

### 4.2 一次性人工准备（写进 README）

1. `q.qq.com` 用 QQ 登录 → 创建机器人 → 记下 **AppID** 与 **ClientSecret**（管理端「开发设置」）。
2. 建一个 QQ 群（只含自己也可以）→ 把机器人拉进群（或加机器人为好友，走单聊）。
3. **群主**在群成员列表点机器人头像 → 设置页打开 **「机器人主动在群聊内发言」**（不开会报 `40034105`）。
4. 取 `group_openid`（不是群号）：本地运行 `npm run qqbot:whoami`，按提示在群里 @机器人 发一句话，脚本从网关事件 `GROUP_AT_MESSAGE_CREATE` 的 `d.group_openid` 打印后退出。
   - 沙箱阶段：管理端「沙箱配置」把测试群加入沙箱，`npm run qqbot:whoami -- --sandbox`，接口 base 改用 `https://sandbox.api.sgroup.qq.com`。
5. GitHub 仓库 `Settings → Secrets and variables → Actions` 配置（见 §4.7）。
6. 链接说明：群消息接口有 `40054010 不允许发送 URL`，且管理端「消息 URL 白名单」要求域名已 ICP 备案并通过校验——`*.github.io` / `*.pages.dev` 无法备案，所以 **QQ 消息默认不带链接**；站点靠 RSS 或收藏访问。若以后绑定已备案的自有域名并加入白名单，可设 `QQBOT_INCLUDE_URL=true` 在消息末尾加详情链接。

### 4.3 获取 access_token

```http
POST https://bots.qq.com/app/getAppAccessToken
Content-Type: application/json

{"appId":"<AppID>","clientSecret":"<ClientSecret>"}
```

```json
{"access_token":"...","expires_in":"7200"}
```

- 备用域名：`https://api.bot.qq.com/app/getAppAccessToken`（官方文档两处写法不同，主用 `bots.qq.com`，DNS/404 时回退）。
- **失败也返回 HTTP 200**，必须检查响应体是否含 `code`：`100016` 凭证错误、`100007` AppID 无效/机器人异常、`10004` 机器人不存在、`100001` 请求过频。
- `expires_in` 可能是字符串，需 `Number()`；每次运行现取即可，进程内缓存，不落盘、不入库。

### 4.4 发送消息

```http
POST https://api.sgroup.qq.com/v2/groups/{group_openid}/messages
Authorization: QQBot <access_token>
Content-Type: application/json

{"msg_type":0,"content":"【碧蓝航线】12/24 港区改建\n...","msg_seq":1}
```

- 单聊：`POST /v2/users/{user_openid}/messages`，其余相同。
- 主动消息：**不传** `msg_id` / `event_id`；`msg_seq` 用进程内递增计数器（防 `40054005 消息被去重`）。
- 只用 `msg_type: 0`（纯文本）。`msg_type: 2` Markdown 需要模板权限（`304036` / `40034127`），不用。
- 成功返回 `{"id":"...","timestamp":"..."}`，`id` 记为 `messageId`。
- 频控（官方文档）：认证机器人 60 条/分钟（Bot 维度），单群 20 条/分钟、1000 条/天；未认证 30 条/分钟。我们一天最多几条，但同一轮发现多条时应**合并为一条**（§4.6）。

### 4.5 错误码处理

| 错误码                         | 含义              | 处理                                                     |
| --------------------------- | --------------- | ------------------------------------------------------ |
| `40034105`                  | 主动消息无权限         | 不重试；日志明确提示「群主需开启允许机器人主动发言」；`failCount++`，最多 3 轮后停止自动重试 |
| `40034100`                  | 超过频控            | 退避 30s 重试 1 次，仍失败留待下轮                                  |
| `40054007`                  | 消息长度超限          | 截断到 600 字重发 1 次                                        |
| `40054010`                  | 不允许发送 URL       | 剥离 URL 后重发 1 次（正常模板本就没有 URL）                           |
| `40034101` / `40054003`     | 机器人不在群          | 不重试，告警                                                 |
| `40054002`                  | 机器人被禁言          | 下轮重试                                                   |
| `40054005`                  | 消息被去重           | `msg_seq++` 重发 1 次                                     |
| `40054016`                  | 机器人已下线          | 不重试，告警                                                 |
| `40034127` / `304036`       | 无 Markdown 模板权限 | 不应出现；出现则强制改纯文本重发                                       |
| token `100016/100007/10004` | 凭证或机器人异常        | 不重试，告警                                                 |
| token `100001`              | 请求过频            | 退避 2s 重试 1 次                                           |
| 401 / 鉴权失败                  | token 失效        | 重新取 token 重试 1 次                                       |
| 5xx / 超时                    | 服务端异常           | 重试 1 次（间隔 2s）                                          |

**IP 白名单风险**：新机器人在管理端默认启用 IP 白名单，提审/上线要求填公网 IP；GitHub Actions 出口 IP 不固定。处理顺序：① 先直接跑，看是否被拒；② 仅自用未上线时在「开发设置」关闭 IP 白名单；③ 若无法关闭，则由固定 IP 的机器执行离线补推：`npm run push:qqbot -- --record <game>:<externalId>`（`push/qqbot.ts` 必须与管线解耦，可单独调用）。

### 4.6 消息模板（纯文本、无 URL、无 Markdown 语法、无 emoji、≤ 600 字）

简讯（flash，发现即推；仅当标题能解析出维护开始时间）：

```text
【碧蓝航线】12/24 港区改建
维护 12/24 10:00–16:00（6 小时）
补偿 石油×2000 · 物资×4000
摘要稍后补发，速报站已收录。
```

摘要（digest；flash 未推过时也用它作为唯一一条）：

```text
【碧蓝航线】12/24 港区改建
12/24 10:00–16:00，补偿 石油×2000 物资×4000
1. 宿舍计划新增约克城
2. 限时活动「冬日贺卡与心愿」开启
3. 换装商店上新
速报站已更新。
```

```text
【洛克王国：世界】S6赛季「共绘祈愿」
12/31 00:00–10:00 停机 · 赛季更替
1. S5 赛季 12/31 00:00 结束，S6 当日 10:00 开服
2. 赛季代币按 1:4000 转化为洛克贝
3. 新增 S6 通行证与祈愿池
速报站已更新。
```

```text
【蓝色星原：旅谣】12/17 更新维护
12/17 06:00–11:00，补偿 秘虹晶×300、旅伴邀约·星辉×1
1. 新五星角色「源千代（爆发·暗）」
2. 限定观测「胧月绮影」截止 01-05 03:59
速报站已更新。
```

同轮发现多条时合并为一条：

```text
本次 2 条更新
【碧蓝航线】12/24 港区改建：12/24 10:00–16:00，补偿 石油×2000 物资×4000
【蓝色星原：旅谣】12/17 更新维护：12/17 06:00–11:00，补偿 秘虹晶×300
速报站已更新。
```

渲染规则：

- 首行 `【游戏名】` + 日期 + 类型（≤ 20 字）；第二行维护窗口 + 补偿（补偿为「官方未说明」时写「补偿官方未说明」或省略）；TL;DR 最多 3 条，每条 ≤ 40 字，超出截断加 `…`；末行固定「速报站已更新。」（`QQBOT_INCLUDE_URL=true` 且域名在白名单时追加 `详情：<SITE_URL>/g/<game>/<id>`）。
- 维护前 1 小时提醒（`PUSH_REMINDER=true`，可选）：`【碧蓝航线】12/24 10:00 港区改建，30 分钟后开始维护`。
- 所有文本来自 `Extracted`，不得出现 URL、`**`、`#`、`[链接](...)`。

### 4.7 环境变量

| 变量                                           | 必填    | 默认         | 说明                                        |
| -------------------------------------------- | ----- | ---------- | ----------------------------------------- |
| `QQBOT_APP_ID`                               | 是     | —          | 机器人 AppID                                 |
| `QQBOT_CLIENT_SECRET`                        | 是     | —          | 机器人 ClientSecret                          |
| `QQBOT_TARGET_TYPE`                          | 否     | `group`    | `group` 或 `user`                          |
| `QQBOT_TARGET_OPENID`                        | 是     | —          | `group_openid` 或 `user_openid`            |
| `QQBOT_SANDBOX`                              | 否     | `false`    | true 时 base 用 `sandbox.api.sgroup.qq.com` |
| `QQBOT_INCLUDE_URL`                          | 否     | `false`    | 仅在站点域名已加入消息 URL 白名单后开启                    |
| `PUSH_CHANNELS`                              | 否     | `qqbot`    | 逗号分隔：`qqbot,wecom,feishu,bark`            |
| `PUSH_FOLLOWUP`                              | 否     | `true`     | 简讯之后是否补发摘要                                |
| `PUSH_REMINDER`                              | 否     | `false`    | 维护前 1 小时提醒                                |
| `DRY_RUN`                                    | 否     | `true`（本地） | true 只打印 payload，不发请求、不写 pushed 字段        |
| `SITE_URL`                                   | 否     | —          | 站点地址，用于 RSS 与可选链接                         |
| `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | 否     | —          | 无 key 时用 fixtures 走 mock 抽取               |
| `PAT_TOKEN`                                  | 是（CI） | —          | 推送到仓库，避免 60 天 schedule 停用                 |


### 4.8 推送触发与去重

- 新 key + 标题可解析维护时间 → `flash`（记 `pushedFlashAt`）。
- 正文 ready + 校验通过 + `review='ok'`：`PUSH_FOLLOWUP=true` 且已推 flash → `followup` 摘要；未推过 flash → 直接 `digest`（只发一条）。记 `pushedDigestAt`。
- `needsReview` / 校验失败：不推送，页面标「待核对」。
- `degraded`：若此前未推送任何消息，推一条「【游戏名】标题 / 正文暂未同步，速报站已收录」；否则不重复推。
- 每轮推送前统一过 `state.json` 判断，发送成功后写 state 并提交；失败记 `failCount`，下轮重试（权限类错误最多 3 轮）。
- `DRY_RUN=true`：打印完整 payload（含目标 openid 脱敏）与将跳过的原因，不调用 QQ 接口。

### 4.9 模块接口

```ts
type PushKind = 'flash' | 'digest' | 'followup' | 'reminder' | 'merged';

interface PushMessage {
  kind: PushKind;
  gameId?: GameId;
  externalId?: string;
  text: string;                 // 已渲染好的纯文本
  url?: string;                 // 仅非 QQ 渠道或 QQBOT_INCLUDE_URL 时使用
}

interface PushResult {
  ok: boolean;
  messageId?: string;
  error?: { code?: string; message: string; retryable: boolean };
}

interface PushChannel {
  name: 'qqbot' | 'wecom' | 'feishu' | 'bark';
  send(msg: PushMessage): Promise<PushResult>;
}
```

辅助命令：`npm run qqbot:whoami [-- --sandbox]`（取 openid）、`npm run push:test -- --message "..."`（发一条测试消息）、`npm run push:qqbot -- --record <game>:<externalId>`（离线补推）。

---

## 5. 页面（对齐 `prototype.html`）

- 路由：`/` 首页；`/g/<game>/<externalId>` 详情页；`/rss.xml`；`/status.json`（每源最近抓取状态，可选）。
- 首页：游戏筛选（全部 / 碧蓝航线 / 洛克王国：世界 / 蓝色星原：旅谣）；卡片流按发布时间倒序；卡片含游戏色标、发布时间、状态徽标（`已核对 · N 处引用` / `正文待同步` / `待核对`）、维护时间与补偿 chips、3 条 TL;DR、原文链接。
- 详情页区块顺序：一句话总结 → 原文依据（引文 + 出处）→ 维护时间与补偿 → 重点内容 → 活动与时间线 → 平衡改动表 → 优化与修复 → 官方未说明（虚线框）→ 与上一版对比（新增 / 调整 / 移除）→ 来源与抓取时间。
- 降级态：`pending` 只展示标题、维护时间、原文链接与「正文待同步」说明；`needsReview` 标「待核对」并隐藏低置信字段；`SourceShapeError` 在首页显示「数据源待修复（游戏名）」。
- 视觉：沿用原型的浅色纸感、卡片、chips、时间线、表格；区块顺序与状态语义必须一致，不要求像素级还原；移动端单列；不引入外部字体 / CDN / 官方图片。
- RSS：最近 30 条，`title = 【游戏名】标题`，`description = tldr`，`link = 详情页`，合法 XML。
- 页面与仓库内不得出现任何 webhook、AppSecret、token。

---

## 6. 调度与部署

- `.github/workflows/poll.yml`：`cron: '*/30 * * * *'` + `workflow_dispatch`（inputs：`dry_run`、`game`）；`concurrency: { group: poll, cancel-in-progress: false }`；Node 20；`timeout-minutes: 10`；运行 `npm run pipeline`；`data/` 有变更时用 `PAT_TOKEN` 提交并推送。
- `.github/workflows/deploy.yml`：push 到 `main` 或 `workflow_run` 后构建静态站并部署到 GitHub Pages；`permissions: { contents: write, pages: write, id-token: write }`。
- 失败告警：Actions 失败邮件即告警；连续 14 天无新更新类公告 → 日志 warn（可能源坏了）。
- 本地命令：`npm run pipeline -- --dry-run`、`npm test`、`npm run probe`、`npm run build`。

---

## 7. 验收

继承 `sources.md` §5 的 9 条公告源用例，另加：

1. `npm test` 全绿：三源 discover / 清洗 / 抽取校验 / 消息模板 / QQ 错误码 mock，全部离线。
2. `DRY_RUN=true npm run pipeline`：打印本轮将推送的 payload，且无任何 QQ 请求、`pushed*` 字段不变。
3. `npm run push:test -- --message "测试"`：真实群收到一条纯文本消息，日志含返回的 `id`。
4. 模拟新公告（fixture 里未见过的 externalId）→ 推 flash；正文 ready → 推摘要；再跑一次 → 不重复推。
5. 删除 `QQBOT_*` 环境变量 → pipeline 仍产出页面，push 标记 skipped，不崩溃。
6. mock 返回 `40034105` / `40034100` / `40054007` / `40054010` → 按 §4.5 处理，日志写明动作。
7. 所有模板渲染结果断言：不含 `http`、`**`、`#`、长度 ≤ 600。
8. `npm run build`：首页卡片、详情页区块、pending 降级、RSS 合法 XML 均通过。
9. 3 篇真实 fixture：每个数字与 quote 均可在原文定位。

---

## 8. 风险与对策

| 风险                     | 对策                                      |
| ---------------------- | --------------------------------------- |
| 群主未开「允许机器人主动发言」        | 报 `40034105`，README 写清开关位置，日志给可操作提示     |
| IP 白名单限制 Actions 出口 IP | §4.5 处理顺序；push 模块可独立调用做离线补推             |
| 群消息不允许 URL             | 模板默认无链接；有备案域名并加白名单后再开                   |
| 消息过长 / 频控              | 截断重发、同轮合并、退避重试                          |
| QQ 接口或错误码变更            | 全部收敛在 `push/qqbot.ts`，错误码表 + mock 单测    |
| 机器人被下线 / 封禁            | Actions 标红告警，可切回 wecom / feishu / bark  |
| 源接口失效                  | `SourceShapeError` + 页面显式提示 + 14 天无更新告警 |
| 模型编造数字、日期              | quote 回查 + 数字回查 + 时区不交给模型 + 低置信不推送      |
| 合规                     | 只存摘要与引用（≤ 3 处）、不搬运图片、低频请求、遵守 robots     |

---

## 9. 里程碑（实现顺序）

- **M0** 脚手架 + fixtures + 类型与单测骨架
- **M1** 三源 `discover()`
- **M2** 三源 `fetchBody()` 与清洗
- **M3** 抽取（可替换 provider）+ 校验 + diff
- **M4** 页面（首页 / 详情 / RSS），对齐 `prototype.html`
- **M5** QQ 推送：`sendQQBot`、`qqbot:whoami`、`push:test`、错误码处理
- **M6** GitHub Actions：`poll.yml` + `deploy.yml`
- **M7** 验收：逐条跑 §7 与 `sources.md` §5
