import { DateTime } from 'luxon';
import type { FetchBodyResult, RawAnnouncement, SourceAdapter } from '../adapters/types';
import { ISODateTimeSchema, toShanghaiISO } from '../lib/time';
import type { AnnouncementState } from '../schema/state';

type BodyAttempt = {
  state: AnnouncementState;
  result: FetchBodyResult | { status: 'skipped' | 'degraded'; reason: string };
};

const instant = (iso: string) =>
  DateTime.fromISO(ISODateTimeSchema.parse(iso), { setZone: true }).toMillis();

// 每轮为单条公告做一次决策。持久化交给管线调用方，不在这里等待或循环重试。
export async function fetchPendingBody(
  adapter: SourceAdapter,
  raw: RawAnnouncement,
  state: AnnouncementState,
  now: DateTime = DateTime.now(),
): Promise<BodyAttempt> {
  if (state.bodyStatus !== 'pending') {
    return { state, result: { status: 'skipped', reason: '当前公告无需再抓取正文' } };
  }
  const lastTryAt = toShanghaiISO(now);
  const ms = now.toMillis();
  if (ms - instant(state.firstSeenAt) > 24 * 3600_000) {
    return {
      state: { ...state, bodyStatus: 'degraded' },
      result: { status: 'degraded', reason: '超过 24 小时仍未同步正文' },
    };
  }
  if (state.lastTryAt && ms - instant(state.lastTryAt) < 30 * 60_000) {
    return { state, result: { status: 'skipped', reason: '距离上次请求不足 30 分钟' } };
  }
  const result = await adapter.fetchBody(raw);
  return {
    state: { ...state, bodyStatus: result.status, tries: state.tries + 1, lastTryAt },
    result,
  };
}
