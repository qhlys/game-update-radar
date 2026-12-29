import { parseArgs } from 'node:util';
import { loadEnv } from '../src/config/env';
import { createQQBot } from '../src/push/qqbot';
import { pushRecord } from '../src/push/round';
import { whoami, type GatewayOptions } from '../src/push/whoami';

export async function qqCommand(argv:string[],env:NodeJS.ProcessEnv=process.env,opts:GatewayOptions & {root?:string}={}) {
  const [command,...args] = argv;
  const {values} = parseArgs({args,options:{
    sandbox:{type:'boolean'},'dry-run':{type:'boolean'},message:{type:'string'},record:{type:'string'},
  }});
  const config = loadEnv(env);
  if (values.sandbox) config.QQBOT_SANDBOX = true;
  if (values['dry-run']) config.DRY_RUN = true;
  if (command === 'whoami') {
    await whoami(config,opts);
    return 0;
  }
  if (command === 'test' && values.message?.trim()) {
    const result = await createQQBot(config,opts).dispatch({kind:'digest',text:values.message});
    return result.status === 'sent' || result.status === 'dry-run' ? 0 : 1;
  }
  if (command === 'record' && values.record) {
    const {result} = await pushRecord(values.record,{...opts,config});
    return result.status === 'failed' ? 1 : 0;
  }
  throw new Error('用法：push:test -- --message "测试" 或 push:qqbot -- --record game:externalId');
}
