import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { runFixtures } from '../../scripts/fixture-run';
import { qqCommand } from '../../scripts/qq-command';
import { loadEnv } from '../../src/config/env';
import { writeJsonIfChanged } from '../../src/lib/files';
import { createPushSession, pushRecord, pushRound } from '../../src/push';
import { renderMessage, plainText, batch } from '../../src/push/templates';
import { UpdateRecordSchema, type UpdateRecord } from '../../src/schema/update';
import { PipelineStateSchema } from '../../src/schema/state';
import { tempData } from '../helpers/temp-data';
import { auth, env, mock, sent } from './mock';

const {azurlane:az,azurpromilia:ap} = await runFixtures();
const key = 'azurlane:18756';
const pending = UpdateRecordSchema.parse({...az,bodyStatus:'pending',tries:0,
  body:undefined,extracted:undefined,validation:{ok:false,refs:0,issues:[]}});
const degraded:UpdateRecord = {...pending,bodyStatus:'degraded',title:ap.title};
const clock = () => DateTime.fromISO('2026-12-24T09:00:00+08:00');
async function setup(...responses:unknown[]) {
  const root = await tempData();
  const file = join(root,'state.json');
  await writeJsonIfChanged(file,{});
  const raw = () => readFile(file,'utf8');
  const state = async () => PipelineStateSchema.parse(JSON.parse(await raw()));
  return {root,raw,state,now:clock,...mock(...responses)};
}

it('真实标题触发简讯，正文核对后补发，修订和并发调用不重复推送',async () => {
  const m = await setup(auth,sent,auth,sent);
  expect((await pushRound([pending,pending],m)).result.status).toBe('sent');
  expect(m.body(1).content).toContain('维护 12/24 10:00 起');
  expect(m.body(1).content).not.toMatch(/16:00|石油/);
  expect((await m.state())[key]?.pushedFlashAt).toBe('2026-12-24T09:00:00+08:00');
  expect((await m.state())[key]?.pushedDigestAt).toBeUndefined();
  expect((await pushRound([pending],m)).result.status).toBe('skipped');
  const both = await Promise.all([pushRound([az],m),pushRound([az],m)]);
  expect(both.map(r=>r.result.status)).toEqual(['sent','skipped']);
  expect(m.body(3).content).toContain('物资×4000');
  const saved = await m.raw();
  expect((await m.state())[key]?.pushedDigestAt).toBeTruthy();
  await pushRound([{...az,title:'公告已修订'}],m);
  expect(m.fetch).toHaveBeenCalledTimes(4);
  expect(await m.raw()).toBe(saved);
  expect(saved).not.toMatch(/mock-|token|messageId/);
});

it('同一运行的两个阶段共享 token，新运行从磁盘去重',async () => {
  const m = await setup(auth,sent,sent);
  const dispatch = createPushSession(m);
  expect((await dispatch([pending])).result.status).toBe('sent');
  expect((await dispatch([az])).result.status).toBe('sent');
  expect((await createPushSession(m)([az])).result.status).toBe('skipped');
  expect(m.fetch).toHaveBeenCalledTimes(3);
  expect(m.body(2).msg_seq).toBe(m.body(1).msg_seq+1);
});

it('禁止补发时不影响无简讯的直接摘要',async () => {
  const m = await setup(auth,sent,auth,sent);
  m.config.PUSH_FOLLOWUP = false;
  await pushRound([pending],m);
  const round = await pushRound([az,ap],m);
  expect(m.body(1).content).not.toContain('稍后补发');
  expect(round.keys).toEqual(['azurpromilia:'+ap.externalId]);
  expect((await m.state())[key]?.pushedDigestAt).toBeUndefined();
  expect(m.body(3).content).toContain('秘虹晶×300');
});

it('无开始时间不发简讯，超时后仅通知一次，之前发过不再通知',async () => {
  const m = await setup(auth,sent,auth,sent);
  await pushRound([{...pending,title:ap.title}],m);
  await pushRound([{...pending,title:'维护结束时间 2026年12月24日10:00'}],m);
  await pushRound([{...pending,title:'版本更新公告 2026年12月24日10:00'}],m);
  expect(m.fetch).not.toHaveBeenCalled();
  await pushRound([degraded],m);
  expect(m.body(1).content).toContain('正文暂未同步，速报站已收录');
  await pushRound([degraded],m);
  await pushRound([{...pending,externalId:'2'}],m);
  await pushRound([{...degraded,externalId:'2'}],m);
  expect(m.fetch).toHaveBeenCalledTimes(4);
});

it('未通过、待核对、低置信和同键最后一次修订的无效项均不发送',async () => {
  const m = await setup();
  const rows:UpdateRecord[] = [
    {...az,review:'needsReview'},
    {...ap,validation:{...ap.validation,ok:false}},
    {...az,externalId:'3',extracted:{...az.extracted!,confidence:'low'}},
    {...pending,externalId:'4',review:'needsReview'},
    {...degraded,externalId:'5',review:'needsReview'},
  ];
  const result = await pushRound([az,...rows],m);
  expect(result.skipped).toHaveLength(5);
  expect(m.fetch).not.toHaveBeenCalled();
  expect(await m.state()).toEqual({});
});

it('合并摘要只在末尾附一次站点地址，并保留两款游戏各自的更新要点',async()=>{
  const m = await setup(auth,sent);
  const site = 'https://qhlys.github.io/game-update-radar/';
  m.config.SITE_URL = site;
  const round = await pushRound([az,ap],m);
  expect(round.keys).toHaveLength(2);
  const content = m.body(1).content;
  expect(content).toContain('约克城');
  expect(content).toContain('源千代');
  expect(content.match(/https:/g)).toHaveLength(1);
  expect(content.endsWith('\n'+site)).toBe(true);
  expect(content.length).toBeLessThanOrEqual(600);
});

