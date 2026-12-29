import { load, type CheerioAPI } from 'cheerio';

// 只取可见正文。保留字面符号和段落，不执行脚本、不获取图片。
export function loadArticle(html: string): CheerioAPI {
  const $ = load(html);
  $('style, script, noscript, template, iframe, svg, [hidden]').remove();
  $('br').replaceWith('\n');
  return $;
}

export function paragraphs($: CheerioAPI, selector: string): string {
  const root = $(selector).first();
  const blocks = root.find('p');
  if (!blocks.length) return '';
  return blocks.toArray()
    .map(node => $(node).text().replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n').trim())
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
