import { DateTime } from 'luxon';
import { recordKey } from '../lib/records';
import type { AnnouncementState, PipelineState, PushPlan, RecordKey } from '../schema/state';
import type { UpdateRecord } from '../schema/update';
import type { Discovery } from './discover';

const time = (row:UpdateRecord) => DateTime.fromISO(row.publishedAt,{setZone:true}).toMillis();

// 根据官方发布时间选首发，与维护时间、抓取顺序、正文就绪时间无关。
export function planPushes(sources:readonly Discovery[],records:ReadonlyMap<RecordKey,UpdateRecord>,
  state:PipelineState,log:(line:string)=>void):PushPlan {
  const plan = new Map<RecordKey,NonNullable<AnnouncementState['autoPush']>>();
  for (const {id,items,status} of sources) {
    const rows = [...records.values()].filter(row=>row.gameId===id);
    // 同一发布时间沿用适配器的稳定顺序。已选定的首发不会因列表换序而改变。
    const head = items.find(item=>records.has(recordKey(item)));
    let latest = head && records.get(recordKey(head));
    let previousMax = -Infinity;
    for (const row of rows) {
      if (!latest || time(row)>time(latest)) latest = row;
      const previous = state[recordKey(row)];
      if (previous?.autoPush) previousMax = Math.max(previousMax,time(row));
    }
    if (!latest) continue;
    const first = previousMax === -Infinity;
    // 首次发现失败或空列表时，不从缓存里猜测哪条应当首发。
    if (first && (status.status !== 'ok' || !head)) continue;
    if (first) log('QQ 首发候选 '+recordKey(latest)+'，历史静默 '+(rows.length-1)+' 条');
    for (const row of rows) {
      const key = recordKey(row);
      const previous = state[key]?.autoPush;
      if (first) plan.set(key,row === latest ? 'initial' : 'history');
      else if (previous === 'initial' && time(row)<time(latest)) {
        // 首发还在等待正文或重试时若已出现新公告，不再追发旧快照。
        plan.set(key,'history');
      } else {
        // 比较上一轮的最大时间，保留本轮同时发布的多条新公告。
        plan.set(key,previous ?? (time(row)>previousMax ? 'update' : 'history'));
      }
    }
  }
  return plan;
}
