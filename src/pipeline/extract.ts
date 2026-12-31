import { DateTime } from 'luxon';
import type { FetchBodyResult, RawAnnouncement } from '../adapters/types';
import { toShanghaiISO } from '../lib/time';
import { createExtractionProvider, type ExtractionInput, type ExtractionProvider } from '../providers';
import { MissingFixtureError } from '../providers/fixture';
import { ProviderError } from '../providers/types';
import type { AnnouncementState } from '../schema/state';
import { UpdateRecordSchema, type UpdateRecord } from '../schema/update';
import { diffUpdate } from './diff';
import { rejected, validateExtraction, type Assessment } from './validate';

export async function extractAndValidate(
  input: ExtractionInput,
  provider: ExtractionProvider = createExtractionProvider(),
): Promise<Assessment> {
  let value: unknown;
  try {
    value = await provider.extract({ ...input });
  } catch (error) {
    // 响应体、请求头和异常原文均不写入公开记录。
    const reason = error instanceof MissingFixtureError ? '没有对应当前正文的人工标注'
      : error instanceof ProviderError ? error.problem : '抽取服务未能返回有效结果';
    if (error instanceof ProviderError && error.field && error.code) {
      return rejected([{field:error.field,reason:reason+'（'+error.code+'）'}]);
    }
    return rejected([{field:'provider',reason}]);
  }
  return validateExtraction(input,value);
}

interface RecordOptions {
  provider?: ExtractionProvider;
  history?: readonly UpdateRecord[];
  state?: AnnouncementState;
  now?: DateTime;
}

export async function extractUpdate(
  raw: RawAnnouncement,
  body: Extract<FetchBodyResult,{status:'ready'}>,
  options: RecordOptions = {},
): Promise<UpdateRecord> {
  const {gameId,externalId,title,publishedAt} = raw;
  const now = toShanghaiISO(options.now ?? DateTime.now());
  const checked = await extractAndValidate({gameId,externalId,title,publishedAt,markdown:body.markdown},options.provider);
  const record = UpdateRecordSchema.parse({
    schemaVersion:1, gameId, externalId, title, publishedAt, updatedAt:now,
    urls:{official:raw.url,bodySource:body.sourceUrl}, bodyStatus:'ready',
    body:{markdown:body.markdown,sourceName:body.sourceName,sourceUrl:body.sourceUrl,fetchedAt:now},
    firstSeenAt:options.state?.firstSeenAt ?? now, lastTryAt:options.state?.lastTryAt ?? now,
    tries:options.state?.tries ?? 1, validation:checked.validation, review:checked.review,
    ...(checked.validation.ok ? { extracted:checked.extracted } : {}),
  });
  const diff = diffUpdate(record, options.history ?? []);
  return diff ? { ...record, diff } : record;
}
