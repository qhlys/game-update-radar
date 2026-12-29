import { DateTime } from 'luxon';
import { ISODateTimeSchema } from '../lib/time';
import { ExtractedSchema, type Extracted, type ValidationResult, type ReviewStatus } from '../schema/update';
import type { ExtractionInput } from '../providers/types';
import { checkInlineDates, normalizeDates } from './dates';

export interface Assessment {
  extracted?: Extracted;
  validation: ValidationResult;
  review: ReviewStatus;
}

type Issue = ValidationResult['issues'][number];

export function rejected(issues: Issue[]): Assessment {
  return { validation:{ ok:false, refs:0, issues }, review:'needsReview' };
}

const compact = (s: string) => s.trim().replace(/\s+/gu,' ');
const tight = (s: string) => s.replace(/\s+/gu,'');
const numbers = (s: string) => s.match(/\p{Nd}+(?:[.．:：]\p{Nd}+)*(?:[%％])?/gu) ?? [];

function facts(value: unknown, root = '', out = new Map<string,string>()) {
  if (typeof value === 'string') out.set(root,value);
  else if (Array.isArray(value)) value.forEach((v,i) => facts(v,root+'['+i+']',out));
  else if (value && typeof value === 'object') {
    for (const [key,child] of Object.entries(value)) {
      if (!root && ['unknowns','confidence','quotes'].includes(key)) continue;
      facts(child,root ? root+'.'+key : key,out);
    }
  }
  return out;
}

// 不允许截取较长数字的一部分充当证据。空白之外不改变引文的任何字符。
function locate(body: string, quote: string) {
  for (let pos = body.indexOf(quote); pos !== -1; pos = body.indexOf(quote,pos+1)) {
    const before = body.slice(Math.max(0,pos-2),pos);
    const after = body.slice(pos+quote.length,pos+quote.length+2);
    if (/^\p{Nd}/u.test(quote) && /\p{Nd}[.:：．]?$/u.test(before)) continue;
    if (/\p{Nd}$/u.test(quote) && /^(?:[.:：．]?\p{Nd}|[%％])/u.test(after)) continue;
    return true;
  }
  return false;
}

// 摘要允许省略周几、连接词和格式标记。其他表格字段要求能在自己的证据中找到原值。
function supported(field: string, value: string, quote: string, body: string) {
  const fact = tight(value);
  const source = tight(quote);
  if (source.includes(fact)) return true;
  if (!field.startsWith('tldr[')) return false;
  const plain = (s: string) => s.replace(/（周[一二三四五六日]）/g,'')
    .replace(/进行一次/g,'进行').replace(/[「」『』，。、；,;]/g,'');
  let summary = plain(fact);
  let evidence = plain(source);
  // 保留人工短摘要使用的栏目名称，但它们不能单独成为结论。
  for (const label of ['维护补偿','改建','维护','全新']) {
    if (body.includes(label) && !evidence.includes(label)) summary = summary.replace(label,'');
  }
  if (summary.length < 2) return false;
  if (evidence.includes(summary)) return true;
  // 时间区间允许省略第二次出现的同一天日期和时区标签，但不能拼接不同区间。
  const interval = /^(\d{1,2}月\d{1,2}日)(\d{1,2}:\d\d)至(\d{1,2}:\d\d)$/.exec(summary);
  if (interval) {
    const [,day,start,end] = interval;
    const range = evidence.replace(/[（(]UTC\+8[）)]/g,'').replace(/[-~～–]/g,'至');
    return range.includes(day!+start+'至'+day+end) || range.includes(summary);
  }
  const parts = summary.split(/(?=为期)/);
  if (parts.length < 2) return false;
  for (const part of parts) {
    const i = evidence.indexOf(part);
    if (i < 0) return false;
    evidence = evidence.slice(i+part.length);
  }
  return true;
}

