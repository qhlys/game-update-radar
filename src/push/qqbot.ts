import { setTimeout as delay } from 'node:timers/promises';
import { loadEnv, type Config } from '../config/env';
import { limit, plainText, qqText } from './templates';
import type { DispatchResult, PushChannel, PushMessage, QQTextPayload } from './types';

export interface QQOptions {
  fetch?: typeof globalThis.fetch;
  sleep?: (ms:number) => Promise<void>;
  log?: (line:string) => void;
}

const primary = 'https://bots.qq.com/app/getAppAccessToken';
const fallback = 'https://api.bot.qq.com/app/getAppAccessToken';
let sequence = 0;
const transient = (code:string) => /^(5\d\d|TIMEOUT|NETWORK|408)$/.test(code);
type Json = Record<string,unknown>;
class QQError extends Error {
  constructor(readonly code:string, message:string, readonly retryable=false) { super(message); }
}
const alerts: Record<string,string> = {
  '100016':'机器人凭证错误，请检查 AppID 和 ClientSecret',
  '100007':'AppID 无效或机器人异常',
  '10004':'机器人不存在',
  '40034105':'群主需开启允许机器人主动发言',
  '40034101':'机器人不在群，请重新邀请',
  '40054003':'机器人不在群，请重新邀请',
  '40054016':'机器人已下线，请检查机器人状态',
};
const actions:Record<string,string> = {
  '40034100':'超过频控，退避 30s',
  '40054007':'消息超长，截断到 600 字',
  '40054010':'剥离 URL',
  '40054005':'消息被去重，递增 msg_seq',
  '40034127':'强制使用纯文本',
  '304036':'强制使用纯文本',
  '401':'鉴权失败，重新获取 token',
};

async function request(http:typeof fetch,url:string,init:RequestInit):Promise<Json> {
  try {
    const response = await http(url,{...init,signal:AbortSignal.timeout(10000),redirect:'error'});
    const data:unknown = await response.json().catch((e:unknown) => {
      if (e instanceof SyntaxError) return null;
      throw e;
    });
    const obj = data && typeof data === 'object' ? data as Json : {};
    const code = typeof obj.code === 'string' || typeof obj.code === 'number' ? String(obj.code) : '';
    if (response.status === 401 || response.status === 404 || response.status >= 500) {
      throw new QQError(String(response.status),'QQ HTTP 请求失败');
    }
    if (code && code !== '0') throw new QQError(/^\d+$/.test(code) ? code : 'INVALID','QQ 返回错误');
    if (!response.ok) throw new QQError(String(response.status),'QQ HTTP 请求失败');
    return obj;
  } catch (e) {
    if (e instanceof QQError) throw e;
    const err = e as {name?:string;code?:string;cause?:{code?:string}};
    const code = err?.cause?.code ?? err?.code ?? '';
    if (['ENOTFOUND','EAI_AGAIN'].includes(code)) throw new QQError('DNS','域名解析失败',true);
    if (/timeout|abort/i.test(err?.name ?? '') || code.includes('TIMEOUT') || code === 'ETIMEDOUT') {
      throw new QQError('TIMEOUT','请求超时',true);
    }
    // 不转发服务端错误体、URL、请求头或原始异常。
    throw new QQError('NETWORK','网络请求失败',true);
  }
}

