import { DateTime } from 'luxon';
import { SHANGHAI } from './time';
import type { Extracted } from '../schema/update';

export function titleTime(title: string) {
  const match = title.match(/(?<!\d)(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2})[:：](\d\d)(?![\d:：])/);
  if (!match || Number(match[4]) > 23) return undefined;
  const dt = DateTime.fromObject({
    year:Number(match[1]),month:Number(match[2]),day:Number(match[3]),
    hour:Number(match[4]),minute:Number(match[5]),
  },{zone:SHANGHAI});
  return dt.isValid ? dt.toISO({ suppressMilliseconds:true })! : undefined;
}

export function formatTime(text: string, format = 'MM-dd HH:mm') {
  const time = DateTime.fromISO(text,{zone:SHANGHAI});
  if (!time.isValid) return text;
  return time.toFormat(text.length === 10 ? 'MM-dd' : format);
}

export function timeWindow(start?: string, end?: string) {
  if (!start) return end ? '至 '+formatTime(end) : '';
  if (!end) return formatTime(start)+' 起';
  return formatTime(start) + '–' +
    formatTime(end, start.slice(0,10) === end.slice(0,10) ? 'HH:mm' : 'MM-dd HH:mm');
}

export function compensation(data: Extracted) {
  return data.compensation.map(({name,qty}) => name + (/^[*×]/.test(qty) ? qty.replace(/^\*/,'×') : '×'+qty));
}

