import { expect, it } from 'vitest';
import { runFixtures } from '../../scripts/fixture-run';
import sample from '../../fixtures/azurlane/extracted-18756.json';
import { loadEnv } from '../../src/config/env';
import { extractAndValidate, extractUpdate } from '../../src/pipeline/extract';
import { createExtractionProvider } from '../../src/providers';
import { createCompatibleProvider } from '../../src/providers/openai-compatible';
import { canPushDigest } from '../../src/push/policy';
import { example, raw } from '../helpers/extraction';
import { mockFetch } from '../helpers/mock-fetch';

const config = loadEnv({
  LLM_API_KEY:'fake-test-only', LLM_BASE_URL:'https://api.deepseek.com', LLM_MODEL:'deepseek-flash',
});
const call = (data:unknown) => ({type:'function',function:{name:'game_update',arguments:JSON.stringify(data)}});
const reply = (calls:unknown[],finish_reason='tool_calls') => Response.json({
  choices:[{finish_reason,message:{content:null,tool_calls:calls}}],
});
const empty = {kind:'',note:'',durationText:'',regions:[],start:'',end:''};
function table() {
  const {data} = example();
  return {...data,version:'',maintenance:{...empty,...data.maintenance},
    compensation:data.compensation.map(item=>({...item,note:''}))};
}

it('真实公告 18756 的人工标注模拟严格填表响应，保留 13 项证据与上海时间',async()=>{
  const {azurlane} = await runFixtures();
  const fetch = mockFetch(reply([call({...sample,version:'',
    maintenance:{...empty,...sample.maintenance},
    compensation:sample.compensation.map(item=>({...item,note:''})),
    events:sample.events.map(event=>({...event,start:'',end:'',rewards:'',note:''})),
  })]));
  const provider = createCompatibleProvider(config,fetch);
  const markdown = azurlane.body!.markdown!;
  const result = await extractAndValidate({...azurlane,markdown},provider);
  expect(result.validation).toEqual({ok:true,issues:[],refs:13});
  expect(result.extracted?.maintenance?.end).toBe('2026-12-24T16:00:00+08:00');
  expect(result.extracted?.unknowns).toContain('版本号');
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url,init] = fetch.mock.calls[0]!;
  expect(url).toBe('https://api.deepseek.com/beta/chat/completions');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fake-test-only');
  expect(init?.body).not.toContain('fake-test-only');
  const body = JSON.parse(String(init?.body));
  expect(body).toMatchObject({model:'deepseek-flash',temperature:0,thinking:{type:'disabled'},
    tool_choice:{type:'function',function:{name:'game_update'}}});
  expect(body.response_format).toBeUndefined();
  expect(body.tools).toHaveLength(1);
  expect(body.tools[0].function).toMatchObject({name:'game_update',strict:true});
  expect(JSON.parse(body.messages[1].content)).toEqual({markdown});
  expect(body.messages[0].content).toContain('空字符串');
  const schema = body.tools[0].function.parameters;
  expect(JSON.stringify(schema)).not.toMatch(/minItems|maxItems|minLength|maxLength|"null"|\$ref/);
  expect(schema.properties.compensation.items.properties.qty.pattern).toBeTruthy();
  expect(schema.properties.quotes.items.properties.field.pattern).toBeTruthy();
  expect(body.messages[0].content).toContain('禁止概括');
  for (const item of [schema,schema.properties.maintenance,schema.properties.quotes.items,
    schema.properties.compensation.items,schema.properties.events.items,schema.properties.balanceChanges.items]) {
    expect(item.additionalProperties).toBe(false);
    expect(item.required.sort()).toEqual(Object.keys(item.properties).sort());
  }
});

it('版本和维护信息缺失进入 unknowns，允许直接配置 beta 基址',async()=>{
  const {input} = example();
  const data = table();
  const fetch = mockFetch(reply([call({...data,maintenance:empty,
    quotes:data.quotes.filter(q=>!q.field.startsWith('maintenance.'))})]));
  const provider = createExtractionProvider({...config,LLM_BASE_URL:'https://api.deepseek.com/beta/'},fetch);
  const result = await extractAndValidate(input,provider);
  expect(result.review).toBe('ok');
  expect(result.extracted?.maintenance).toBeUndefined();
  expect(result.extracted?.unknowns).toContain('维护开始时间');
  expect(fetch.mock.calls[0]![0]).toBe('https://api.deepseek.com/beta/chat/completions');
});

