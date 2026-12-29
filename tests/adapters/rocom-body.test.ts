import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import { createRocomAdapter, inspectRocomDetail, parseRocomList } from '../../src/adapters/rocom';
import { cleanBiliArticle, matchRocomArticle } from '../../src/adapters/rocom-bilibili';
import { fixture } from '../helpers/fixtures';
import { fakeClock } from '../helpers/fake-clock';
import { mockFetch } from '../helpers/mock-fetch';
import { checkFixtureQuotes, requireReady } from '../helpers/body';

const list = fixture('rocom/list-page1.js');
const raw = parseRocomList(list).items[0]!;
const detail = fixture('rocom/detail-18985418.js');
const articles = fixture('rocom/bilibili-articles.json');
const html = fixture('rocom/cv54413874.html');
const history = JSON.parse(articles).data.articles;
const clock = () => fakeClock('2026-12-24T19:00:00+08:00');
const searchUrl = 'https://apps.game.qq.com/wmp/v3.1/public/searchNews.php?p0=467&source=web_pc&id=';
const spaceUrl = 'https://api.bilibili.com/x/space/article?mid=626796832&pn=1&ps=30';

it('真实 18985418 官网仅 9 张图，不把异类或超窗专栏当正文', async () => {
  expect(inspectRocomDetail(detail)).toMatchObject({
    imageCount:9,textLength:0,imageOnly:true,externalId:'18985418',
  });
  expect(matchRocomArticle(raw,history)).toBeUndefined();
  const fetch = mockFetch(new Response(list), new Response(detail), new Response(articles));
  const adapter = createRocomAdapter({fetch,...clock()});
  const [item] = await adapter.discover();
  const result = await adapter.fetchBody(item!);
  expect(result).toMatchObject({status:'pending',reason:expect.stringContaining('72')});
  expect(result).not.toHaveProperty('markdown');
  expect(fetch.mock.calls.slice(1).map(([url]) => url)).toEqual([searchUrl+'18985418',spaceUrl]);
  const headers = new Headers(fetch.mock.calls[2]?.[1]?.headers);
  expect(headers.get('Referer')).toBe('https://space.bilibili.com/626796832');
  expect(headers.get('User-Agent')).toMatch(/Chrome/);
});

