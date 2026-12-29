import { expect, it } from 'vitest';
import { cleanPromiliaBody, createAzurpromiliaAdapter, parsePromiliaList, signedHeaders } from '../../src/adapters/azurpromilia';
import { fixture } from '../helpers/fixtures';
import { mockFetch } from '../helpers/mock-fetch';
import { checkFixtureQuotes, requireReady } from '../helpers/body';

const list = fixture('azurpromilia/list-page1.json');
const raw = parsePromiliaList(list).items[0]!;
const detail = fixture('azurpromilia/detail-920725774150012928.json');
const html = fixture('azurpromilia/body-920725774150012928.html');

it('真实列表 → 签名详情 → 原样 GET contentUrl，保留时间、章节和补偿符号', async () => {
  const fetch = mockFetch(new Response(list), new Response(detail), new Response(html));
  const now = () => 1797231600000;
  const adapter = createAzurpromiliaAdapter({fetch,now});
  const [item] = await adapter.discover();
  const result = requireReady(await adapter.fetchBody(item!));
  expect(fetch).toHaveBeenCalledTimes(3);
  const [url, init] = fetch.mock.calls[1]!;
  expect(url).toBe('https://api-grp.manjuu.com/announce/web/announcement/getdetail?id=920725774150012928');
  expect(init?.headers).toEqual(signedHeaders({id:raw.externalId},now()).headers);
  expect(fetch.mock.calls[2]?.[0]).toBe(JSON.parse(detail).data.contentUrl);
  expect(new Headers(fetch.mock.calls[2]?.[1]?.headers).has('sign')).toBe(false);
  expect(result.sourceUrl).toBe(JSON.parse(detail).data.contentUrl);
  expect(result.sourceName).toBe('manjuu 官方公告');
  const md = result.markdown;
  for (const heading of ['维护时间','补偿内容','发放时间','领取条件','邮件有效期','更新方式','更新内容']) {
    expect(md).toContain('✦ ' + heading + ' ✦\n');
  }
  expect(md).toContain('12月17日 06:00（UTC+8） - 12月17日 11:00（UTC+8）');
  expect(md).toContain('秘虹晶*300');
  expect(md).toContain('源千代（爆发·暗）');
  expect(md).not.toMatch(/旅伴邀约·星辉|03:59|<style|<script|<span|<p>|&nbsp;/i);
  checkFixtureQuotes(md,'azurpromilia/extracted-920725774150012928.json');
});

it('模拟 HTML 保留非整点、实体与换行，删除脚本和样式', () => {
  const body = '<style>不显示</style><p>✦ 活动 ✦</p><script>不显示</script>'
    + '<p>A&amp;B<br/>01-05 03:59</p><p><span>04:00</span></p>';
  expect(cleanPromiliaBody(body)).toBe('✦ 活动 ✦\nA&B\n01-05 03:59\n04:00');
});

it('业务错误、详情网络失败和 HTML 下载失败均留待下轮', async () => {
  for (const responses of [
    [Response.json({code:1,msg:'操作失败，请重试'})],
    [new Error('timeout')],
    [new Response(detail),new Response('',{status:503})],
  ]) {
    const fetch = mockFetch(...responses);
    expect((await createAzurpromiliaAdapter({fetch}).fetchBody(raw)).status).toBe('pending');
    expect(fetch).toHaveBeenCalledTimes(responses.length);
  }
});

it.each(['https://manjuu.com.example.org/a','http://cdn.manjuu.com/a','file:///test','invalid',''])
  ('拒绝异常 contentUrl %s', async contentUrl => {
    const changed = JSON.parse(detail);
    changed.data.contentUrl = contentUrl;
    const fetch = mockFetch(Response.json(changed));
    await expect(createAzurpromiliaAdapter({fetch}).fetchBody(raw)).rejects.toMatchObject({
      gameId:'azurpromilia', stage:'fetchBody', field:'data.contentUrl',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

it('成功码缺少正文地址或 HTML 结构变化必须报错', async () => {
  for (const responses of [
    [Response.json({code:0,data:{}})],
    [new Response(detail), new Response('<p>错误页面</p>')],
    [new Response(detail), new Response('<style>✦ 维护时间 ✦</style>')],
  ]) {
    const fetch = mockFetch(...responses);
    await expect(createAzurpromiliaAdapter({fetch}).fetchBody(raw)).rejects.toMatchObject({
      name:'SourceShapeError',gameId:'azurpromilia',stage:'fetchBody',
    });
  }
});
