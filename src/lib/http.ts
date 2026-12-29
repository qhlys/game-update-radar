export const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface GetRequest {
  url: string;
  headers?: Record<string, string>;
  redirect?: RequestRedirect;
}

export class SourceRequestError extends Error {
  constructor(readonly status?: number, cause?: unknown) {
    super(status ? `公告请求失败 HTTP ${status}` : '公告请求失败', { cause });
  }
}

// 正文单次请求失败留待下轮。调用者单独检查载荷结构，不能把解析失败当作网络异常。
export async function requestText(request: GetRequest, fetcher: typeof fetch = globalThis.fetch) {
  try {
    const response = await fetcher(request.url, {
      method: 'GET',
      headers: { 'User-Agent': DESKTOP_UA, ...request.headers },
      signal: AbortSignal.timeout(20_000),
      redirect: request.redirect ?? 'follow',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SourceRequestError(response.status);
    }
    return await response.text();
  } catch (error) {
    if (error instanceof SourceRequestError) throw error;
    throw new SourceRequestError(undefined, error);
  }
}

// 每次 discover 创建一个读取器。所有分页共用一次重试额度，重发前重新构造签名。
export function createSourceReader(fetcher: typeof fetch = globalThis.fetch) {
  let retried = false;
  return async function getText(
    build: () => GetRequest,
    shouldRetry?: (body: string) => boolean,
  ): Promise<string> {
    for (;;) {
      const request = build();
      let body: string;
      try {
        body = await requestText(request, fetcher);
      } catch (error) {
        if (retried) {
          if (error instanceof SourceRequestError && error.cause instanceof Error) throw error.cause;
          throw error;
        }
        retried = true;
        continue;
      }
      if (retried || !shouldRetry?.(body)) return body;
      retried = true;
    }
  };
}