function fillUnknowns(data: Extracted) {
  const labels = new Set(data.unknowns.map(compact));
  const missing = (value: unknown, name: string) => { if (!value) labels.add(name); };
  const m = data.maintenance;
  missing(data.version,'版本号');
  missing(m?.start,'维护开始时间');
  if (!labels.has('更新结束时间')) missing(m?.end,'维护结束时间');
  missing(m?.durationText,'维护时长');
  missing(m?.kind,'维护类型');
  missing(m?.regions?.length,'涉及区服');
  missing(data.compensation.length,'维护补偿');
  for (const event of data.events) {
    const subject = '「'+event.name+'」';
    missing(event.start,subject+'开始时间');
    missing(event.end,subject+'截止时间');
    missing(event.rewards,subject+'奖励');
  }
  for (const change of data.balanceChanges) {
    missing(change.before,change.target+'调整前数值');
    missing(change.after,change.target+'调整后数值');
  }
  data.unknowns = [...labels];
}

export function validateExtraction(input: ExtractionInput, value: unknown): Assessment {
  const parsed = ExtractedSchema.safeParse(value);
  if (!parsed.success) {
    return rejected(parsed.error.issues.map(issue => ({
      field: issue.path.join('.') || 'root', reason:'抽取结构不符：'+issue.code,
    })));
  }
  if (!ISODateTimeSchema.safeParse(input.publishedAt).success) {
    return rejected([{field:'publishedAt',reason:'发布时间必须带 +08:00'}]);
  }
  const published = DateTime.fromISO(input.publishedAt,{setZone:true});
  const data = parsed.data;
  const body = compact(input.markdown);
  const bodyNumbers = new Set(numbers(body));
  const fields = facts(data);
  const issues: Issue[] = [];
  const report = (field: string, reason: string) => { issues.push({field,reason}); };
  const evidence = new Map<string,string[]>();
  for (const q of data.quotes) {
    const quote = compact(q.quote);
    if (!fields.has(q.field)) {
      report('quotes','引用未指向实际事实字段');
      continue;
    }
    if (!locate(body,quote)) {
      report(q.field,'引用无法在正文逐字定位或截断了数字');
      continue;
    }
    const list = evidence.get(q.field) ?? [];
    if (!list.includes(quote)) list.push(quote);
    evidence.set(q.field,list);
  }

  const verified = new Set<string>();
  for (const [field,text] of fields) {
    const quotes = evidence.get(field) ?? [];
    if (!quotes.length) {
      report(field,'缺少有效原文引用');
      continue;
    }
    const required = numbers(text);
    const valid = quotes.some(q => {
      const tokens = new Set(numbers(q));
      return required.every(n => bodyNumbers.has(n) && tokens.has(n)) && supported(field,text,q,body);
    });
    if (!valid) report(field,'事实或完整数字与该字段引用不符');
    else verified.add(field);
    if (!/\.(?:start|end)$/.test(field) && !checkInlineDates(text,published)) {
      report(field,'正文结论含无效或越界日期时间');
    }
  }

  // 同段补偿中即便两个数都存在，也不能交换物品对应的数量。
  data.compensation.forEach(({name,qty},i) => {
    const field = 'compensation['+i+'].qty';
    const key = (s: string) => tight(s).replace(/[：:×*]/g,'');
    if (!(evidence.get(field) ?? []).some(q => key(q).includes(key(name+qty)))) {
      report(field,'引用中物品与数量未对应');
    }
  });
  data.unknowns.forEach((text,i) => {
    if (numbers(text).some(n => !bodyNumbers.has(n)) || /[:：]\d{2}/.test(text)) {
      report('unknowns['+i+']','未说明字段不能夹带新数字或时间');
    }
  });
  normalizeDates(data,published,report,body);
  fillUnknowns(data);
  const ok = issues.length === 0;
  return {
    extracted:data,
    validation:{ok,refs:verified.size,issues},
    review:ok && data.confidence !== 'low' ? 'ok' : 'needsReview',
  };
}
