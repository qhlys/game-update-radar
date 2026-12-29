import type { ExtractionInput, ExtractionProvider } from '../../src/providers';
import type { Extracted } from '../../src/schema/update';
import type { RawAnnouncement } from '../../src/adapters/types';

export const raw: RawAnnouncement = {
  gameId:'azurlane',externalId:'430',title:'离线测试公告',
  publishedAt:'2026-12-24T19:00:00+08:00',url:'https://example.invalid/notice',
};

export function example() {
  const tldr = ['补偿石油×2000','开放冬季活动','修复卡顿'];
  const input: ExtractionInput = {
    ...raw, markdown:tldr.join('\n')+'\n物资×4000\n12月24日10:00~16:00\n版本更新',
  };
  const data: Extracted = {
    maintenance:{start:'12月24日10:00',end:'16:00'},
    tldr,compensation:[{name:'石油',qty:'×2000'}],
    highlights:[], events:[], balanceChanges:[],qol:[],fixes:[],unknowns:[],confidence:'high',
    quotes:[
      ...tldr.map((quote,i) => ({field:'tldr['+i+']',quote})),
      {field:'maintenance.start',quote:'12月24日10:00~16:00'},
      {field:'maintenance.end',quote:'12月24日10:00~16:00'},
      {field:'compensation[0].name',quote:'石油×2000'},
      {field:'compensation[0].qty',quote:'石油×2000'},
    ],
  };
  const body = {status:'ready' as const,markdown:input.markdown,sourceName:'模拟正文',sourceUrl:raw.url};
  const provider: ExtractionProvider = { name:'test',extract:async () => data };
  return {input, data, body, provider};
}
