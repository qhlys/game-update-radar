import { digestText, qqText } from '../../push/templates';
import type { Entry } from './site';

export function previewMessage(entry: Entry,site?:string) {
  if (entry.status !== 'checked' || !entry.facts || entry.facts.confidence === 'low') return '';
  return qqText(digestText(entry,entry.facts),site);
}
