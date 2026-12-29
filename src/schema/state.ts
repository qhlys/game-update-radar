import { z } from 'zod';
import { GameIdSchema, type GameId } from '../config/games';
import { ISODateTimeSchema as time } from '../lib/time';
import { BodyStatusSchema, ExternalIdSchema } from './update';

export type RecordKey = `${GameId}:${string}`;
export const RecordKeySchema = z.string().refine((key): key is RecordKey => {
  const [game, id, ...rest] = key.split(':');
  return !rest.length && GameIdSchema.safeParse(game).success && ExternalIdSchema.safeParse(id).success;
}, '无效的公告键');

export const AnnouncementStateSchema = z.object({
  firstSeenAt: time,
  bodyStatus: BodyStatusSchema,
  tries: z.number().int().nonnegative(),
  lastTryAt: time.optional(),
  // 首发快照、静默历史和上线后的新公告。只有 QQ 确认成功才写 pushed 时间。
  autoPush: z.enum(['initial','history','update']).optional(),
  pushedFlashAt: time.nullish(),
  pushedDigestAt: time.nullish(),
  remindedAt: time.nullish(),
  failCount: z.number().int().nonnegative(),
  // 权限失败单独计数，避免普通网络故障耗尽三轮额度。
  permissionFails: z.number().int().nonnegative().optional(),
  blockedCode: z.enum(['40034101','40054003','40054016']).optional(),
}).strict();
export type AnnouncementState = z.infer<typeof AnnouncementStateSchema>;
export type PushPlan = ReadonlyMap<RecordKey, NonNullable<AnnouncementState['autoPush']>>;
export const PipelineStateSchema = z.record(RecordKeySchema, AnnouncementStateSchema);
export type PipelineState = z.infer<typeof PipelineStateSchema>;
