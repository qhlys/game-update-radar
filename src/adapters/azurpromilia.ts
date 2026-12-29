import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { createSourceReader, DESKTOP_UA, requestText } from '../lib/http';
import { loadArticle, paragraphs } from '../lib/markdown';
import { bodyData, bodyFetcher, parseBodyJson, pending } from './body';
import { toShanghaiISO } from '../lib/time';
import { discoverPages, parseJson, title, validateList } from './discovery';
import type { DiscoveryOptions } from './discovery';
import { SourceShapeError } from './errors';
import type { RawAnnouncement, SourceAdapter } from './types';

const GAME = 'azurpromilia';
const API = 'https://api-grp.manjuu.com/announce/web/announcement/';
const LIST = API + 'pagelist';
const OFFICIAL = 'https://azurpromilia.manjuu.com/home/news/detail/';
const PAGE_SIZE = 10;
const UPDATE = /更新维护|停机维护|更新公告|维护公告/;
const EXCLUDE = /概率公示|外挂|违规|排查指南|常见问题|FAQ|观测「|定档|预下载|上线|开启|说明/;

const id = z.string().regex(/^\d{18}$/);
const timestampMs = z.number().int().min(1_000_000_000_000).max(9_999_999_999_999);
const schema = z.object({
  code: z.literal(0),
  data: z.object({
    pageNum: z.number().int().positive(),
    pageSize: z.literal(PAGE_SIZE),
    total: z.number().int().nonnegative().safe(),
    rows: z.array(z.object({
      id,
      title,
      type: z.literal('notice'),
      startTime: timestampMs,
    })).max(PAGE_SIZE),
  }),
});

export function signedHeaders(params: Record<string, string | number>, now = Date.now()) {
  const timestamp = String(Math.ceil(now));
  const qs = Object.keys(params).sort().map(k => k + '=' + params[k]).join('&');
  const sign = createHash('md5').update(timestamp + qs).digest('hex');
  return {
    qs,
    headers: {
      sign, timestamp, 'sdk-version': '2.4.1', lang: 'zh',
      Referer: 'https://azurpromilia.manjuu.com/', 'User-Agent': DESKTOP_UA,
    },
  };
}

export function parsePromiliaList(text: string, page = 1) {
  const { data } = validateList(GAME, schema, parseJson(GAME, text));
  const pages = Math.ceil(data.total / data.pageSize);
  if (data.pageNum !== page || data.rows.length > data.total ||
      (data.total > 0 && (!data.rows.length || page > pages))) {
    throw new SourceShapeError(GAME, 'discover', '分页字段与结果不一致', 'data.rows');
  }
  const items = data.rows
    .filter(item => UPDATE.test(item.title) && !EXCLUDE.test(item.title))
    .map((item): RawAnnouncement => ({
      gameId: GAME, externalId: item.id, title: item.title,
      publishedAt: toShanghaiISO(DateTime.fromMillis(item.startTime)),
      url: OFFICIAL + item.id,
    }));
  return { items, pages, total: data.total, received: data.rows.length };
}

const detail = z.object({
  type: z.literal('notice'), title, startTime: timestampMs,
  contentUrl: z.string().url().refine(value => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.endsWith('.manjuu.com')
      && !url.port && !url.username && !url.password;
  }, '正文地址不是官方 HTTPS 地址'),
});

export function cleanPromiliaBody(html: string) {
  const markdown = paragraphs(loadArticle(html), 'body');
  if (!markdown || !/✦[^✦\n]+✦/.test(markdown)) {
    throw new SourceShapeError(GAME, 'fetchBody', '未找到公告段落与小节标题', 'contentUrl');
  }
  return markdown;
}

export function createAzurpromiliaAdapter(
  options: DiscoveryOptions & { pageSize?: number } = {},
): SourceAdapter {
  return {
    gameId: GAME,
    async discover() {
      const read = createSourceReader(options.fetch);
      let pageSize = options.pageSize ?? PAGE_SIZE;
      return discoverPages(GAME, options.scope, async page => {
        const text = await read(() => {
          const { headers, qs } = signedHeaders({ page, pageSize, type: 'notice' }, options.now?.());
          return { url: LIST + '?' + qs, headers };
        }, body => {
          // 只有超限请求的 code=1 能判为限页。正常请求的业务错误不能吞掉。
          if (pageSize <= PAGE_SIZE ||
              !z.object({ code: z.literal(1) }).safeParse(parseJson(GAME, body)).success) return false;
          (options.warn ?? console.warn)('蓝色星原 pageSize 超限，退回 pageSize=10');
          pageSize = PAGE_SIZE;
          return true;
        });
        return parsePromiliaList(text, page);
      });
    },
    fetchBody: bodyFetcher(GAME, async raw => {
      bodyData(GAME, id, raw.externalId);
      const { qs, headers } = signedHeaders({ id: raw.externalId }, options.now?.());
      const value = parseBodyJson(GAME, await requestText({ url: API + 'getdetail?' + qs, headers }, options.fetch));
      const { code } = bodyData(GAME, z.object({ code: z.number().int() }), value);
      if (code !== 0) return pending('蓝原公告详情暂不可用，错误码 ' + code);
      const { data } = bodyData(GAME, z.object({ data: detail }), value);
      const html = await requestText({ url: data.contentUrl, redirect: 'error' }, options.fetch);
      return {
        status: 'ready', markdown: cleanPromiliaBody(html),
        sourceUrl: data.contentUrl, sourceName: 'manjuu 官方公告',
      };
    }),
  };
}

export const azurpromilia = createAzurpromiliaAdapter();
