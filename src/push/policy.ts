import type { UpdateRecord, Extracted } from '../schema/update';

export type CheckedRecord = UpdateRecord & { bodyStatus:'ready'; extracted:Extracted };

// 内容准入与发送时间、渠道配置、去重分开。所有摘要、补发和合并摘要都要走此检查。
export function canPushDigest(record: UpdateRecord): record is CheckedRecord {
  return record.bodyStatus === 'ready' && record.review === 'ok' &&
    record.validation.ok === true && record.validation.refs > 0 &&
    record.validation.issues.length === 0 && !!record.extracted &&
    (record.extracted.confidence === 'high' || record.extracted.confidence === 'medium');
}

export async function dispatchCheckedDigest<T>(
  record: UpdateRecord,
  send: (record: CheckedRecord) => Promise<T>,
): Promise<T | undefined> {
  if (!canPushDigest(record)) return undefined;
  return send(record);
}
