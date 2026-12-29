import { z } from 'zod';

const bool = (fallback: boolean) => z.enum(['true', 'false'])
  .default(fallback ? 'true' : 'false').transform(value => value === 'true');
const optional = (type = z.string().min(1)) =>
  z.preprocess(value => value === '' ? undefined : value, type.optional());

const Config = z.object({
  DRY_RUN: bool(true),
  PUSH_CHANNELS: z.string().default('qqbot').transform(s => s.split(',').map(v => v.trim()))
    .pipe(z.array(z.enum(['qqbot','wecom','feishu','bark']))),
  PUSH_FOLLOWUP: bool(true),
  PUSH_REMINDER: bool(false),
  QQBOT_APP_ID: optional(),
  QQBOT_CLIENT_SECRET: optional(),
  QQBOT_TARGET_OPENID: optional(),
  QQBOT_TARGET_TYPE: z.enum(['group', 'user']).default('group'),
  QQBOT_SANDBOX: bool(false),
  LLM_API_KEY: optional(),
  LLM_BASE_URL: optional(z.string().url()),
  LLM_MODEL: optional(),
  SITE_URL: optional(z.string().url()),
});

export type Config = z.infer<typeof Config>;

export function loadEnv(env: NodeJS.ProcessEnv = process.env): Config {
  return Config.parse(env);
}
