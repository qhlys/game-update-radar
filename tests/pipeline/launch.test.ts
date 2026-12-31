import { join } from 'node:path';
import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import { replaySources } from '../../scripts/replay';
import { loadEnv } from '../../src/config/env';
import { writeJsonIfChanged } from '../../src/lib/files';
import { readRecords, readState } from '../../src/lib/records';
import { runPipeline } from '../../src/pipeline/run';
import { fixture, jsonFixture } from '../helpers/fixtures';
import { tempData } from '../helpers/temp-data';
import { auth, mock, sent } from '../push/mock';

const game = 'azurlane';
const latest = 'azurlane:18756';
const rows = JSON.parse(fixture('azurlane/list.json')).data as {id:number;createTime:string;title:string}[];
const top = rows.find(r=>r.id===18756)!;
const clock = DateTime.fromISO('2026-12-23T09:00:00+08:00',{setZone:true});
const list = (data:unknown[])=>Response.json({code:0,data});
const missing = ()=>new Response(fixture('azurlane/wiki-missingtitle.json'));
const body = ()=>new Response(fixture('azurlane/wiki-18756.json'));
const isList = (url:unknown)=>String(url).includes('list_by_game');

async function setup(...responses:unknown[]) {
  const root = await tempData();
  for (const name of ['state.json','status.json']) await writeJsonIfChanged(join(root,name),{});
  const q = mock(...responses);
  const opts = {root,config:q.config,log:q.log,warn:vi.fn(),qqFetch:q.fetch,now:()=>clock};
  return {opts,q,state:()=>readState(root)};
}

it('三源独立选最新，碧蓝 11 条仅推 18756，历史仍入库且延迟降级不补推',async()=>{
  const {opts,q,state} = await setup(auth,sent);
  const replay = await replaySources();
  const sourceFetch:typeof fetch = async (url,init) => {
    if (String(url).includes('wiki.biligame.com') && !decodeURIComponent(String(url)).includes('12月24日')) return missing();
    return replay.sourceFetch(url,init);
  };
  const first = await runPipeline({...opts,sourceFetch});
  expect(first).toMatchObject({added:13,ready:2,pending:11,exitCode:0,push:{flash:'skipped',digest:'sent'}});
  const store = await state();
  expect(Object.values(store).filter(s=>s?.autoPush==='initial')).toHaveLength(3);
  expect(store[latest]?.pushedDigestAt).toBeTruthy();
  expect(store[latest]?.pushedFlashAt).toBeUndefined();
  expect(store['azurpromilia:920725774150012928']?.pushedDigestAt).toBeTruthy();
  expect(store['rocom:18985418']?.pushedDigestAt).toBeUndefined();
  expect(q.body(1).content).toContain('本次 2 条更新');
  expect(q.body(1).content).not.toContain('12/16');
  expect((await readRecords(opts.root,[game])).size).toBe(11);
  await runPipeline({...opts,game,sourceFetch,now:()=>clock.plus({hours:25})});
  for (const entry of Object.values(await state()).filter(s=>s?.autoPush==='history')) {
    expect(entry?.bodyStatus).toBe('degraded');
    expect(JSON.stringify(entry)).not.toMatch(/pushed|reminded/);
  }
  expect(q.fetch).toHaveBeenCalledTimes(2);
});

it('首次正文待同步只发一次简讯，旧文与首发晚到的正文都不二次通知',async()=>{
  const {opts,q,state} = await setup(auth,sent);
  const other = {...top,id:88,createTime:'2026-12-22 11:22:33'};
  const sourceFetch:typeof fetch = async url=>isList(url)?list([other,top]):missing();
  await runPipeline({...opts,game,sourceFetch});
  expect(q.body(1).content).not.toContain('补发');
  expect((await state())[latest]?.pushedFlashAt).toBeTruthy();
  const second = await runPipeline({...opts,game,now:()=>clock.plus({minutes:30}),
    sourceFetch:async url=>isList(url)?list([other,top]):body(),
    provider:{name:'mock',extract:async()=>jsonFixture('azurlane/extracted-18756.json')}});
  expect(second.ready).toBe(2);
  expect(second.needsReview).toBe(0);
  expect(q.fetch).toHaveBeenCalledTimes(2);
  expect((await state())[latest]?.pushedDigestAt).toBeUndefined();
});

