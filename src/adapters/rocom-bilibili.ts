import { setTimeout as delay } from 'node:timers/promises';
import { load } from 'cheerio';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { requestText, SourceRequestError } from '../lib/http';
import { loadArticle, paragraphs } from '../lib/markdown';
import { bodyData, parseBodyJson, pending } from './body';
import { title, type DiscoveryOptions } from './discovery';
import { SourceShapeError } from './errors';
import type { FetchBodyResult, RawAnnouncement } from './types';

const GAME = 'rocom';
const LIST = 'https://api.bilibili.com/x/space/article?mid=626796832&pn=1&ps=30';
const REFERER = 'https://space.bilibili.com/626796832';
const WINDOW = 72 * 3600_000;
const CACHE_TIME = 10 * 60_000;
const INTERVAL = 2000;
const BLOCKED = new Set([-509, -352, -412]);
const VERSION = /版本更新公告/;
const MAINTENANCE = /停[服机]维护公告/;

const article = z.object({
  id: z.number().int().positive().safe(), title,
  publish_time: z.number().int().min(1_000_000_000).max(9_999_999_999),
  words: z.number().int().nonnegative(),
});
type Article = z.infer<typeof article>;
const list = z.object({ code: z.literal(0), data: z.object({ articles: z.array(article) }) });

function category(text: string) {
  const version = VERSION.test(text);
  const maintenance = MAINTENANCE.test(text);
  if (version === maintenance) return undefined;
  return version ? 'version' : 'maintenance';
}

export function matchRocomArticle(raw: RawAnnouncement, articles: readonly Article[]): Article | undefined {
  const kind = category(raw.title);
  if (!kind) return undefined;
  const published = DateTime.fromISO(raw.publishedAt, { setZone: true });
  if (!published.isValid || published.offset !== 480) {
    throw new SourceShapeError(GAME, 'fetchBody', '官网发布时间无效', 'publishedAt');
  }
  let selected: Article | undefined;
  let best = Infinity;
  for (const item of articles) {
    if (item.words < 300 || category(item.title) !== kind) continue;
    const gap = Math.abs(item.publish_time * 1000 - published.toMillis());
    if (gap <= WINDOW && gap < best) {
      selected = item;
      best = gap;
    }
  }
  return selected;
}

// 只读取完整 JSON 对象，忽略对象之后的脚本，绝不执行页面返回的 JS。
function initialState(script: string): unknown {
  const prefix = /^\s*window\.__INITIAL_STATE__\s*=\s*/.exec(script);
  if (!prefix) return undefined;
  const json = script.slice(prefix[0].length);
  if (!json.startsWith('{')) return undefined;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < json.length; i++) {
    const char = json[i];
    if (quoted && char === '\\') { i++; continue; }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '{') depth++;
    if (char === '}' && --depth === 0) return parseBodyJson(GAME, json.slice(0, i + 1));
  }
  return undefined;
}

export function cleanBiliArticle(html: string): string {
  const $ = loadArticle(html);
  for (const selector of ['div.opus-module-content', '#read-article-holder']) {
    const text = paragraphs($, selector);
    if (text) return text;
  }
  const page = load(html);
  for (const script of page('script').toArray()) {
    const result = z.record(z.unknown()).safeParse(initialState(page(script).text()));
    if (!result.success) continue;
    for (const key of ['readInfo', 'article', 'articleInfo']) {
      const info = z.object({ content: z.string() }).safeParse(result.data[key]);
      if (!info.success) continue;
      const body = loadArticle(info.data.content);
      const text = paragraphs(body, 'body') || body('body').text().trim();
      if (text) return text;
    }
  }
  throw new SourceShapeError(GAME, 'fetchBody', 'B 站专栏缺少可识别的正文', 'article.content');
}

export interface RocomOptions extends DiscoveryOptions {
  sleep?: (ms: number) => Promise<void>;
}

class BiliUnavailable extends Error {}

export function createBiliReader(options: RocomOptions) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? delay;
  let lastRequest = -Infinity;
  let cache: { articles: Article[]; expires: number } | undefined;
  let roundList: Promise<Article[]> | undefined;
  let blocked: string | undefined;
  let queue = Promise.resolve();

  function beginRound() {
    blocked = undefined;
    roundList = undefined;
  }

  function checkCode(code: number) {
    if (!code) return;
    const reason = 'B 站暂不可用，错误码 ' + code;
    if (BLOCKED.has(code)) blocked = reason;
    throw new BiliUnavailable(reason);
  }

  // 列表和正文共享串行队列。并发任务也必须遵守间隔和本轮风控。
  function read(url: string) {
    const task = queue.then(async () => {
      if (blocked) throw new BiliUnavailable(blocked);
      const wait = lastRequest + INTERVAL - now();
      if (wait > 0) await sleep(wait);
      lastRequest = now();
      let text: string;
      try {
        text = await requestText({ url, headers: { Referer: REFERER } }, options.fetch);
      } catch (error) {
        if (error instanceof SourceRequestError && error.status && BLOCKED.has(-error.status)) {
          checkCode(-error.status);
        }
        throw error;
      }
      if (text.trimStart().startsWith('{')) {
        const data = parseBodyJson(GAME, text);
        const { code } = bodyData(GAME, z.object({code:z.number().int()}), data);
        checkCode(code);
        return data;
      }
      return text;
    });
    queue = task.then(() => undefined, () => undefined);
    return task;
  }

  async function fetchList() {
    if (cache && cache.expires > now()) return cache.articles;
    const { data } = bodyData(GAME, list, await read(LIST));
    cache = { articles: data.articles, expires: now() + CACHE_TIME };
    return data.articles;
  }

  async function fetchArticle(raw: RawAnnouncement): Promise<FetchBodyResult> {
    if (blocked) return pending(blocked);
    try {
      roundList ??= fetchList();
      const candidate = matchRocomArticle(raw, await roundList);
      if (!candidate) return pending('B 站未找到同类别且相差不超过 72 小时的官方专栏');
      const url = 'https://www.bilibili.com/read/cv' + candidate.id;
      const html = bodyData(GAME, z.string(), await read(url));
      return {
        status: 'ready', markdown: cleanBiliArticle(html),
        sourceName: 'B 站官方专栏 cv' + candidate.id, sourceUrl: url,
      };
    } catch (error) {
      if (error instanceof BiliUnavailable) return pending(error.message);
      throw error;
    }
  }
  return { beginRound, fetchArticle, blockedReason: () => blocked };
}
