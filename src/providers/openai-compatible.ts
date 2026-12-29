import { z } from 'zod';
import type { Config } from '../config/env';
import { extractionPrompt, responseFormat } from './prompt';
import { deepSeekOptions, deepSeekPrompt, readDeepSeek } from './deepseek';
import { ProviderError, type ExtractionProvider } from './types';

const envelope = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal('stop'),
    message: z.object({ content: z.string(), refusal: z.null().optional() }),
  })).nonempty(),
});

export function createCompatibleProvider(
  config: Pick<Config, 'LLM_API_KEY' | 'LLM_BASE_URL' | 'LLM_MODEL'>,
  fetcher: typeof fetch = globalThis.fetch,
): ExtractionProvider {
  const { LLM_API_KEY: key, LLM_MODEL: model, LLM_BASE_URL: base } = config;
  const deepSeek = !!base && URL.canParse(base) && new URL(base).origin === 'https://api.deepseek.com';
  return {
    name: deepSeek ? 'deepseek' : 'openai-compatible',
    async extract({ markdown }) {
      if (!key || !model || !base) throw new ProviderError('缺少模型配置');
      const url = new URL(base);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
        throw new ProviderError('模型基址无效');
      }
      const path = url.pathname.replace(/\/+$/, '');
      if (deepSeek && !['', '/v1', '/beta'].includes(path)) throw new ProviderError('模型基址无效');
      url.pathname = (deepSeek ? '/beta' : path) + '/chat/completions';
      const signal = AbortSignal.timeout(60_000);
      const response = await fetcher(url.toString(), {
        method: 'POST', redirect: 'error', signal,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, temperature: 0,
          ...(deepSeek ? deepSeekOptions : {response_format:responseFormat}),
          messages: [
            { role: 'system', content: deepSeek ? deepSeekPrompt : extractionPrompt },
            { role: 'user', content: JSON.stringify({ markdown }) },
          ],
        }),
      }).catch(() => { throw new ProviderError(signal.aborted ? '模型请求超时' : '模型网络请求失败'); });
      if (!response.ok) throw new ProviderError(`模型请求失败 HTTP ${response.status}`);
      const data:unknown = await response.json().catch(() => {
        throw new ProviderError(signal.aborted ? '模型请求超时' : '模型响应不是 JSON');
      });
      if (deepSeek) return readDeepSeek(data);
      const result = envelope.safeParse(data);
      if (!result.success) throw new ProviderError('模型响应缺失、被拒绝或未完成');
      // 仅还原对象上的可空字段，数组中非法的 null 留给本地 schema 拒绝。
      return JSON.parse(result.data.choices[0].message.content, function (_k, value) {
        return value === null && !Array.isArray(this) ? undefined : value;
      }) as unknown;
    },
  };
}
