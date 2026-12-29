import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { load } from 'cheerio';
import { it, expect } from 'vitest';
import { z } from 'zod';
import { fixture, jsonFixture } from '../helpers/fixtures';
import { ExtractedSchema } from '../../src/schema/update';
import { ISODateTimeSchema, parsePublishedAt } from '../../src/lib/time';

const manifest = z.object({
  files: z.array(z.object({
    path: z.string(),
    kind: z.enum(['response', 'fragment', 'annotation', 'mock']),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    url: z.string().url().optional(),
    capturedAt: ISODateTimeSchema.optional(),
    basedOn: z.string().optional(),
  })),
}).parse(jsonFixture('manifest.json'));

it('所有样本有来源标记，采集响应与人工标注分开', () => {
  const paths = readdirSync('fixtures', { recursive: true, encoding:'utf8', withFileTypes: false })
    .map(path => path.replaceAll('\\','/')).filter(path => path.includes('/')).sort();
  expect(manifest.files.map(f => f.path).sort()).toEqual(paths);
  expect(manifest.files.filter(f => f.kind === 'response')).toHaveLength(14);
  expect(manifest.files.filter(f => f.kind === 'fragment')).toHaveLength(1);
  expect(manifest.files.filter(f => f.kind === 'annotation')).toHaveLength(3);
  expect(manifest.files.filter(f => f.kind === 'mock')).toHaveLength(4);
});

it.each(manifest.files)('字节与格式 $path', file => {
  const body = fixture(file.path);
  expect(createHash('sha256').update(body).digest('hex')).toBe(file.sha256);
  if (file.kind === 'response' || file.kind === 'fragment') {
    expect(file.url).toMatch(/^https:\/\//);
    expect(file.capturedAt).toBeDefined();
  }
  if (file.path.endsWith('.json')) expect(JSON.parse(body)).toBeTruthy();
  if (file.path.endsWith('.js')) expect(body).toMatch(/^\s*var\s+\w+\s*=/);
  if (file.kind === 'fragment') {
    expect(body).toMatch(/^<div class="opus-module-content/);
    expect(body).toMatch(/《洛克王国：世界》<\/span><\/p><\/div>$/);
  } else if (file.path.endsWith('.html')) expect(body).toMatch(/<\/html>\s*$/i);
});

const compact = (s: string) => s.replace(/\s+/gu, ' ').trim();

function sourceText(path: string) {
  if (path.endsWith('.json')) {
    return z.object({ parse: z.object({ wikitext: z.string() }) }).parse(jsonFixture(path)).parse.wikitext;
  }
  const $ = load(fixture(path));
  const scope = path.startsWith('rocom/') ? '.opus-module-content p' : 'body p';
  return $(scope).toArray().map(p => $(p).text()).join('\n');
}

// 针对人工标注的静态回归断言。M3 再对清洗后的 Markdown 运行正式校验。
function facts(value: unknown, prefix: string): [string,string][] {
  if (typeof value === 'string') return [[prefix, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => facts(v, prefix + '[' + i + ']'));
  if (value && typeof value === 'object') return Object.entries(value)
    .flatMap(([k,v]) => facts(v, prefix ? prefix + '.' + k : k));
  return [];
}

it.each(manifest.files.filter(f => f.kind === 'annotation'))('人工标注原文回查 $path', file => {
  const body = compact(sourceText(z.string().parse(file.basedOn)));
  const { quotes, confidence, unknowns, ...values } = ExtractedSchema.parse(jsonFixture(file.path));
  for (const q of quotes) expect(body, q.field).toContain(compact(q.quote));
  for (const [field,value] of facts(values,'')) {
    const evidence = quotes.filter(q => q.field === field).map(q => q.quote).join(' ');
    expect(evidence,field).not.toBe('');
    for (const num of value.match(/\d+/g) ?? []) expect(evidence.match(/\d+/g), field).toContain(num);
  }
});

it('洛克官网 35 条，18985418 是九图公告，专栏 cv54413874 的时间超出 72 小时', () => {
  function readAssignment(name: string) {
    return JSON.parse(fixture('rocom/'+name+'.js').replace(/^\s*var\s+\w+\s*=/,'').replace(/;\s*$/,'')).msg;
  }
  const rows = [...readAssignment('list-page1').result, ...readAssignment('list-page2').result];
  expect(rows).toHaveLength(35);
  const official = rows.find(row => String(row.iNewsId) === '18985418');
  const $ = load(readAssignment('detail-18985418').sContent);
  expect($('img')).toHaveLength(9);
  expect($('body').text().trim()).toBe('');
  const list = JSON.parse(fixture('rocom/bilibili-articles.json')).data.articles;
  const cv = list.find((item: {id:number}) => item.id === 54413874);
  const diff = Date.parse(parsePublishedAt(official.sIdxTime)) - cv.publish_time * 1000;
  expect(Math.abs(diff)).toBeGreaterThan(72 * 3600_000);
  expect(sourceText('rocom/cv54413874.html')).toContain('赛季更替说明');
});

it('碧蓝含置顶概率公示、更新与缺页', () => {
  const items = JSON.parse(fixture('azurlane/list.json')).data;
  expect(items[0].id).toBe(1591);
  expect(items.some((x: {id:number}) => x.id === 18756)).toBe(true);
  expect(JSON.parse(fixture('azurlane/wiki-missingtitle.json')).error.code).toBe('missingtitle');
});

it('蓝原四页 33 条，长 ID 无损，公告未注明观测截止时间', () => {
  const rows = [1,2,3,4].flatMap(i => JSON.parse(fixture('azurpromilia/list-page'+i+'.json')).data.rows);
  expect(new Set(rows.map(row => row.id)).size).toBe(33);
  expect(rows.some(row => row.id === '920725774150012928')).toBe(true);
  expect(JSON.parse(fixture('azurpromilia/list-pagesize20-error.json')).code).toBe(1);
  expect(sourceText('azurpromilia/body-920725774150012928.html')).not.toMatch(/03[:：]59/);
});
