import { readSite } from '../lib/data';
import { renderRss } from '../lib/rss';

export function GET() {
  return new Response(renderRss(readSite()), { headers:{'Content-Type':'application/rss+xml; charset=utf-8'} });
}
