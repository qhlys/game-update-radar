import { DateTime } from 'luxon';
import { z } from 'zod';

export const SHANGHAI = 'Asia/Shanghai';
export const ISODateTimeSchema = z.string()
  .regex(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?\+08:00$/)
  .refine(value => DateTime.fromISO(value, { setZone: true }).isValid, '日期无效');
export type ISODateTime = z.infer<typeof ISODateTimeSchema>;

export function toShanghaiISO(date: DateTime): ISODateTime {
  return ISODateTimeSchema.parse(date.setZone(SHANGHAI).toISO({ suppressMilliseconds: true }));
}

export function parsePublishedAt(text: string): ISODateTime {
  return toShanghaiISO(DateTime.fromFormat(text, 'yyyy-MM-dd HH:mm:ss', { zone: SHANGHAI }));
}
