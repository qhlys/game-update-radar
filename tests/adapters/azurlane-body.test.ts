import { expect, it } from 'vitest';
import { createAzurlaneAdapter, parseAzurlaneList } from '../../src/adapters/azurlane';
import { cleanWikitext } from '../../src/lib/wikitext';
import { fixture } from '../helpers/fixtures';
import { mockFetch } from '../helpers/mock-fetch';
import { checkFixtureQuotes, requireReady } from '../helpers/body';

const list = fixture('azurlane/list.json');
const raw = parseAzurlaneList(list)[0]!;
const wiki = fixture('azurlane/wiki-18756.json');
const missing = fixture('azurlane/wiki-missingtitle.json');

it('从真实列表 18756 定位 WIKI，正文可回查全部人工标注', async () => {
  const fetch = mockFetch(new Response(list), new Response(wiki));
  const adapter = createAzurlaneAdapter({fetch});
  const [first] = await adapter.discover();
  const result = requireReady(await adapter.fetchBody(first!));
  const encoded = encodeURIComponent('2026年12月24日10:00港区改建');
  expect(fetch.mock.calls[1]?.[0]).toBe('https://wiki.biligame.com/blhx/api.php?action=parse&page='
    + encoded + '&prop=wikitext&format=json&formatversion=2');
  expect(result.sourceUrl).toBe('https://wiki.biligame.com/blhx/' + encoded);
  expect(result.sourceName).toBe('碧蓝航线WIKI（碧蓝海事局）');
  const md = result.markdown;
  expect(md).toContain('12月24日10:00~16:00');
  expect(md).toContain('『改建补偿』\n石油×2000、物资×4000');
  expect(md).toContain('『改建内容』\n一、内容新增');
  expect(md).toContain('「宿舍计划」入住角色新增：**约克城**');
  expect(md).toContain('◆宿舍相伴日记◆');
  expect(md).toContain('<换装抵扣礼包（受缚的幻梦）>');
  expect(md.match(/开启限时活动/g)?.length).toBeGreaterThanOrEqual(3);
  expect(md).not.toMatch(/\{\{|\[\[|<\/?(poem|div|br)|分类:新闻公告/);
  checkFixtureQuotes(md,'azurlane/extracted-18756.json');
});

it('真实 missingtitle 只返回 pending，页面名从标题重新生成', async () => {
  const fetch = mockFetch(new Response(missing));
  const result = await createAzurlaneAdapter({fetch}).fetchBody({
    ...raw, title:'2026维护公告（2026年01月01日10:00）',
  });
  expect(result.status).toBe('pending');
  expect(result).not.toHaveProperty('markdown');
  expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get('page')).toBe('2026年1月1日10:00港区改建');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('时分使用 H:mm，小时去零，分钟保留前导零', async () => {
  const fetch = mockFetch(new Response(missing));
  await createAzurlaneAdapter({fetch}).fetchBody({...raw, title:'2026维护公告（2026年9月3日08:05）'});
  expect(decodeURIComponent(String(fetch.mock.calls[0]?.[0]))).toContain('2026年9月3日8:05港区改建');
});

it('嵌套模板、显示名、粗体、换行与层级', () => {
  const wikiText = "<poem>{{a|{{b}}}}『改建』<BR/>[[A|显示]] [[B]] '''粗体'''\r\n\r\n◆活动◆\n一、内容</poem>";
  expect(cleanWikitext(wikiText)).toBe('『改建』\n显示 B **粗体**\n\n◆活动◆\n一、内容');
});

it.each(['not json','{}','{"parse":{"wikitext":1}}','{"parse":{"wikitext":"{{a}}"}}',
  '{"parse":{"wikitext":"未闭合{{a"}}','{"parse":{"title":"其他公告","wikitext":"foo"}}'])
  ('异常 WIKI 不得当作缺页 %s', async body => {
    const fetch = mockFetch(new Response(body));
    await expect(createAzurlaneAdapter({fetch}).fetchBody(raw)).rejects.toMatchObject({
      name:'SourceShapeError', gameId:'azurlane', stage:'fetchBody',
    });
  });

it('网络失败不使用列表截断摘要', async () => {
  const fetch = mockFetch(new Error('timeout'));
  expect((await createAzurlaneAdapter({fetch}).fetchBody(raw)).status).toBe('pending');
  expect(fetch).toHaveBeenCalledTimes(1);
});
