import { expect, it } from 'vitest';
import { diffSummaries, diffUpdate } from '../../src/pipeline/diff';
import { extractUpdate } from '../../src/pipeline/extract';
import { example, raw } from '../helpers/extraction';

it('输出摘要新增、调整与移除，忽略重排、重复和空白变化', () => {
  const before = ['原活动','物资×2000','优化  UI','原活动'];
  const after = ['优化 UI','物资×4000','新活动'];
  expect(diffSummaries(before,after)).toEqual({
    added:['新活动'],changed:['物资×2000 → 物资×4000'],removed:['原活动'],
  });
  expect(diffSummaries(before,[...before].reverse())).toEqual({added:[],changed:[],removed:[]});
});

it('多个可能的对应项保持独立，不猜测数值调整', () => {
  const result = diffSummaries(['礼包1','礼包2'],['礼包3']);
  expect(result).toEqual({added:['礼包3'],removed:['礼包1','礼包2'],changed:[]});
});

it('逆序历史中选同游戏上一条 ready，跳过未来、异游戏、同 ID 修订和 pending', async () => {
  const {body,provider} = example();
  const previous = await extractUpdate({...raw,externalId:'420',publishedAt:'2026-12-22T19:00:00+08:00'},body,{provider});
  const history = [
    {...previous,externalId:'431',publishedAt:'2026-12-25T19:00:00+08:00'},
    {...previous,externalId:'427',bodyStatus:'pending' as const,publishedAt:'2026-12-23T19:00:00+08:00'},
    {...previous,externalId:raw.externalId,publishedAt:'2026-12-23T10:00:00+08:00'},
    previous,
    {...previous,externalId:'410',publishedAt:'2026-12-17T19:00:00+08:00'},
    {...previous,gameId:'rocom' as const,publishedAt:'2026-12-23T18:00:00+08:00'},
  ];
  const now = example();
  now.data.tldr[1] = '版本更新';
  now.data.quotes[1]!.quote = '版本更新';
  const result = await extractUpdate(raw,now.body,{provider:now.provider,history});
  expect(result.diff).toEqual({against:'azurlane:420',added:['版本更新'],changed:[],removed:['开放冬季活动']});
  expect(diffUpdate(result,[])).toBeUndefined();
  expect(diffUpdate(result,[...history,{...previous,review:'needsReview',publishedAt:'2026-12-23T15:00:00+08:00'}])).toBeUndefined();
});
