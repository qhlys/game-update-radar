import { expect, it } from 'vitest';
import { validateExtraction } from '../../src/pipeline/validate';
import { example } from '../helpers/extraction';

it('逐字段定位，容许空白归一化，重复引用不会增加引用计数', () => {
  const {input,data} = example();
  input.markdown += '\n石油×2000 \n\t 物资×4000';
  data.quotes[5]!.quote = '石油×2000 物资×4000';
  data.quotes.push(data.quotes[0]!);
  const result = validateExtraction(input,data);
  expect(result.validation).toEqual({ok:true,refs:7,issues:[]});
  expect(result.extracted?.maintenance).toEqual({
    start:'2026-12-24T10:00:00+08:00',end:'2026-12-24T16:00:00+08:00',
  });
  expect(result.extracted?.unknowns).toEqual(expect.arrayContaining(['版本号','维护时长','维护类型','涉及区服']));
  expect(data.maintenance?.end).toBe('16:00');
  expect(data.unknowns).toEqual([]);
});

it.each(['缺少引用','引用拼接','错误字段路径','额外伪造引用','正文有数字但证据没有','完整数字截断',
  '仅数字原文存在','编造结论','交换补偿','遗漏地区引用','缺失事件引用','未说明中虚构数字','数量精度','百分号丢失'])
  ('拒绝 %s', scenario => {
    const {input,data} = example();
    switch (scenario) {
      case '缺少引用': data.quotes.shift(); break;
      case '引用拼接': data.quotes[0]!.quote = '补偿…2000'; break;
      case '错误字段路径': data.quotes[0]!.field = 'tldr'; break;
      case '额外伪造引用': data.quotes.push({field:'tldr[0]',quote:'不存在的引文'}); break;
      case '正文有数字但证据没有': data.tldr[0] = '补偿石油×4000'; break;
      case '完整数字截断': data.tldr[0] = data.quotes[0]!.quote = '补偿石油×200'; break;
      case '仅数字原文存在': data.tldr[0] = '补偿石油×200'; break;
      case '编造结论': data.tldr[2] = '新增限定角色'; break;
      case '交换补偿':
        data.compensation[0]!.qty = '×4000';
        input.markdown += '\n石油×2000、物资×4000';
        data.quotes[6]!.quote = '石油×2000、物资×4000';
        break;
      case '遗漏地区引用': data.maintenance!.regions = ['安卓']; break;
      case '缺失事件引用': data.events = [{name:'冬季活动'}]; break;
      case '未说明中虚构数字': data.unknowns.push('截止时间 23:59'); break;
      case '数量精度': input.markdown = input.markdown.replace('×2000','×2000.5'); break;
      case '百分号丢失': input.markdown = input.markdown.replace('×2000','×2000%'); break;
    }
    const checked = validateExtraction(input,data);
    expect(checked.review).toBe('needsReview');
    expect(checked.validation.ok).toBe(false);
    expect(checked.validation.issues.length).toBeGreaterThan(0);
  });

it('深层引文逐项绑定，遗漏 before 和 rewards 进入 unknowns', () => {
  const {input,data} = example();
  data.highlights.push({title:'冬季活动',detail:'开放冬季活动'});
  data.events.push({name:'冬季活动'});
  data.balanceChanges.push({target:'测试角色',after:'倍率 125%'});
  data.qol.push('操作优化');
  data.fixes.push('修复卡顿');
  data.maintenance!.regions = ['安卓'];
  const evidence = {
    'highlights[0].title':'冬季活动','highlights[0].detail':'开放冬季活动',
    'events[0].name':'冬季活动','balanceChanges[0].target':'测试角色',
    'balanceChanges[0].after':'倍率 125%','qol[0]':'操作优化','fixes[0]':'修复卡顿',
    'maintenance.regions[0]':'安卓',
  };
  for (const [field,quote] of Object.entries(evidence)) {
    input.markdown += '\n'+quote;
    data.quotes.push({field,quote});
  }
  const checked = validateExtraction(input,data);
  expect(checked.validation.issues).toEqual([]);
  expect(checked.extracted?.unknowns).toEqual(expect.arrayContaining(['测试角色调整前数值','「冬季活动」奖励']));
  data.balanceChanges[0]!.after = '倍率 25%';
  expect(validateExtraction(input,data).review).toBe('needsReview');
});

it.each([null,[],{}, {tldr:['单条']}, {unknowns:[]}, '非 JSON'])
  ('拒绝不合规格的结构 %j', value => {
    const result = validateExtraction(example().input,value);
    expect(result.review).toBe('needsReview');
    expect(result.extracted).toBeUndefined();
  });

it('空补偿保持空数组，无时长不从起止钟点计算', () => {
  const {input,data} = example();
  data.compensation = [];
  data.quotes = data.quotes.filter(q => !q.field.startsWith('compensation'));
  const result = validateExtraction(input,data);
  expect(result.extracted?.compensation).toEqual([]);
  expect(result.extracted?.unknowns).toContain('维护补偿');
  expect(result.extracted?.maintenance?.durationText).toBeUndefined();
});
