import { TEST_DIR } from '../isolate.js';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error Setup uses plain JavaScript.
import { install, readState } from '../../scripts/setup/install.mjs';
// @ts-expect-error Setup uses plain JavaScript.
import { system } from '../../scripts/setup/system.mjs';
// @ts-expect-error Setup uses plain JavaScript.
import { main } from '../../scripts/tavi.mjs';

let sequence = 0;
function fixture() {
  const root = path.join(TEST_DIR, `recovery-${sequence++}`), folder = path.join(root, 'saved');
  const put = (name: string, body: string) => {
    const file = path.join(root, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, body);
  };
  for (const name of ['package.json', 'package-lock.json', 'ui/package.json', 'ui/package-lock.json', 'desktop/package.json', 'desktop/package-lock.json']) put(name, '{}');
  put('box/setup.sh', '# Made-up fixture; never executed.');
  put('box/install-hermes.sh', 'PIN=sample-one');
  put('scripts/setup/hermes-installer.sh', '# Made-up reviewed installer.');
  const run = { port: 4321, distro: 'tavi-sample', mode: 'real', voice: false };
  const config = { folder, port: run.port, run, voiceFile: path.join(folder, 'voice.env') };
  const facts = { platform: 'win32', build: 26100, nodeMajor: 24, python: true, linuxFeature: true, vmFeature: true,
    virtualization: true, wslMajor: 2, kernel: true, diskFree: 30 * 1024 ** 3, memoryFree: 4 * 1024 ** 3,
    memoryTotal: 16 * 1024 ** 3, ports: { 4321: true, 3090: true, 3091: true }, guardSupportsName: true,
    spaces: [] as { name: string; version: number; id: string }[] };
  const calls: string[] = [], output: string[] = [];
  let running = false;
  const ops = {
    inspect: async () => facts, stop: async () => { calls.push('stop'); running = false; },
    npm: async () => {}, python: async () => {},
    createSpace: async () => { facts.spaces.push({ name: run.distro, version: 2, id: 'sample-id' }); },
    adoptSpace: async () => {}, terminateSpace: async () => {},
    linux: async (script: string) => { calls.push(script.includes('install-hermes.sh /') ? 'engine' : 'box'); return 'sample'; },
    permissions: async () => {}, desktop: async () => {}, autostart: async () => {},
    start: async () => { calls.push('start'); running = true; },
    waitLive: async () => ({ rows: [{ ok: true, line: 'Made-up checks pass.' }] }), phone: async () => {},
  };
  return { root, folder, config, put, calls, ops, output, print: (line: string) => output.push(line), running: () => running };
}
const options = { engineInstaller: 'scripts/setup/hermes-installer.sh' };

// A missing keeper record must not be accepted as evidence of a stopped app or guard.
for (const occupied of [4321, 3090, 3091, undefined]) {
  const f = fixture();
  const ops = system(f.root, f.config, f.print, {
    stopSupervisor: async () => false, freePort: async (port: number) => port !== occupied,
  });
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('Made-up endpoint is absent.'); }) as typeof fetch;
  try {
    assert.equal(await main(['stop', '--data', f.folder], { root: f.root, source: {}, ops, print: f.print }), occupied ? 1 : 0);
    assert.equal(f.output.some(line => line.startsWith('Tavi has stopped.')), occupied === undefined);
  } finally { globalThis.fetch = fetchBefore; }
}

for (const failure of ['rows', 'wait', 'start', 'autostart', 'stop']) {
  const f = fixture();
  f.put('saved/run.json', JSON.stringify(f.config.run));
  const ops = { ...f.ops, cleanCode: async () => {}, pull: async () => {},
    autostart: async () => { if (failure === 'autostart') throw new Error('Sample startup entry failure.'); },
    start: async () => { await f.ops.start(); if (failure === 'start') throw new Error('Sample start failure.'); },
    waitLive: async () => {
      if (failure === 'wait') throw new Error('Sample live check failure.');
      return { rows: [{ ok: false, line: 'Sample engine failed.', fix: 'Inspect sample logs.' }] };
    },
    stop: async () => { if (failure === 'stop' && f.running()) throw new Error('Sample stop failure.'); await f.ops.stop(); },
  };
  assert.equal(await main(['update', '--data', f.folder, '--engine-installer', options.engineInstaller],
    { root: f.root, source: {}, ops, print: f.print }), 1);
  assert.equal(f.running(), failure === 'stop');
  assert.equal(readState(f.folder).done.running, undefined);
  if (failure === 'stop') assert.match(f.output.at(-1)!, /Sample engine failed|live check failed/);
  if (failure === 'stop') assert.match(f.output.at(-1)!, /Stopping could not be confirmed: Sample stop failure/);
}

const f = fixture();
await install(f.root, f.config, options, f.ops, f.print);
f.calls.length = 0;
await install(f.root, f.config, {}, f.ops, f.print);
assert.equal(f.calls.includes('engine'), false, 'Unchanged inputs reuse the completed engine step.');
f.put('box/install-hermes.sh', 'PIN=sample-two');
f.calls.length = 0;
await assert.rejects(install(f.root, f.config, {}, f.ops, f.print), /reviewed|obtain and read/);
assert.equal(f.calls.length, 0, 'A pin change without the reviewed installer stops before mutations.');
await install(f.root, f.config, options, f.ops, f.print);
assert.equal(f.calls.filter(name => name === 'engine').length, 1);
f.calls.length = 0;
await install(f.root, f.config, options, f.ops, f.print);
assert.equal(f.calls.includes('engine'), false);
console.log('Recovery: orphan listeners refuse stop success, failed live checks stop the keeper, changed engine pins reinstall.');
