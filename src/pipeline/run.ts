import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DateTime } from 'luxon';
import { GameIdSchema, games, type GameId } from '../config/games';
import { loadEnv, type Config } from '../config/env';
import type { RawAnnouncement } from '../adapters/types';
import { writeJsonIfChanged } from '../lib/files';
import { readRecords, readState, readStatuses, recordKey, saveRecords } from '../lib/records';
import { toShanghaiISO } from '../lib/time';
import { createExtractionProvider, type ExtractionProvider } from '../providers';
import { createPushSession } from '../push';
import type { RecordKey } from '../schema/state';
import { StatusSchema } from '../schema/status';
import { UpdateRecordSchema, type UpdateRecord } from '../schema/update';
import { discover, bodyCost, sourceFailure } from './discover';
import { diffUpdate } from './diff';
import { extractUpdate } from './extract';
import { fetchPendingBody } from './fetchBody';
import { planPushes } from './launch';

export interface PipelineOptions {
  root:string;
  config?:Config;
  game?:GameId;
  now?:()=>DateTime;
  sourceFetch?:typeof fetch;
  qqFetch?:typeof fetch;
  provider?:ExtractionProvider;
  log?:(text:string)=>void;
  warn?:(text:string)=>void;
  replayKeys?:ReadonlySet<RecordKey>;
}
const ms = (iso:string) => DateTime.fromISO(iso,{setZone:true}).toMillis();
const singleLine = (title:string) => title.replace(/[\r\n\u0000-\u001f]/g,' ');

// 演练结束后临时目录会删除。保留字段路径和程序生成的原因，绝不输出字段值与引文。
function reviewSummary(row:UpdateRecord) {
  const {issues,refs} = row.validation;
  const details = issues.slice(0,6).map(({field,reason}) => {
    const path = /^[a-zA-Z][a-zA-Z0-9.\[\]]{0,99}$/.test(field) ? field : '字段';
    return path+' '+singleLine(reason).slice(0,100);
  });
  if (row.extracted?.confidence === 'low') details.unshift('模型置信度低');
  if (issues.length>6) details.push('另有 '+(issues.length-6)+' 项');
  return '校验通过的引用 '+refs+' 项，'+(details.join(' / ') || '记录需要人工核对');
}

// 同一发布时间的多条记录共享同一个严格更早的基准，不能互为上一版。
function refreshDiffs(history:UpdateRecord[],update:(row:UpdateRecord)=>void,at:string) {
  const sorted = history.filter(row=>row.bodyStatus==='ready')
    .map(row=>({row,time:ms(row.publishedAt)})).sort((a,b)=>a.time-b.time);
  let latest:typeof sorted[number]|undefined;
  let previous:UpdateRecord|undefined;
  for (const item of sorted) {
    if (latest?.time !== item.time) {
      previous = latest?.row;
      latest = item;
    }
    const diff = diffUpdate(item.row,previous ? [previous] : []);
    if (!isDeepStrictEqual(item.row.diff,diff)) update({...item.row,updatedAt:at,diff});
  }
}

function pending(raw:RawAnnouncement,at:string):UpdateRecord {
  const {gameId,externalId,title,publishedAt} = raw;
  return UpdateRecordSchema.parse({
    schemaVersion:1,gameId,externalId,title,publishedAt,updatedAt:at,firstSeenAt:at,
    tries:0,urls:{official:raw.url},bodyStatus:'pending',review:'ok',validation:{ok:false,refs:0,issues:[]},
  });
}

