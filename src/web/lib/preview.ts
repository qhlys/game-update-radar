import { digestText } from '../../push/templates';
import type { Entry } from './site';

export function previewMessage(entry: Entry) {
  if (entry.status !== 'checked' || !entry.facts || entry.facts.confidence === 'low') return '';
  return digestText(entry,entry.facts);
}
