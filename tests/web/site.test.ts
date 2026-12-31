import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { XMLParser } from 'fast-xml-parser';
import { SyntaxValidator } from 'fast-xml-validator';
import { runFixtures } from '../../scripts/fixture-run';
import { loadWebData } from '../../scripts/web-data';
import { webSamples } from '../../scripts/web-samples';
import { writeJsonIfChanged } from '../../src/lib/files';
import { previewMessage } from '../../src/web/lib/preview';
import { renderRss } from '../../src/web/lib/rss';
import { formatTime, notice, pathFor, projectRecord, siteUrl, timeWindow } from '../../src/web/lib/site';
import { tempData } from '../helpers/temp-data';

const base = siteUrl('https://example.invalid/report');
const site = await webSamples(base);
const {azurlane: record} = await runFixtures();
const az = site.entries.find(e => e.gameId === 'azurlane')!;
const ap = site.entries.find(e => e.gameId === 'azurpromilia')!;

describe('M4 真实样本与页面数据', () => {
  it('按发布时间倒序，超窗专栏不关联官方 ID', () => {
    expect(site.entries.map(e => [e.externalId,e.status])).toEqual([
      ['18985418','pending'],['18756','checked'],['920725774150012928','checked'],
    ]);
    expect(site.entries[0]?.facts).toBeUndefined();
    expect(JSON.stringify(site)).not.toContain('cv54413874');
    expect(pathFor(ap)).toBe('g/azurpromilia/920725774150012928/');
  });

  it('展示三段可回查引文，不公开整篇正文或内部校验信息', () => {
    const facts = az.facts!;
    expect(facts.quotes).toHaveLength(3);
    for (const q of facts.quotes) expect(record.body!.markdown).toContain(q.quote);
    expect(az.refs).toBeGreaterThan(3);
    expect(facts.fixes.length).toBeGreaterThan(0);
    expect(ap.facts?.unknowns).toContain('「胧月绮影」截止时间');
    expect(JSON.stringify(site)).not.toMatch(/"markdown"|"validation"|"issues"/);
  });

  it.each(['pending','degraded','needsReview','low','invalid'] as const)(
    '状态 %s 不得泄露摘要、补偿、正文、差异或推送内容', state => {
      const entry = projectRecord({
        ...record,
        bodyStatus:state === 'pending' || state === 'degraded' ? state : 'ready',
        review:state === 'needsReview' ? state : 'ok',
        validation:{...record.validation,ok:state !== 'invalid'},
        extracted:{...record.extracted!,confidence:state === 'low' ? 'low' : 'high'},
        diff:{against:'1',added:['不应公开'],changed:[],removed:[]},
      });
      expect(entry.status).toBe(['invalid','low'].includes(state) ? 'needsReview' : state);
      expect(entry.titleStart).toBe('2026-12-24T10:00:00+08:00');
      expect(entry.official).toBe(record.urls.official);
      for (const key of ['facts','diff','source','refs']) expect(entry).not.toHaveProperty(key);
      expect(previewMessage(entry)).toBe('');
      const xml = renderRss({...site,entries:[entry]});
      expect(xml).toContain(notice[entry.status]);
      expect(xml).not.toMatch(/石油|约克城|不应公开/);
    });

  it('缺年、无效日期或缺开始时间不推测日期', () => {
    for (const title of ['12月24日10:00维护','2026年2月29日10:00','2026年1月1日24:00','版本更新']) {
      expect(projectRecord({...record,title,review:'needsReview'}).titleStart).toBeUndefined();
    }
    expect(formatTime('2026-12-17')).toBe('12-17');
    expect(timeWindow('2026-12-17T16:00:00+08:00','2026-12-18T00:00:00+08:00'))
      .toBe('12-17 16:00–12-18 00:00');
    expect(timeWindow(undefined, '2026-12-17')).toBe('至 12-17');
  });

  it('空库保留异常状态，导入真实记录并校验文件与 ID', async () => {
    const root = await tempData();
    const statuses = {rocom:{...site.statuses.rocom!,status:'shapeError'}};
    await writeJsonIfChanged(join(root,'status.json'),statuses);
    expect(await loadWebData(root,base)).toEqual({sample:false,entries:[],statuses,url:base});
    const dir = join(root,'games','azurlane');
    await writeJsonIfChanged(join(dir,record.externalId+'.json'),record);
    expect((await loadWebData(root,base)).entries).toEqual([projectRecord(record)]);
    await writeJsonIfChanged(join(dir,'1.json'),record);
    await expect(loadWebData(root,base)).rejects.toThrow('路径与记录标识不符');
  });
});

describe('QQ 纯文本预览', () => {
  it('保留原文时间范围和补偿数量', () => {
    const msg = previewMessage(az);
    expect(msg).toContain('【碧蓝航线】12/24 维护公告\n维护 12/24 10:00–16:00（6小时），补偿 石油×2000 · 物资×4000');
    expect(msg).toContain('12月24日10:00–16:00');
    expect(previewMessage(ap)).toContain('维护补偿秘虹晶×300');
    expect(msg.endsWith('速报站已更新。')).toBe(true);
    expect(previewMessage(az,'https://site.example/radar')).toMatch(/手游更新速报\nhttps:\/\/site\.example\/radar\/$/);
  });

  it('清除链接、表情与格式字符，限制标题与摘要长度', () => {
    const entry = structuredClone(az);
    entry.facts!.tldr = ['**标题** [原文](https://example.org) 🌲','查看 www.example.org','事'.repeat(50),'第四条'];
    const text = previewMessage(entry);
    expect(text).not.toMatch(/example|https|第四条|[*#_~🌲]/u);
    expect(text).toContain('3. '+'事'.repeat(39)+'…');
    expect(text.split('\n')[0]!.length).toBeLessThanOrEqual(20);
    expect(text.length).toBeLessThanOrEqual(600);
  });
});

describe('RSS 静态订阅', () => {
  it('XML 合法且详情绝对地址保留 Pages 子目录', () => {
    const xml = renderRss(site);
    expect(SyntaxValidator.validate(xml)).toBe(true);
    const items = new XMLParser().parse(xml).rss.channel.item;
    expect(items[1]).toMatchObject({
      title:'【碧蓝航线】'+az.title, description:az.facts!.tldr.join('\n'),
      link:base+pathFor(az),guid:base+pathFor(az),
    });
    expect(items[0].description).toBe(notice.pending);
    expect(items).toHaveLength(3);
  });

  it('转义特殊字符并去除 XML 非法控制符，按时间取最近 30 条', () => {
    const entries = Array.from({length:32},(_,i) => ({...az,externalId:String(i),
      title:'<&>"\u0000',publishedAt:new Date(1700000000000+i*1000).toISOString()}));
    const xml = renderRss({...site,entries});
    expect(SyntaxValidator.validate(xml)).toBe(true);
    expect(xml).toContain('&lt;&amp;&gt;&quot;');
    expect(xml).not.toContain('\u0000');
    const items = new XMLParser().parse(xml).rss.channel.item;
    expect(items).toHaveLength(30);
    expect(items[0].link).toBe(base+'g/azurlane/31/');
    expect(items[29].link).toBe(base+'g/azurlane/2/');
  });

  it('拒绝带凭证、查询或非 HTTP 地址', () => {
    for (const url of ['ftp://example.org','https://user@example.org','https://example.org/?key=1']) {
      expect(() => siteUrl(url)).toThrow('SITE_URL');
    }
  });
});
