import { DateTime } from 'luxon';
import { SHANGHAI, toShanghaiISO } from '../lib/time';
import type { Extracted } from '../schema/update';

type Report = (field: string, reason: string) => void;
type Range = { start?: string; end?: string };
type Point = { date: DateTime; hasClock: boolean; text: string };
const DAY = /(?:(\d{4})(?:年|[-/.]))?(\d{1,2})(?:月|[-/.])(\d{1,2})日?/;
const CLOCK = /(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?/;
const absolute = new RegExp('^' + DAY.source + '(?:[ T]*' + CLOCK.source + ')?$');
const clockOnly = new RegExp('^' + CLOCK.source + '$');
const embedded = new RegExp('(?<![0-9.])' + DAY.source.replace('月|[-/.]', '月|[-/]') +
  '(?![0-9.])', 'g');

function yearOf(explicit: string | undefined, month: number, published: DateTime, start?: DateTime) {
  if (explicit) return Number(explicit);
  if (month === 1 && start?.month === 12) return start.year + 1;
  return published.year;
}

function inWindow(date: DateTime, publication: DateTime) {
  const day = publication.startOf('day');
  return date >= day.minus({days:30}) && date < day.plus({days:181});
}

// 自由文本也检查明确出现的日期和时钟，保留原文，不把小数或普通数量当成日期。
export function checkInlineDates(value: string, published: DateTime): boolean {
  for (const match of value.matchAll(/(?<![\d:：])(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?(?!\d)/g)) {
    if (+match[1]! > 23 || +match[2]! > 59 || Number(match[3] ?? 0) > 59) return false;
  }
  let previous: DateTime | undefined;
  for (const match of value.matchAll(embedded)) {
    const month = Number(match[2]);
    const year = yearOf(match[1], month, published, previous);
    const date = DateTime.fromObject({ year, month, day:Number(match[3]) }, { zone:SHANGHAI });
    if (!date.isValid || !inWindow(date,published)) return false;
    previous = date;
  }
  return true;
}

function parsePoint(raw: string, published: DateTime, start?: Point): Point | undefined {
  const source = raw.trim().replace(/\s*(?:[（(]UTC\+0?8(?::00)?[）)]|\+08:00)$/i,'').trim();
  const date = absolute.exec(source);
  const clock = clockOnly.exec(source);
  if (!date && !(clock && start)) return;
  const month = date ? Number(date[2]) : start!.date.month;
  const year = date ? yearOf(date[1], month, published, start?.date) : start!.date.year;
  const day = date ? Number(date[3]) : start!.date.day;
  const [h,m,s] = date ? date.slice(4) : clock!.slice(1);
  if (Number(h) > 23) return;
  const parsed = DateTime.fromObject({
    year,month,day,hour:Number(h ?? 0),minute:Number(m ?? 0),second:Number(s ?? 0),
  }, {zone:SHANGHAI});
  if (!parsed.isValid || !inWindow(parsed,published)) return;
  // 日期精度保持为天，绝不将缺失的钟点展示为午夜。
  return {date:parsed,hasClock:h !== undefined,text:h ? toShanghaiISO(parsed) : parsed.toISODate()!};
}

export function normalizeDates(data: Extracted, published: DateTime, report: Report, body: string) {
  function checkYear(raw: string, point: Point, field: string) {
    if (!/^\d{1,2}(?:月|[-/.])\d{1,2}/.test(raw.trim())) return;
    // 不能截去原文中不同的显式年份，再按发布年份重建日期。
    const text = body.replace(/\s+/g,'');
    const part = raw.replace(/\s+/g,'');
    for (let pos = text.indexOf(part); pos >= 0; pos = text.indexOf(part,pos+1)) {
      const year = /(\d{4})(?:年|[-/.])$/.exec(text.slice(0,pos));
      if (!year || Number(year[1]) === point.date.year) return;
    }
    report(field,'原文明确写出的年份与解析结果不一致');
  }
  function normalizeRange(range: Range, path: string) {
    const rawStart = range.start;
    const rawEnd = range.end;
    const start = rawStart ? parsePoint(rawStart,published) : undefined;
    const end = rawEnd ? parsePoint(rawEnd,published,start) : undefined;
    const problem = '时间无效、日期不明确或超出发布日前 30 天至后 180 天';
    if (rawStart && !start) report(path+'.start',problem);
    if (rawEnd && !end) report(path+'.end',problem);
    if (start && end) {
      if (rawEnd && clockOnly.test(rawEnd.trim())) {
        const compact = (s: string) => s.replace(/\s+/g,'').replace(/[（(]UTC\+8[）)]/g,'');
        const sameDay = ['-','~','～','至','–','—'].some(separator =>
          compact(body).includes(compact(rawStart!)+separator+compact(rawEnd)));
        if (!sameDay) report(path+'.end','缺少能确认同日的原文时间区间');
      }
      const reversed = start.hasClock && end.hasClock
        ? end.date < start.date
        : end.date.startOf('day') < start.date.startOf('day');
      if (reversed) report(path+'.end','结束时间早于开始时间');
    }
    if (start && rawStart) {
      checkYear(rawStart,start,path+'.start');
      range.start = start.text;
    }
    if (end && rawEnd) {
      checkYear(rawEnd,end,path+'.end');
      range.end = end.text;
    }
  }
  if (data.maintenance) normalizeRange(data.maintenance,'maintenance');
  data.events.forEach((event,i) => normalizeRange(event,'events['+i+']'));
}
