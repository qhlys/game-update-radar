import { vi } from 'vitest';
import { loadEnv } from '../../src/config/env';

// 仅供本地 mock 的占位值。
export const env = {DRY_RUN:'false',QQBOT_APP_ID:'mock-app',QQBOT_CLIENT_SECRET:'mock-only-secret',
  QQBOT_TARGET_OPENID:'mock-openid-123456789'};
export const auth = {access_token:'mock-auth',expires_in:'7200'};
export const sent = {id:'mock-id',timestamp:'123'};
export const text = {kind:'digest' as const,text:'维护 12/24 10:00–16:00'};
export const status = (code:number) => Response.json({},{status:code});

export function mock(...responses:unknown[]) {
  const http = vi.fn<typeof fetch>(async () => {
    if (!responses.length) throw new Error('mock 响应不足');
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : Response.json(next);
  });
  const sleep = vi.fn(async (_ms:number) => {});
  const log = vi.fn((_line:string) => {});
  return {config:loadEnv(env),fetch:http,sleep,log,
    body:(index:number) => JSON.parse(String(http.mock.calls[index]![1]!.body)),
    logs:() => log.mock.calls.flat().join('\n')};
}
