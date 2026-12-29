import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { expect, it, vi } from 'vitest';
import { pipelineCommand } from '../../scripts/pipeline-command';
import { replaySources } from '../../scripts/replay';
import { loadWebData } from '../../scripts/web-data';
import { loadEnv } from '../../src/config/env';
import { writeJsonIfChanged } from '../../src/lib/files';
import { readRecords, readState, readStatuses, recordKey, saveRecords } from '../../src/lib/records';
import { runPipeline } from '../../src/pipeline/run';
import { fixture } from '../helpers/fixtures';
import { seedLaunch } from '../helpers/launch';
import { tempData } from '../helpers/temp-data';
import { auth, env, mock, sent } from '../push/mock';

const az = 'azurlane:18756';
const ro = 'rocom:18985418';
const game = 'azurlane' as const;
const date = DateTime.fromISO('2026-12-28T12:00:00+08:00',{setZone:true});
const now = () => date;
async function setup() {
  const root = await tempData();
  await writeJsonIfChanged(join(root,'state.json'),{});
  await writeJsonIfChanged(join(root,'status.json'),{});
  const log = vi.fn((_s:string)=>{});
  const warn = vi.fn((_s:string)=>{});
  const qqFetch = vi.fn<typeof fetch>();
  return {root,now,config:loadEnv({}),log,warn,qqFetch};
}
const original = JSON.parse(fixture('azurlane/list.json')).data.find((r:{id:number})=>r.id===18756);
function azSource(rows:unknown[]=[original],body=fixture('azurlane/wiki-18756.json')) {
  return vi.fn<typeof fetch>(async url => String(url).includes('list_by_game')
    ? Response.json({code:0,data:rows}) : new Response(body));
}

it('三源真实样本从发现到入库及网页投影，保留逐字段引用，不落全文',async () => {
  const o = await setup();
  const result = await runPipeline({...o,...await replaySources()});
  expect(result).toMatchObject({added:3,excluded:10,ready:2,pending:1,requests:8,exitCode:0});
  const rows = await readRecords(o.root);
  expect(rows.get(ro)?.bodyStatus).toBe('pending');
  expect(rows.get(az)?.body?.markdown).toBeUndefined();
  expect(rows.get(az)?.extracted?.quotes.length).toBeGreaterThan(3);
  expect(JSON.stringify(await readState(o.root))).not.toMatch(/pushed|reminded/);
  expect(o.qqFetch).not.toHaveBeenCalled();
  const web = await loadWebData(o.root,'https://example.org/');
  expect(web.entries.map(e=>e.status)).toEqual(['pending','checked','checked']);
  expect(web.entries[1]?.facts?.quotes).toHaveLength(3);
  expect(web.entries[1]?.source?.name).toContain('WIKI');
  expect(o.log.mock.calls.filter(([s])=>s.startsWith('['))).toHaveLength(9);
  expect(JSON.parse(o.log.mock.calls.at(-1)![0])).toEqual(result);
});

it('命令行 --dry-run 覆盖实发环境，样本完全隔离，支持单游戏',async () => {
  const o = await setup();
  const sourceFetch = vi.fn<typeof fetch>();
  const r = await pipelineCommand(['--dry-run','--game','azurlane'],env,o.root,{...o,sourceFetch});
  expect(r).toMatchObject({game,mode:'fixtures',added:1,dryRun:true,requests:2,ready:1,exitCode:0});
  expect(await readState(o.root)).toEqual({});
  expect(await readStatuses(o.root)).toEqual({});
  expect(await readdir(o.root)).not.toContain('games');
  expect(sourceFetch).not.toHaveBeenCalled();
  expect(o.qqFetch).not.toHaveBeenCalled();
  expect(o.log.mock.calls.map(a=>a[0]).join('')).not.toContain(env.QQBOT_TARGET_OPENID);
  await expect(pipelineCommand(['--game','other'],env,o.root,o)).rejects.toThrow();
});

it('演练关闭补发时只展示简讯，模拟标记不写入磁盘',async () => {
  const o = await setup();
  await seedLaunch(o.root);
  const r = await runPipeline({...o,game,config:loadEnv({PUSH_FOLLOWUP:'false'}),sourceFetch:azSource()});
  expect(r.push).toEqual({flash:'dry-run',digest:'skipped'});
  expect(await readFile(join(o.root,'state.json'),'utf8')).not.toMatch(/pushed|reminded/);
  expect(o.qqFetch).not.toHaveBeenCalled();
});

