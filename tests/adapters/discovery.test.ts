import { describe, expect, it, vi } from 'vitest';
import { adapters, SourceShapeError } from '../../src/adapters';
import { createRocomAdapter } from '../../src/adapters/rocom';
import { games } from '../../src/config/games';
import { fixture } from '../helpers/fixtures';
import { mockFetch } from '../helpers/mock-fetch';

const sources = [
  {
    game:'azurlane', path:'azurlane/list.json', count:11,
    empty:'{"code":0,"data":[]}', broken:'{"code":0,"data":{}}',
    badCode:'{"code":1,"data":[]}',
    badRow:'{"code":0,"data":[{"title":"概率公示","id":1591,"typeId":"1","createTime":"bad"}]}',
    field:'data.0.createTime',
  },
  {
    game:'rocom', path:'rocom/list-page1.js', count:1,
    empty:'var NewsObj1={"status":0,"msg":{"total":0,"totalpage":0,"result":[]}};',
    broken:'var NewsObj1={"status":0,"msg":{"total":0,"totalpage":0}};',
    badCode:'var NewsObj1={"status":1,"msg":{"total":0,"totalpage":0,"result":[]}};',
    badRow:'var NewsObj1={"status":0,"msg":{"total":1,"totalpage":1,"result":[{"sTitle":"违规处罚","iNewsId":"99"}]}};',
    field:'msg.result.0.sIdxTime',
  },
  {
    game:'azurpromilia', path:'azurpromilia/list-page1.json', count:1,
    empty:'{"code":0,"data":{"pageNum":1,"pageSize":10,"total":0,"rows":[]}}',
    broken:'{"code":0,"data":{"pageNum":1,"pageSize":10,"total":1,"rows":null}}',
    badCode:'{"code":2,"data":{"pageNum":1,"pageSize":10,"total":0,"rows":[]}}',
    badRow:'{"code":0,"data":{"pageNum":1,"pageSize":10,"total":1,"rows":[{"id":"900000000000000000","title":"外挂","type":"notice"}]}}',
    field:'data.rows.0.startTime',
  },
] as const;

describe.each(sources)('$game discover()', source => {
  const adapter = adapters[source.game];

  it('默认只请求一次，使用桌面 UA 和 20 秒超时', async () => {
    const fetch = mockFetch(new Response(fixture(source.path)));
    vi.stubGlobal('fetch', fetch);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const items = await adapter.discover();
    expect(adapter.gameId).toBe(source.game);
    expect(items).toHaveLength(source.count);
    expect(items.every(item => item.gameId === source.game && item.publishedAt.endsWith('+08:00'))).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [,init] = fetch.mock.calls[0]!;
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('User-Agent')).toMatch(/Windows.*Chrome/);
    expect(timeout).toHaveBeenCalledWith(20_000);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('合法空列表不抛错', async () => {
    vi.stubGlobal('fetch',mockFetch(new Response(source.empty)));
    await expect(adapter.discover()).resolves.toEqual([]);
  });

  it.each(['broken','badCode','badRow','notJson'] as const)('结构异常 %s 不静默返回空列表', async key => {
    const body = key === 'notJson' ? '<html>unavailable</html>' : source[key];
    const fetch = mockFetch(new Response(body));
    vi.stubGlobal('fetch',fetch);
    const result = adapter.discover();
    await expect(result).rejects.toBeInstanceOf(SourceShapeError);
    await expect(result).rejects.toMatchObject({
      gameId: source.game, stage:'discover',
      message: expect.stringContaining('数据源待修复（' + games[source.game].name + '）'),
      ...(key === 'badRow' ? {field: source.field} : {}),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('网络超时后只重试一次，成功后返回真实响应的结果', async () => {
    const fetch = mockFetch(new DOMException('timeout','TimeoutError'),new Response(fixture(source.path)));
    vi.stubGlobal('fetch',fetch);
    await expect(adapter.discover()).resolves.toHaveLength(source.count);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('两次 503 后明确失败', async () => {
    const fetch = mockFetch(new Response('',{status:503}), new Response('',{status:503}));
    vi.stubGlobal('fetch',fetch);
    await expect(adapter.discover()).rejects.toThrow('HTTP 503');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

it('分页之间共享单源重试次数', async () => {
  const fetch = mockFetch(new Error('timeout'), new Response(fixture('rocom/list-page1.js')),
    new Error('第二页失败'), new Response(fixture('rocom/list-page2.js')));
  await expect(createRocomAdapter({fetch,scope:'all'}).discover()).rejects.toThrow('第二页失败');
  expect(fetch).toHaveBeenCalledTimes(3);
});
