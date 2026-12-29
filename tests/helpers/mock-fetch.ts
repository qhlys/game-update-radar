import { vi } from 'vitest';

export function mockFetch(...responses: (Response | Error)[]) {
  return vi.fn<typeof fetch>(async () => {
    const next = responses.shift();
    if (!next) throw new Error('模拟响应已用尽');
    if (next instanceof Error) throw next;
    return next;
  });
}
