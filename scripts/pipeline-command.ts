import { parseArgs } from 'node:util';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GameIdSchema } from '../src/config/games';
import { loadEnv } from '../src/config/env';
import { writeJsonIfChanged } from '../src/lib/files';
import { runPipeline, type PipelineOptions } from '../src/pipeline/run';
import { replaySources } from './replay';

type Dependencies = Pick<PipelineOptions,'sourceFetch'|'qqFetch'|'log'|'warn'|'now'>;
export async function pipelineCommand(args:string[],env:NodeJS.ProcessEnv=process.env,root='data',deps:Dependencies={}) {
  const {values} = parseArgs({args,options:{
    'dry-run':{type:'boolean'},game:{type:'string'},live:{type:'boolean'},fixtures:{type:'boolean'},
  }});
  if (values.live && values.fixtures) throw new Error('请选择一种来源');
  const config = loadEnv(env);
  if (values['dry-run'] || values.fixtures) config.DRY_RUN = true;
  const game = values.game && values.game !== 'all' ? GameIdSchema.parse(values.game) : undefined;
  const replay = values.fixtures || (!values.live && config.DRY_RUN && !config.LLM_API_KEY);
  if (!config.DRY_RUN) return runPipeline({...deps,game,root,config});
  // 演练隔离所有写入。在线演练继承已发送标记，样本演练从空状态开始。
  const scratch = await mkdtemp(join(tmpdir(),'game-update-dry-'));
  try {
    if (replay) {
      (deps.log ?? console.log)('离线回放真实样本，仅处理已采集详情的公告，其他命中计入 excluded');
      await writeJsonIfChanged(join(scratch,'state.json'),{});
      await writeJsonIfChanged(join(scratch,'status.json'),{});
    } else {
      await cp(root,scratch,{recursive:true});
    }
    return await runPipeline({...deps,...(replay ? await replaySources() : {}),game,root:scratch,config});
  } finally {
    await rm(scratch,{recursive:true,force:true});
  }
}