it('未配置 QQ 或演练不占首发，空列表/源异常不从缓存误推，恢复后只发最新',async()=>{
  const {opts,q,state} = await setup(auth,sent);
  const older = {...top,id:8,createTime:'2026-12-22 09:00:00'};
  const sourceFetch:typeof fetch = async url=>isList(url)?list([older,top]):body();
  for (const config of [loadEnv({DRY_RUN:'false'}),{...q.config,DRY_RUN:true}]) {
    await runPipeline({...opts,game,config,sourceFetch});
    expect(JSON.stringify(await state())).not.toMatch(/autoPush|pushed/);
  }
  for (const response of [list([]),Response.json({code:0})]) {
    await runPipeline({...opts,game,sourceFetch:async()=>response});
    expect(JSON.stringify(await state())).not.toMatch(/autoPush|pushed/);
  }
  expect(q.fetch).not.toHaveBeenCalled();
  await runPipeline({...opts,game,sourceFetch});
  expect((await state())[latest]?.pushedDigestAt).toBeTruthy();
  expect((await state())['azurlane:8']?.autoPush).toBe('history');
  expect(q.fetch).toHaveBeenCalledTimes(2);
});

it('最新待核对不回退到可发送的旧摘要，乱序出现的历史 ID 与同 ID 修订不补推',async()=>{
  const {opts,q,state} = await setup();
  const newer = {...top,id:99,createTime:'2026-12-22 21:00:00'};
  const first = await runPipeline({...opts,game,sourceFetch:async url=>isList(url)?list([top,newer]):body()});
  expect(first.needsReview).toBe(1);
  expect((await state())[latest]?.autoPush).toBe('history');
  const result = await runPipeline({...opts,game,sourceFetch:async url=>isList(url)?list([
    {...newer,title:'2026维护公告（2026年12月24日11:00）'},{...top,id:98},
  ]):body()});
  expect(result.added).toBe(1);
  expect((await state())['azurlane:98']?.autoPush).toBe('history');
  expect(q.fetch).not.toHaveBeenCalled();
});

it('同发布时间首发按来源顺序选一条，失败后列表换序仍只重试该条，后续同批新公告均保留',async()=>{
  const {opts,q,state} = await setup(auth,{code:40034105},auth,sent,auth,sent,sent);
  const sibling = {...top,id:999};
  const provider = {name:'mock',extract:async()=>jsonFixture('azurlane/extracted-18756.json')};
  const poll = (data:unknown[])=>runPipeline({...opts,game,provider,sourceFetch:async url=>isList(url)?list(data):body()});
  expect((await poll([top,sibling])).exitCode).toBe(1);
  expect((await state())[latest]).toMatchObject({autoPush:'initial',failCount:1});
  expect((await state())[latest]?.pushedDigestAt).toBeUndefined();
  await poll([sibling,top]);
  expect((await state())[latest]?.pushedDigestAt).toBeTruthy();
  expect((await state())['azurlane:999']?.pushedDigestAt).toBeUndefined();
  const next = [10,11].map(id=>({...top,id,createTime:'2026-12-22 22:00:00'}));
  expect((await poll(next)).push).toEqual({flash:'sent',digest:'sent'});
  for (const id of [10,11]) {
    expect((await state())[`azurlane:${id}`]).toMatchObject({autoPush:'update',
      pushedFlashAt:expect.any(String),pushedDigestAt:expect.any(String)});
  }
  expect((await poll(next)).push).toEqual({flash:'skipped',digest:'skipped'});
  expect(q.fetch).toHaveBeenCalledTimes(7);
});

it('只有演练重新核对缓存的待核对首发，正式轮询不自动重发',async()=>{
  const {opts,q,state} = await setup();
  const sourceFetch:typeof fetch = async url=>isList(url)?list([top]):body();
  await runPipeline({...opts,game,sourceFetch,provider:{name:'bad',extract:async()=>({})}});
  const before = await state();
  expect(before[latest]?.autoPush).toBe('initial');
  const live = await runPipeline({...opts,game,sourceFetch});
  expect(live.needsReview).toBe(1);
  const dry = await runPipeline({...opts,game,sourceFetch,config:{...opts.config,DRY_RUN:true}});
  expect(dry.needsReview).toBe(0);
  expect(dry.push.digest).toBe('dry-run');
  expect(await state()).toEqual(before);
  expect(q.fetch).not.toHaveBeenCalled();
});
