import { expect, it } from 'vitest';
import { ExtractedSchema } from '../../src/schema/update';
import { jsonFixture } from '../helpers/fixtures';

const example = ExtractedSchema.parse(jsonFixture('azurlane/extracted-18756.json'));
it.each([{ confidence:'probably' }, { quotes:[] }, { quotes:[{ field:'tldr[0]', quote:' ' }] },
  { tldr:['一条'] }, { tldr:Array(6).fill('超限') }, { compensation:[{ name:'石油', qty:2000 }] },
  { invented:true }])('校验强约束 %j', patch => {
    expect(ExtractedSchema.safeParse({ ...example, ...patch }).success).toBe(false);
  });
it('保留原文时间表达和数量符号', () => {
  expect(example.maintenance?.start).toBe('12月24日10:00');
  expect(example.compensation[0]?.qty).toBe('×2000');
});
