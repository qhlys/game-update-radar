# sources.md — 手游更新速报 · 公告源规格书 v1

> 实测日期：2026-12-25。以下接口、参数、字段、响应形态均于当日用真实请求验证通过（curl）。  
> 适用：数据管线 adapter 实现（静态站方案）。本文只描述「怎么拿到公告」，不含 UI。  
> 推送渠道（QQ 官方机器人）、数据模型、页面与部署规格见 `spec.md`。  
> 所有接口都是官网前端自用接口，无公开文档、可能变更 → adapter 必须做结构断言，失败要显式报错而不是返回空。

## 0. 通用约定

### 0.1 Adapter 统一接口

```ts
type GameId = 'azurlane' | 'rocom' | 'azurpromilia';

interface RawAnnouncement {
  gameId: GameId;
  externalId: string;      // 源内唯一 id
  title: string;           // 官方原始标题
  publishedAt: string;     // ISO 8601 带 +08:00
  url: string;             // 给玩家看的原文链接
  extra?: Record<string, string>;
}

interface SourceAdapter {
  gameId: GameId;
  discover(): Promise<RawAnnouncement[]>;   // 只返回过滤后的「更新类公告」，按发布时间倒序
  fetchBody(raw: RawAnnouncement): Promise<
    | { status: 'ready'; markdown: string; sourceUrl: string; sourceName: string }
    | { status: 'pending'; reason: string }
  >;
}
```

通用规则：

- 桌面 Chrome UA；timeout 20s；单源单轮失败重试最多 1 次。
- 所有时间统一 `Asia/Shanghai (+08:00)` 存 ISO 字符串。
- 过滤正则集中在 adapter 顶部常量区。
- `fetchBody` 返回 `pending` 时，下一轮（30 分钟后）重试，最长 24 小时；之后降级为「标题 + 时间 + 原文链接」，`bodyStatus='degraded'`，仍推送。
- 解析结果不满足预期结构 → 抛 `SourceShapeError`，页面提示「数据源待修复（游戏名）」，不得静默显示空列表。

### 0.2 三源速览

| 游戏      | gameId         | 发现（列表）                                     | 正文来源                           | 正文形态          |
| ------- | -------------- | ------------------------------------------ | ------------------------------ | ------------- |
| 碧蓝航线    | `azurlane`     | `api.biligame.com/news/list_by_game`（JSON） | 碧蓝航线 WIKI（bwiki MediaWiki API） | wikitext，完整文本 |
| 洛克王国：世界 | `rocom`        | `apps.game.qq.com/wmp/v3.1/`（JSONP 形态）     | B 站官方专栏（官网正文是长图）               | HTML 全文       |
| 蓝色星原：旅谣 | `azurpromilia` | `api-grp.manjuu.com/announce/...`（需签名）     | 同接口 `getdetail` → `contentUrl` | HTML 全文       |

---

## 1. 碧蓝航线

### 1.1 发现：biligame 资讯接口

```
GET https://api.biligame.com/news/list_by_game?gameBaseId=97&positionId=2&pageNum=1&pageSize=12
Headers: User-Agent: <桌面 Chrome UA>
         Referer: https://www.biligame.com/detail/?id=97
```

实测响应（`code=0`）：

```json
{
  "code": 0,
  "totalNum": 123,
  "pageNo": 1,
  "ts": 1798196xxx,
  "data": [
    {
      "id": 1591,
      "title": "《碧蓝航线》手游随机抽取类玩法概率公示",
      "typeId": "1",
      "ctime": "2017-06-26 17:30:24",
      "mtime": "2023-12-06 11:59:35",
      "createTime": "2017-06-26 17:30:24",
      "modifyTime": "2017-06-26 17:30:24",
      "content": "（约 63 字的截断摘要，不能用）"
    },
    {
      "id": 18756,
      "title": "2026维护公告（2026年12月24日10:00）",
      "typeId": "1",
      "ctime": "2026-12-22 19:44:54",
      "mtime": "2026-12-23 10:00:00",
      "content": "（同样是截断摘要，不能用）"
    }
  ]
}
```

