import { expect, it, vi } from 'vitest';
import { createAzurlaneAdapter, parseAzurlaneList } from '../../src/adapters/azurlane';
import { SourceShapeError } from '../../src/adapters/errors';
import { fixture } from '../helpers/fixtures';
import { mockFetch } from '../helpers/mock-fetch';

const list = fixture('azurlane/list.json');
const original = JSON.parse(list);
const sample = original.data[1];
const modified = (...patches: Record<string, unknown>[]) =>
  JSON.stringify({ code: 0, data: patches.map(p => ({ ...sample, ...p })) });

it('真实列表过滤 1591，按 createTime 倒序，请求参数和原文链接准确', async () => {
  const fetch = mockFetch(new Response(list));
  const result = await createAzurlaneAdapter({ fetch }).discover();
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('https://api.biligame.com/news/list_by_game?gameBaseId=97&positionId=2&pageNum=1&pageSize=12');
  expect(new Headers(init?.headers).get('Referer')).toBe('https://www.biligame.com/detail/?id=97');
  expect(result.map(x => x.externalId)).toEqual([
    '18756', '18727', '18694', '18663', '18631', '18607', '18574', '18549', '18495', '18457', '18436',
  ]);
  expect(result[0]).toEqual({
    gameId: 'azurlane', externalId: '18756', title: '2026维护公告（2026年12月24日10:00）',
    publishedAt: '2026-12-22T19:44:54+08:00',
    url: 'https://www.biligame.com/detail/?id=97',
    extra: { maintenanceStart: '2026-12-24T10:00:00+08:00' },
  });
  expect(result[3]?.extra?.maintenanceStart).toBe('2026-12-03T10:00:00+08:00');
  expect(parseAzurlaneList(JSON.stringify({ ...original, data: [...original.data].reverse() }))).toEqual(result);
});

it('优先使用 createTime，缺失时使用首次发布 ctime，忽略 mtime 和截断摘要', () => {
  const rows = parseAzurlaneList(modified(
    { id: 3, createTime: '2026-10-01 12:00:00', mtime: '2026-12-30 12:00:00' },
    { id: 2, createTime: undefined, ctime: '2026-11-01 09:03:00' },
    { id: 1, createTime: '2026-12-01 12:00:00', ctime: '2026-01-01 12:00:00' },
  ));
  expect(rows.map(x => x.externalId)).toEqual(['1', '2', '3']);
  expect(rows[1]?.publishedAt).toBe('2026-11-01T09:03:00+08:00');
  expect(rows[0]).not.toHaveProperty('content');
});

it('类型与排除词优先，合法的无更新列表返回空数组', () => {
  const warn = vi.fn();
  const excluded = ['概率公示','违规','周边','活动','抽奖'].map(word => ({title: word + sample.title}));
  expect(parseAzurlaneList(modified({typeId:'2'}, ...excluded), warn)).toEqual([]);
  expect(warn).not.toHaveBeenCalled();
});

it('标题格式变化警告中保留原始标题，部分命中只返回合规记录，全部失配则显式报错', () => {
  const warn = vi.fn();
  const changed = { title: '临时维护公告（12月24日）' };
  expect(parseAzurlaneList(modified(changed, {}), warn)).toHaveLength(1);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(changed.title));
  expect(() => parseAzurlaneList(modified(changed), warn)).toThrow(SourceShapeError);
});

it.each(['2026维护公告（2026年2月29日10:00）','2026维护公告（2026年12月3日24:00）'])
  ('标题中的非法日期不自动纠正 %s', title => {
    expect(() => parseAzurlaneList(modified({ title }))).toThrow(SourceShapeError);
  });

it('缺失发布时间、非法 ID 和错误 typeId 不能进入列表', () => {
  for (const patch of [{ctime:undefined, createTime:undefined}, {id:1.1}, {id:2**54}, {typeId:1}]) {
    expect(() => parseAzurlaneList(modified(patch))).toThrow(SourceShapeError);
  }
});
