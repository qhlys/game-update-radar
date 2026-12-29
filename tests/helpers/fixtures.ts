import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function fixture(path: string): string {
  return readFileSync(join('fixtures', path), 'utf8');
}
export function jsonFixture(path: string): unknown {
  return JSON.parse(fixture(path));
}
