import { expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { ISODateTimeSchema, parsePublishedAt, toShanghaiISO } from '../../src/lib/time';

it('本地字符串按上海时区解释', () => {
  expect(parsePublishedAt('2026-12-24 19:00:00')).toBe('2026-12-24T19:00:00+08:00');
  expect(toShanghaiISO(DateTime.fromMillis(1797231600000))).toBe('2026-12-14T15:00:00+08:00');
});
it.each(['03:59','04:00'])('原样保留 %s', hm => {
  expect(parsePublishedAt('2027-01-05 '+hm+':00')).toBe('2027-01-05T'+hm+':00+08:00');
});
it.each(['2026-12-24T19:00:00Z','2026-02-29T03:59:00+08:00','2026-12-24T24:00:00+08:00'])
  ('拒绝错误日期或时区 %s', value => expect(ISODateTimeSchema.safeParse(value).success).toBe(false));
