import { expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env';

it('缺少所有凭证仍可离线启动且默认 dry-run', () => {
  expect(loadEnv({})).toMatchObject({ DRY_RUN:true, QQBOT_TARGET_TYPE:'group', PUSH_FOLLOWUP:true });
  expect(loadEnv({ LLM_API_KEY:'' }).LLM_API_KEY).toBeUndefined();
});
it('字符串 false 和 true 必须按字面解析', () => {
  expect(loadEnv({ DRY_RUN:'false', QQBOT_SANDBOX:'true' })).toMatchObject({ DRY_RUN:false, QQBOT_SANDBOX:true });
});
it('不接受可能导致误发的拼写', () => {
  expect(() => loadEnv({ DRY_RUN:'0' })).toThrow();
});
it('禁止 URL 开关进入 QQ 配置', () => {
  expect(loadEnv({QQBOT_INCLUDE_URL:'true'})).not.toHaveProperty('QQBOT_INCLUDE_URL');
});