export async function runPipeline(options:PipelineOptions) {
  const {root,game,now=()=>DateTime.now(),log=console.log,warn=console.warn,replayKeys} = options;
  const config = options.config ?? loadEnv();
  if (replayKeys && (!config.DRY_RUN || !options.sourceFetch)) throw new Error('样本回放必须隔离并禁用发送');
  const ids = game ? [game] : GameIdSchema.options;
  const clock = now();
  const at = toShanghaiISO(clock);
  const statuses = await readStatuses(root);
  const initial = await readState(root);
  const records = await readRecords(root,ids);
  const provider = options.provider ?? createExtractionProvider(config, undefined, log);
  log(config.DRY_RUN ? 'QQ 演练模式 DRY_RUN=true，不会请求 QQ 或保存推送时间'
    : 'QQ 实跑模式 DRY_RUN=false，仅发送符合条件的公告');
  if (provider.name==='fixture') log('抽取使用人工标注样本，未调用在线模型');
  const {sources,remaining} = await discover(ids,at,options.sourceFetch ?? globalThis.fetch,warn);
  const dirty = new Map<RecordKey,UpdateRecord>();
  const update = (row:UpdateRecord) => {
    records.set(recordKey(row),row);
    dirty.set(recordKey(row),row);
  };
  let added = 0;
  let excluded = 0;
  for (const {id,status,items} of sources) {
    const previous = statuses[id];
    status.firstCheckedAt = previous?.firstCheckedAt ?? previous?.checkedAt ?? at;
    let latest = previous?.latestPublishedAt;
    for (const row of records.values()) {
      if (row.gameId === id && (!latest || ms(row.publishedAt)>ms(latest))) latest = row.publishedAt;
    }
    if (!status.latestPublishedAt || (latest && ms(latest)>ms(status.latestPublishedAt))) {
      status.latestPublishedAt = latest;
    }
    if (clock.toMillis()-ms(status.latestPublishedAt ?? status.firstCheckedAt) >= 14*86400000) {
      warn(games[id].name+' 连续 14 天无新更新类公告，请人工检查来源');
    }
    statuses[id] = status;
    for (const item of items) {
      const key = recordKey(item);
      if (replayKeys && !replayKeys.has(key)) { excluded++; continue; }
      const old = records.get(key);
      if (!old) {
        if (initial[key]) throw new Error('状态存在但公告文件丢失，停止处理 '+key);
        update(pending(item,at));
        added++;
      } else if (old.title !== item.title || old.urls.official !== item.url) {
        update({...old,title:item.title,updatedAt:at,urls:{...old.urls,official:item.url}});
      }
    }
  }
  const plan = planPushes(sources,records,initial,log);
  const send = createPushSession({root,config,now,log,fetch:options.qqFetch,plan});
  // 演练和仅发布网站均不占用首次推送机会。
  const enabled = !config.DRY_RUN && config.PUSH_CHANNELS.includes('qqbot') &&
    config.QQBOT_APP_ID?.trim() && config.QQBOT_CLIENT_SECRET?.trim() &&
    /^[a-zA-Z0-9_-]+$/.test(config.QQBOT_TARGET_OPENID?.trim() ?? '');
  await saveRecords(root,dirty.values(),enabled ? plan : undefined);
  dirty.clear();
  const policy = (row:UpdateRecord) => plan.get(recordKey(row));
  const queue = [...records.values()].filter(r => r.bodyStatus === 'pending').sort((a,b) =>
    Number(policy(a)==='history')-Number(policy(b)==='history') ||
    (a.lastTryAt ? ms(a.lastTryAt) : 0)-(b.lastTryAt ? ms(b.lastTryAt) : 0) ||
    ms(b.publishedAt)-ms(a.publishedAt));
  const expired = (row:UpdateRecord) => clock.toMillis()-ms(row.firstSeenAt)>86400000;
  // 新公告照常先发简讯。首次上线先取正文，有摘要时只发摘要。
  let flash = await send(queue.filter(row => policy(row)==='update' && !expired(row)));
  const state = await readState(root);
  let deferred = 0;
  for (const row of queue) {
    const source = sources.find(s => s.id === row.gameId)!;
    const {status,adapter,id} = source;
    const key = recordKey(row);
    const current = state[key];
    if (!current) throw new Error('缺少公告状态 '+key);
    // 即使旧公告已离开列表、预算耗尽或来源失效，也必须按首次发现时间执行降级。
    if (!expired(row) && (status.status !== 'ok' || remaining()<bodyCost[id])) {
      deferred++;
      continue;
    }
    const raw:RawAnnouncement = {gameId:id,externalId:row.externalId,title:row.title,
      publishedAt:row.publishedAt,url:row.urls.official};
    const start = performance.now();
    let attempt;
    try {
      attempt = await fetchPendingBody(adapter,raw,current,clock);
    } catch (error) {
      status.status = sourceFailure(id,error,warn);
      update({...row,tries:row.tries+1,lastTryAt:at,updatedAt:at});
      continue;
    } finally {
      status.elapsedMs += Math.round(performance.now()-start);
    }
    const {result,state:next} = attempt;
    if (result.status === 'skipped') continue;
    if (result.status === 'ready') {
      const ready = await extractUpdate(raw,result,{provider,state:next,now:clock});
      update(ready);
    } else {
      update({...row,bodyStatus:next.bodyStatus,tries:next.tries,lastTryAt:next.lastTryAt,updatedAt:at});
    }
  }
  // 仅在线演练复核已缓存的未推送首发。复用本轮来源和请求预算，不重置去重状态。
  if (config.DRY_RUN && !replayKeys) {
    for (const {items,adapter,id,status} of sources) {
      const raw = items[0];
      if (!raw || status.status !== 'ok' || remaining()<bodyCost[id]) continue;
      const key = recordKey(raw);
      const row = records.get(key);
      const prior = initial[key];
      if (prior?.autoPush!=='initial' || prior.pushedFlashAt || prior.pushedDigestAt || dirty.has(key) ||
          plan.get(key)!=='initial' || row?.bodyStatus!=='ready' || row.review!=='needsReview') continue;
      const start = performance.now();
      let body;
      try {
        body = await adapter.fetchBody(raw);
      } catch (error) {
        status.status = sourceFailure(id,error,warn);
        continue;
      } finally {
        status.elapsedMs += Math.round(performance.now()-start);
      }
      if (body.status!=='ready') continue;
      const checked = await extractUpdate(raw,body,{provider,state:prior,now:clock});
      update(checked);
      log('演练复核 '+key+' '+checked.review+' 通过引用 '+checked.validation.refs+' 项');
    }
  }
  // 同轮较早公告也可能在稍后才就绪。统一按发布时间确定相邻版本。
  for (const id of ids) {
    refreshDiffs([...records.values()].filter(r=>r.gameId===id),update,at);
  }
  await saveRecords(root,dirty.values());
  await writeJsonIfChanged(join(root,'status.json'),StatusSchema.parse(statuses));
  const rows = [...records.values()];
  for (const row of rows) {
    if (row.review!=='needsReview' || policy(row)==='history' || !policy(row)) continue;
    const source = dirty.has(recordKey(row)) ? '本轮处理' : '已存记录';
    log('QQ 待核对 '+recordKey(row)+'（'+source+'）'+reviewSummary(row));
  }
  if (flash.result.status === 'skipped') {
    flash = await send(rows.filter(row => policy(row)==='initial' && row.bodyStatus==='pending' && !expired(row)));
  }
  const simulatedFlash = new Set(flash.result.status === 'dry-run' ? flash.keys : []);
  const digest = await send(rows.filter(row => {
    if (row.bodyStatus === 'pending' || policy(row)==='history' || !policy(row)) return false;
    const key = recordKey(row);
    const prior = state[key];
    if (row.bodyStatus === 'degraded') return !prior?.pushedFlashAt && !prior?.pushedDigestAt;
    if (simulatedFlash.has(key) && !config.PUSH_FOLLOWUP) {
      log('QQ skipped '+key+' 演练已包含简讯，未开启补发');
      return false;
    }
    return !prior?.pushedDigestAt || (config.PUSH_REMINDER && !prior.remindedAt);
  }));
  for (const {id,status,items} of sources) {
    const prefix = '['+id+'] ';
    log(prefix+'请求 '+status.requests+' 次，耗时 '+status.elapsedMs+' ms，状态 '+status.status);
    log(prefix+'最新 '+(items[0] ? singleLine(items[0].title)+' '+items[0].publishedAt : '本轮无可用条目'));
    log(prefix+'过滤后 '+(status.matched ?? '未知'));
  }
  const failures = sources.filter(s=>s.status.status !== 'ok').length;
  const push = {flash:flash.result.status,digest:digest.result.status};
  if (push.flash==='skipped' && push.digest==='skipped') {
    log('QQ 本轮没有发起消息请求，请查看上方首发、待核对和跳过原因。');
  }
  const exitCode = failures === sources.length ? 2 :
    failures || push.flash === 'failed' || push.digest === 'failed' ? 1 : 0;
  const summary = {
    mode:replayKeys ? 'fixtures':'live',dryRun:config.DRY_RUN,game:game ?? 'all',added,excluded,deferred,
    ready:rows.filter(r=>r.bodyStatus==='ready').length,
    pending:rows.filter(r=>r.bodyStatus==='pending').length,
    degraded:rows.filter(r=>r.bodyStatus==='degraded').length,
    needsReview:rows.filter(r=>r.review==='needsReview').length,
    requests:sources.reduce((n,s)=>n+s.status.requests,0),failures,push,exitCode,
  };
  log(JSON.stringify(summary));
  return summary;
}