it('DeepSeek 伪造数量、低置信、缺失引用、条数不合规、多个调用与异常响应均禁止推送',async()=>{
  const data = table();
  const {body} = example();
  for (const response of [
    reply([call({...data,compensation:[{name:'石油',qty:'×9999',note:''}]})]),
    reply([call({...data,confidence:'low'})]), reply([call({...data,quotes:[]})]),
    reply([call({...data,tldr:data.tldr.slice(0,2),quotes:data.quotes.filter(q=>q.field!=='tldr[2]')})]),
    reply([call(data),call(data)]),reply([call(data)],'length'),
    reply([{type:'function',function:{name:'other',arguments:JSON.stringify(data)}}]),
    reply([call({...data,version:null})]), reply([call({...data,extra:'unknown'})]),
    new Response('error',{status:402}),
  ]) {
    const fetch = mockFetch(response);
    const record = await extractUpdate(raw,body,{provider:createExtractionProvider(config,fetch)});
    expect(record.review).toBe('needsReview');
    expect(canPushDigest(record)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

it('非官方地址不切换协议，DeepSeek 基址误填完整接口时不提交密钥',async()=>{
  const fetch = mockFetch();
  expect(createExtractionProvider({...config,LLM_BASE_URL:'https://api.deepseek.com.example.org'},fetch).name)
    .toBe('openai-compatible');
  const provider = createExtractionProvider({...config,LLM_BASE_URL:'https://api.deepseek.com/chat/completions'},fetch);
  expect((await extractAndValidate(example().input,provider)).review).toBe('needsReview');
  expect(fetch).not.toHaveBeenCalled();
});

it('失败原因区分 HTTP、截断、协议与参数格式，不回显远端内容',async()=>{
  for (const [response,reason] of [
    [new Response('sensitive',{status:402}),'模型请求失败 HTTP 402'],
    [new Error('sensitive'),'模型网络请求失败'],
    [new Response('sensitive'),'模型响应不是 JSON'],
    [reply([call(table())],'length'),'模型结果被截断'],
    [reply([]),'DeepSeek 未返回完整的单份公告表格'],

    [reply([{type:'function',function:{name:'game_update',arguments:'sensitive'}}]),'DeepSeek 表格参数不是有效 JSON'],
  ] as const) {
    const fetch = mockFetch(response);
    const result = await extractAndValidate(example().input,createExtractionProvider(config,fetch));
    expect(result.review).toBe('needsReview');
    expect(result.validation.issues).toEqual([{field:'provider',reason}]);
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

it('联网配置下只有同游戏、同 ID、全文一致才优先使用标注，修改正文后模型拒绝仍待核对',async()=>{
  const {azurlane,azurpromilia} = await runFixtures();
  const fetch = mockFetch(...Array.from({length:3},()=>reply([call({...table(),confidence:'low'})])));
  const logs:string[] = [];
  const provider = createExtractionProvider(config,fetch,line=>logs.push(line));
  for (const row of [azurlane,azurpromilia]) {
    const result = await extractAndValidate({...row,markdown:row.body!.markdown!},provider);
    expect(result.validation).toEqual(row.validation);
    expect(result.review).toBe('ok');
  }
  expect(fetch).not.toHaveBeenCalled();
  const input = {...azurlane,markdown:azurlane.body!.markdown!};
  for (const changed of [
    {...input,markdown:input.markdown+'改'}, {...input,externalId:'18757'}, {...input,gameId:'rocom' as const},
  ]) {
    expect((await extractAndValidate(changed,provider)).review).toBe('needsReview');
  }
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(logs.filter(line=>line.includes('人工标注'))).toHaveLength(2);
  expect(logs.filter(line=>line.includes('deepseek'))).toHaveLength(3);
});

it('必填文本为空、路径不合法或有未知属性时，错误只包含本地字段和分类',async()=>{
  for (const [change,field] of [
    [{compensation:[{name:'sensitive',qty:'  ',note:''}]},'compensation.0.qty'],
    [{quotes:[{field:'sensitive!!',quote:'sensitive'}]},'quotes.0.field'],
    [{sensitive:'sensitive'},'root'],
    [{events:[{name:'',start:'',end:'',note:'',rewards:''}]},'events.0.name'],
  ] as const) {
    const fetch = mockFetch(reply([call({...table(),...change})]));
    const result = await extractAndValidate(example().input,createExtractionProvider(config,fetch));
    expect(result.review).toBe('needsReview');
    expect(result.validation.issues[0]?.field).toBe(field);
    expect(result.validation.issues[0]?.reason).toContain('DeepSeek 公告表格结构不符');
    expect(JSON.stringify(result)).not.toContain('sensitive');
  }
});
