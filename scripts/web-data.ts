import { readRecords, readStatuses } from '../src/lib/records';
import { projectRecord, sortEntries, type Site } from '../src/web/lib/site';

export async function loadWebData(root:string,url:string): Promise<Site> {
  const statuses = await readStatuses(root);
  const records = await readRecords(root);
  const entries = sortEntries(Array.from(records.values(),projectRecord));
  return {entries,statuses,sample:false,url};
}
