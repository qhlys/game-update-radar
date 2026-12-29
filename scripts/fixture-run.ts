import { readFile } from 'node:fs/promises';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { createAzurlaneAdapter } from '../src/adapters/azurlane';
import { createAzurpromiliaAdapter } from '../src/adapters/azurpromilia';
import { createRocomAdapter } from '../src/adapters/rocom';
import { cleanBiliArticle } from '../src/adapters/rocom-bilibili';
import type { SourceAdapter } from '../src/adapters/types';
import { loadEnv } from '../src/config/env';
import { toShanghaiISO } from '../src/lib/time';
import { createExtractionProvider, type ExtractionInput } from '../src/providers';
import { extractUpdate, extractAndValidate } from '../src/pipeline/extract';

const read = (name: string) => readFile(new URL('../fixtures/'+name,import.meta.url),'utf8');

export async function runFixtures() {
  const {files} = z.object({ files:z.array(z.object({
    path:z.string(), url:z.string().optional(), capturedAt:z.string().optional(),
  })) }).parse(JSON.parse(await read('manifest.json')));
  const fetch: typeof globalThis.fetch = async url => {
    const entry = files.find(f => f.url === String(url));
    if (!entry) throw new Error('未登记的离线请求');
    return new Response(await read(entry.path));
  };
  // 固定空环境。即使本地有凭证，样本命令也不会调用模型或推送接口。
  const provider = createExtractionProvider(loadEnv({}),fetch);
  async function load(adapter: SourceAdapter, id: string) {
    const raw = (await adapter.discover()).find(row => row.externalId === id);
    if (!raw) throw new Error('缺少样本 '+id);
    const body = await adapter.fetchBody(raw);
    return {raw,body};
  }
  async function ready(adapter: SourceAdapter, id: string) {
    const {raw,body} = await load(adapter,id);
    if (body.status !== 'ready') throw new Error(body.reason);
    const captured = files.find(f => f.path.startsWith(raw.gameId+'/') && f.path.includes(id) && f.capturedAt);
    return extractUpdate(raw,body,{provider,now:DateTime.fromISO(captured!.capturedAt!)});
  }
  const azurlane = await ready(createAzurlaneAdapter({fetch}),'18756');
  const azurpromilia = await ready(createAzurpromiliaAdapter({fetch}),'920725774150012928');
  const rocom = await load(createRocomAdapter({fetch}),'18985418');
  const article = JSON.parse(await read('rocom/bilibili-articles.json')).data.articles
    .find((row:{id:number}) => row.id === 54413874);
  const standalone: ExtractionInput = {
    gameId:'rocom',externalId:'cv54413874',title:article.title,
    publishedAt:toShanghaiISO(DateTime.fromSeconds(article.publish_time)),
    markdown:cleanBiliArticle(await read('rocom/cv54413874.html')),
  };
  const cv = await extractAndValidate(standalone,provider);
  return {azurlane,azurpromilia,rocom,standalone,cv};
}
