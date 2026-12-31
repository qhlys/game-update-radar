import type { RawAnnouncement } from '../adapters/types';

// 公开日志只允许本地定义的故障分类。禁止拼入远端错误体、模型输出或请求参数。
type ProviderProblem = '缺少模型配置' | '模型基址无效' | '模型请求超时' | '模型网络请求失败'
  | '模型响应不是 JSON' | '模型响应缺失、被拒绝或未完成' | '模型结果被截断'
  | 'DeepSeek 未返回完整的单份公告表格' | 'DeepSeek 公告表格结构不符'
  | 'DeepSeek 表格参数不是有效 JSON' | `模型请求失败 HTTP ${number}`;

export class ProviderError extends Error {
  constructor(readonly problem:ProviderProblem, readonly field?:string, readonly code?:string) { super(problem); }
}

export interface ExtractionInput extends Pick<RawAnnouncement,
  'gameId' | 'externalId' | 'title' | 'publishedAt'> {
  markdown: string;
}

export interface ExtractionProvider {
  readonly name: string;
  extract(input: ExtractionInput): Promise<unknown>;
}
