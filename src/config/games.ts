import { z } from 'zod';

export const GameIdSchema = z.enum(['azurlane', 'rocom', 'azurpromilia']);
export type GameId = z.infer<typeof GameIdSchema>;

export const games = {
  azurlane: { name: '碧蓝航线', short: '碧蓝', color: '#2f62c9', tint: '#e9effb' },
  rocom: { name: '洛克王国：世界', short: '洛克', color: '#6a4fd6', tint: '#eeeafb' },
  azurpromilia: { name: '蓝色星原：旅谣', short: '蓝原', color: '#bf5a28', tint: '#faeee5' },
} as const satisfies Record<GameId, {name: string; short: string; color: string; tint: string}>;
