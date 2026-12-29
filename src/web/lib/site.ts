import { titleTime } from '../../lib/announcement';
import type { GameId } from '../../config/games';
export { titleTime, formatTime, timeWindow, compensation } from '../../lib/announcement';
import { canPushDigest } from '../../push/policy';
import type { Status } from '../../schema/status';
import type { UpdateRecord, Extracted, UpdateDiff } from '../../schema/update';

export type PageState = 'checked' | 'pending' | 'degraded' | 'needsReview';

export interface Entry {
  gameId: GameId;
  externalId: string;
  title: string;
  publishedAt: string;
  official: string;
  status: PageState;
  titleStart?: string;
  refs?: number;
  facts?: Extracted;
  diff?: UpdateDiff;
  source?: {name:string; url:string; fetchedAt:string};
}

export interface Site {
  entries: Entry[];
  statuses: Status;
  sample: boolean;
  url: string;
}

export function siteUrl(value?: string) {
  const url = new URL(value || 'http://localhost:4321/');
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('SITE_URL 必须是无凭证、无参数的站点地址');
  }
  url.pathname = url.pathname.replace(/\/+$/,'') + '/';
  return url.href;
}

export function pathFor(entry: Pick<Entry,'gameId'|'externalId'>) {
  return 'g/' + entry.gameId + '/' + entry.externalId + '/';
}

export function sortEntries(entries: Entry[]) {
  return [...entries].sort((a,b) => Date.parse(b.publishedAt)-Date.parse(a.publishedAt));
}

function publicQuotes(data: Extracted) {
  const seen = new Set<string>();
  // 优先给出三条摘要的逐字依据。相同段落只展示一次。
  const preferred = data.tldr.flatMap((_,i) => data.quotes.filter(q => q.field === 'tldr['+i+']'));
  return [...preferred,...data.quotes].filter(q => {
    const key = q.quote.replace(/\s+/g,' ').trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0,3);
}

export function projectRecord(record: UpdateRecord): Entry {
  const { gameId,externalId,title,publishedAt,urls } = record;
  const base = { gameId,externalId,title,publishedAt,official:urls.official };
  if (!canPushDigest(record)) {
    return { ...base, status:record.bodyStatus === 'ready' ? 'needsReview' : record.bodyStatus,
      titleStart:titleTime(title) };
  }
  const { extracted,body } = record;
  return {
    ...base, status:'checked', refs:record.validation.refs,
    source:body && {name:body.sourceName,url:body.sourceUrl,fetchedAt:body.fetchedAt},
    facts:{ ...extracted, quotes:publicQuotes(extracted) }, diff:record.diff,
  };
}

export const statusName: Record<PageState,string> = {
  checked:'已核对', pending:'正文待同步', degraded:'正文暂未同步', needsReview:'待核对',
};
export const notice: Record<PageState,string> = {
  checked:'',
  pending:'正文尚未同步，下一轮将自动重试。',
  degraded:'超过 24 小时仍未取得正文，已停止自动重试。请以官方公告为准。',
  needsReview:'本次摘要未通过核对，已隐藏相关内容并暂停推送。请以官方公告为准。',
};

export function regionsLabel(regions?: string[]) {
  if (!regions?.length) return '';
  return regions.every(r => r.endsWith('全港区'))
    ? regions.map(r => r.slice(0,-3)).join(' / ') + ' 全港区'
    : regions.join(' / ');
}
