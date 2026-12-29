import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

export async function tempData() {
  const dir = await mkdtemp(join(tmpdir(), 'game-update-test-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
