import type { GameId } from '../config/games';
import type { ISODateTime } from '../lib/time';
export type { GameId, ISODateTime };

export interface RawAnnouncement {
  gameId: GameId;
  externalId: string;
  title: string;
  publishedAt: ISODateTime;
  url: string;
  extra?: Record<string, string>;
}

export type FetchBodyResult =
  | { status: 'ready'; markdown: string; sourceUrl: string; sourceName: string }
  | { status: 'pending'; reason: string };

export interface SourceAdapter {
  readonly gameId: GameId;
  discover(): Promise<RawAnnouncement[]>;
  fetchBody(raw: RawAnnouncement): Promise<FetchBodyResult>;
}