字段与坑：

- `data[0]` 可能是 2017 年置顶的《概率公示》，**不要假设第一条就是最新**。先按 `createTime` 倒序，再过滤。
- `content` 在列表接口里被截断（实测 63 字符），**不能当正文**。
- `typeId`: `"1"` = 公告（实测更新公告都在此类型）。
- `ctime` 首次发布；`mtime` 最后修改；`id` 即 `externalId`。
- `totalNum` 等其它字段仅参考。

保留规则：

```ts
typeId === "1" && /^\d{4}维护公告（\d{4}年\d{1,2}月\d{1,2}日\d{1,2}:\d{2}）$/.test(title)
```

排除：标题含 `概率公示`、`违规`、`周边`、`活动`、`抽奖` 等（后续若混入）。

解析：从标题抽出维护开始时间，如 `2026年12月24日10:00` → `2026-12-24T10:00:00+08:00`。  
`url`: `https://www.biligame.com/detail/?id=97`

### 1.2 正文：碧蓝航线 WIKI（bwiki）MediaWiki API

官网是纯 JS 渲染，无公开详情接口（实测 `api.biligame.com/news/detail` 等 6 个候选路径均为 404 HTML）。官方维护公告正文由「碧蓝海事局」WIKI 同步转载，**页面标题格式稳定**：

```
{Y}年{M}月{D}日{HH}:{mm}港区改建
```

- 月、日、时不补零。实测存在：`2026年12月3日10:00港区改建`、`2026年12月10日10:00港区改建`、`2026年12月16日10:00港区改建`、`2026年12月24日10:00港区改建`。
- 由公告标题里的维护开始时间直接拼出。

```
GET https://wiki.biligame.com/blhx/api.php?action=parse&page={encodeURIComponent(pageTitle)}&prop=wikitext&format=json&formatversion=2
```

- 成功：`parse.wikitext`（实测 12/24 页 5338 字符，含完整『改建内容』『改建补偿』）。
- 页面不存在：响应带 `error`（`missingtitle`）→ 返回 `{status:'pending'}`。
- WIKI 页链接：`https://wiki.biligame.com/blhx/{encodeURIComponent(pageTitle)}`；`sourceName: "碧蓝航线WIKI（碧蓝海事局）"`。

wikitext → markdown 清洗：

|   |   |   |
| - | - | - |

- 去 `{{...}}` 模板（`{{官方微博|xxxx|◆港区改建◆}}` 可留微博 id 进 `extra`）。  
  |  |  |  
  | --- | --- |
- `[[A|B]]` → `B`；`[[A]]` → `A`；`'''x'''` → `**x**`。
- 去 `<poem>` / `</poem>`；`<br>` 拆行；保留空行分段。
- 保留 `『...』`、`◆...◆`、`一、二、三、` 等原文层级。

### 1.3 抽取要点

- 维护时间：开始时间来自标题；结束时间、时长从正文首段「将于12月24日10:00~16:00…为期6小时」。
- 『涉及港区』：安卓 / iOS / HarmonyOS NEXT。
- 『改建补偿』：如 石油×2000、物资×4000；另可能有『强制更新补偿』如 钻石×200。
- 是否强制更新：正文含「强制更新」。
- 活动：`开启限时活动「xxx」，活动时间…`；新换装 / 卡池 / 新增角色；问题修复清单。
- 注意：正文里的活动时间常不带年份，用发布年份补全；跨年（12 月 → 1 月）结束年 = 发布年 + 1。解析出的日期须落在 `[发布日-30天, 发布日+180天]`，越界标 `needsReview`。

### 1.4 陷阱

- 列表接口的 `content` 是截断的，不要用。
- 若官方改了公告标题格式（不匹配 `^\d{4}维护公告（…）$`）→ 记 warn 并保留原始标题，别静默丢弃全部。
- WIKI 为社区维护，个别特殊公告可能没有对应页（如临时热更）→ 走 pending → 降级。
- WIKI 页创建可能晚于公告发布数小时：先推「简讯」（标题 + 维护开始时间 + 链接），正文就绪后按配置发补充摘要。

