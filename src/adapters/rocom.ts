import { z } from 'zod';
import { createSourceReader, requestText } from '../lib/http';
import { loadArticle } from '../lib/markdown';
import { bodyData, bodyFetcher, parseBodyJson, pending } from './body';
import { createBiliReader, type RocomOptions } from './rocom-bilibili';
import { discoverPages, parseJson, publication, title, validateList } from './discovery';
import { SourceShapeError } from './errors';
import type { RawAnnouncement, SourceAdapter } from './types';

const GAME = 'rocom';
const PAGE_SIZE = 20;
const LIST = 'https://apps.game.qq.com/wmp/v3.1/';
const OFFICIAL = 'https://rocom.qq.com/main/sub/detail.html?newsid=';
const UPDATE = /版本更新公告|停机维护公告|停服维护公告|更新维护公告/;
const EXCLUDE = /违规|处罚|开奖公示|旗舰店|周边|FAQ|快报|课程表/;
const ASSIGNMENT = /^\s*var\s+\w+\s*=\s*/;

const schema = z.object({
  status: z.literal(0),
  msg: z.object({
    total: z.number().int().nonnegative().safe(),
    totalpage: z.number().int().nonnegative().safe(),
    page: z.number().int().positive().optional(),
    pagesize: z.literal(PAGE_SIZE).optional(),
    result: z.array(z.object({
      iNewsId: z.string().regex(/^\d+$/),
      sTitle: title,
      sIdxTime: publication,
    })).max(PAGE_SIZE),
  }),
});

export function parseRocomList(text: string, page = 1) {
  if (!ASSIGNMENT.test(text)) {
    throw new SourceShapeError(GAME, 'discover', '缺少列表 JS 赋值前缀');
  }
  const payload = text.replace(ASSIGNMENT, '').replace(/;\s*$/, '');
  const { msg } = validateList(GAME, schema, parseJson(GAME, payload));
  const expected = Math.ceil(msg.total / PAGE_SIZE);
  if (msg.totalpage !== expected && !(msg.total === 0 && msg.totalpage === 1)) {
    throw new SourceShapeError(GAME, 'discover', '总页数与公告总数不一致', 'msg.totalpage');
  }
  if ((msg.page !== undefined && msg.page !== page) ||
      (msg.total > 0 && (!msg.result.length || page > msg.totalpage)) ||
      msg.result.length > msg.total) {
    throw new SourceShapeError(GAME, 'discover', '分页字段与结果不一致', 'msg.result');
  }
  const items = msg.result
    .filter(item => UPDATE.test(item.sTitle) && !EXCLUDE.test(item.sTitle))
    .map((item): RawAnnouncement => ({
      gameId: GAME, externalId: item.iNewsId, title: item.sTitle,
      publishedAt: item.sIdxTime, url: OFFICIAL + item.iNewsId,
    }));
  return { items, pages: msg.totalpage, total: msg.total, received: msg.result.length };
}

const detail = z.object({
  status: z.literal(0),
  msg: z.object({
    iNewsId: z.string().regex(/^\d+$/).optional(),
    sTitle: title, sIdxTime: publication, sContent: z.string(),
    sAuthor: z.string().optional(), sCoverList: z.array(z.unknown()).optional(),
  }),
});

export function inspectRocomDetail(text: string) {
  if (!ASSIGNMENT.test(text)) {
    throw new SourceShapeError(GAME, 'fetchBody', '缺少官网详情 JS 赋值前缀');
  }
  const payload = text.replace(ASSIGNMENT, '').replace(/;\s*$/, '');
  const { msg } = bodyData(GAME, detail, parseBodyJson(GAME, payload));
  const $ = loadArticle(msg.sContent);
  const imageCount = $('img').length;
  const textLength = $('body').text().trim().length;
  return {
    externalId: msg.iNewsId, title: msg.sTitle, publishedAt: msg.sIdxTime,
    imageCount, textLength, imageOnly: imageCount > 0 && textLength === 0,
  };
}

export function createRocomAdapter(options: RocomOptions = {}): SourceAdapter {
  const bili = createBiliReader(options);
  return {
    gameId: GAME,
    async discover() {
      bili.beginRound();
      const read = createSourceReader(options.fetch);
      return discoverPages(GAME, options.scope, async page => {
        const params = new URLSearchParams({
          p0: '467', p1: 'searchNewsKeywordsList', page: String(page), pagesize: String(PAGE_SIZE),
          order: 'sIdxTime', r0: 'json', r1: 'NewsObj1', type: 'iTag', id: '135110', source: 'web_pc',
        });
        return parseRocomList(await read(() => ({ url: LIST + '?' + params })), page);
      });
    },
    fetchBody: bodyFetcher(GAME, async raw => {
      const blocked = bili.blockedReason();
      if (blocked) return pending(blocked);
      const url = LIST + 'public/searchNews.php?p0=467&source=web_pc&id=' + raw.externalId;
      const official = inspectRocomDetail(await requestText({ url }, options.fetch));
      if (official.externalId && official.externalId !== raw.externalId) {
        throw new SourceShapeError(GAME, 'fetchBody', '官网详情 ID 不符', 'msg.iNewsId');
      }
      if (official.publishedAt !== raw.publishedAt || official.title !== raw.title) {
        return pending('官网列表与详情尚未同步，等待下轮核对');
      }
      // 腾讯详情的图片和摘要均不作为正文。按官网列表标题和 sIdxTime 匹配专栏。
      return bili.fetchArticle(raw);
    }),
  };
}

export const rocom = createRocomAdapter();
