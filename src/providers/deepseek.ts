import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { ExtractedSchema } from '../schema/update';
import { buildExtractionPrompt } from './prompt';
import { ProviderError } from './types';

// DeepSeek strict 要求对象的每一项必填。仅在传输层将可选文本编码为空字符串。
// 数组长度限制由接收端的 ExtractedSchema 执行，避免发送不支持的 minItems / maxItems。
const fields = ExtractedSchema.shape;
const maintenance = fields.maintenance.unwrap();
const optionalText = z.string().transform(value => value === '' ? undefined : value);
const wire = ExtractedSchema.extend({
  version: optionalText,
  maintenance: maintenance.extend({
    start: optionalText, end: optionalText, durationText: optionalText, note: optionalText,
    regions: maintenance.shape.regions.unwrap(),
    kind: z.enum([...maintenance.shape.kind.unwrap().options, '']).transform(v => v || undefined),
  }).transform(m => m.regions.length || m.start || m.end || m.durationText || m.kind || m.note ? m : undefined),
  compensation: z.array(fields.compensation.element.extend({note:optionalText})),
  events: z.array(fields.events.element.extend({
    start:optionalText, end:optionalText, rewards:optionalText, note:optionalText,
  })),
  balanceChanges: z.array(fields.balanceChanges.element.extend({
    before:optionalText, after:optionalText, note:optionalText,
  })),
  tldr: z.array(fields.tldr.element),
  quotes: z.array(fields.quotes.element),
});

const { $schema, ...parameters } = zodToJsonSchema(wire, { $refStrategy:'none', effectStrategy:'input' });
const name = 'game_update';
const reply = z.object({
  choices: z.tuple([z.object({
    finish_reason:z.literal('tool_calls'),
    message:z.object({
      refusal:z.null().optional(),
      tool_calls:z.tuple([z.object({
        type:z.literal('function'),
        function:z.object({name:z.literal(name), arguments:z.string()}),
      })]),
    }),
  })]),
});

export const deepSeekPrompt = buildExtractionPrompt('空字符串') +
  '\n只填一次 game_update 表。没有维护信息时 maintenance 内所有文字填空字符串，regions 填 []。';

export const deepSeekOptions = {
  thinking:{type:'disabled'},
  max_tokens:16384,
  tools:[{type:'function',function:{name,strict:true,description:'按公告原文逐项填表并附原文引用',parameters}}],
  tool_choice:{type:'function',function:{name}},
};

// 仅把一次固定名称的调用参数作为数据读取，绝不执行模型返回的函数。
export function readDeepSeek(value:unknown) {
  const parsed = reply.safeParse(value);
  if (!parsed.success) {
    const truncated = z.object({choices:z.tuple([z.object({finish_reason:z.literal('length')})])});
    if (truncated.safeParse(value).success) throw new ProviderError('模型结果被截断');
    throw new ProviderError('DeepSeek 未返回完整的单份公告表格');
  }
  const args = parsed.data.choices[0].message.tool_calls[0].function.arguments;
  let data:unknown;
  try { data = JSON.parse(args); }
  catch { throw new ProviderError('DeepSeek 表格参数不是有效 JSON'); }
  const result = wire.safeParse(data);
  if (!result.success) throw new ProviderError('DeepSeek 公告表格结构不符');
  return result.data;
}