---

## 2. 洛克王国：世界

### 2.1 发现：腾讯官网资讯接口

```
GET https://apps.game.qq.com/wmp/v3.1/?p0=467&p1=searchNewsKeywordsList&page=1&pagesize=20&order=sIdxTime&r0=json&r1=NewsObj1&type=iTag&id=135110&source=web_pc
Headers: User-Agent: <桌面 Chrome UA>
```

- 返回是 **JS 赋值**，不是纯 JSON：`var NewsObj1={...};` → 先剥 `^\s*var\s+\w+\s*=` 与结尾 `;`，再 `JSON.parse`。
- 结构：`{ "status": 0, "msg": { "total": 35, "totalpage": 2, "result": [ { iNewsId, sTitle, sIdxTime, sCreated, sUrl, iType, sExt... } ] } }`。
- 实测 `pagesize=20` 有效；35 条 / 2 页；按 `sIdxTime` 倒序。
- 实测样例（2026-12-25 拉取）：

| iNewsId  | sTitle                       | sIdxTime            |
| -------- | ---------------------------- | ------------------- |
| 18985418 | S6赛季「共绘祈愿」版本更新公告             | 2026-12-24 19:00:00 |
| 18985417 | FAQ | S5赛季下架及继承问题解答          | 2026-12-24 19:00:00 |
| 18985416 | S6赛季 | 「共绘祈愿」魔法快报            | 2026-12-24 19:00:00 |
| 18984758 | 违规行为处罚公告（2026年12月8日~12月21日）  | 2026-12-23 21:20:34 |
| 18978639 | 洛克王国天猫官方旗舰店12月18日正式开业啦！      | 2026-12-18 10:00:00 |
| 18934775 | 违规行为处罚公告（2026年10月13日~10月26日） | 2026-10-28 20:04:02 |

保留规则：

```ts
/(版本更新公告|停机维护公告|停服维护公告|更新维护公告)/.test(title)
```

排除：`违规`、`处罚`、`开奖公示`、`旗舰店`、`周边`、`FAQ`、`快报`、`课程表`。

- `sIdxTime`（"YYYY-MM-DD HH:mm:ss"）按 UTC+8 解释为发布时间。
- `url`: `https://rocom.qq.com/main/sub/detail.html?newsid={iNewsId}`

### 2.2 官网详情：正文是长图（关键坑）

```
GET https://apps.game.qq.com/wmp/v3.1/public/searchNews.php?p0=467&source=web_pc&id={iNewsId}
```

- 返回 `var searchObj={...};`，剥前缀后取 `msg.sTitle / msg.sIdxTime / msg.sAuthor / msg.sContent / msg.sCoverList`。
- 实测 `18985418`：`sContent` 长 1607 字符，全是 `<p><img ...></p>`，**共 9 张图、纯文本 0 字**；单张图高度可达 15000+ px。
- 结论：官网 `sContent` 只能当「有更新」的信号与图片来源，**不能作为文本正文**。

### 2.3 正文文本来源：B 站官方专栏

官方 B 站号 space id `626796832`（官网首页底部链接 <https://space.bilibili.com/626796832），文本版公告同步发在专栏。>

列表：

```
GET https://api.bilibili.com/x/space/article?mid=626796832&pn=1&ps=30
Headers: User-Agent + Referer: https://space.bilibili.com/626796832
```

→ `{ code: 0, data: { articles: [ { id, title, summary, publish_time /* Unix 秒 */, words, ... } ] } }`

实测样例（publish_time 为 UTC，下列换算成 +08:00）：

| id       | title                     | 发布时间 (+08:00)    |
| -------- | ------------------------- | ---------------- |
| 54541722 | 零容忍｜《洛克王国：世界》配合警方破获…外挂制售案 | 2026-12-24 20:00 |
| 54525284 | 《洛克王国：世界》12月24日停服维护公告     | 2026-12-23 20:01 |
| 54525184 | 违规行为处罚公告（12.8~12.21）      | 2026-12-23 19:50 |
| 54413874 | 《洛克王国：世界》12月17日版本更新公告     | 2026-12-16 20:00 |
| 54303373 | 《洛克王国：世界》12月10日版本更新公告     | 2026-12-09 20:01 |

