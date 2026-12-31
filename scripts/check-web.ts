import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'cheerio';
import { SyntaxValidator } from 'fast-xml-validator';
import { games, GameIdSchema } from '../src/config/games';
import { readSite } from '../src/web/lib/data';
import { pathFor, statusName } from '../src/web/lib/site';

import { siteSuffix } from '../src/push/templates';

const site = readSite();
const base = new URL(site.url).pathname;
const read = (file:string) => readFileSync(join('dist',file),'utf8');
const html = (path:string) => {
  const content = read(path+'index.html');
  const $ = load(content);
  assert.equal($('script[src], link[rel=stylesheet], img, iframe').length,0,path);
  assert.equal($('link[rel=alternate]').attr('href'),base+'rss.xml');
  assert.doesNotMatch(content,/QQBOT_APPSECRET|QQBOT_TOKEN|api\.sgroup\.qq\.com|qyapi\.weixin\.qq\.com/i);
  assert.equal($('dialog#push').length,1);
  $('dialog pre').each((_,node) => {
    const text = $(node).text();
    const suffix = siteSuffix(site.url);
    assert.ok(text.endsWith(suffix));
    assert.doesNotMatch(text.slice(0,text.length-suffix.length),/https?:\/\/|www\.|[*#_\x60~]|\p{Extended_Pictographic}/iu);
    assert.ok([...text].length <= 600);
  });
  return $;
};

const home = html('');
assert.equal(home('.tab').length,4);
assert.equal(home('#feed .card').length,site.entries.length);
assert.equal(home('dialog .msg').length,Math.min(3,site.entries.filter(e => e.status === 'checked').length));
for (const id of GameIdSchema.options) {
  if (site.statuses[id]?.status === 'shapeError') {
    assert.ok(home('.source-alert').text().includes('数据源待修复（'+games[id].name+'）'));
    assert.ok(home('#empty').is('[hidden]'));
  }
}

for (const [i,e] of site.entries.entries()) {
  const card = home('#feed .card').eq(i);
  const path = pathFor(e);
  assert.equal(card.find('h2 a').attr('href'),base+path);
  assert.equal(card.find('.src a').attr('href'),e.official);
  const $ = html(path);
  const detail = $('.detail');
  assert.equal(detail.find('h1').text(),e.title);
  assert.ok(detail.find('.source a').toArray().some(a => $(a).attr('href') === e.official));
  for (const section of [card,detail]) {
    assert.equal(section.attr('data-state'),e.status);
    assert.ok(section.find('.chip-status').text().includes(statusName[e.status]));
  }
  if (e.status !== 'checked') {
    assert.equal(card.find('.tldr,.tag').length,0);
    assert.equal(detail.find('.sec,.quote,.comp,.diff').length,0);
    assert.ok(detail.find('.notice').text().includes(statusName[e.status]));
    continue;
  }
  const f = e.facts!;
  assert.equal(card.find('.tldr li').length,3);
  const headings = ['一句话总结','原文依据','维护时间与补偿'];
  if (f.highlights.length) headings.push('重点内容');
  if (f.events.length || f.maintenance?.start || f.maintenance?.end) headings.push('活动与时间线');
  headings.push('平衡改动');
  if (f.qol.length + f.fixes.length) headings.push('优化与修复');
  if (f.unknowns.length) headings.push('官方未说明');
  if (e.diff) headings.push('与上一版对比');
  assert.deepEqual(detail.find('.sec h2').toArray().map(node => $(node).text()),headings);
  assert.ok(detail.children().last().is('.source'));
  assert.equal(detail.find('.quote p').length,f.quotes.length);
  assert.ok(f.quotes.length > 0 && f.quotes.length <= 3);
  assert.equal(detail.find('.comp-chip').length,f.compensation.length);
  assert.equal(detail.find('.bal tbody tr').length,f.balanceChanges.length);
  assert.equal(detail.find('.diff .dcol').length,e.diff ? 3 : 0);
}

if (site.sample) {
  const demo = html('states/');
  assert.equal(demo('dialog .msg').length,0);
  assert.ok(demo('.source-alert').text().includes('数据源待修复（洛克王国：世界）'));
  for (const state of ['pending','degraded','needsReview'] as const) {
    const nodes = demo('[data-state="'+state+'"]');
    assert.equal(nodes.length,2);
    assert.ok(nodes.text().includes(statusName[state]));
    assert.equal(nodes.find('.sec,.tldr,.quote,.comp,.diff').length,0);
  }
}

const xml = read('rss.xml');
assert.equal(SyntaxValidator.validate(xml),true);
const rss = load(xml,{xml:true});
const items = rss('rss > channel > item');
assert.equal(items.length,Math.min(site.entries.length,30));
items.each((i,node) => {
  const e = site.entries[i]!;
  assert.equal(rss(node).find('link').text(),new URL(pathFor(e),site.url).href);
  assert.equal(rss(node).find('title').text(),'【'+games[e.gameId].name+'】'+e.title);
});
assert.deepEqual(JSON.parse(read('status.json')),site.statuses);
console.log('静态产物检查通过：首页、'+site.entries.length+' 个详情页、状态、推送预览、RSS 和 status.json');
