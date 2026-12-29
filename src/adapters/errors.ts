import type { GameId } from './types';
import { games } from '../config/games';

export class SourceShapeError extends Error {
  override readonly name = 'SourceShapeError';
  constructor(
    readonly gameId: GameId,
    readonly stage: 'discover' | 'fetchBody',
    message: string,
    readonly field?: string,
  ) {
    super(`数据源待修复（${games[gameId].name}） ${message}`);
  }
}
