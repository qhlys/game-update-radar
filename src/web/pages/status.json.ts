import { readSite } from '../lib/data';

export function GET() {
  return Response.json(readSite().statuses);
}
