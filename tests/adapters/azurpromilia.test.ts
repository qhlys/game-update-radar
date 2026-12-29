import { expect, it, vi } from 'vitest';
import { createAzurpromiliaAdapter, parsePromiliaList, signedHeaders } from '../../src/adapters/azurpromilia';
import { SourceShapeError } from '../../src/adapters/errors';
import { fixture } from '../helpers/fixtures';
import { mockFetch } from '../helpers/mock-fetch';

const pages = [1,2,3,4].map(i => fixture('azurpromilia/list-page' + i + '.json'));
const limit = fixture('azurpromilia/list-pagesize20-error.json');
const stamp = 1797231600000;
const first = JSON.parse(pages[0]!);
const sample = first.data.rows[3];
const changed = (...patches: Record<string, unknown>[]) => JSON.stringify({
  ...first, data:{ ...first.data, rows: patches.map(p => ({ ...sample, ...p })) },
});

it('签名按键名字典序构建，毫秒时间戳在前，十六进制小写', () => {
  const signed = signedHeaders({ type:'notice',pageSize:10,page:1 }, stamp);
  expect(signed.qs).toBe('page=1&pageSize=10&type=notice');
  expect(signed.headers).toMatchObject({
    sign:'bb2d1fd25b2cbb69c5c20066218161fd', timestamp:'1797231600000',
    'sdk-version':'2.4.1', lang:'zh', Referer:'https://azurpromilia.manjuu.com/',
  });
});

it('四页 33 条真实响应逐页签名，仅命中维护停机公告，长 ID 无损', async () => {
  const fetch = mockFetch(...pages.map(p => new Response(p)));
  let time = stamp;
  const result = await createAzurpromiliaAdapter({ fetch, scope:'all', now: () => time++ }).discover();
  expect(result).toEqual([{
    gameId:'azurpromilia', externalId:'920725774150012928', title:'12月17日更新维护停机公告',
    publishedAt:'2026-12-14T15:00:00+08:00',
    url:'https://azurpromilia.manjuu.com/home/news/detail/920725774150012928',
  }]);
  expect(fetch).toHaveBeenCalledTimes(4);
  fetch.mock.calls.forEach(([url,init],i) => {
    const signed = signedHeaders({page:i+1,pageSize:10,type:'notice'},stamp+i);
    expect(url).toBe('https://api-grp.manjuu.com/announce/web/announcement/pagelist?' + signed.qs);
    expect(init?.headers).toEqual(signed.headers);
  });
});

it('超限响应 code=1 触发警告和一次重新签名，改用 pageSize=10', async () => {
  const fetch = mockFetch(new Response(limit),new Response(pages[0]));
  const warn = vi.fn();
  const result = await createAzurpromiliaAdapter({fetch,warn,pageSize:20,now:() => stamp}).discover();
  expect(result[0]?.externalId).toBe('920725774150012928');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('pageSize 超限'));
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [i,pageSize] of [20,10].entries()) {
    const [url,init] = fetch.mock.calls[i]!;
    expect(url).toContain('pageSize=' + pageSize);
    expect(init?.headers).toEqual(signedHeaders({page:1,pageSize,type:'notice'},stamp).headers);
  }
});

it('正常 pageSize 的 code=1 不得误报限页或静默返回空列表', async () => {
  const fetch = mockFetch(new Response(limit));
  await expect(createAzurpromiliaAdapter({fetch}).discover()).rejects.toBeInstanceOf(SourceShapeError);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('所有排除词优先于更新关键词', () => {
  const drop = ['概率公示','外挂','违规','排查指南','常见问题','FAQ','观测「','定档','预下载','上线','开启','说明'];
  for (const word of drop) {
    expect(parsePromiliaList(changed({ title: word + '更新公告' })).items).toEqual([]);
  }
});

it('四类更新以发布时间排序，毫秒跨页也保持正确顺序', async () => {
  const second = JSON.parse(pages[1]!);
  const keep = ['更新维护','停机维护','更新公告','维护公告'];
  const page1 = JSON.parse(changed(...keep.slice(0,3).map((title,i) => ({
    title, startTime: stamp+i, id: '92072577415001292'+i,
  }))));
  page1.data.total = second.data.total = 11;
  page1.data.rows.push(...first.data.rows.filter((r: {id: string}) => r.id !== sample.id).slice(0,7));
  second.data.rows = [{ ...sample, title: keep[3], startTime: stamp+5 }];
  const fetch = mockFetch(Response.json(page1), Response.json(second));
  const items = await createAzurpromiliaAdapter({fetch,scope:'all'}).discover();
  expect(items.map(x => x.title)).toEqual([...keep].reverse());
  expect(items[0]?.publishedAt).toBe('2026-12-14T15:00:00.005+08:00');
});

it('翻页时列表总数改变或缺少原始条目都不能返回部分结果', async () => {
  for (const total of [32, 33]) {
    const last = JSON.parse(pages[3]!);
    last.data.total = total;
    last.data.rows.pop();
    const fetch = mockFetch(...pages.slice(0,3).map(p => new Response(p)), Response.json(last));
    await expect(createAzurpromiliaAdapter({fetch,scope:'all'}).discover()).rejects.toThrow(SourceShapeError);
  }
});

it('数值 ID、短 ID、秒时间戳或非公告类别属于结构错误', () => {
  for (const patch of [{id:Number(sample.id)}, {id:'123'}, {startTime:1797231600}, {type:'news'}]) {
    expect(() => parsePromiliaList(changed(patch))).toThrow(SourceShapeError);
  }
});
