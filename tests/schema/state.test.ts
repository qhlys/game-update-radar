import { expect, it } from 'vitest';
import { PipelineStateSchema } from '../../src/schema/state';

const state = { firstSeenAt: '2026-12-24T19:00:00+08:00', bodyStatus: 'pending', tries: 0, failCount: 0 };
it('同 ID 不同游戏独立保存，缺省无推送时间', () => {
  const parsed = PipelineStateSchema.parse({ 'rocom:123':state, 'azurlane:123':state });
  expect(Object.keys(parsed)).toHaveLength(2);
  expect(parsed['rocom:123']).not.toHaveProperty('pushedFlashAt');
  expect(parsed['azurlane:123']).not.toHaveProperty('pushedDigestAt');
});
it.each(['18756','other:1','azurlane:','rocom:1:2','rocom:../1'])('拒绝非法键 %s', k => {
  expect(PipelineStateSchema.safeParse({ [k]:state }).success).toBe(false);
});
it('简讯和摘要时间独立校验', () => {
  const r = { ...state, pushedFlashAt: state.firstSeenAt, pushedDigestAt: null };
  expect(PipelineStateSchema.parse({ 'azurlane:18756':r })['azurlane:18756']).toEqual(r);
  expect(PipelineStateSchema.safeParse({ 'azurlane:18756':{ ...r,pushedDigestAt:'bad' } }).success).toBe(false);
});
