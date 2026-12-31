import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { expect, it } from 'vitest';
import { GameIdSchema } from '../src/config/games';

const workflow = (name:string) => readFileSync('.github/workflows/'+name+'.yml','utf8');
const poll = parse(workflow('poll'));
const deploy = parse(workflow('deploy'));
const job = poll.jobs.poll;
type Step = {name?:string;uses?:string;run?:string;id?:string;if?:string;with?:Record<string,string>;env?:Record<string,string>};
const steps:Step[] = job.steps;

it('诊断只读取仓库开关和手动演练选项，不能提交或触发发送',()=>{
  const step = steps.find(s=>s.name==='Explain delivery mode')!;
  expect(step.env).toEqual({
    REPO_LIVE:"${{ vars.DRY_RUN == 'false' }}",
    MANUAL_DRY:"${{ github.event_name == 'workflow_dispatch' && inputs.dry_run }}",
  });
  expect(step.run).toContain('仓库 Variables');
  expect(step.run).toContain('手动运行勾选');
  expect(step.run).not.toMatch(/secrets|npm|git |curl|DRY_RUN=false/);
});

it('每半小时或手动触发，限制 main、并发和执行时长',()=>{
  expect(poll.on.schedule).toEqual([{cron:'*/30 * * * *'}]);
  expect(poll.on.workflow_dispatch.inputs.dry_run).toMatchObject({default:true,type:'boolean'});
  expect(poll.on.workflow_dispatch.inputs.game.options).toEqual(['all',...GameIdSchema.options]);
  expect(poll.concurrency).toEqual({group:'poll','cancel-in-progress':false});
  expect(job.if).toContain('refs/heads/main');
  expect(job['timeout-minutes']).toBe(10);
  expect(job.env.DRY_RUN).toContain("vars.DRY_RUN == 'false'");
  expect(job.env.DRY_RUN).toContain('!inputs.dry_run');
});

it('轮询和静态站分别使用 Node 20 与 npm ci，轮询不运行 probe',()=>{
  for (const list of [steps,deploy.jobs.build.steps] as Step[][]) {
    expect(list.find(s=>s.uses?.startsWith('actions/setup-node@'))?.with?.['node-version']).toBe('20');
    expect(list.find(s=>s.uses?.startsWith('actions/checkout@'))?.with?.['persist-credentials']).toBe(false);
    expect(list.some(s=>s.run==='npm ci')).toBe(true);
  }
  const step = steps.find(s=>s.id==='pipeline')!;
  expect(step.run).toContain('npm run pipeline -- --live --game "$GAME"');
  expect(step.env).not.toHaveProperty('PAT_TOKEN');
  expect(step.env?.SITE_URL).toContain('vars.SITE_URL');
  expect(step.env?.SITE_URL).toContain('github.io');
  expect(workflow('poll')).not.toContain('npm run probe');
});

it('仅实跑提交 data，部分失败仍保存状态，禁止强推和空提交',()=>{
  const commit = steps.find(s=>s.run?.includes('git commit'))!;
  expect(commit.if).toContain("env.DRY_RUN == 'false'");
  expect(commit.if).toContain("steps.pipeline.outcome == 'failure'");
  expect(commit.env?.PAT_TOKEN).toContain('secrets.PAT_TOKEN');
  expect(commit.run).toContain('git add -- data/');
  expect(commit.run).toContain('git diff --cached --quiet -- data/');
  expect(commit.run).toContain('push origin HEAD:main');
  expect(commit.run).not.toMatch(/--force|--allow-empty|git add \./);
});

it('主分支部署只上传 dist，禁用 fixtures，Pages 不读取推送密钥',()=>{
  expect(deploy.on.push.branches).toEqual(['main']);
  expect(deploy.permissions).toEqual({contents:'write',pages:'write','id-token':'write'});
  const build:Step[] = deploy.jobs.build.steps;
  const command = build.find(step=>step.run==='npm run build');
  expect(command?.env?.WEB_FIXTURES).toBe('false');
  expect(command?.env?.SITE_URL).toContain('steps.pages.outputs.base_url');
  expect(build.find(s=>s.uses?.startsWith('actions/upload-pages-artifact@'))?.with?.path).toBe('./dist');
  expect(deploy.jobs.deploy.needs).toBe('build');
  expect(deploy.jobs.deploy.environment.name).toBe('github-pages');
  expect(deploy.jobs.deploy.steps[0].uses).toMatch(/^actions\/deploy-pages@/);
  expect(workflow('deploy')).not.toContain('secrets.');
});
