import { readFile } from 'node:fs/promises';
import { runFixtures } from './fixture-run';
import { validateExtraction } from '../src/pipeline/validate';
import { ExtractedSchema, UpdateRecordSchema, type UpdateRecord } from '../src/schema/update';
import type { Status } from '../src/schema/status';
import { projectRecord, sortEntries, type Site } from '../src/web/lib/site';

const read = async (file: string) => JSON.parse(await readFile('fixtures/'+file,'utf8'));

// 仅预览用的补充人工标注。同样经 M3 校验后展示，不改动 M0 采集的文件。
async function azurlaneSample(record: UpdateRecord) {
  const data = ExtractedSchema.parse(await read('azurlane/extracted-18756.json'));
  const markdown = record.body?.markdown;
  if (!markdown) throw new Error('缺少离线正文');
  const add = (field:string, quote:string) => data.quotes.push({field,quote});
  const regions = ['安卓全港区','iOS全港区','HarmonyOS NEXT全港区'];
  data.maintenance!.regions = regions;
  regions.forEach((region,i) => add('maintenance.regions['+i+']',region));
  data.highlights = [
    {title:'宿舍计划',detail:'「约克城」将于本次维护后入住「宿舍计划」'},
    {title:'专属家具',detail:'「约克城」专属家具-「风华私藏」'},
  ];
  data.highlights.forEach(({detail},i) => {
    add('highlights['+i+'].title',detail);
    add('highlights['+i+'].detail',detail);
  });
  data.events.forEach((event,i) => {
    const line = markdown.split('\n').find(s => s.includes(event.name) && s.includes('活动时间'));
    if (!line) throw new Error('缺少活动时间原文');
    event.note = line.split('活动时间')[1]!;
    add('events['+i+'].note', line);
  });
  data.qol = ['「宿舍计划」新增多镜头家具摆放功能支持'];
  data.fixes = ['修复了奖励汇总界面空想获取方式跳转错误的问题','修复了部分情况下，换装商店内搜索时异常卡死的问题'];
  data.qol.forEach((text,i) => add('qol['+i+']',text));
  data.fixes.forEach((text,i) => add('fixes['+i+']',text));
  const result = validateExtraction({...record,markdown},data);
  if (result.review !== 'ok') throw new Error(JSON.stringify(result.validation.issues));
  return UpdateRecordSchema.parse({...record,...result});
}

export async function webSamples(url:string): Promise<Site> {
  const {azurlane,azurpromilia,rocom} = await runFixtures();
  if (rocom.body.status !== 'pending') throw new Error('洛克官网公告不可与超窗文章关联');
  const {files} = await read('manifest.json') as {files:{path:string; capturedAt?:string}[]};
  const time = (path:string) => files.find(file => file.path === path)!.capturedAt!;
  const az = projectRecord(await azurlaneSample(azurlane));
  const ap = projectRecord(azurpromilia);
  // 人工样本只标注了部分字段。未标注不代表官方没有提及。
  az.facts!.unknowns = ExtractedSchema.parse(await read('azurlane/extracted-18756.json')).unknowns;
  ap.facts!.unknowns = ExtractedSchema.parse(await read('azurpromilia/extracted-920725774150012928.json')).unknowns;
  ap.source!.fetchedAt = time('azurpromilia/body-920725774150012928.html');
  const {gameId,externalId,title,publishedAt,url:official} = rocom.raw;
  const entries = sortEntries([az,ap,{gameId,externalId,title,publishedAt,official,status:'pending'}]);
  const statuses:Status = {
    azurlane:{checkedAt:az.source!.fetchedAt,status:'ok',requests:2,elapsedMs:0},
    azurpromilia:{checkedAt:ap.source!.fetchedAt,status:'ok',requests:3,elapsedMs:0},
    rocom:{checkedAt:time('rocom/bilibili-articles.json'),status:'ok',requests:3,elapsedMs:0},
  };
  return { entries, statuses, url, sample:true };
}
