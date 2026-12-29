import { createAzurlaneAdapter } from '../adapters/azurlane';
import { createRocomAdapter } from '../adapters/rocom';
import { createAzurpromiliaAdapter } from '../adapters/azurpromilia';
import type { GameId, RawAnnouncement, SourceAdapter } from '../adapters/types';
import { SourceShapeError } from '../adapters/errors';
import { SourceRequestError } from '../lib/http';
import { games } from '../config/games';
import type { SourceStatus } from '../schema/status';

const factories = {azurlane:createAzurlaneAdapter, rocom:createRocomAdapter, azurpromilia:createAzurpromiliaAdapter};
export const requestLimit = 10;
export const bodyCost = {azurlane:1,rocom:3,azurpromilia:2};
export interface Discovery {
  id:GameId;
  adapter:SourceAdapter;
  items:RawAnnouncement[];
  status:SourceStatus;
}

export function sourceFailure(id:GameId,error:unknown,warn:(text:string)=>void) {
  if (error instanceof SourceShapeError) {
    warn('数据源待修复（'+games[id].name+'） '+error.stage+' '+(error.field ?? '结构异常'));
    return 'shapeError';
  }
  warn(games[id].name+' 公告源暂不可用');
  return 'unavailable';
}

export async function discover(ids:readonly GameId[],checkedAt:string,http:typeof fetch,warn:(text:string)=>void) {
  let requests = 0;
  const sources:Discovery[] = [];
  for (const id of ids) {
    const status:SourceStatus = {checkedAt,status:'ok',requests:0,elapsedMs:0};
    const adapter = factories[id]({warn,fetch:async (url,init) => {
      if (requests >= requestLimit) throw new SourceRequestError();
      requests++;
      status.requests++;
      return http(url,init);
    }});
    const start = performance.now();
    let items:RawAnnouncement[] = [];
    try {
      items = await adapter.discover();
      status.matched = items.length;
      status.latestPublishedAt = items[0]?.publishedAt;
    } catch (error) {
      status.status = sourceFailure(id,error,warn);
    }
    status.elapsedMs = Math.round(performance.now()-start);
    sources.push({id,adapter,items,status});
  }
  return {sources,remaining:() => requestLimit-requests};
}