正文：

```
GET https://www.bilibili.com/read/cv{id}
```

- SSR HTML（实测 cv54413874 为 134KB，含全文「赛季更替说明」）。
- 正文容器：`div.opus-module-content`（实测命中，内含 `<p>` 段落）；旧文章兜底 `#read-article-holder`；再兜底读 `window.__INITIAL_STATE__`。

官方公告 ↔ B 站文本 匹配规则：

|   |   |   |
| - | - | - |

1. 候选：B 站文章标题匹配 `/(版本更新公告|停服维护公告|停机维护公告)/` 且 `words >= 300`。
2. 类别一致：官方标题含「版本更新公告」↔ B 站含「版本更新公告」；含「停服/停机维护」↔ 同类。  
   |  |  |  |  
   | --- | --- | --- |
3. 时间窗：`|publish_time − 官方.sIdxTime| <= 72h`，取差值最小者。
4. **不要做标题相似度匹配**：官网标题带赛季名（`S6赛季「共绘祈愿」版本更新公告`），B 站标题带日期（`《洛克王国：世界》12月17日版本更新公告`），字面完全不同；只能靠「类别 + 时间邻近」。
5. 找不到匹配 → `status:'pending'`，下轮重试；超过 24h 仍无 → `degraded`：只展示标题 + 时间 + 官网链接 + 图片链接列表。
6. 例：官方 12/24 19:00 的 S6 版本更新公告 ↔ B 站 12/17 版本更新公告（早 1 天，类别相同）可匹配；官方 12/24 19:00 的公告 与 B 站 12/23 的「停服维护公告」类别不同，**不要错配**。

风控（必须遵守）：

- 实测 `api.bilibili.com/x/article/view` 偶发 `{"code":-509,"message":"请求过于频繁"}`；`x/space/article` 当前可用但不代表永远可用。
- 每轮只 1 次列表请求；请求间隔 ≥ 2s；列表结果缓存 ≥ 10 分钟。
- 遇 `-509 / -352 / -412` → 本轮跳过正文（保留 pending），不重试不循环，下一轮再来。
- **发现始终以腾讯官方接口为准**，B 站只作为正文文本源；B 站挂了不影响「有新版本」的检测和推送。

可选增强（默认关闭，`ENABLE_OCR=true` 才开）：对官网 `sContent` 长图按 1600px 高、100px 重叠纵向切片，用 Vision 模型 OCR，作为 B 站缺位时的兜底文本。

### 2.4 抽取要点

- 更新类型：停机维护 / 不停机更新（正文首段）。
- 时间：如 `12月24日 10:00 - 16:00`；赛季更替 `00:00 - 10:00`。
- 赛季：S6「共绘祈愿」。
- 赛季更替清空项、代币转化比例（如 `1:4000` 洛克贝）、下架/结束提醒。
- 活动起止多为 04:00 刷新点；商城礼包上下架；优化与修复清单。

---

## 3. 蓝色星原：旅谣

### 3.1 发现与详情：manjuu 公告接口（需签名）

官网 `azurpromilia.manjuu.com/home/news` 是 SPA，数据来自：

- 列表：`GET https://api-grp.manjuu.com/announce/web/announcement/pagelist?page={n}&pageSize=10&type=notice`
- 详情：`GET https://api-grp.manjuu.com/announce/web/announcement/getdetail?id={id}`  
  |  |  |  |  |  
  | --- | --- | --- | --- |
- `type`：`notice`(公告) | `news`(新闻) | `activity`(活动) | `latest`(全部)

**签名算法（每个请求都要，实测通过）**：

