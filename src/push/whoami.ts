import WebSocket from 'ws';
import { loadEnv, type Config } from '../config/env';
import { createQQBot, type QQOptions } from './qqbot';

export interface GatewaySocket {
  on(event:'message',callback:(raw:unknown)=>void):void;
  on(event:'error'|'close',callback:()=>void):void;
  send(text:string):void;
  close():void;
}
export interface GatewayOptions extends QQOptions {
  connect?:(url:string)=>GatewaySocket;
  timeoutMs?:number;
}

// 仅一次性读取目标标识。无需向群聊发送任何消息，也不记录事件内容。
export async function whoami(config:Config=loadEnv(),opts:GatewayOptions={}) {
  const log = opts.log ?? console.log;
  if (config.DRY_RUN) {
    log('DRY_RUN 已跳过鉴权与网关连接。获取 openid 时请显式设置 DRY_RUN=false。');
    return;
  }
  if (!config.QQBOT_APP_ID || !config.QQBOT_CLIENT_SECRET) throw new Error('缺少 QQBOT_APP_ID 或 QQBOT_CLIENT_SECRET');
  const group = config.QQBOT_TARGET_TYPE === 'group';
  const {url,auth} = await createQQBot(config,opts).gateway();
  const socket:GatewaySocket = opts.connect?.(url) ?? new WebSocket(url,{handshakeTimeout:10000,maxPayload:1048576});
  return new Promise<string>((resolve,reject) => {
    let closed = false;
    let sequence:number|null = null;
    let heartbeat:ReturnType<typeof setInterval>|undefined;
    const timeout = setTimeout(() => finish('等待事件超时，请检查沙箱、事件权限和目标会话'),opts.timeoutMs ?? 120000);
    function finish(error:string,id?:string) {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      socket.close();
      if (id) {
        log((group ? 'group_openid=' : 'user_openid=')+id);
        resolve(id);
      } else reject(new Error(error));
    }
    function write(frame:unknown) {
      try { socket.send(JSON.stringify(frame)); }
      catch { finish('QQ 网关写入失败'); }
    }
    socket.on('error',() => finish('QQ 网关连接失败'));
    socket.on('close',() => finish('QQ 网关提前关闭'));
    socket.on('message',raw => {
      if (closed) return;
      let event;
      try { event = JSON.parse(String(raw)); }
      catch { return finish('QQ 网关返回无效数据'); }
      if (typeof event?.s === 'number') sequence = event.s;
      if (event?.op === 10 && !heartbeat) {
        const interval = event.d?.heartbeat_interval;
        if (!Number.isSafeInteger(interval) || interval <= 0) return finish('QQ 网关心跳参数无效');
        heartbeat = setInterval(() => write({op:1,d:sequence}),interval);
        write({op:2,d:{token:auth,intents:1<<25,shard:[0,1]}});
        return;
      }
      if (event?.op === 7 || event?.op === 9) return finish('QQ 网关会话无效，请检查权限后重试');
      if (event?.op !== 0 || !heartbeat) return;
      if (event.t === 'READY') {
        log(group ? '请在目标群内 @机器人 发送一句话。' : '请向机器人私聊发送一句话。');
        return;
      }
      if (event.t !== (group ? 'GROUP_AT_MESSAGE_CREATE' : 'C2C_MESSAGE_CREATE')) return;
      const id:unknown = group ? event.d?.group_openid : event.d?.author?.user_openid;
      if (typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)) finish('',id);
    });
  });
}
