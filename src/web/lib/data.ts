import { readFileSync } from 'node:fs';
import type { Site } from './site';

// 只有服务端构建代码读取投影。客户端不会收到整个站点数据或原始正文。
export function readSite(): Site {
  return JSON.parse(readFileSync('.web-data/site.json','utf8')) as Site;
}
