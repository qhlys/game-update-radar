import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { GameIdSchema, type GameId } from '../config/games';
import { PipelineStateSchema, type PushPlan, type RecordKey } from '../schema/state';
import { StatusSchema } from '../schema/status';
import { UpdateRecordSchema, type UpdateRecord } from '../schema/update';
import { writeJsonIfChanged } from './files';

export const recordKey = (r:Pick<UpdateRecord,'gameId'|'externalId'>):RecordKey =>
  r.gameId+':'+r.externalId as RecordKey;

async function json(root:string,file:string) {
  return JSON.parse(await readFile(join(root,file),'utf8')) as unknown;
}

export const readStatuses = async (root:string) => StatusSchema.parse(await json(root,'status.json'));
export const readState = async (root:string) => PipelineStateSchema.parse(await json(root,'state.json'));

export async function readRecords(root:string,ids:readonly GameId[]=GameIdSchema.options) {
  const records = new Map<RecordKey,UpdateRecord>();
  for (const id of ids) {
    const dir = join(root,'games',id);
    const files = await readdir(dir).catch((e:NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    for (const file of files.filter(name => name.endsWith('.json')).sort()) {
      const record = UpdateRecordSchema.parse(await json(dir,file));
      if (record.gameId !== id || file !== record.externalId+'.json') {
        throw new Error('公告文件路径与记录标识不符 '+join(dir,file));
      }
      records.set(recordKey(record),record);
    }
  }
  return records;
}

export async function saveRecords(root:string,records:Iterable<UpdateRecord>,plan?:PushPlan) {
  // 每次保存都重新读盘，防止正文阶段覆盖简讯成功时间或失败计数。
  const state = await readState(root);
  for (const item of records) {
    const row = UpdateRecordSchema.parse(item);
    if (row.body) delete row.body.markdown;
    const key = recordKey(row);
    state[key] = {failCount:0,...state[key],firstSeenAt:row.firstSeenAt,bodyStatus:row.bodyStatus,
      tries:row.tries,lastTryAt:row.lastTryAt};
    await writeJsonIfChanged(join(root,'games',row.gameId,row.externalId+'.json'),row);
  }
  // 将首发选择和公告一起保存，重试时不受官网排序或正文到达顺序影响。
  if (plan) for (const [key,policy] of plan) {
    const entry = state[key];
    if (!entry) throw new Error('缺少公告状态 '+key);
    entry.autoPush = policy;
  }
  await writeJsonIfChanged(join(root,'state.json'),PipelineStateSchema.parse(state));
}
