import { saveRecords } from '../../src/lib/records';

// 合成的已上线基线，用于单独检验上线后的简讯/补发流程，不依赖真实推送。
export async function seedLaunch(root:string) {
  const at = '2026-12-01T10:00:00+08:00';
  await saveRecords(root,[{
    schemaVersion:1,gameId:'azurlane',externalId:'1',title:'模拟历史公告',
    publishedAt:at,firstSeenAt:at,updatedAt:at,tries:1,bodyStatus:'degraded',
    urls:{official:'https://example.invalid/1'},review:'ok',validation:{ok:false,refs:0,issues:[]},
  }],new Map([['azurlane:1','initial']]));
}