export function createQQBot(config:Config=loadEnv(),options:QQOptions={}) {
  const http = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? delay;
  const log = options.log ?? console.log;
  const base = config.QQBOT_SANDBOX ? 'https://sandbox.api.sgroup.qq.com' : 'https://api.sgroup.qq.com';
  const appId = config.QQBOT_APP_ID?.trim();
  const clientSecret = config.QQBOT_CLIENT_SECRET?.trim();
  const target = config.QQBOT_TARGET_OPENID?.trim();
  let cache:{value:string;expires:number}|undefined;
  let refreshing:Promise<string>|undefined;

  async function issue() {
    if (config.DRY_RUN || !appId || !clientSecret) throw new QQError('CONFIG','未启用 QQ 鉴权');
    const init = {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({appId,clientSecret})};
    let url = primary;
    let retried = false;
    for (;;) {
      try {
        const data = await request(http,url,init);
        const ttl = Number(data.expires_in);
        if (typeof data.access_token !== 'string' || !data.access_token.trim() || !Number.isFinite(ttl) || ttl<=0) {
          throw new QQError('INVALID_TOKEN','鉴权响应缺少有效 token 或过期时间');
        }
        cache = {value:data.access_token,expires:Date.now()+ttl*1000};
        return cache.value;
      } catch (err) {
        if (!(err instanceof QQError)) throw err;
        const code = err.code;
        if (url === primary && (code === 'DNS' || code === '404')) {
          log('QQ 鉴权 '+code+'，回退官方备用域名');
          url = fallback;
          continue;
        }
        const retryable = code === '100001' || transient(code);
        if (!retried && retryable) {
          retried = true;
          log('QQ 鉴权 '+code+'，退避 2s 后重试一次');
          await sleep(2000);
          continue;
        }
        throw new QQError(code,alerts[code] ?? 'QQ 鉴权失败',retryable || err.retryable);
      }
    }
  }

  function token() {
    if (cache && cache.expires > Date.now()+1000) return Promise.resolve(cache.value);
    refreshing ??= issue().finally(() => { refreshing = undefined; });
    return refreshing;
  }

  async function authorized(path:string, content?:string, withoutLink?:string) {
    for (let attempt=0; ;attempt++) {
      const auth = 'QQBot '+await token();
      const headers = {Authorization:auth,'Content-Type':'application/json'};
      const payload:QQTextPayload|undefined = content === undefined ? undefined :
        {msg_type:0,content,msg_seq:++sequence};
      try {
        const data = await request(http,base+path,{headers,method:payload ? 'POST' : 'GET',
          body:payload ? JSON.stringify(payload) : undefined});
        return {data,auth};
      } catch (err) {
        if (!(err instanceof QQError)) throw err;
        const code = err.code;
        const action = actions[code] ?? (transient(code) ? '服务异常或超时，退避 2s' : undefined);
        if (code === '401') cache = undefined;
        if (attempt === 0 && action && (payload || code === '401' || transient(code))) {
          log('QQ '+code+'，'+action+'，重试一次');
          if (code === '40034100') await sleep(30000);
          if (transient(code)) await sleep(2000);
          if (content && code === '40054007') content = limit(content,600);
          if (content && code === '40054010') content = withoutLink ?? plainText(content);
          continue;
        }
        const retryable = !!action || err.retryable || code === '40054002' || code === '40034105';
        const hint = code === '40054002' ? '机器人被禁言，下轮重试' :
          code === '403' ? '访问被拒，请检查机器人权限和 IP 白名单' :
          alerts[code] ?? (retryable ? '本轮停止，下轮重试' : 'QQ 接口拒绝请求，请检查配置');
        throw new QQError(code,hint,retryable);
      }
    }
  }

  async function gateway() {
    const {data,auth} = await authorized('/gateway');
    if (typeof data.url !== 'string') throw new QQError('GATEWAY','缺少网关地址');
    let url:URL;
    try { url = new URL(data.url); }
    catch { throw new QQError('GATEWAY','无效的 QQ 网关地址'); }
    if (!url || url.protocol !== 'wss:' || !url.hostname.endsWith('.qq.com') || url.username || url.password) {
      throw new QQError('GATEWAY','无效的 QQ 网关地址');
    }
    return {url:url.href,auth};
  }

  function skip(reason:string):DispatchResult {
    log('QQ skipped '+reason);
    return {status:'skipped',reason};
  }
  async function dispatch(msg:PushMessage):Promise<DispatchResult> {
    if (!config.PUSH_CHANNELS.includes('qqbot')) return skip('未启用 qqbot');
    const content = qqText(msg.text,config.SITE_URL);
    if (!content) return skip('清理后消息为空');
    if ([clientSecret,config.LLM_API_KEY,target].some(value => value &&
      (msg.text.includes(value) || content.includes(value)))) return skip('内容包含凭证或目标标识');
    const missing = !appId || !clientSecret || !target;
    const valid = target && /^[a-zA-Z0-9_-]+$/.test(target);
    if (config.DRY_RUN) {
      const payload:QQTextPayload = {msg_type:0,content,msg_seq:++sequence};
      const masked = target && target.length > 8 ? target.slice(0,2)+'***'+target.slice(-2) : '***';
      log(JSON.stringify({reason:'DRY_RUN'+(missing ? '，缺少配置' : !valid ? '，目标无效' : ''),
        targetType:config.QQBOT_TARGET_TYPE,openid:masked,payload}));
      return {status:'dry-run',payload};
    }
    if (missing) return skip('缺少 QQBOT_APP_ID、QQBOT_CLIENT_SECRET 或 QQBOT_TARGET_OPENID');
    if (!valid) return skip('目标 openid 格式错误');
    const path = '/v2/'+(config.QQBOT_TARGET_TYPE === 'group' ? 'groups' : 'users')+'/'+target+'/messages';
    try {
      const {data} = await authorized(path,content,qqText(msg.text));
      if (typeof data.id !== 'string' || !data.id.trim()) throw new QQError('INVALID_RESPONSE','响应缺少消息 id',true);
      log('QQ 发送成功 '+JSON.stringify({messageId:data.id}));
      return {status:'sent',messageId:data.id};
    } catch (err) {
      const {code,message,retryable} = err instanceof QQError ? err : new QQError('UNKNOWN','QQ 发送异常');
      log('QQ 告警 '+code+' '+message);
      return {status:'failed',error:{code,message,retryable}};
    }
  }

  const channel:PushChannel = {
    name:'qqbot',
    async send(msg) {
      const r = await dispatch(msg);
      if (r.status === 'sent') return {ok:true,messageId:r.messageId};
      return {ok:false,error:r.status === 'failed' ? r.error :
        {code:r.status,message:r.status === 'skipped' ? r.reason : 'DRY_RUN',retryable:false}};
    },
  };
  return {...channel,dispatch,gateway};
}

export function sendQQBot(msg:PushMessage,config:Config=loadEnv(),options:QQOptions={}) {
  return createQQBot(config,options).send(msg);
}
