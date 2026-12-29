import { z } from 'zod';
import { GameIdSchema } from '../config/games';
import { ISODateTimeSchema as time } from '../lib/time';

const text = z.string().refine(value => value.trim().length > 0, '内容不能为空');
const texts = z.array(text);
const link = z.string().url().regex(/^https?:\/\//i);
export const ExternalIdSchema = z.string().regex(/^[0-9]+$/);
export const BodyStatusSchema = z.enum(['ready', 'pending', 'degraded']);
export type BodyStatus = z.infer<typeof BodyStatusSchema>;
const kind = z.enum(['停机维护', '不停机更新', '赛季更替', '港区改建', '版本更新']);
export type MaintenanceKind = z.infer<typeof kind>;
const evidence = z.object({ field: text, quote: text }).strict();
export type EvidenceQuote = z.infer<typeof evidence>;

// 抽取接口保留原文时间，时区解析与证据核验由管线负责。
export const ExtractedSchema = z.object({
  version: text.optional(),
  maintenance: z.object({
    start: text.optional(), end: text.optional(), durationText: text.optional(),
    kind: kind.optional(), regions: texts.optional(), note: text.optional(),
  }).strict().optional(),
  compensation: z.array(z.object({ name: text, qty: text, note: text.optional() }).strict()),
  tldr: texts.min(3).max(5),
  highlights: z.array(z.object({ title: text, detail: text }).strict()),
  events: z.array(z.object({
    name: text, start: text.optional(), end: text.optional(),
    rewards: text.optional(), note: text.optional(),
  }).strict()),
  balanceChanges: z.array(z.object({
    target: text, before: text.optional(), after: text.optional(), note: text.optional(),
  }).strict()),
  qol: texts,
  fixes: texts,
  unknowns: texts,
  quotes: z.array(evidence).min(1),
  confidence: z.enum(['high', 'medium', 'low']),
}).strict();
export type Extracted = z.infer<typeof ExtractedSchema>;

const validation = z.object({
  ok: z.boolean(),
  refs: z.number().int().nonnegative(),
  issues: z.array(z.object({ field: text, reason: text }).strict()),
}).strict();
export type ValidationResult = z.infer<typeof validation>;

const diff = z.object({ added: texts, changed: texts, removed: texts, against: text }).strict();
export type UpdateDiff = z.infer<typeof diff>;

const review = z.enum(['ok', 'needsReview']);
export type ReviewStatus = z.infer<typeof review>;

export const UpdateRecordSchema = z.object({
  schemaVersion: z.literal(1),
  gameId: GameIdSchema,
  externalId: ExternalIdSchema,
  title: text,
  publishedAt: time,
  updatedAt: time,
  urls: z.object({ official: link, bodySource: link.optional() }).strict(),
  bodyStatus: BodyStatusSchema,
  body: z.object({
    // 全文仅在抽取和校验期间使用，持久化时保留出处与字段引文。
    markdown: text.optional(), sourceName: text, sourceUrl: link, fetchedAt: time,
  }).strict().optional(),
  extracted: ExtractedSchema.optional(),
  validation,
  review,
  diff: diff.optional(),
  firstSeenAt: time,
  lastTryAt: time.optional(),
  tries: z.number().int().nonnegative(),
}).strict().superRefine((r, ctx) => {
  const invalid = (field: string, message: string) =>
    ctx.addIssue({ code: 'custom', path: [field], message });
  if (r.bodyStatus !== 'ready') {
    if (r.body || r.extracted || r.diff || r.validation.ok || r.validation.refs > 0) {
      invalid('bodyStatus', '正文未就绪时不得附带正文、抽取、差异或已核对标记');
    }
    return;
  }
  if (r.validation.ok && (!r.extracted || !r.validation.refs || r.validation.issues.length)) {
    invalid('validation', '通过校验需要抽取结果、有效引用且无错误');
  }
  if ((!r.validation.ok || r.extracted?.confidence === 'low') && r.review !== 'needsReview') {
    invalid('review', '校验失败或低置信度必须标为待核对');
  }
});
export type UpdateRecord = z.infer<typeof UpdateRecordSchema>;
