import { createAzurlaneAdapter } from '../src/adapters/azurlane';
import { createAzurpromiliaAdapter } from '../src/adapters/azurpromilia';
import { loadEnv } from '../src/config/env';
import { readState, readRecords, recordKey, saveRecords } from '../src/lib/records';
import { extractUpdate } from '../src/pipeline/extract';
import { createFixtureProvider } from '../src/providers/fixture';
import { canPushDigest } from '../src/push/policy';
import { pushRound } from '../src/push/round';
import type { UpdateRecord } from '../src/schema/update';

const config = loadEnv();
if (config.QQBOT_TARGET_TYPE!=='group' || config.QQBOT_SANDBOX) throw Error('未配置正式群');
const state = await readState('data');
const rows = await readRecords('data');
const checked:UpdateRecord[] = [];
for (const [key,adapter] of [
  ['azurlane:18756',createAzurlaneAdapter()],
  ['azurpromilia:920725774150012928',createAzurpromiliaAdapter()],
] as const) {
  const s = state[key];
  const old = rows.get(key);
  if (!s || s.autoPush!=='initial' || s.pushedDigestAt || s.pushedFlashAt || s.remindedAt ||
      s.failCount || s.blockedCode || s.permissionFails || old?.review!=='needsReview' ||
      old.bodyStatus!=='ready') throw Error('首发状态已变化 '+key);
  const raw = (await adapter.discover())[0];
  if (!raw || recordKey(raw)!==key || old.title!==raw.title || old.publishedAt!==raw.publishedAt)
    throw Error('最新公告已变化 '+key);
  const body = await adapter.fetchBody(raw);
  if (body.status!=='ready') throw Error('缺少正文 '+key);
  const row = await extractUpdate(raw,body,{state:s,provider:createFixtureProvider(),history:[...rows.values()]});
  if (!canPushDigest(row)) throw Error('全文匹配或证据校验失败 '+key);
  console.log('复核通过',key,row.validation.refs);
  checked.push(row);
}
const {result,keys} = await pushRound(checked,{config});
console.log('定向摘要',keys.join(','),result.status);
if (result.status==='sent' && keys.length===2 && !config.DRY_RUN) await saveRecords('data',checked);
else if (result.status!=='dry-run') process.exitCode=1;
