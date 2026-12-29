import { GameIdSchema } from '../src/config/games';
import { discover } from '../src/pipeline/discover';
import { toShanghaiISO } from '../src/lib/time';
import { DateTime } from 'luxon';

const {sources} = await discover(GameIdSchema.options,toShanghaiISO(DateTime.now()),fetch,console.warn);
for (const {id,items,status} of sources) {
  console.log('['+id+'] '+status.status+' 过滤后 '+(status.matched ?? '未知'));
  for (const row of items.slice(0,3)) console.log(row.publishedAt,JSON.stringify(row.title));
}
const failures = sources.filter(s=>s.status.status!=='ok').length;
process.exitCode = failures===sources.length ? 2 : failures ? 1 : 0;
