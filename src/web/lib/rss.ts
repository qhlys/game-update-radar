import { games } from '../../config/games';
import { notice, pathFor, sortEntries, type Site } from './site';

function escapeXml(value: string) {
  return value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,'')
    .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'",'&apos;');
}

export function renderRss(site: Site) {
  const items = sortEntries(site.entries).slice(0,30).map(entry => {
    const link = escapeXml(new URL(pathFor(entry),site.url).href);
    const title = '【'+games[entry.gameId].name+'】'+entry.title;
    const description = entry.status === 'checked' ? entry.facts?.tldr.join('\n') : notice[entry.status];
    return [
      '<item>', '<title>'+escapeXml(title)+'</title>', '<link>'+link+'</link>',
      '<guid isPermaLink="true">'+link+'</guid>',
      '<pubDate>'+new Date(entry.publishedAt).toUTCString()+'</pubDate>',
      '<description>'+escapeXml(description ?? '')+'</description>', '</item>',
    ].join('\n');
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>','<rss version="2.0"><channel>',
    '<title>手游更新速报'+(site.sample ? '（离线样本）' : '')+'</title>',
    '<link>'+escapeXml(site.url)+'</link>',
    '<description>三款手游的版本更新、维护时间与补偿</description>',
    '<language>zh-CN</language>', ...items, '</channel></rss>',
  ].join('\n');
}
