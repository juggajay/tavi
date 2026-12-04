import { TEST_DIR } from '../isolate.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
// @ts-expect-error Setup uses plain JavaScript.
import { dataPath } from '../../scripts/setup/install.mjs';
// @ts-expect-error Setup uses plain JavaScript.
import { system } from '../../scripts/setup/system.mjs';

const root = path.join(TEST_DIR, 'case-project');
fs.mkdirSync(path.join(root, 'src'), { recursive: true });
fs.writeFileSync(path.join(root, 'src', 'sample.ts'), '// Made-up source.');
const removed: string[] = [];
const original = fs.rmSync;
fs.rmSync = ((file: fs.PathLike) => { removed.push(String(file)); }) as typeof fs.rmSync;
syncBuiltinESMExports();
try {
  for (const name of ['SRC', 'Ui', 'SCRIPTS', 'Box', 'Desktop', 'Tests', 'DOCS', 'PUBLIC', 'NODE_MODULES', '.GIT']) {
    const folder = path.join(root, name, 'nested');
    assert.throws(() => dataPath(root, folder), /separate data folder/);
    await assert.rejects(system(root, { folder }).removeData(), /separate data folder/);
  }
  for (const folder of [root, path.dirname(root), path.join(root, '..', 'outside')]) {
    assert.throws(() => dataPath(root, folder), /separate data folder/);
    await assert.rejects(system(root, { folder }).removeData(), /separate data folder/);
  }
  assert.deepEqual(removed, []);
  const folder = path.join(root, 'saved');
  dataPath(root, folder);
  await system(root, { folder }).removeData();
  assert.deepEqual(removed, [folder], 'An ordinary separate data folder is still accepted.');
} finally { fs.rmSync = original; syncBuiltinESMExports(); }
console.log('Data paths: mixed-case source names and outside paths refused by setup and erase.');
