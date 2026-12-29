import { expect, it, vi } from 'vitest';
import { runFixtures } from '../../scripts/fixture-run';
import { loadEnv } from '../../src/config/env';
import { extractAndValidate, extractUpdate } from '../../src/pipeline/extract';
import { createExtractionProvider } from '../../src/providers';
import { canPushDigest, dispatchCheckedDigest } from '../../src/push/policy';
import { UpdateRecordSchema } from '../../src/schema/update';
import { example, raw } from '../helpers/extraction';
import { mockFetch } from '../helpers/mock-fetch';

it('无 Key 全离线，三个真实正文样本 30 个引用均通过，洛克官网仍无匹配', async () => {
  const {azurlane,azurpromilia,rocom,cv,standalone} = await runFixtures();
  for (const [item,refs] of [[azurlane,13],[azurpromilia,9],[cv,8]] as const) {
    expect(item.validation).toEqual({ok:true,issues:[],refs});
    expect(item.review).toBe('ok');
  }
  expect(azurlane.extracted?.maintenance?.end).toBe('2026-12-24T16:00:00+08:00');
  expect(azurpromilia.extracted?.compensation).toEqual([{name:'秘虹晶',qty:'*300'}]);
  expect(azurpromilia.extracted?.unknowns).toContain('「胧月绮影」截止时间');
  expect(azurpromilia.extracted?.events[0]?.end).toBeUndefined();
  expect(cv.extracted?.events[0]?.end).toBe('2027-01-14T04:00:00+08:00');
  expect(standalone.externalId).toBe('cv54413874');
  expect(rocom.raw.externalId).toBe('18985418');
  expect(rocom.body.status).toBe('pending');
  expect(UpdateRecordSchema.safeParse(azurlane).success).toBe(true);
  expect(UpdateRecordSchema.safeParse(azurpromilia).success).toBe(true);
});

it('无标注、修订后和错误游戏不能借用其他公告，且不联网', async () => {
  const {standalone} = await runFixtures();
  const fetch = mockFetch();
  const provider = createExtractionProvider(loadEnv({}),fetch);
  expect(provider.name).toBe('fixture');
  for (const input of [
    {...standalone,externalId:'18985418'}, {...standalone,markdown:standalone.markdown+'修订'},
    {...standalone,gameId:'azurlane' as const},
  ]) {
    expect((await extractAndValidate(input,provider)).review).toBe('needsReview');
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['low','medium','high'] as const)('自定义 Provider %s，只有已核对的内容能调用发送函数', async confidence => {
  const {body,provider,data} = example();
  data.confidence = confidence;
  const record = await extractUpdate(raw,body,{provider});
  expect(record.validation.ok).toBe(true);
  expect(record.review).toBe(confidence === 'low' ? 'needsReview' : 'ok');
  expect(canPushDigest(record)).toBe(confidence !== 'low');
  const send = vi.fn(async () => 'sent');
  await dispatchCheckedDigest(record,send);
  expect(send).toHaveBeenCalledTimes(confidence === 'low' ? 0 : 1);
});

it('校验不通过保留标题、来源和待核对状态，不保存伪造结论、不推送、不生成对比', async () => {
  const {body,provider,data} = example();
  const before = await extractUpdate({...raw,externalId:'10',publishedAt:'2026-12-23T19:00:00+08:00'},body,{provider});
  data.compensation[0]!.qty = '×9876';
  const record = await extractUpdate(raw,body,{provider,history:[before]});
  expect(record).toMatchObject({title:raw.title,urls:{official:raw.url},review:'needsReview',validation:{ok:false}});
  expect(JSON.stringify(record)).not.toContain('9876');
  expect(record.diff).toBeUndefined();
  const send = vi.fn();
  await dispatchCheckedDigest(record,send);
  expect(send).not.toHaveBeenCalled();
});

it('Provider 异常和结构错误均不会泄露原始响应或误推送', async () => {
  const {body} = example();
  for (const extract of [async () => { throw new Error('sensitive-value'); }, async () => ({token:'sensitive-value'})]) {
    const result = await extractUpdate(raw,body,{provider:{name:'mock',extract}});
    expect(result.review).toBe('needsReview');
    expect(JSON.stringify(result)).not.toContain('sensitive-value');
    expect(canPushDigest(result)).toBe(false);
  }
});

it('传入带有错误 review 的数据也不能绕过低置信度与校验检查', async () => {
  const {body,provider} = example();
  const good = await extractUpdate(raw,body,{provider});
  expect(canPushDigest({...good,extracted:{...good.extracted!,confidence:'low'}})).toBe(false);
  expect(canPushDigest({...good,validation:{ok:false,refs:3,issues:[]}})).toBe(false);
  expect(canPushDigest({...good,bodyStatus:'pending'})).toBe(false);
  expect(canPushDigest({...good,review:'needsReview'})).toBe(false);
});
