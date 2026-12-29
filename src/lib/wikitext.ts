// 用深度计数跳过嵌套模板，保留模板之外的空行和正文层级。
function stripTemplates(text: string): string {
  const output: string[] = [];
  let depth = 0;
  let start = 0;
  for (const token of text.matchAll(/\{\{|\}\}/g)) {
    const index = token.index!;
    if (token[0] === '{{') {
      if (depth++ === 0) output.push(text.slice(start, index));
    } else if (depth && --depth === 0) {
      start = index + 2;
    }
  }
  if (depth) throw new Error('WIKI 模板未闭合');
  output.push(text.slice(start));
  return output.join('');
}

export function cleanWikitext(input: string): string {
  // 不全局删除 <...>，官方会用尖括号标注礼包名称。
  return stripTemplates(input.replace(/<!--[\s\S]*?-->/g, ''))
    .replace(/\[\[(?:分类|文件|category|file|image):[^\]]*\]\]/gi, '')
    .replace(/\[\[([^\[\]\n]+)\]\]/g, (_, link: string) => link.split('|').at(-1)!)
    .replace(/'''(.+?)'''/g, '**$1**')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/?(?:poem|div|span|center|font|p)\b[^>]*>/gi, '')
    .replace(/\r\n?/g, '\n')
    .split('\n').map(line => line.trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}
