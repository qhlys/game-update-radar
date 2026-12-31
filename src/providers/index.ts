import { loadEnv, type Config } from '../config/env';
import { createFixtureProvider, MissingFixtureError } from './fixture';
import { createCompatibleProvider } from './openai-compatible';
import type { ExtractionProvider } from './types';

export function createExtractionProvider(config: Config = loadEnv(), fetcher?: typeof fetch,
  log?: (message:string) => void): ExtractionProvider {
  const reviewed = createFixtureProvider();
  if (!config.LLM_API_KEY) return reviewed;
  const online = createCompatibleProvider(config, fetcher);
  return {
    name: online.name,
    async extract(input) {
      const id = input.gameId + ':' + input.externalId;
      // 只在没有完全匹配的标注时调用模型。两条路径都由管线统一校验。
      try {
        const data = await reviewed.extract(input);
        log?.('抽取 ' + id + ' 全文一致，使用人工标注');
        return data;
      } catch (error) {
        if (!(error instanceof MissingFixtureError)) throw error;
      }
      log?.('抽取 ' + id + ' 使用 ' + online.name);
      return online.extract(input);
    },
  };
}
export type { ExtractionInput, ExtractionProvider } from './types';