it('真实列表及正文，简讯、补发同轮共用 token，后续只发现，不重复请求详情或推送',async () => {
  const o = await setup();
  await seedLaunch(o.root);
  const m = mock(auth,sent,sent);
  const sourceFetch = azSource();
  const options = {...o,config:m.config,qqFetch:m.fetch,game,sourceFetch};
  const first = await runPipeline(options);
  expect(first.push).toEqual({flash:'sent',digest:'sent'});
  const state = (await readState(o.root))[az]!;
  expect(state).toMatchObject({bodyStatus:'ready',tries:1,pushedFlashAt:date.toISO({suppressMilliseconds:true}),
    pushedDigestAt:date.toISO({suppressMilliseconds:true})});
  const path = join(o.root,'games',game,'18756.json');
  const snapshot = await readFile(path,'utf8');
  const second = await runPipeline({...options,now:()=>date.plus({minutes:30})});
  expect(second).toMatchObject({added:0,requests:1,push:{flash:'skipped',digest:'skipped'}});
  expect(await readFile(path,'utf8')).toBe(snapshot);
  expect(m.fetch).toHaveBeenCalledTimes(3);
  expect(sourceFetch).toHaveBeenCalledTimes(3);
  expect((await readState(o.root))[az]).toEqual(state);
  // 在线演练继承真实历史标记，但不会修改已有目录。
  const before = await readFile(join(o.root,'status.json'),'utf8');
  const rehearsal = await pipelineCommand(['--dry-run','--live','--game',game],env,o.root,{...o,sourceFetch});
  expect(rehearsal).toMatchObject({requests:1,added:0,dryRun:true,mode:'live'});
  expect(await readFile(join(o.root,'status.json'),'utf8')).toBe(before);
  expect(o.qqFetch).not.toHaveBeenCalled();
});

it('正文离开第一页后继续重试，30 分钟间隔，严格超过 24h 才降级',async () => {
  const o = await setup();
  const missing = fixture('azurlane/wiki-missingtitle.json');
  await runPipeline({...o,game,sourceFetch:azSource([original],missing)});
  const retry = (minutes:number) => runPipeline({...o,game,sourceFetch:azSource([],missing),now:()=>date.plus({minutes})});
  expect((await retry(29)).requests).toBe(1);
  expect((await retry(30)).requests).toBe(2);
  expect((await retry(1440)).pending).toBe(1);
  expect(await retry(1441)).toMatchObject({requests:1,pending:0,degraded:1});
  expect((await readState(o.root))[az]).toMatchObject({tries:3,bodyStatus:'degraded'});
  expect((await readRecords(o.root)).get(az)?.bodyStatus).toBe('degraded');
});

it('部分来源结构异常保留其他记录，失败和单游戏选择不会清空其他状态',async () => {
  const o = await setup();
  const replay = await replaySources();
  const sourceFetch:typeof fetch = async (url,init) => String(url).includes('list_by_game')
    ? Response.json({code:0}) : replay.sourceFetch(url,init);
  const result = await runPipeline({...o,...replay,sourceFetch});
  expect(result).toMatchObject({exitCode:1,failures:1,ready:1,pending:1});
  const before = await readStatuses(o.root);
  expect(before.azurlane?.status).toBe('shapeError');
  expect(before.azurlane?.matched).toBeUndefined();
  expect(o.warn).toHaveBeenCalledWith(expect.stringContaining('数据源待修复（碧蓝航线）'));
  const failed = await runPipeline({...o,game,sourceFetch:azSource([original],'{}')});
  expect(failed.exitCode).toBe(2);
  expect((await readStatuses(o.root)).rocom).toEqual(before.rocom);
  expect((await readStatuses(o.root)).azurlane?.status).toBe('shapeError');
  expect((await readRecords(o.root)).get(az)?.bodyStatus).toBe('pending');
});

it('三源请求失败各重试一次，全部失败退出 2',async () => {
  const o = await setup();
  const sourceFetch = vi.fn<typeof fetch>(async ()=>new Response('fail',{status:503}));
  expect(await runPipeline({...o,sourceFetch})).toMatchObject({requests:6,failures:3,exitCode:2});
  expect((await readStatuses(o.root)).rocom?.status).toBe('unavailable');
});

it('列表没有更新时以首次检查为基准，在第 14 天告警',async () => {
  const o = await setup();
  const sourceFetch = azSource([]);
  for (const days of [0,13,14]) {
    await runPipeline({...o,game,sourceFetch,now:()=>date.plus({days})});
  }
  expect(o.warn).toHaveBeenCalledTimes(1);
  expect(o.warn).toHaveBeenCalledWith(expect.stringContaining('14 天'));
});

