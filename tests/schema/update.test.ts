import { expect, it } from 'vitest';
import { UpdateRecordSchema } from '../../src/schema/update';
import { SourceShapeError } from '../../src/adapters/errors';
import { StatusSchema } from '../../src/schema/status';
import { jsonFixture } from '../helpers/fixtures';

const time = '2026-12-14T15:00:00+08:00';
const pending = {
  schemaVersion: 1, gameId: 'azurpromilia', externalId: '920725774150012928',
  title: '12月17日更新维护停机公告', publishedAt: time, updatedAt: time, firstSeenAt: time,
  urls: { official: 'https://azurpromilia.manjuu.com/home/news/detail/920725774150012928' },
  bodyStatus: 'pending', review: 'ok', validation: { ok: false, refs: 0, issues: [] }, tries: 0,
};
const extracted = jsonFixture('azurpromilia/extracted-920725774150012928.json') as object;
const ready = { ...pending, bodyStatus: 'ready', extracted, validation: { ok: true, refs: 5, issues: [] } };
it('保留 18 位字符串 ID', () => {
  expect(UpdateRecordSchema.parse(ready).externalId).toBe('920725774150012928');
});
it.each(['pending', 'degraded'])('%s 无正文且不允许携带抽取结果', bodyStatus => {
  const record = { ...pending, bodyStatus };
  expect(UpdateRecordSchema.safeParse(record).success).toBe(true);
  expect(UpdateRecordSchema.safeParse({ ...record, extracted }).success).toBe(false);
});
it.each([{gameId:'other'}, {externalId:18756}, {publishedAt:'2026-12-14T15:00:00'},
  {tries:-1}, {validation: pending.validation}, {extracted:{...extracted, confidence:'low'}}])
  ('拒绝不安全的记录 %j', patch => {
    expect(UpdateRecordSchema.safeParse({ ...ready, ...patch }).success).toBe(false);
  });
it('抽取失败允许保留待核对记录', () => {
  expect(UpdateRecordSchema.safeParse({ ...pending, bodyStatus:'ready', review:'needsReview' }).success).toBe(true);
});
it('结构变化有独立的异常和状态', () => {
  const err = new SourceShapeError('rocom', 'discover', '缺少列表', 'msg.result');
  expect(err.message).toContain('数据源待修复（洛克王国：世界）');
  expect(StatusSchema.safeParse({ rocom: {
    checkedAt: time, status: 'shapeError', requests: 1, elapsedMs: 55,
  } }).success).toBe(true);
});
