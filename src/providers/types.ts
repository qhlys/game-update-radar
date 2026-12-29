import type { RawAnnouncement } from '../adapters/types';

export interface ExtractionInput extends Pick<RawAnnouncement,
  'gameId' | 'externalId' | 'title' | 'publishedAt'> {
  markdown: string;
}

export interface ExtractionProvider {
  readonly name: string;
  extract(input: ExtractionInput): Promise<unknown>;
}
