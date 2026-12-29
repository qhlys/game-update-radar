import { readFile } from 'node:fs/promises';
import { cleanWikitext } from '../lib/wikitext';
import { cleanBiliArticle } from '../adapters/rocom-bilibili';
import { cleanPromiliaBody } from '../adapters/azurpromilia';
import type { ExtractionProvider } from './types';

const samples = new Map([
  ['azurlane:18756', {
    file: 'azurlane/wiki-18756.json', annotation: 'azurlane/extracted-18756.json',
    clean: (s: string) => cleanWikitext(JSON.parse(s).parse.wikitext),
  }],
  ['azurpromilia:920725774150012928', {
    file: 'azurpromilia/body-920725774150012928.html',
    annotation: 'azurpromilia/extracted-920725774150012928.json', clean: cleanPromiliaBody,
  }],
  // cv 前缀仅用于独立的专栏样本，不能代替任何腾讯官网 iNewsId。
  ['rocom:cv54413874', {
    file: 'rocom/cv54413874.html', annotation: 'rocom/extracted-cv54413874.json', clean: cleanBiliArticle,
  }],
]);

export class MissingFixtureError extends Error {}

export function createFixtureProvider(): ExtractionProvider {
  const read = (path: string) => readFile(new URL('../../fixtures/' + path, import.meta.url), 'utf8');
  return {
    name: 'fixture',
    async extract(input) {
      const sample = samples.get(input.gameId + ':' + input.externalId);
      if (!sample || sample.clean(await read(sample.file)) !== input.markdown) {
        throw new MissingFixtureError('没有对应当前正文的人工标注');
      }
      return JSON.parse(await read(sample.annotation)) as unknown;
    },
  };
}
