import { writeJsonIfChanged } from '../src/lib/files';
import { siteUrl } from '../src/web/lib/site';
import { loadWebData } from './web-data';
import { webSamples } from './web-samples';

const url = siteUrl(process.env.SITE_URL);
const data = await loadWebData('data',url);
const empty = data.entries.length === 0 && Object.keys(data.statuses).length === 0;
const local = !process.env.SITE_URL && process.env.GITHUB_ACTIONS !== 'true';
const sample = process.env.WEB_FIXTURES === 'true' ||
  (empty && local && process.env.WEB_FIXTURES !== 'false');
const site = sample ? await webSamples(url) : data;
await writeJsonIfChanged('.web-data/site.json',site);
console.log(site.sample ? '离线样本预览' : '站点数据',site.entries.length,'条公告',url);