it('同轮合并，按游戏和 ID 独立标记，不包含待核对内容',async () => {
  const m = await setup(auth,sent);
  const result = await pushRound([az,{...ap,externalId:az.externalId},{...ap,review:'needsReview'}],m);
  expect(result.keys).toEqual([key,'azurpromilia:18756']);
  expect(m.body(1).content).toContain('本次 2 条更新');
  expect(m.body(1).content).toMatch(/石油.*\n.*秘虹晶/);
  expect(m.fetch).toHaveBeenCalledTimes(2);
  expect(Object.keys(await m.state())).toHaveLength(2);
  await pushRound([az],m);
  expect(m.fetch).toHaveBeenCalledTimes(2);
});

it('合并超限时只标记实际发送条目',async () => {
  const m = await setup(auth,sent);
  const rows = Array.from({length:30},(_,i)=>({...az,externalId:String(i)}));
  const round = await pushRound(rows,m);
  expect(round.keys.length).toBeLessThan(rows.length);
  expect(m.body(1).content.length).toBeLessThanOrEqual(600);
  expect(Object.keys(await m.state()).sort()).toEqual([...round.keys].sort());
  expect(round.skipped.length+round.keys.length).toBe(30);
});

it('维护前一小时内只提醒一次，已开始或窗口外不提醒',async () => {
  const m = await setup(auth,sent,auth,sent);
  m.config.PUSH_REMINDER = true;
  await pushRound([az],m);
  for (const minutes of [-1,60]) {
    expect((await pushRound([az],{...m,now:()=>clock().plus({minutes})})).result.status).toBe('skipped');
  }
  await pushRound([az],m);
  await pushRound([az],m);
  expect(m.body(3).content).toContain('12/24 10:00 开始维护');
  expect((await m.state())[key]?.remindedAt).toBeTruthy();
  expect(m.fetch).toHaveBeenCalledTimes(4);
});

it('权限失败仅自动尝试三轮，人工修复后可按记录补推一次',async () => {
  const denied = {code:40034105};
  const m = await setup(auth,denied,auth,denied,auth,denied,auth,sent);
  const dispatch = createPushSession(m);
  await dispatch([pending]);
  await dispatch([az]);
  expect((await m.state())[key]?.failCount).toBe(1);
  for (let i=0;i<3;i++) await pushRound([az],m);
  expect(m.fetch).toHaveBeenCalledTimes(6);
  expect((await m.state())[key]).toMatchObject({failCount:3,permissionFails:3});
  expect(await m.raw()).not.toContain('pushed');
  await writeJsonIfChanged(join(m.root,'games','azurlane','18756.json'),az);
  expect(await qqCommand(['record','--record',key],env,m)).toBe(0);
  expect((await m.state())[key]?.failCount).toBe(0);
  expect((await m.state())[key]?.pushedDigestAt).toBeTruthy();
  await pushRecord(key,m);
  expect(m.fetch).toHaveBeenCalledTimes(8);
  await expect(pushRecord('azurlane:../1',m)).rejects.toThrow();
});

it.each([40034101,40054003,40054016])('%i 不自动重试',async code => {
  const m = await setup(auth,{code});
  await pushRound([az],m);
  await pushRound([az],m);
  expect(m.fetch).toHaveBeenCalledTimes(2);
  expect((await m.state())[key]?.blockedCode).toBe(String(code));
});

it('合并失败时都不写 pushed，禁言解除后下轮补发',async () => {
  const m = await setup(auth,{code:40054002},auth,sent);
  await pushRound([az,ap],m);
  expect(await m.raw()).not.toContain('pushed');
  expect(Object.values(await m.state()).map(s=>s?.failCount)).toEqual([1,1]);
  await pushRound([az,ap],m);
  expect(Object.values(await m.state()).every(s=>s?.pushedDigestAt && !s.failCount)).toBe(true);
});

it('DRY_RUN 保留已有状态文件的每个字节，缺配置时也不推送',async () => {
  const m = await setup(auth,sent);
  await pushRound([pending],m);
  const previous = await m.raw();
  m.fetch.mockClear();
  m.config.DRY_RUN = true;
  expect((await pushRound([az,ap],m)).result.status).toBe('dry-run');
  expect(m.logs()).toContain('本次 2 条更新');
  expect(m.logs()).not.toContain(env.QQBOT_TARGET_OPENID);
  m.config = loadEnv({DRY_RUN:'false'});
  expect((await pushRound([az],m)).result.status).toBe('skipped');
  expect(await m.raw()).toBe(previous);
  expect(m.fetch).not.toHaveBeenCalled();
});

it('附加站点前所有模板满足 600 字、纯文本、无 URL，保留时间范围及补偿',() => {
  const messages = [renderMessage(pending,'flash')!,renderMessage(degraded,'flash')!,
    renderMessage(az,'digest')!,renderMessage(az,'followup')!,renderMessage(az,'reminder')!];
  messages.push(batch(messages).message);
  for (const msg of messages) {
    expect(msg.text).not.toMatch(/http|[*#_\x60~]|\p{Extended_Pictographic}/iu);
    expect(msg.text.length).toBeLessThanOrEqual(600);
    expect(plainText(msg.text)).toBe(msg.text);
  }
  expect(plainText('**内容** [测试](https://a.cn) a.cn www.site.cn # ✨\n10:00~16:00 秘虹晶*300'))
    .toBe('内容 测试\n10:00–16:00 秘虹晶×300');
});
