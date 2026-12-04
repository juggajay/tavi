import { TEST_DIR } from '../isolate.js';
import assert from 'node:assert/strict';
// @ts-expect-error Setup uses plain JavaScript.
import { system } from '../../scripts/setup/system.mjs';
// @ts-expect-error Setup uses plain JavaScript.
import { main } from '../../scripts/tavi.mjs';

const realNow = Date.now, realTimeout = globalThis.setTimeout;
try {
  for (const readyAt of [0, 330000, 570000, Infinity]) {
    let clock = 0;
    const output: string[] = [];
    Date.now = () => clock;
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms: number, ...args: unknown[]) => {
      clock += ms; return realTimeout(fn, 0, ...args);
    }) as typeof setTimeout;
    const ops = system(TEST_DIR, { folder: TEST_DIR, port: 4321, run: { mode: 'real' } }, (line: string) => output.push(line));
    ops.live = async () => ({ rows: [{ id: 'engine', ok: clock >= readyAt, line: 'Sample engine readiness.', fix: 'Read sample logs.' }] });
    const result = await ops.waitLive();
    assert.equal(result.rows.every((row: { ok: boolean }) => row.ok), Number.isFinite(readyAt));
    assert.ok(clock <= 600000, 'A permanently unavailable engine still has a bounded wait.');
    if (readyAt > 30000) assert.ok(output.some(line => line.includes('still starting')));
    if (!Number.isFinite(readyAt)) assert.match(output.at(-1)!, /not finished starting after ten minutes/);
    const code = await main(['start'], { root: TEST_DIR, source: { TAVI_DATA_DIR: TEST_DIR },
      read: () => { throw Object.assign(new Error('Sample missing settings.'), { code: 'ENOENT' }); },
      ops: { live: async () => ({ rows: [{ ok: false }] }), start: async () => {}, waitLive: async () => result }, print: () => {},
    });
    assert.equal(code, Number.isFinite(readyAt) ? 0 : 1);
  }
} finally { Date.now = realNow; globalThis.setTimeout = realTimeout; }
console.log('Start wait: immediate, 330-second and 570-second starts pass; pending work is shown and an endless start stays bounded.');
