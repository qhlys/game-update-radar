import { DateTime } from 'luxon';
import type { UpdateDiff, UpdateRecord } from '../schema/update';
import { canPushDigest } from '../push/policy';

const normalized = (value: string) => value.replace(/\s+/gu,' ').trim();
const template = (line: string) => normalized(line).replace(/\d+(?:\.\d+)?/g,'#');

// 只有唯一的同句数值变化才归为调整，不用数组位置或近似相似度配对。
export function diffSummaries(previous: readonly string[], current: readonly string[]) {
  const before = new Set(previous.map(normalized));
  const after = new Set(current.map(normalized));
  const removed = [...before].filter(s => !after.has(s));
  const added = [...after].filter(s => !before.has(s));
  const changed: string[] = [];
  const matched = new Set<string>();
  for (const line of added) {
    const key = template(line);
    if (!key.includes('#') || added.filter(s => template(s) === key).length !== 1) continue;
    const candidates = removed.filter(s => template(s) === key);
    if (candidates.length === 1) {
      const old = candidates[0]!;
      changed.push(old+' → '+line);
      matched.add(old);
      matched.add(line);
    }
  }
  return { added:added.filter(s => !matched.has(s)), changed, removed:removed.filter(s => !matched.has(s)) };
}

export function diffUpdate(current: UpdateRecord, history: readonly UpdateRecord[]): UpdateDiff | undefined {
  if (!canPushDigest(current)) return;
  const published = DateTime.fromISO(current.publishedAt).toMillis();
  let previous: UpdateRecord | undefined;
  let newest = -Infinity;
  for (const item of history) {
    if (item.gameId !== current.gameId || item.externalId === current.externalId || item.bodyStatus !== 'ready') continue;
    const at = DateTime.fromISO(item.publishedAt).toMillis();
    if (at < published && at > newest) {
      previous = item;
      newest = at;
    }
  }
  // 上版待核对时不传播其内容，也不偷偷跳过它与更早的版本比较。
  if (!previous || !canPushDigest(previous)) return;
  return {
    against: previous.gameId+':'+previous.externalId,
    ...diffSummaries(previous.extracted.tldr,current.extracted.tldr),
  };
}
