import { expect } from 'vitest';
import type { FetchBodyResult } from '../../src/adapters/types';
import { ExtractedSchema } from '../../src/schema/update';
import { jsonFixture } from './fixtures';

export function requireReady(value: FetchBodyResult) {
  if (value.status !== 'ready') throw new Error('正文未就绪 ' + value.reason);
  return value;
}

export function checkFixtureQuotes(markdown: string, file: string) {
  const compact = (s: string) => s.replace(/\s+/gu, ' ').trim();
  const body = compact(markdown);
  const { quotes } = ExtractedSchema.parse(jsonFixture(file));
  for (const { field, quote } of quotes) expect(body, field).toContain(compact(quote));
}
