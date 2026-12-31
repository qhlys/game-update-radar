import { expect, it, vi } from 'vitest';
import { loadEnv } from '../../src/config/env';
import { createQQBot, sendQQBot } from '../../src/push/qqbot';
import { auth, env, mock, sent, status, text } from './mock';

it('群聊主动纯文本，进程内序号递增，每次运行独立取凭证', async () => {
  const m = mock(auth,sent,sent,auth,sent);
  const bot = createQQBot(m.config,m);
  expect(await bot.send(text)).toEqual({ok:true,messageId:sent.id});
  await bot.dispatch(text);
  await sendQQBot(text,m.config,m);
  const calls = m.fetch.mock.calls;
  expect(calls).toHaveLength(5);
  expect(calls[0]![0]).toBe('https://bots.qq.com/app/getAppAccessToken');
  expect(m.body(0)).toEqual({appId:env.QQBOT_APP_ID,clientSecret:env.QQBOT_CLIENT_SECRET});
  expect(calls[1]![0]).toBe('https://api.sgroup.qq.com/v2/groups/'+env.QQBOT_TARGET_OPENID+'/messages');
  expect(calls[1]![1]).toMatchObject({method:'POST',redirect:'error',headers:{
    Authorization:'QQBot '+auth.access_token,'Content-Type':'application/json',
  }});
  expect(m.body(1)).toEqual({msg_type:0,msg_seq:expect.any(Number),content:text.text});
  expect(m.body(2).msg_seq).toBe(m.body(1).msg_seq+1);
  expect(calls[3]![0]).toBe(calls[0]![0]);
  expect(m.logs()).toContain(sent.id);
  expect(m.logs()).not.toMatch(/mock-auth|mock-only-secret|mock-openid/);
});

it('仅附加受信站点，URL 被拒时只重试一次原始纯文本',async()=>{
  const m = mock(auth,{code:40054010},sent);
  const site = 'https://site.example/updates';
  const result = await sendQQBot({...text,text:text.text+' https://evil.example/a',url:'https://other.example/'},
    {...m.config,SITE_URL:site},m);
  expect(result.ok).toBe(true);
  expect(m.body(1).content).toBe(text.text+'\n手游更新速报\n'+site+'/');
  expect(m.body(2).content).toBe(text.text);
  expect(m.fetch).toHaveBeenCalledTimes(3);
});

it('演练保留完整链接并限制总长度，拒绝含凭证、参数和非 HTTPS 的地址',async()=>{
  const m = mock();
  for (const site of ['https://site.example/sub/','https://user@site.example/','https://site.example/?token=a',
    'http://site.example/','https://site.example/#fragment']) {
    const result = await createQQBot({...m.config,DRY_RUN:true,SITE_URL:site},m)
      .dispatch({...text,text:'测'.repeat(700)});
    if (result.status!=='dry-run') throw Error('未演练');
    const content = result.payload.content;
    expect(content.length).toBeLessThanOrEqual(600);
    if (site.endsWith('/sub/')) expect(content.endsWith(site)).toBe(true);
    else expect(content).not.toContain('site.example');
  }
  expect(m.fetch).not.toHaveBeenCalled();
});

it('单聊沙箱只更换 API 和目标路径', async () => {
  const m = mock(auth,sent);
  await sendQQBot(text,loadEnv({...env,QQBOT_SANDBOX:'true',QQBOT_TARGET_TYPE:'user'}),m);
  expect(m.fetch.mock.calls[1]![0]).toBe('https://sandbox.api.sgroup.qq.com/v2/users/'+env.QQBOT_TARGET_OPENID+'/messages');
});

it('并发共享鉴权，字符串有效期到期后刷新', async () => {
  const m = mock(auth,sent,sent,auth,sent);
  vi.useFakeTimers();
  try {
    const bot = createQQBot(m.config,m);
    await Promise.all([bot.send(text),bot.send(text)]);
    expect(m.fetch).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(7200001);
    await bot.send(text);
    expect(m.fetch.mock.calls[3]![0]).toBe(m.fetch.mock.calls[0]![0]);
  } finally { vi.useRealTimers(); }
});

it.each([404,'DNS'])('鉴权 %s 仅回退一次备用域名', async reason => {
  const failure = reason === 404 ? status(404) : new Error('DNS',{cause:{code:'ENOTFOUND'}});
  const m = mock(failure,auth,sent);
  expect((await sendQQBot(text,m.config,m)).ok).toBe(true);
  expect(m.fetch.mock.calls[1]![0]).toBe('https://api.bot.qq.com/app/getAppAccessToken');
  expect(m.sleep).not.toHaveBeenCalled();
});

