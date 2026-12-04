import { TEST_DIR } from '../isolate.js';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error Setup uses plain JavaScript.
import { system } from '../../scripts/setup/system.mjs';

const root = path.join(TEST_DIR, 'project-b'), other = path.join(TEST_DIR, 'project-a');
const local = path.join(TEST_DIR, 'sample-local'), installed = path.join(local, 'Programs/tavi-desktop');
mkdirSync(path.join(installed, 'resources'), { recursive: true });
writeFileSync(path.join(installed, 'Uninstall Tavi.exe'), 'Made-up uninstaller, never executed.');
const before = process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA = local;
try {
  for (const owner of [undefined, '{', JSON.stringify({ root: other }), JSON.stringify({ root: root.toUpperCase() })]) {
    if (owner !== undefined) writeFileSync(path.join(installed, 'resources/tavi-owner.json'), owner);
    const calls: { program: string; args: string[] }[] = [], output: string[] = [];
    await system(root, {}, (line: string) => output.push(line), {
      execute: async (program: string, args: string[]) => { calls.push({ program, args }); return ''; },
    }).removeDesktop();
    if (owner === JSON.stringify({ root: root.toUpperCase() })) {
      assert.equal(calls[0].program, path.join(installed, 'Uninstall Tavi.exe'));
      assert.deepEqual(calls[0].args, ['/S']);
      const script = Buffer.from(calls[1].args.at(-1)!, 'base64').toString('utf16le');
      assert.match(script, /if \(\$command.*IndexOf\(\$marker/);
      assert.ok(script.includes(root));
    } else { assert.deepEqual(calls, []); assert.match(output.join('\n'), /It was kept/); }
  }
} finally { if (before === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = before; }
const build = JSON.parse(readFileSync('desktop/tavi-builder.json', 'utf8'));
assert.ok(build.extraResources.some((row: { from: string; to: string }) => row.from === 'app-config.json' && row.to === 'tavi-owner.json'));

// Windows script execution is blocked here. Check that both selection and removal are guarded;
// the real PowerShell proof remains for a machine whose existing policy permits it.
const helper = readFileSync('scripts/public/autostart.ps1', 'utf8');
assert.match(helper, /if \(\(Test-Path -LiteralPath \$current\) -and \(Test-TaviEntryRoot \(Get-Content -LiteralPath \$current -Raw\) \$Root\)\) \{ return \$current \}/);
assert.match(helper, /return \$null/);
const entry = readFileSync('scripts/tavi-install-autostart.ps1', 'utf8');
assert.match(entry, /if \(\$entry -and \(Test-Path -LiteralPath \$entry\) -and \(Test-TaviEntryRoot \(Get-Content -LiteralPath \$entry -Raw\) \$Root\)\) \{\s*Remove-Item -LiteralPath \$entry/);
console.log('Ownership: foreign, absent and damaged desktop markers preserve installation; startup removal has ownership guards.');
