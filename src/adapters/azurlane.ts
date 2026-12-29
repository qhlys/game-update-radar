import { DateTime } from 'luxon';
import { z } from 'zod';
import { createSourceReader, requestText } from '../lib/http';
import { cleanWikitext } from '../lib/wikitext';
import { bodyData, bodyFetcher, parseBodyJson, pending } from './body';
import { SHANGHAI, toShanghaiISO } from '../lib/time';
import { SourceShapeError } from './errors';
import { parseJson, publication, title, validateList } from './discovery';
import type { DiscoveryOptions } from './discovery';
import type { RawAnnouncement, SourceAdapter } from './types';

const GAME = 'azurlane';
const WIKI = 'https://wiki.biligame.com/blhx/';
const OFFICIAL = 'https://www.biligame.com/detail/?id=97';
const LIST = 'https://api.biligame.com/news/list_by_game?gameBaseId=97&positionId=2&pageNum=1&pageSize=12';
const UPDATE = /^\d{4}维护公告（(\d{4})年(\d{1,2})月(\d{1,2})日(\d{1,2}):(\d{2})）$/;
const EXCLUDE = /概率公示|违规|周边|活动|抽奖/;
const POSSIBLE_UPDATE = /维护|港区改建|更新公告/;

const row = z.object({
  id: z.number().int().positive().safe(),
  typeId: z.string().min(1),
  title,
  createTime: publication.optional(),
  ctime: publication.optional(),
}).transform((item, ctx) => {
  const publishedAt = item.createTime ?? item.ctime;
  if (!publishedAt) {
    ctx.addIssue({ code: 'custom', path: ['createTime'], message: '缺少 createTime 和 ctime' });
    return z.NEVER;
  }
  return { ...item, publishedAt };
});
const schema = z.object({ code: z.literal(0), data: z.array(row) });

function maintenanceStart(match: RegExpExecArray, stage: 'discover' | 'fetchBody') {
  const [, year, month, day, hour, minute] = match;
  const start = DateTime.fromObject({
    year: Number(year), month: Number(month), day: Number(day),
    hour: Number(hour), minute: Number(minute),
  }, { zone: SHANGHAI });
  if (!start.isValid || Number(hour) > 23) {
    throw new SourceShapeError(GAME, stage, '维护时间无效 ' + match[0], 'data.title');
  }
  return start;
}

export function parseAzurlaneList(text: string, warn = console.warn): RawAnnouncement[] {
  const { data } = validateList(GAME, schema, parseJson(GAME, text));
  data.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const items: RawAnnouncement[] = [];
  const drift: string[] = [];
  for (const item of data) {
    if (item.typeId !== '1' || EXCLUDE.test(item.title)) continue;
    const match = UPDATE.exec(item.title);
    if (!match) {
      if (POSSIBLE_UPDATE.test(item.title)) {
        drift.push(item.title);
        warn('碧蓝航线维护标题格式变化 ' + item.title);
      }
      continue;
    }
    const start = maintenanceStart(match, 'discover');
    items.push({
      gameId: GAME, externalId: String(item.id), title: item.title,
      publishedAt: item.publishedAt, url: OFFICIAL,
      extra: { maintenanceStart: toShanghaiISO(start) },
    });
  }
  if (!items.length && drift.length) {
    throw new SourceShapeError(GAME, 'discover', '维护标题全部失配 ' + drift.join(' / '), 'data.title');
  }
  return items;
}

const wikiPage = z.object({
  parse: z.object({ title: z.string().optional(), wikitext: z.string() }),
});

export function createAzurlaneAdapter(options: DiscoveryOptions = {}): SourceAdapter {
  return {
    gameId: GAME,
    async discover() {
      const read = createSourceReader(options.fetch);
      const text = await read(() => ({ url: LIST, headers: { Referer: OFFICIAL } }));
      return parseAzurlaneList(text, options.warn);
    },
    fetchBody: bodyFetcher(GAME, async raw => {
      const match = UPDATE.exec(raw.title);
      if (!match) throw new SourceShapeError(GAME, 'fetchBody', '无法从标题定位 WIKI 页', 'title');
      const name = maintenanceStart(match, 'fetchBody').toFormat('yyyy年M月d日H:mm港区改建');
      const encoded = encodeURIComponent(name);
      const url = WIKI + 'api.php?action=parse&page=' + encoded + '&prop=wikitext&format=json&formatversion=2';
      const value = parseBodyJson(GAME, await requestText({ url }, options.fetch));
      if (z.object({ error: z.object({ code: z.literal('missingtitle') }) }).safeParse(value).success) {
        return pending('碧蓝航线 WIKI 尚未同步该页');
      }
      const { parse } = bodyData(GAME, wikiPage, value);
      if (parse.title !== undefined && parse.title !== name) {
        throw new SourceShapeError(GAME, 'fetchBody', 'WIKI 返回的页面与公告不符', 'parse.title');
      }
      let markdown: string;
      try {
        markdown = cleanWikitext(parse.wikitext);
      } catch {
        throw new SourceShapeError(GAME, 'fetchBody', '无法解析 WIKI 模板', 'parse.wikitext');
      }
      if (!markdown) throw new SourceShapeError(GAME, 'fetchBody', 'WIKI 正文为空', 'parse.wikitext');
      return {
        status: 'ready', markdown, sourceUrl: WIKI + encoded,
        sourceName: '碧蓝航线WIKI（碧蓝海事局）',
      };
    }),
  };
}

export const azurlane = createAzurlaneAdapter();
