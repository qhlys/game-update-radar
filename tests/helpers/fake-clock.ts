export function fakeClock(start: string) {
  let ms = Date.parse(start);
  if (!Number.isFinite(ms)) throw new Error('无效的测试时间');
  return {
    now: () => ms,
    sleep: async (delay: number) => { ms += delay; },
  };
}
