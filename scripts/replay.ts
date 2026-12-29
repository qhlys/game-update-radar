import { readFile } from 'node:fs/promises';
import { DateTime } from 'luxon';
import { z } from 'zod';
import type { RecordKey } from '../src/schema/state';
import { ISODateTimeSchema } from '../src/lib/time';
import { createFixtureProvider } from '../src/providers/fixture';

// 列表照常解析，只调度已采集对应详情的三个官网 ID。没有网络回退。
export async function replaySources() {
  const read = (file:string) => readFile(new URL('../fixtures/'+file,import.meta.url),'utf8');
  const {files} = z.object({files:z.array(z.object({
    url:z.string().optional(),path:z.string(),capturedAt:ISODateTimeSchema.optional(),
  }))}).parse(JSON.parse(await read('manifest.json')));
  const replayKeys = new Set<RecordKey>(['azurlane:18756','rocom:18985418','azurpromilia:920725774150012928']);
  const sourceFetch:typeof fetch = async url => {
    const file = files.find(entry=>entry.url === String(url));
    if (!file) throw new Error('样本未收录此请求');
    return new Response(await read(file.path));
  };
  const times = files.flatMap(f=>f.capturedAt ? [DateTime.fromISO(f.capturedAt,{setZone:true})] : []);
  const clock = DateTime.max(...times);
  if (!clock?.isValid) throw new Error('样本缺少采集时间');
  return {replayKeys,sourceFetch,provider:createFixtureProvider(),now:()=>clock};
}
