import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { qqCommand } from '../../scripts/qq-command';
import { loadEnv } from '../../src/config/env';
import { whoami } from '../../src/push/whoami';
import { auth, env, mock, sent } from './mock';

const gateway = {url:'wss://api.sgroup.qq.com/websocket/'};
class FakeSocket extends EventEmitter {
  send = vi.fn((_s:string)=>{});
  close = vi.fn();
  frame(data:unknown) { this.emit('message',Buffer.from(JSON.stringify(data))); }
}
const hello = {op:10,d:{heartbeat_interval:5000}};
const group = {op:0,t:'GROUP_AT_MESSAGE_CREATE',d:{group_openid:'target-group',content:'原始发言'}};
const user = {op:0,t:'C2C_MESSAGE_CREATE',d:{author:{user_openid:'target-user'}}};

it('沙箱网关握手、心跳、忽略私聊，仅读取 group_openid 后退出',async () => {
  const socket = new FakeSocket();
  const m = mock(auth,gateway);
  const connect = vi.fn(()=>socket);
  vi.useFakeTimers();
  try {
    const pending = qqCommand(['whoami','--sandbox'],{...env,QQBOT_TARGET_OPENID:''},{...m,connect});
    await vi.advanceTimersByTimeAsync(1);
    expect(m.fetch.mock.calls[1]![0]).toBe('https://sandbox.api.sgroup.qq.com/gateway');
    expect(m.fetch.mock.calls[1]![1]?.method).toBe('GET');
    expect(connect).toHaveBeenCalledWith(gateway.url);
    socket.frame(hello);
    expect(JSON.parse(socket.send.mock.calls[0]![0])).toEqual({op:2,d:{token:'QQBot '+auth.access_token,intents:33554432,shard:[0,1]}});
    socket.frame({op:0,t:'READY',s:7});
    await vi.advanceTimersByTimeAsync(5000);
    expect(JSON.parse(socket.send.mock.calls[1]![0])).toEqual({op:1,d:7});
    socket.frame(user);
    socket.frame({op:0,t:group.t,d:{group_id:'123'}});
    expect(socket.close).not.toHaveBeenCalled();
    socket.frame(group);
    expect(await pending).toBe(0);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(m.logs()).toContain('group_openid=target-group');
    expect(m.logs()).not.toMatch(/原始发言|mock-auth|target-user/);
    expect(m.fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120000);
    expect(socket.send).toHaveBeenCalledTimes(2);
  } finally {vi.useRealTimers();}
});

it('单聊取 user_openid，忽略群事件',async () => {
  const socket = new FakeSocket();
  const m = mock(auth,gateway);
  const pending = whoami(loadEnv({...env,QQBOT_TARGET_TYPE:'user'}),{...m,connect:()=>socket});
  await vi.waitFor(()=>expect(socket.listenerCount('message')).toBe(1));
  socket.frame(hello);
  socket.frame(group);
  socket.frame(user);
  expect(await pending).toBe('target-user');
});

it('拒绝非 QQ 网关地址',async () => {
  const m = mock(auth,{url:'wss://api.qq.com.example.org/'});
  const connect = vi.fn();
  await expect(whoami(m.config,{...m,connect})).rejects.toThrow('无效');
  expect(connect).not.toHaveBeenCalled();
});

it('无事件时超时释放连接',async () => {
  const socket = new FakeSocket();
  const m = mock(auth,gateway);
  await expect(whoami(m.config,{...m,connect:()=>socket,timeoutMs:10})).rejects.toThrow('超时');
  expect(socket.close).toHaveBeenCalledOnce();
});

it('默认 dry-run，whoami 和 push:test 均零网络，打印脱敏 payload',async () => {
  const m = mock();
  const connect = vi.fn();
  const dry = {...env,DRY_RUN:undefined};
  await qqCommand(['whoami'],dry,{...m,connect});
  await qqCommand(['test','--message','测试 #示例 😀 https://example.org'],dry,m);
  await qqCommand(['test','--message','第二条','--dry-run'],env,m);
  expect(m.logs()).toContain('"content":"测试 示例"');
  expect(m.logs()).toContain('"openid":"mo***89"');
  expect(m.logs()).not.toContain(env.QQBOT_TARGET_OPENID);
  expect(m.logs()).not.toContain(env.QQBOT_CLIENT_SECRET);
  expect(m.fetch).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});

it('push:test 通过 mock 返回 id，参数缺失不发请求',async () => {
  const m = mock(auth,sent);
  expect(await qqCommand(['test','--message','测试'],env,m)).toBe(0);
  expect(m.body(1).content).toBe('测试');
  expect(m.logs()).toContain(sent.id);
  await expect(qqCommand(['test'],env,m)).rejects.toThrow('用法');
  expect(m.fetch).toHaveBeenCalledTimes(2);
});
