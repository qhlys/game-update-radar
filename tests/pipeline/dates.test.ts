import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { validateExtraction } from '../../src/pipeline/validate';
import { example } from '../helpers/extraction';

function dates(start: string, end?: string) {
  const {input,data} = example();
  const line = '冬季活动 '+start+(end ? ' 至 '+end : '');
  input.markdown += '\n'+line;
  data.events.push({name:'冬季活动',start,end});
  for (const field of end ? ['name','start','end'] : ['name','start']) {
    data.quotes.push({field:'events[0].'+field,quote:line});
  }
  return validateExtraction(input,data);
}
it('缺年时以发布年为基准，十二月跨一月只给结束年加一，03:59 和 04:00 不取整', () => {
  const result = dates('12月31日 04:00','01-05 03:59');
  expect(result.validation.issues).toEqual([]);
  expect(result.extracted?.events[0]).toMatchObject({
    start:'2026-12-31T04:00:00+08:00',end:'2027-01-05T03:59:00+08:00',
  });
  expect(result.extracted?.quotes.at(-1)?.quote).toContain('01-05 03:59');
});

it('只写日时不创造午夜时间', () => {
  const result = dates('12月31日','1月5日');
  expect(result.extracted?.events[0]).toMatchObject({start:'2026-12-31',end:'2027-01-05'});
});

it('不得抹去原文中明确写出的年份再按发布年补全', () => {
  const {input,data} = example();
  input.markdown += '\n活动时间 2025年12月25日 04:00';
  data.events.push({name:'活动',start:'12月25日 04:00'});
  data.quotes.push({field:'events[0].name',quote:'活动时间'},
    {field:'events[0].start',quote:'12月25日 04:00'});
  const result = validateExtraction(input,data);
  expect(result.review).toBe('needsReview');
  expect(result.validation.issues[0]?.reason).toContain('年份');
});

it.each([[-31,false],[-30,true],[180,true],[181,false]] as const)('按发布日检查第 %i 天', (days,ok) => {
  const day = DateTime.fromISO(example().input.publishedAt,{setZone:true}).plus({days}).toISODate();
  expect(dates(day+(days < 0 ? ' 00:00' : ' 23:59')).validation.ok).toBe(ok);
});

it.each(['12月31日 24:00','12月30日 10:60','13月01日 03:59','2026年02月29日 01:00',
  '2027年08月01日 02:00','04:00','2026-12-31T00:00:00Z','12月32日'])
  ('非法、越界或不能确定日期的输入标记待核对 %s', value => {
    expect(dates(value).review).toBe('needsReview');
  });

it('显式年份不能强行跨年，也不能擅自将逆序的时间解释为次日', () => {
  expect(dates('2026年12月31日 03:59','2026年1月5日 04:00').review).toBe('needsReview');
  expect(dates('12月24日 16:00','10:00').review).toBe('needsReview');
});

it('时分虽出现于其他字段，缺少同日区间证据仍不采信', () => {
  const {input,data} = example();
  input.markdown = input.markdown.replace('10:00~16:00','10:00 开始，次日16:00');
  data.quotes[3]!.quote = '12月24日10:00';
  data.quotes[4]!.quote = '次日16:00';
  expect(validateExtraction(input,data).review).toBe('needsReview');
});

it.each(['2030年1月1日开启','12月31日 25:00 结束'])('逐字引文里的异常摘要日期也会被拦截 %s', line => {
  const {input,data} = example();
  input.markdown += '\n'+line;
  data.tldr[2] = data.quotes[2]!.quote = line;
  expect(validateExtraction(input,data).review).toBe('needsReview');
});

it('数字相同但时分拼接错误不可通过', () => {
  const {input,data} = example();
  input.markdown += '\n04:00 至 03:59';
  data.tldr[1] = '04:59';
  data.quotes[1]!.quote = '04:00 至 03:59';
  expect(validateExtraction(input,data).review).toBe('needsReview');
});
