import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { loadEnv, type Config } from '../config/env';
import { writeJsonIfChanged } from '../lib/files';
import { SHANGHAI, toShanghaiISO } from '../lib/time';
import { PipelineStateSchema, RecordKeySchema, type AnnouncementState, type PushPlan, type RecordKey } from '../schema/state';
import { UpdateRecordSchema, type UpdateRecord } from '../schema/update';
import { canPushDigest } from './policy';
import { createQQBot, type QQOptions } from './qqbot';
import { batch, renderMessage } from './templates';
import type { DispatchResult, PushMessage } from './types';

interface RoundOptions extends QQOptions {
  root?:string;
  config?:Config;
  now?:() => DateTime;
  plan?:PushPlan;
}
interface Candidate { key:RecordKey; message:PushMessage; state:AnnouncementState }
interface Session { bot:ReturnType<typeof createQQBot>; failed:boolean }

function choose(row:UpdateRecord,state:AnnouncementState,config:Config,now:DateTime) {
  if (row.review !== 'ok' || row.validation.issues.length) return '待核对，不推送';
  if (row.bodyStatus !== 'ready') {
    if (state.pushedFlashAt || state.pushedDigestAt || state.remindedAt) return '已通知过该公告';
    return renderMessage(row,'flash',config.PUSH_FOLLOWUP) ?? '标题没有明确维护开始时间，等待正文';
  }
  if (!canPushDigest(row)) return '未通过摘要校验';
  if (!state.pushedDigestAt && (!state.pushedFlashAt || config.PUSH_FOLLOWUP)) {
    return renderMessage(row,state.pushedFlashAt ? 'followup' : 'digest')!;
  }
  const start = row.extracted.maintenance?.start;
  if (config.PUSH_REMINDER && !state.remindedAt && start?.includes('T')) {
    const remaining = DateTime.fromISO(start,{zone:SHANGHAI}).diff(now,'minutes').minutes;
    if (remaining > 0 && remaining <= 60) return renderMessage(row,'reminder')!;
  }
  return state.pushedDigestAt ? '已推送摘要' : '简讯已发送，未开启补发';
}

function keyOf(row:UpdateRecord):RecordKey {
  return RecordKeySchema.parse(row.gameId+':'+row.externalId);
}

export async function loadPushRecord(key:string,root='data') {
  const parsed = RecordKeySchema.parse(key);
  const [game,id] = parsed.split(':');
  const file = join(root,'games',game!,id+'.json');
  const row = UpdateRecordSchema.parse(JSON.parse(await readFile(file,'utf8')));
  if (keyOf(row) !== parsed) throw new Error('补推记录与文件标识不匹配');
  return row;
}

async function run(records:readonly UpdateRecord[],options:RoundOptions,manual:boolean,session?:Session) {
  const {root='data',config=loadEnv(),now=() => DateTime.now(),log=console.log} = options;
  const file = join(root,'state.json');
  // 文件缺失或已损坏时停止，不能把旧公告当成未推送。
  const state = PipelineStateSchema.parse(JSON.parse(await readFile(file,'utf8')));
  const unique = new Map<RecordKey,UpdateRecord>();
  for (const row of records) unique.set(keyOf(row),row);
  const candidates:Candidate[] = [];
  const skipped:{key:RecordKey;reason:string}[] = [];
  function skip(key:RecordKey,reason:string) {
    skipped.push({key,reason});
    log('QQ skipped '+key+' '+reason);
  }
  const clock = now();
  for (const [key,row] of unique) {
    if (session?.failed) {
      skip(key,'本轮 QQ 发送已失败，留待下一轮');
      continue;
    }
    const previous = state[key];
    const policy = options.plan?.get(key) ?? previous?.autoPush;
    if (!manual && (policy === 'history' || (options.plan && !options.plan.has(key)))) continue;
    const first = !manual && policy === 'initial';
    if (first && (previous?.pushedFlashAt || previous?.pushedDigestAt || previous?.remindedAt)) {
      skip(key,'首发公告已通知');
      continue;
    }
    const cur:AnnouncementState = {
      failCount:0,...previous,firstSeenAt:previous?.firstSeenAt ?? row.firstSeenAt,
      lastTryAt:row.lastTryAt ?? previous?.lastTryAt,tries:Math.max(row.tries,previous?.tries ?? 0),
      bodyStatus:row.bodyStatus,
    };
    if (!manual && (cur.blockedCode || (cur.permissionFails ?? 0)>=3)) {
      skip(key,cur.blockedCode ? '已停止自动重试 '+cur.blockedCode : '主动消息权限失败已达 3 轮');
      continue;
    }
    const choice = choose(row,cur,first ? {...config,PUSH_FOLLOWUP:false} : config,clock);
    if (typeof choice === 'string') skip(key,choice);
    else candidates.push({key,message:choice,state:cur});
  }
  if (!candidates.length) {
    const result:DispatchResult = {status:'skipped',reason:'没有符合推送条件的公告'};
    return {result,skipped,keys:[] as RecordKey[]};
  }
  const {message,count} = batch(candidates.map(c => c.message),config.SITE_URL);
  for (const item of candidates.slice(count)) skip(item.key,'合并消息达到长度限制，延后处理');
  const included = candidates.slice(0,count);
  const keys = included.map(c => c.key);
  const bot = session?.bot ?? createQQBot(config,options);
  const result = await bot.dispatch(message);
  if (session && result.status === 'failed') session.failed = true;
  if (!config.DRY_RUN && (result.status === 'sent' || result.status === 'failed')) {
    const at = toShanghaiISO(now());
    for (const item of included) {
      const cur = item.state;
      if (result.status === 'sent') {
        const kind = item.message.kind;
        if (kind === 'flash') cur.pushedFlashAt = at;
        else if (kind === 'reminder') cur.remindedAt = at;
        else cur.pushedDigestAt = at;
        cur.failCount = 0;
        delete cur.permissionFails;
        delete cur.blockedCode;
      } else {
        const code = result.error.code;
        cur.failCount++;
        if (code === '40034105') cur.permissionFails = (cur.permissionFails ?? 0)+1;
        if (code === '40034101' || code === '40054003' || code === '40054016') cur.blockedCode = code;
      }
      state[item.key] = cur;
    }
    await writeJsonIfChanged(file,PipelineStateSchema.parse(state));
  }
  return {result,keys,skipped};
}

// 同进程内串行读写状态，跨轮并发由工作流 concurrency 限制。
let tail:Promise<void> = Promise.resolve();
function enqueue(records:readonly UpdateRecord[],options:RoundOptions,manual:boolean,session?:Session) {
  const next = tail.then(() => run(records,options,manual,session));
  tail = next.then(() => undefined,() => undefined);
  return next;
}
// 一次管线运行中，发现和正文就绪两个阶段共享凭证，分别重读最新推送状态。
export function createPushSession(options:RoundOptions={}) {
  const config = {...(options.config ?? loadEnv())};
  const session = {bot:createQQBot(config,options),failed:false};
  return (records:readonly UpdateRecord[]) => enqueue(records,{...options,config},false,session);
}
export function pushRound(records:readonly UpdateRecord[],options:RoundOptions={}) {
  return enqueue(records,options,false);
}
export async function pushRecord(key:string,options:RoundOptions={}) {
  const row = await loadPushRecord(key,options.root);
  return enqueue([row],options,true);
}