it('老公告基于最近发布时间告警，缺少 QQ 配置仍完成入库',async () => {
  const o = await setup();
  const r = await runPipeline({...o,game,config:loadEnv({DRY_RUN:'false'}),sourceFetch:azSource(),now:()=>date.plus({days:15})});
  expect(r).toMatchObject({ready:1,exitCode:0,push:{flash:'skipped',digest:'skipped'}});
  expect(o.warn).toHaveBeenCalledWith(expect.stringContaining('14 天'));
  expect(o.qqFetch).not.toHaveBeenCalled();
});

it('按 10 次公告源请求预算逐轮处理，未调度的记录不增加尝试次数',async () => {
  const o = await setup();
  const missing = fixture('azurlane/wiki-missingtitle.json');
  const sourceFetch = vi.fn<typeof fetch>(async url=>new Response(
    String(url).includes('list_by_game') ? fixture('azurlane/list.json') : missing));
  const first = await runPipeline({...o,game,sourceFetch});
  expect(first).toMatchObject({requests:10,deferred:2,added:11,pending:11});
  expect(sourceFetch).toHaveBeenCalledTimes(10);
  const untried = [...(await readRecords(o.root)).values()].filter(r=>!r.tries);
  expect(untried).toHaveLength(2);
  await runPipeline({...o,game,sourceFetch,now:()=>date.plus({minutes:30})});
  const state = await readState(o.root);
  for (const row of untried) expect(state[recordKey(row)]?.tries).toBe(1);
});

it('同游戏上一版参与 diff，字段排序变化不刷新 updatedAt',async () => {
  const o = await setup();
  const sourceFetch = azSource();
  await runPipeline({...o,game,sourceFetch});
  const current = (await readRecords(o.root)).get(az)!;
  const earlier = {...current,externalId:'1',publishedAt:'2026-12-18T10:00:00+08:00'};
  await saveRecords(o.root,[earlier]);
  await runPipeline({...o,game,sourceFetch,now:()=>date.plus({minutes:30})});
  const updated = (await readRecords(o.root)).get(az)!;
  expect(updated.diff?.against).toBe('azurlane:1');
  await runPipeline({...o,game,sourceFetch,now:()=>date.plus({minutes:60})});
  expect((await readRecords(o.root)).get(az)).toEqual(updated);
});

it('未通过模型校验时保留待核对记录，不能推送摘要',async () => {
  const o = await setup();
  const m = mock();
  const {sourceFetch} = await replaySources();
  const r = await runPipeline({...o,game:'azurpromilia',config:m.config,qqFetch:m.fetch,sourceFetch,
    provider:{name:'mock',extract:async()=>({})}});
  expect(r).toMatchObject({needsReview:1,ready:1,push:{flash:'skipped',digest:'skipped'}});
  expect(m.fetch).not.toHaveBeenCalled();
  expect(o.log.mock.calls.flat().join(' ')).toContain('抽取结构不符');
});

it.each(['quote','low','error'])('演练结束前报告 %s 待核对原因，不输出模型原文或敏感错误',async mode=>{
  const o = await setup();
  const sample = JSON.parse(fixture('azurlane/extracted-18756.json'));
  const provider = {name:'mock',extract:async()=>{
    if (mode==='error') throw new Error('private-error');
    if (mode==='low') sample.confidence = 'low';
    if (mode==='quote') sample.quotes[0].quote = 'private-quote';
    return sample;
  }};
  const options = {...o,game,sourceFetch:azSource(),provider};
  const first = await runPipeline(options);
  expect(first.push).toEqual({flash:'skipped',digest:'skipped'});
  const logs = o.log.mock.calls.flat().join(' ');
  expect(logs).toContain('演练模式 DRY_RUN=true');
  expect(logs).toContain('QQ 待核对 azurlane:18756（本轮处理）');
  expect(logs).toContain(mode==='quote'?'maintenance.start 引用无法在正文逐字定位':
    mode==='low'?'模型置信度低':'抽取服务未能返回有效结果');
  expect(logs).not.toMatch(/private-|「约克城」/);
  await runPipeline(options);
  expect(o.log.mock.calls.flat().join(' ')).toContain('QQ 待核对 azurlane:18756（已存记录）');
  expect(o.qqFetch).not.toHaveBeenCalled();
});

it('失败次数在落盘后仍保留，同轮不重试，下轮只发一次摘要',async () => {
  const o = await setup();
  const m = mock(auth,{code:40034105},auth,sent);
  const options = {...o,game,sourceFetch:azSource(),config:m.config,qqFetch:m.fetch};
  expect((await runPipeline(options)).exitCode).toBe(1);
  expect((await readState(o.root))[az]).toMatchObject({bodyStatus:'ready',failCount:1,permissionFails:1});
  expect((await runPipeline(options)).push.digest).toBe('sent');
  expect((await readState(o.root))[az]?.pushedDigestAt).toBeTruthy();
  expect(m.fetch).toHaveBeenCalledTimes(4);
});
