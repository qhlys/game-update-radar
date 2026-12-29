import type { z } from 'zod';
import { SourceRequestError } from '../lib/http';
import { SourceShapeError } from './errors';
import type { FetchBodyResult, GameId, SourceAdapter } from './types';

export function pending(reason: string): FetchBodyResult {
  return { status: 'pending', reason };
}

export function bodyFetcher(game: GameId, read: SourceAdapter['fetchBody']): SourceAdapter['fetchBody'] {
  return async raw => {
    if (raw.gameId !== game || !/^\d+$/.test(raw.externalId)) {
      throw new SourceShapeError(game, 'fetchBody', '公告标识不匹配', 'externalId');
    }
    try {
      return await read(raw);
    } catch (error) {
      if (error instanceof SourceRequestError) return pending('正文暂不可用，' + error.message);
      throw error;
    }
  };
}

export function parseBodyJson(game: GameId, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new SourceShapeError(game, 'fetchBody', '正文接口没有返回合法 JSON');
  }
}

export function bodyData<T extends z.ZodTypeAny>(game: GameId, schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  const path = issue.path.join('.') || 'root';
  throw new SourceShapeError(game, 'fetchBody', path + ' ' + issue.message, path);
}
