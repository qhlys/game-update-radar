import { DateTime } from 'luxon';
import { z } from 'zod';
import { parsePublishedAt } from '../lib/time';
import { SourceShapeError } from './errors';
import type { GameId, RawAnnouncement } from './types';

export interface DiscoveryOptions {
  fetch?: typeof globalThis.fetch;
  warn?: (message: string) => void;
  now?: () => number;
  // 定时轮询只取第一页。完整分页仅在显式请求时启用。
  scope?: 'latest' | 'all';
}

export const title = z.string().refine(s => s.trim().length > 0, '标题为空');
export const publication = z.string().regex(/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/)
  .transform((text, ctx) => {
    try {
      return parsePublishedAt(text);
    } catch {
      ctx.addIssue({ code: 'custom', message: '发布时间无效' });
      return z.NEVER;
    }
  });

export function parseJson(game: GameId, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new SourceShapeError(game, 'discover', '列表不是合法 JSON');
  }
}

export function validateList<T>(game: GameId, schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  const field = issue.path.join('.') || 'root';
  throw new SourceShapeError(game, 'discover', field + ' ' + issue.message, field);
}

export function newestFirst(items: RawAnnouncement[]): RawAnnouncement[] {
  // 保留毫秒，时间相同时保持源列表的稳定顺序。
  return items.sort((a, b) => DateTime.fromISO(b.publishedAt).toMillis()
    - DateTime.fromISO(a.publishedAt).toMillis());
}

interface DiscoveryPage {
  pages: number;
  total: number;
  received: number;
  items: RawAnnouncement[];
}

export async function discoverPages(
  game: GameId,
  scope: DiscoveryOptions['scope'],
  read: (page: number) => Promise<DiscoveryPage>,
): Promise<RawAnnouncement[]> {
  const { pages, items, total, received } = await read(1);
  if (scope === 'all') {
    let count = received;
    for (let page = 2; page <= pages; page++) {
      const next = await read(page);
      if (next.pages !== pages || next.total !== total) {
        throw new SourceShapeError(game, 'discover', '翻页期间总页数或总条数变化');
      }
      count += next.received;
      items.push(...next.items);
    }
    if (count !== total) {
      throw new SourceShapeError(game, 'discover', '分页返回条数与列表总数不符');
    }
  }
  return newestFirst(items);
}
