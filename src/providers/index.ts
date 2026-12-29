import { loadEnv, type Config } from '../config/env';
import { createFixtureProvider } from './fixture';
import { createCompatibleProvider } from './openai-compatible';
import type { ExtractionProvider } from './types';

export function createExtractionProvider(config: Config = loadEnv(), fetcher?: typeof fetch): ExtractionProvider {
  return config.LLM_API_KEY ? createCompatibleProvider(config, fetcher) : createFixtureProvider();
}
export type { ExtractionInput, ExtractionProvider } from './types';
