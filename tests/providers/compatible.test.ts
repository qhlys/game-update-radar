import { expect, it } from 'vitest';
import { createExtractionProvider } from '../../src/providers';
import { extractAndValidate } from '../../src/pipeline/extract';
import { loadEnv } from '../../src/config/env';
import { example } from '../helpers/extraction';
import { mockFetch } from '../helpers/mock-fetch';

const config = loadEnv({LLM_API_KEY:'fake-test-only',LLM_MODEL:'test-model',LLM_BASE_URL:'https://model.invalid/v1/'});
const envelope = (content: unknown) => Response.json({
  choices:[{finish_reason:'stop',message:{content:JSON.stringify(content),refusal:null}}],
});

it('结构化输出使用严格 schema、temperature 0，只提交正文，不发送站点信息', async () => {
  const {input,data} = example();
  const fetch = mockFetch(envelope({...data,version:null,maintenance:{...data.maintenance,note:null}}));
  const provider = createExtractionProvider(config,fetch);
  const result = await extractAndValidate(input,provider);
  expect(result.validation.ok).toBe(true);
  expect(result.extracted?.version).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url,init] = fetch.mock.calls[0]!;
  expect(url).toBe('https://model.invalid/v1/chat/completions');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fake-test-only');
  const payload = JSON.parse(String(init?.body));
  expect(payload).toMatchObject({model:'test-model',temperature:0,
    response_format:{type:'json_schema',json_schema:{strict:true}}});
  expect(JSON.parse(payload.messages[1].content)).toEqual({markdown:input.markdown});
  expect(payload.messages[0].content).toContain('换算时区');
  expect(init?.body).not.toContain('fake-test-only');
  const schema = payload.response_format.json_schema.schema;
  expect(schema.required.sort()).toEqual(Object.keys(schema.properties).sort());
  expect(schema.additionalProperties).toBe(false);
  expect(schema.properties.tldr).toMatchObject({minItems:3,maxItems:5});
  expect(schema.properties.quotes.items.required).toEqual(['field','quote']);
  expect(schema.properties.compensation.items.additionalProperties).toBe(false);
  expect(schema.properties.confidence.enum).toEqual(['high','medium','low']);
});

it('不信任模型输出，伪造数字被独立校验层拦截，模型只调用一次', async () => {
  const {input,data} = example();
  data.tldr[0] = '补偿石油×9999';
  const fetch = mockFetch(envelope(data));
  const result = await extractAndValidate(input,createExtractionProvider(config,fetch));
  expect(result.review).toBe('needsReview');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('截断、拒答、非 JSON、网络或上游错误均不采纳', async () => {
  for (const response of [
    new Response('error',{status:500}),new Error('timeout'),new Response('no json'),
    Response.json({choices:[{finish_reason:'length',message:{content:'{}'}}]}),
    Response.json({choices:[{finish_reason:'stop',message:{refusal:'no',content:'{}'}}]}),
    Response.json({choices:[{finish_reason:'stop',message:{content:'invalid'}}]}),
  ]) {
    const fetch = mockFetch(response);
    const result = await extractAndValidate(example().input,createExtractionProvider(config,fetch));
    expect(result.review).toBe('needsReview');
    expect(result.validation.ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

it('缺少配置或地址不安全时不发送凭证', async () => {
  for (const change of [{LLM_MODEL:undefined},{LLM_BASE_URL:undefined},{LLM_BASE_URL:'http://test.invalid/'}]) {
    const fetch = mockFetch();
    const provider = createExtractionProvider({...config,...change},fetch);
    expect((await extractAndValidate(example().input,provider)).review).toBe('needsReview');
    expect(fetch).not.toHaveBeenCalled();
  }
});
