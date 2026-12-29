import { expect, it } from 'vitest';
import { createRocomAdapter, parseRocomList } from '../../src/adapters/rocom';
import { SourceShapeError } from '../../src/adapters/errors';
import { fixture } from '../helpers/fixtures';
import { mockFetch } from '../helpers/mock-fetch';

const pages = [1,2].map(i => fixture('rocom/list-page' + i + '.js'));
const assignment = (result: object[]) => '  var  NewsObj1 = ' + JSON.stringify({
  status: 0, msg: { total: result.length, totalpage: 1, result },
}) + ';  ';

it('真实官网 35 条仅 18985418 通过，不访问 B 站', async () => {
  const fetch = mockFetch(...pages.map(s => new Response(s)));
  const items = await createRocomAdapter({ fetch, scope: 'all' }).discover();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([1,2].map(page =>
    'https://apps.game.qq.com/wmp/v3.1/?p0=467&p1=searchNewsKeywordsList&page=' + page +
    '&pagesize=20&order=sIdxTime&r0=json&r1=NewsObj1&type=iTag&id=135110&source=web_pc'));
  expect(items).toEqual([{
    gameId: 'rocom', externalId: '18985418', title: 'S6赛季「共绘祈愿」版本更新公告',
    publishedAt: '2026-12-24T19:00:00+08:00',
    url: 'https://rocom.qq.com/main/sub/detail.html?newsid=18985418',
  }]);
  expect(parseRocomList(pages[1]!, 2).items).toEqual([]);
});

it('四类更新按 sIdxTime 倒序，同一时间保持源顺序，排除词优先', async () => {
  const keep = ['版本更新公告','停机维护公告','停服维护公告','更新维护公告'];
  const drop = ['违规','处罚','开奖公示','旗舰店','周边','FAQ','快报','课程表'];
  const rows = [...keep, ...drop.map(word => word + '版本更新公告')].map((sTitle, i) => ({
    iNewsId: String(100 + i), sTitle,
    sIdxTime: '2026-12-0' + (i === 1 ? 9 : i === 0 ? 1 : 2) + ' 04:00:00',
    sCreated: '2026-01-01 00:00:00',
  }));
  const fetch = mockFetch(new Response(assignment(rows)));
  const items = await createRocomAdapter({ fetch }).discover();
  expect(items.map(x => x.externalId)).toEqual(['101','102','103','100']);
  expect(items[0]?.publishedAt).toBe('2026-12-09T04:00:00+08:00');
});

it.each(['{}','callback({})','var NewsObj1=undefined;', assignment([]) + 'throw Error();'])
  ('仅将 JS 赋值载荷作为 JSON 解析 %s', payload => {
    expect(() => parseRocomList(payload)).toThrow(SourceShapeError);
  });

it('分页返回错页或结构错误不能把第一页当作完整结果返回', async () => {
  const fetch = mockFetch(new Response(pages[0]), new Response(pages[0]));
  await expect(createRocomAdapter({ fetch, scope:'all' }).discover()).rejects.toMatchObject({
    gameId:'rocom', field:'msg.result',
  });
});

it('非法的发布时间与空白标题均被拒绝', () => {
  const item = { iNewsId: '18985418', sTitle: '版本更新公告', sIdxTime: '2026-12-24 19:00:00' };
  for (const patch of [{ sIdxTime: '2026-02-29 04:00:00' },{ sTitle:'   ' },{ iNewsId:'abc' }]) {
    expect(() => parseRocomList(assignment([{...item,...patch}]))).toThrow(SourceShapeError);
  }
});

it('总条数与总页数矛盾时拒绝静默少读一页', () => {
  const bad = pages[0]!.replace(/"totalpage":\s*2/, '"totalpage":1');
  expect(() => parseRocomList(bad)).toThrow(SourceShapeError);
});
