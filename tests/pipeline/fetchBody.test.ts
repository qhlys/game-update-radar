import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { createAzurlaneAdapter, parseAzurlaneList } from '../../src/adapters/azurlane';
import { fetchPendingBody } from '../../src/pipeline/fetchBody';
import { AnnouncementStateSchema } from '../../src/schema/state';
import { fixture } from '../helpers/fixtures';
import { mockFetch } from '../helpers/mock-fetch';

const raw = parseAzurlaneList(fixture('azurlane/list.json'))[0]!;
const start = DateTime.fromISO('2026-12-22T20:00:00+08:00');
const state = AnnouncementStateSchema.parse({
  firstSeenAt:'2026-12-22T20:00:00+08:00', bodyStatus:'pending', tries:0, failCount:0,
  pushedFlashAt:'2026-12-22T20:00:00+08:00',
});
const missing = fixture('azurlane/wiki-missingtitle.json');

it('模拟首次缺页，30 分钟后获取真实正文，之后不再请求，不触碰推送状态', async () => {
  const fetch = mockFetch(new Response(missing), new Response(fixture('azurlane/wiki-18756.json')));
  const adapter = createAzurlaneAdapter({fetch});
  const first = await fetchPendingBody(adapter,raw,state,start);
  expect(first.state).toEqual({...state,tries:1,lastTryAt:state.firstSeenAt});
  const early = await fetchPendingBody(adapter,raw,first.state,start.plus({seconds:1799}));
  expect(early.result.status).toBe('skipped');
  const ready = await fetchPendingBody(adapter,raw,early.state,start.plus({minutes:30}));
  expect(ready.result.status).toBe('ready');
  expect(ready.state).toEqual({...state,bodyStatus:'ready',tries:2,lastTryAt:'2026-12-22T20:30:00+08:00'});
  const next = await fetchPendingBody(adapter,raw,ready.state,start.plus({hours:1}));
  expect(next.result.status).toBe('skipped');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('首次发现后满 24 小时仍可尝试，超出后直接降级且保留已有状态', async () => {
  const fetch = mockFetch(new Response(missing));
  const adapter = createAzurlaneAdapter({fetch});
  const end = start.plus({hours:24});
  const last = await fetchPendingBody(adapter,raw,state,end);
  expect(last.result.status).toBe('pending');
  const expired = await fetchPendingBody(adapter,raw,last.state,end.plus({seconds:1}));
  expect(expired.result.status).toBe('degraded');
  expect(expired.state).toEqual({...last.state,bodyStatus:'degraded'});
  const next = await fetchPendingBody(adapter,raw,expired.state,end.plus({minutes:30}));
  expect(next.result.status).toBe('skipped');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('源结构异常交给上层处理，不覆盖已有状态', async () => {
  const fetch = mockFetch(Response.json({parse:{}}));
  const before = {...state};
  await expect(fetchPendingBody(createAzurlaneAdapter({fetch}),raw,state,start))
    .rejects.toMatchObject({name:'SourceShapeError',stage:'fetchBody'});
  expect(state).toEqual(before);
});

it('无效时钟不能触发请求或更新尝试时间', async () => {
  const fetch = mockFetch();
  const adapter = createAzurlaneAdapter({fetch});
  await expect(fetchPendingBody(adapter, raw, state, DateTime.invalid('无效时钟'))).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect(state.lastTryAt).toBeUndefined();
});
