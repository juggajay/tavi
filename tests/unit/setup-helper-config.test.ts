import { TEST_DIR } from '../isolate.js';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

// Run the real CLI source with a pairing stand-in that checks the environment at import time.
// No database, helper secret, network service or actual project settings are opened.
for (const selection of ['environment', 'app-pointer']) {
  const root = path.join(TEST_DIR, selection), folder = path.join(root, 'saved');
  for (const name of ['src/remote', 'scripts/setup', 'desktop', 'saved']) mkdirSync(path.join(root, name), { recursive: true });
  copyFileSync('src/remote/pair.ts', path.join(root, 'src/remote/pair.ts'));
  copyFileSync('scripts/setup/config.cjs', path.join(root, 'scripts/setup/config.cjs'));
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(folder, 'run.json'), JSON.stringify({ port: 4321, distro: 'tavi-sample', mode: 'real', voice: false }));
  if (selection === 'app-pointer') writeFileSync(path.join(root, 'desktop/app-config.json'), JSON.stringify({ root, data: folder }));
  writeFileSync(path.join(root, 'src/remote/pairing.ts'), [
    'import assert from "node:assert/strict";',
    'assert.equal(process.env.LH_DATA_DIR, process.env.EXPECTED_PAIR_FOLDER);',
    'assert.equal(process.env.LH_V3_DATA, process.env.EXPECTED_PAIR_FOLDER);',
    'assert.equal(process.env.PORT, "4321");',
    'export async function pairHelper({name}) { return {name, folder: "sample-output", gateway: "sample-address", files: []}; }',
    'export function unpairHelper(name) { return name === "sample-pc"; }',
  ].join('\n'));
  const env: NodeJS.ProcessEnv = { ...process.env, EXPECTED_PAIR_FOLDER: folder };
  for (const key of ['TAVI_DATA_DIR', 'LH_DATA_DIR', 'LH_V3_DATA']) delete env[key];
  if (selection === 'environment') env.TAVI_DATA_DIR = folder;
  for (const command of ['pair', 'unpair']) {
    const output = execFileSync(process.execPath, ['--import', 'tsx', path.join(root, 'src/remote/pair.ts'), command, 'sample-pc'],
      { cwd: process.cwd(), env, encoding: 'utf8', windowsHide: true, timeout: 20000 });
    assert.match(output, command === 'pair' ? /Paired "sample-pc"/ : /Unpaired "sample-pc"/);
  }
}
console.log('Helper CLI: both commands load the chosen environment or desktop data folder before pairing imports.');
