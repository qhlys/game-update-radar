import { z } from 'zod';
import { GameIdSchema } from '../config/games';
import { ISODateTimeSchema } from '../lib/time';

const count = z.number().int().nonnegative();
export const SourceStatusSchema = z.object({
  checkedAt: ISODateTimeSchema,
  status: z.enum(['ok', 'shapeError', 'unavailable']),
  requests: count,
  elapsedMs: count,
  matched: count.optional(),
  latestPublishedAt: ISODateTimeSchema.optional(),
  firstCheckedAt: ISODateTimeSchema.optional(),
}).strict();

export const StatusSchema = z.record(GameIdSchema, SourceStatusSchema);
export type SourceStatus = z.infer<typeof SourceStatusSchema>;
export type Status = z.infer<typeof StatusSchema>;
