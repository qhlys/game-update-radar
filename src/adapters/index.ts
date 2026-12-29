import type { GameId, SourceAdapter } from './types';
import { azurlane } from './azurlane';
import { rocom } from './rocom';
import { azurpromilia } from './azurpromilia';

export const adapters = {
  azurlane, rocom, azurpromilia,
} satisfies Record<GameId, SourceAdapter>;

export { azurlane, rocom, azurpromilia };
export { SourceShapeError } from './errors';