```ts
import { createHash } from 'node:crypto';

function signedHeaders(params: Record<string, string | number>) {
  const ts = String(Math.ceil(Date.now())); // 毫秒时间戳
  const qs = Object.keys(params).sort()
    .map(k => `${k}=${params[k]}`).join('&'); // 默认字符串排序
  const sign = createHash('md5').update(ts + qs).digest('hex'); // 小写 hex
  return {
    headers: {
      sign, timestamp: ts,
      'sdk-version': '2.4.1', lang: 'zh',
      Referer: 'https://azurpromilia.manjuu.com/',
      'User-Agent': UA,
    },
    qs,
  };
}
// 例：{page:1,pageSize:10,type:'notice'} → qs = "page=1&pageSize=10&type=notice"
// 例：{id:'920725774150012928'}      → qs = "id=920725774150012928"
```

限制与响应：

- `pageSize` 上限 10：`pageSize=20` / `40` 均返回 `{"code":1,"msg":"操作失败，请重试"}`。`total=33` → 需翻 4 页。
- 成功：`{ code: 0, msg: "success", data: { pageNum, pageSize, total, rows: [ { id, title, type, pcCoverImageUrl, mobileCoverImageUrl, startTime } ] } }`
- `id` 为 18 位数字字符串；`startTime` 是**发布时间**（毫秒 epoch，UTC），**不是维护时间**。
- 实测样例（`type=notice`，2026-12-25 拉取，时间为 +08:00）：

| id                 | title                          | 发布时间        |
| ------------------ | ------------------------------ | ----------- |
| 924433183263559680 | 关于近期外挂违规行为处理情况的公告              | 12-24 19:45 |
| 922133363819679744 | 弦定观测「胧月绮影」                     | 12-18 12:15 |
| 922135239734726656 | 羁点观测「一刃入鞘」                     | 12-18 12:15 |
| 920725774150012928 | 12月17日更新维护停机公告                 | 12-14 15:00 |
| 919659597596332032 | Intel 酷睿 Ultra 200 系列｜游戏闪退排查指南 | 12-11 16:20 |
| 912762865511960576 | 《蓝色星原：旅谣》公测现已正式开启！             | 11-26 10:00 |
| 913161199422672896 | 《蓝色星原：旅谣》羁点观测（灵子限定观测）玩法概率公示    | 11-26 10:00 |

保留规则：

```ts
/(更新维护|停机维护|更新公告|维护公告)/.test(title)
```

（实测命中 `12月17日更新维护停机公告`）

排除：`概率公示`、`外挂`、`违规`、`排查指南`、`常见问题`、`FAQ`、`观测「`（卡池公告）、`定档`、`预下载`、`上线`、`开启`、`说明`。  
卡池标题形如 `弦定观测「胧月绮影」` / `羁点观测「一刃入鞘」`，可另存为 `related` 供页面展示，但不进推送。


### 3.2 正文

`getdetail?id={id}` → `data: { type, title, contentUrl, startTime }` → 直接 GET `contentUrl`（返回整页 HTML，不是 JSON）。

实测 `920725774150012928`：
- HTML 11.6KB，**无图片**，纯文本 3736 字；正文容器为 `<p>` 段落。
- 小节标题格式：`✦ 维护时间 ✦`、`✦ 补偿内容 ✦`、`✦ 发放时间 ✦`、`✦ 领取条件 ✦`、`✦ 邮件有效期 ✦`、`✦ 更新方式 ✦`、`✦ 更新内容 ✦`。
- 正文开头示例：`《蓝色星原：旅谣》预计将于2026年12月17日 06:00（UTC+8）进行版本更新维护。` 已明确标注 UTC+8。

清洗：去 `<style>/<script>`，`<p>` 换行，`✦ xxx ✦` 保留为小节标题。
玩家链接：`https://azurpromilia.manjuu.com/home/news/detail/{id}`

### 3.3 抽取要点

- 维护时间：`06:00 - 11:00`（UTC+8 已写明）；可能延长。
- 补偿：`秘虹晶*300`、`旅伴邀约·星辉*1`；发放时间、领取条件、邮件有效期（30 天）。
- 更新内容：全新角色（如 `五星角色「源千代（爆发·暗）」`）、全新灵子、剧情、观测/卡池、活动及起止时间。
- 卡池/活动时间常见 `03:59`、`04:00` 等非整点 → **校验层不得取整或"纠正"**。
- 补偿数量书写为 `秘虹晶*300`，解析时保留原符号，展示可写 `×300`。
- 备用（仅人工核对，不进管线）：B 站官方号 `space.bilibili.com/3546569016085336`。

