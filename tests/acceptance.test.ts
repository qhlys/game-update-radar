import { join } from 'node:path';
import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import { runFixtures } from '../scripts/fixture-run';
import { loadWebData } from '../scripts/web-data';
import { loadEnv } from '../src/config/env';
import { writeJsonIfChanged } from '../src/lib/files';
import { readState } from '../src/lib/records';
import { runPipeline } from '../src/pipeline/run';
import { renderRss } from '../src/web/lib/rss';
import { fixture, jsonFixture } from './helpers/fixtures';
import { seedLaunch } from './helpers/launch';
import { tempData } from './helpers/temp-data';
import { auth, mock, sent } from './push/mock';

async function emptyStore() {
  const root = await tempData();
  for (const file of ['state.json','status.json']) await writeJsonIfChanged(join(root,file),{});
  return root;
}

const list = JSON.parse(fixture('azurlane/list.json')).data as Array<{id:number}>;
const original = list.find(r=>r.id === 18756)!;
const clock = DateTime.fromISO('2026-12-23T09:00:00+08:00',{setZone:true});

it('§7.4 模拟未出现过的 ID，跨三轮检查简讯、补发、幂等和本地去重时间',async () => {
  const root = await emptyStore();
  await seedLaunch(root);
  const id = 987654321;
  expect(list.some(row=>row.id === id)).toBe(false);
  const key = 'azurlane:987654321';
  // 仅改列表 ID，正文与人工标注保持一致。测试替身不改变生产 Provider 的 ID 校验。
  let bodies = 0;
  const sourceFetch:typeof fetch = async url => {
    if (String(url).includes('list_by_game')) return Response.json({code:0,data:[{...original,id}]});
    bodies++;
    return new Response(fixture(bodies === 1 ? 'azurlane/wiki-missingtitle.json' : 'azurlane/wiki-18756.json'));
  };
  const q = mock(auth,sent,auth,sent);
  const round = (minutes:number) => runPipeline({
    root,game:'azurlane',config:q.config,log:q.log,qqFetch:q.fetch,sourceFetch,
    now:()=>clock.plus({minutes}),
    provider:{name:'test-only',extract:async()=>jsonFixture('azurlane/extracted-18756.json')},
  });
  expect(await round(0)).toMatchObject({added:1,pending:1,push:{flash:'sent',digest:'skipped'}});
  expect((await readState(root))[key]?.pushedDigestAt).toBeUndefined();
  expect(q.body(1).content).toContain('摘要稍后补发');
  expect(await round(30)).toMatchObject({added:0,ready:1,push:{flash:'skipped',digest:'sent'}});
  expect(q.body(3).content).toContain('石油×2000');
  const saved = await readState(root);
  expect(saved[key]).toMatchObject({pushedFlashAt:'2026-12-23T09:00:00+08:00',
    pushedDigestAt:'2026-12-23T09:30:00+08:00'});
  expect(await round(60)).toMatchObject({added:0,requests:1,push:{flash:'skipped',digest:'skipped'}});
  expect(await readState(root)).toEqual(saved);
  expect(bodies).toBe(2);
  expect(q.fetch).toHaveBeenCalledTimes(4);
});

it('§7.5 空 QQ 配置跳过两个发送阶段，正式数据路径仍可生成卡片、详情和 RSS',async () => {
  const root = await emptyStore();
  const qqFetch = vi.fn<typeof fetch>();
  const result = await runPipeline({
    root,game:'azurlane',now:()=>clock,config:loadEnv({DRY_RUN:'false'}),qqFetch,log:vi.fn(),
    sourceFetch:async url=>String(url).includes('list_by_game') ? Response.json({code:0,data:[original]})
      : new Response(fixture('azurlane/wiki-18756.json')),
  });
  expect(result).toMatchObject({exitCode:0,ready:1,push:{flash:'skipped',digest:'skipped'}});
  expect(qqFetch).not.toHaveBeenCalled();
  const site = await loadWebData(root,'https://example.invalid/site/');
  expect(site.sample).toBe(false);
  expect(site.entries[0]).toMatchObject({status:'checked',externalId:'18756'});
  expect(renderRss(site)).toContain('https://example.invalid/site/g/azurlane/18756/');
  expect(JSON.stringify(await readState(root))).not.toContain('pushed');
});

it('§5.2 和 §5.9 核对清洗后的真实维护窗口、补偿、角色、限时活动和缺失截止时间',async () => {
  const {azurlane,azurpromilia} = await runFixtures();
  const az = azurlane.extracted!;
  expect(az.maintenance).toMatchObject({start:'2026-12-24T10:00:00+08:00',end:'2026-12-24T16:00:00+08:00'});
  expect(az.compensation).toEqual([{name:'石油',qty:'×2000'},{name:'物资',qty:'×4000'}]);
  expect(az.tldr.join(' ')).toContain('约克城');
  expect(new Set(az.events.map(e=>e.name)).size).toBeGreaterThanOrEqual(3);
  for (const {name} of az.events) {
    expect(azurlane.body!.markdown!.split('\n').some(s=>s.includes(name) && s.includes('活动时间'))).toBe(true);
  }
  const ap = azurpromilia.extracted!;
  expect(ap.maintenance).toMatchObject({start:'2026-12-17T06:00:00+08:00',end:'2026-12-17T11:00:00+08:00'});
  expect(ap.tldr.join(' ')).toContain('源千代');
  expect(ap.compensation).toEqual([{name:'秘虹晶',qty:'*300'}]);
  expect(azurpromilia.body!.markdown).not.toMatch(/03[:：]59/);
  expect(ap.events[0]?.end).toBeUndefined();
  expect(ap.unknowns).toContain('「胧月绮影」截止时间');
});
