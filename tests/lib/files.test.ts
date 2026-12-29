import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { writeJsonIfChanged } from '../../src/lib/files';
import { tempData } from '../helpers/temp-data';

it('嵌套键稳定排序，不改变数组顺序，未变更不写入', async () => {
  const dir = await tempData();
  const file = join(dir,'state.json');
  expect(await writeJsonIfChanged(file,{ b:{ d:1, c:2 }, a:[3,2,1] })).toBe(true);
  expect(await writeJsonIfChanged(file,{ a:[3,2,1], b:{ c:2, d:1 } })).toBe(false);
  expect(await readFile(file,'utf8')).toBe(JSON.stringify({ a:[3,2,1], b:{ c:2,d:1 } },null,2)+'\n');
  expect(await writeJsonIfChanged(file,{})).toBe(true);
  expect(await readdir(dir)).toEqual(['state.json']);
});