---

## 4. 状态与去重

```
state.json: {
  "<gameId>:<externalId>": {
    firstSeenAt, pushedAt,
    bodyStatus: "ready" | "pending" | "degraded",
    lastTryAt, tries
  }
}
```

- 每轮：`discover()` → 未见过的 key 立即推送「速报」（标题、时间、链接）；`pending` 的 key 每轮重试 `fetchBody`，变 `ready` 后按配置 `PUSH_FOLLOWUP` 发一条补充摘要。
- 已 `ready` 且已推的 key 不再请求详情。
- 去重键 = `externalId`：碧蓝用 biligame `id`；洛克用 `iNewsId`；蓝色星原用 manjuu `id`。
- 同一 `externalId` 正文更新不改 key、不重复推送（除非开启跟进推送）。

---

## 5. 验收 fixtures（真实 ID，可直接 curl 复现）

| 用例 | 请求 | 期望 |
|---|---|---|
| 碧蓝发现 | `list_by_game?gameBaseId=97&positionId=2&pageNum=1&pageSize=12` | 命中 `18756`（2026维护公告（2026年12月24日10:00））；`1591`（概率公示）被过滤 |
| 碧蓝正文 | `parse&page=2026年12月24日10:00港区改建` | 抽出 10:00–16:00、补偿 石油×2000 物资×4000、约克城、≥3 个限时活动 |
| 碧蓝缺页 | `parse&page=2026年1月1日10:00港区改建`（不存在） | 返回 error → `pending`，不崩溃 |
| 洛克发现 | `wmp/v3.1/?p0=467&p1=searchNewsKeywordsList&...&id=135110` | 35 条里仅 `版本更新公告` 类通过；违规处罚、旗舰店、FAQ、快报被过滤 |
| 洛克官网详情 | `searchNews.php?p0=467&source=web_pc&id=18985418` | sContent 文本长度 0 且有 9 个 img → 识别为纯图片正文，触发 B 站匹配 |
| 洛克文本 | `api.bilibili.com/x/space/article?mid=626796832&pn=1&ps=30` + `read/cv54413874` | `.opus-module-content` 抽到全文（含「赛季更替说明」） |
| 蓝原签名 | `pagelist?page=1&pageSize=10&type=notice`（带 sign/timestamp） | `code=0`，`total=33`；`920725774150012928` 被识别为更新公告；卡池/概率公示/外挂公告被过滤 |
| 蓝原限页 | `pageSize=20` 同样签名 | `code=1` → 应触发「pageSize 超限」断言并退回 pageSize=10 |
| 蓝原正文 | `getdetail?id=920725774150012928` → GET contentUrl | 抽出维护 06:00–11:00、补偿 秘虹晶×300、源千代、卡池截止 01-05 03:59 |

测试要求：
- 上述响应存 `fixtures/<game>/`，所有 parse / 清洗 / 过滤函数对离线 fixture 单测；时间断言必须带 `+08:00`。
- 另加 `npm run probe`（真网络冒烟，不进定时任务）：打印各源最新 3 条标题与时间、过滤后数量。

---

## 6. 维护提示

- 接口是私有 API，字段或结构变化时按 `SourceShapeError` 处理并在页面显式提示，不显示空列表。
- 每轮日志每个源固定 3 行：请求数 / 耗时 / 最新条目标题+时间 / 过滤后数量。
- 健康检查：某游戏连续 14 天没有新的更新类公告 → warn（可能源坏了，也可能真没更新，需人工确认）。
- 合规：只存摘要与原文链接，单篇引用 ≤ 3 处；不批量搬运图片；每源每轮 1 次请求，全管线 ≤ 10 次 / 30 分钟。
- 变更记录：v1（2026-12-25）首次实测落地。