it.each([100016,100007,10004])('HTTP 200 鉴权失败 %i 不重试，日志不含异常详情', async code => {
  const m = mock({code,message:env.QQBOT_CLIENT_SECRET,...auth});
  expect(await sendQQBot(text,m.config,m)).toMatchObject({ok:false,error:{code:String(code),retryable:false}});
  expect(m.fetch).toHaveBeenCalledTimes(1);
  expect(m.logs()).not.toContain(env.QQBOT_CLIENT_SECRET);
  expect(m.logs()).toContain(String(code));
});

it.each([{}, {...auth,expires_in:'?'},{...auth,access_token:''}])('拒绝异常鉴权响应', async data => {
  const m = mock(data);
  expect((await sendQQBot(text,m.config,m)).ok).toBe(false);
  expect(m.fetch).toHaveBeenCalledTimes(1);
});

it.each([100001,503,408])('获取凭证 %i 退避两秒一次',async code => {
  const m = mock(code===100001 ? {code} : status(code),auth,sent);
  expect((await sendQQBot(text,m.config,m)).ok).toBe(true);
  expect(m.sleep.mock.calls).toEqual([[2000]]);
  expect(m.fetch.mock.calls[0]![0]).toBe(m.fetch.mock.calls[1]![0]);
});

it.each([
  [40034100,'30s'],[40054007,'600'],[40054010,'剥离 URL'],[40054005,'msg_seq'],
  [40034127,'纯文本'],[304036,'纯文本'],[503,'2s'],[408,'2s'],
] as const)('%i 按表处理并且重发一次', async (code,hint) => {
  const m = mock(auth,code<1000 ? status(code) : {code},sent);
  const result = await sendQQBot({...text,text:'**测试** # [公告](https://example.invalid) 😀 '+ '测'.repeat(800)},m.config,m);
  expect(result.ok).toBe(true);
  expect(m.logs()).toContain(hint);
  expect(m.fetch).toHaveBeenCalledTimes(3);
  expect(m.sleep.mock.calls).toEqual(code===40034100 ? [[30000]] : code<1000 ? [[2000]] : []);
  expect(m.body(2).msg_seq).toBe(m.body(1).msg_seq+1);
  for (const index of [1,2]) {
    expect(m.body(index).msg_type).toBe(0);
    expect(m.body(index).content).not.toMatch(/http|#|\*|😀/u);
    expect(m.body(index).content.length).toBeLessThanOrEqual(600);
  }
});

it('发送超时退避，第二次失败停止',async () => {
  const timeout = new DOMException('test','TimeoutError');
  const m = mock(auth,timeout,timeout);
  expect(await sendQQBot(text,m.config,m)).toMatchObject({ok:false,error:{code:'TIMEOUT',retryable:true}});
  expect(m.sleep.mock.calls).toEqual([[2000]]);
  expect(m.fetch).toHaveBeenCalledTimes(3);
});

it('401 重新获取 token，重发一次',async () => {
  const m = mock(auth,status(401),{...auth,access_token:'mock-refreshed'},sent);
  expect((await sendQQBot(text,m.config,m)).ok).toBe(true);
  expect(m.fetch).toHaveBeenCalledTimes(4);
  expect(m.fetch.mock.calls[3]![1]?.headers).toMatchObject({Authorization:'QQBot mock-refreshed'});
});

it.each([40034105,40034101,40054003,40054002,40054016])('%i 本轮不再尝试',async code => {
  const m = mock(auth,Response.json({code:String(code)},{status:400}));
  expect(await sendQQBot(text,m.config,m)).toMatchObject({ok:false,error:{code:String(code)}});
  expect(m.fetch).toHaveBeenCalledTimes(2);
  expect(m.sleep).not.toHaveBeenCalled();
  if (code===40034105) expect(m.logs()).toContain('群主需开启允许机器人主动发言');
  if (code===40054002) expect(m.logs()).toContain('下轮重试');
});

it('再次触发频控，留待下轮',async () => {
  const m = mock(auth,{code:40034100},{code:40034100});
  expect(await sendQQBot(text,m.config,m)).toMatchObject({ok:false,error:{retryable:true}});
  expect(m.fetch).toHaveBeenCalledTimes(3);
  expect(m.sleep.mock.calls).toEqual([[30000]]);
});

it('无 id 不算成功',async () => {
  const m = mock(auth,{});
  expect(await sendQQBot(text,m.config,m)).toMatchObject({ok:false,error:{code:'INVALID_RESPONSE'}});
});

it('缺配置、禁用 QQ、非法目标、空文本均跳过',async () => {
  const m = mock();
  for (const config of [loadEnv({DRY_RUN:'false'}),loadEnv({...env,PUSH_CHANNELS:'bark'}),
    loadEnv({...env,QQBOT_TARGET_OPENID:'../users'})]) {
    expect((await createQQBot(config,m).dispatch(text)).status).toBe('skipped');
  }
  expect((await createQQBot(m.config,m).dispatch({...text,text:'https://example.org'})).status).toBe('skipped');
  expect(m.fetch).not.toHaveBeenCalled();
});