it('独立清洗真实 cv54413874，保留全文尾部、时间和赛季更替', () => {
  const md = cleanBiliArticle(html);
  expect(md).toContain('赛季更替说明');
  expect(md).toContain('2026年12月18日 04:00 - 2027年01月14日 04:00');
  expect(md.endsWith('《洛克王国：世界》')).toBe(true);
  expect(md).not.toMatch(/<img|<span|<svg|https?:\/\//);
  checkFixtureQuotes(md,'rocom/extracted-cv54413874.json');
});

it('腾讯列表与详情尚未同步时，不拿旧标题或旧发布时间强行匹配', async () => {
  for (const patch of [{ title:'停服维护公告' }, { publishedAt:synthetic.publishedAt }]) {
    const fetch = mockFetch(new Response(detail));
    const result = await createRocomAdapter({fetch,...clock()}).fetchBody({...raw,...patch});
    expect(result).toMatchObject({status:'pending',reason:expect.stringContaining('未同步')});
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

const officialSeconds = DateTime.fromISO(raw.publishedAt).toSeconds();
function candidate(delta: number, title = '12月17日版本更新公告', words = 300, id = 1) {
  return {id, title, words, publish_time:officialSeconds+delta};
}
it.each([-72,72])('包含时间窗边界 %i 小时，超出一秒即排除', hours => {
  const atEdge = candidate(hours*3600);
  expect(matchRocomArticle(raw,[atEdge])).toEqual(atEdge);
  expect(matchRocomArticle(raw,[candidate(hours*3600+Math.sign(hours))])).toBeUndefined();
});

it('仅从同类、至少 300 字的候选中取绝对时间差最小者，不偏向同标题', () => {
  const nearest = candidate(5,'新内容版本更新公告',300,5);
  expect(matchRocomArticle(raw,[
    candidate(-6,raw.title,500,2),candidate(0,'版本更新公告',299,3),
    candidate(1,'停服维护公告',900,4),nearest,candidate(2,'版本更新快报',600,6),
  ])).toEqual(nearest);
  expect(matchRocomArticle(raw,[candidate(0,raw.title,299)])).toBeUndefined();
});

it('停服、停机维护同类，未指明停机的更新维护公告不猜测类别', () => {
  const other = candidate(40,'12月24日停机维护公告');
  expect(matchRocomArticle({...raw,title:'停服维护公告'},[candidate(0),other])).toEqual(other);
  expect(matchRocomArticle({...raw,title:'更新维护公告'},[candidate(0),other])).toBeUndefined();
});

// 用独立的模拟官网条目测试成功路径，不更改真实 18985418 的日期或匹配预期。
const synthetic = {
  ...raw, externalId:'10001',title:'测试版本更新公告',publishedAt:'2026-12-16T19:00:00+08:00',
  url:'https://rocom.qq.com/main/sub/detail.html?newsid=10001',
};
const syntheticDetail = 'var searchObj=' + JSON.stringify({status:0,msg:{
  iNewsId:synthetic.externalId,sTitle:synthetic.title,sIdxTime:'2026-12-16 19:00:00',
  sContent:'<p><img src="ignored.png"></p>',
}}) + ';';

it('模拟同窗官网记录可读真实专栏，B 站列表和正文间隔至少两秒', async () => {
  const time = clock();
  const fetch = mockFetch(new Response(syntheticDetail),new Response(articles),new Response(html));
  const times: number[] = [];
  const adapter = createRocomAdapter({...time, fetch: async (url,init) => {
    times.push(time.now());
    return fetch(url,init);
  }});
  const result = requireReady(await adapter.fetchBody(synthetic));
  expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(2000);
  expect(result.sourceUrl).toBe('https://www.bilibili.com/read/cv54413874');
  expect(result.sourceName).toContain('cv54413874');
  expect(fetch.mock.calls[2]?.[0]).toBe(result.sourceUrl);
  expect(result.markdown).toContain('赛季更替说明');
});

it('并发任务共享列表，B 站请求串行且保持间隔', async () => {
  const time = clock();
  const stamps: number[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (String(url).startsWith(searchUrl)) return new Response(syntheticDetail);
    stamps.push(time.now());
    return new Response(url === spaceUrl ? articles : html);
  });
  const adapter = createRocomAdapter({...time,fetch});
  const results = await Promise.all([adapter.fetchBody(synthetic),adapter.fetchBody(synthetic)]);
  expect(results.map(x => x.status)).toEqual(['ready','ready']);
  expect(stamps.map(t => t - stamps[0]!)).toEqual([0,2000,4000]);
});

it('每轮列表请求最多一次，跨轮复用十分钟，过期后下一轮刷新', async () => {
  const time = clock();
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (url === spaceUrl) return new Response(articles);
    if (String(url).startsWith(searchUrl)) return new Response(detail);
    return new Response(list);
  });
  const count = () => fetch.mock.calls.filter(([url]) => url === spaceUrl).length;
  const adapter = createRocomAdapter({...time,fetch});
  await adapter.discover();
  await adapter.fetchBody(raw);
  await adapter.fetchBody(raw);
  await time.sleep(599_999);
  await adapter.discover();
  await adapter.fetchBody(raw);
  expect(count()).toBe(1);
  await time.sleep(1);
  await adapter.fetchBody(raw);
  expect(count()).toBe(1);
  await adapter.discover();
  await adapter.fetchBody(raw);
  expect(count()).toBe(2);
});

it.each([-509,-352,-412])('列表风控 %i 终止本轮，下一轮可以恢复', async code => {
  const fetch = mockFetch(
    new Response(detail),Response.json({code}),
    new Response(list),new Response(detail),new Response(articles),
  );
  const adapter = createRocomAdapter({fetch,...clock()});
  for (let i=0;i<2;i++) {
    expect(await adapter.fetchBody(raw)).toMatchObject({status:'pending',reason:expect.stringContaining(String(code))});
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(await adapter.discover()).toHaveLength(1);
  expect(await adapter.fetchBody(raw)).toMatchObject({status:'pending',reason:expect.stringContaining('72')});
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('正文下载遇到风控，停止本轮后续请求', async () => {
  const fetch = mockFetch(new Response(syntheticDetail),new Response(articles),Response.json({code:-412}));
  const adapter = createRocomAdapter({fetch,...clock()});
  await adapter.fetchBody(synthetic);
  expect(await adapter.fetchBody(raw)).toMatchObject({status:'pending',reason:expect.stringContaining('-412')});
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('B 站列表超时不影响官网发现，也不重试列表或误用官网图文', async () => {
  const fetch = mockFetch(new Response(list),new Response(detail),new Error('timeout'),new Response(detail));
  const adapter = createRocomAdapter({fetch,...clock()});
  expect(await adapter.discover()).toHaveLength(1);
  expect((await adapter.fetchBody(raw)).status).toBe('pending');
  expect((await adapter.fetchBody(raw)).status).toBe('pending');
  expect(fetch.mock.calls.filter(([url]) => url === spaceUrl)).toHaveLength(1);
});

it('按优先级回退旧容器和只读 JSON 状态，过滤脚本、样式和网页旁栏', () => {
  const content = '<p>活动 {时间} &amp; 奖励</p><p>04:00</p>';
  const json = JSON.stringify({readInfo:{content}});
  const state = '<script>window.__INITIAL_STATE__=' + json + '; throw Error()</script>';
  const legacy = '<div id="read-article-holder"><p>旧正文<br>第二行</p><style>样式</style></div>';
  const modern = '<div class="opus-module-content"><p>新正文<script>危</script></p></div>';
  expect(cleanBiliArticle('<p>旁栏</p>'+modern+legacy+state)).toBe('新正文');
  expect(cleanBiliArticle(legacy+state)).toBe('旧正文\n第二行');
  expect(cleanBiliArticle(state)).toBe('活动 {时间} & 奖励\n04:00');
  expect(() => cleanBiliArticle('<script>window.__INITIAL_STATE__=foo()</script>')).toThrow('数据源待修复');
});

it('官网详情、列表和专栏容器变化抛 SourceShapeError', async () => {
  for (const responses of [
    [new Response('var searchObj={"status":0,"msg":{}};')],
    [new Response('callback({})')],
    [new Response(detail),Response.json({code:0,data:{articles:null}})],
    [new Response(detail),Response.json({code:0,data:{articles:[{id:1}]}})],
    [new Response(detail),new Response(articles)],
    [new Response(syntheticDetail), new Response(articles),new Response('<p>页面改版</p>')],
  ]) {
    const fetch = mockFetch(...responses);
    const adapter = createRocomAdapter({fetch,...clock()});
    await expect(adapter.fetchBody(synthetic)).rejects.toMatchObject({
      name:'SourceShapeError',gameId:'rocom',stage:'fetchBody',
    });
  }
});
