// A made-up sync program for tests (src/spaces): managers in one process whose "sync" copies files between their
// folders, both ways, newest copy winning, but only between two managers that share that folder with each other (as the
// real program does). A manager can be off, or its PC "away". Nothing here opens Tavi's data or the network.
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, utimesSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { SyncMissing, MISSING_WORDS, type SyncFolder, type SyncManager } from "./manager.js";

const deviceIdOf = () => Array.from({ length: 8 }, () => Array.from(randomBytes(7), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[b % 32]).join("")).join("-");
const skip = (name: string) => name === ".stignore" || name === ".stfolder" || name.endsWith(".tavi-tmp");

function files(root: string, dir = root, out: string[] = []): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (skip(n)) continue;
    const p = path.join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) files(root, p, out); else out.push(path.relative(root, p));
  }
  return out;
}
function copyNewer(from: string, to: string) {
  for (const rel of files(from)) {
    const a = path.join(from, rel), b = path.join(to, rel);
    const sa = statSync(a);
    if (existsSync(b) && statSync(b).mtimeMs >= sa.mtimeMs) continue;
    mkdirSync(path.dirname(b), { recursive: true });
    const temp = `${b}.${randomBytes(3).toString("hex")}.tavi-tmp`;
    copyFileSync(a, temp);
    utimesSync(temp, sa.atime, sa.mtime);
    renameSync(temp, b);
  }
}

export type FakeSync = SyncManager & { readonly id: string; starts: number; away: boolean; missing: boolean; folders: SyncFolder[] };

export function fakeNet() {
  const all = new Set<FakeSync>();
  const net = {
    all,
    /** Copies between every two managers that are on, not away, and share a folder with each other. */
    sync() {
      const up = [...all].filter((m) => m.on && !m.away);
      for (const a of up) for (const b of up) {
        if (a === b) continue;
        for (const fa of a.folders) {
          const fb = b.folders.find((f) => f.id === fa.id);
          if (!fb || !fa.devices.some((d) => d.id === b.id) || !fb.devices.some((d) => d.id === a.id)) continue;
          if (existsSync(fa.path)) { mkdirSync(fb.path, { recursive: true }); copyNewer(fa.path, fb.path); }
        }
      }
    },
    manager(o: { missing?: boolean } = {}): FakeSync {
      let on = false;
      const id = deviceIdOf();
      const m: FakeSync = {
        id, starts: 0, away: false, missing: !!o.missing, folders: [],
        get on() { return on; },
        get problem() { return m.missing ? MISSING_WORDS : null; },
        async start() { if (m.missing) throw new SyncMissing(MISSING_WORDS); if (!on) { m.starts++; on = true; } },
        async stop() { on = false; },
        async deviceId() { await m.start(); return id; },
        async apply(folders) { if (on) m.folders = folders.map((f) => ({ ...f, devices: f.devices.map((d) => ({ ...d })) })); },
        async scan() { if (on) net.sync(); },
        async connected() {
          if (!on || m.away) return new Set();
          return new Set([...all].filter((x) => x !== m && x.on && !x.away && x.folders.some((f) => f.devices.some((d) => d.id === id) && m.folders.some((g) => g.id === f.id && g.devices.some((d) => d.id === x.id)))).map((x) => x.id));
        },
      };
      all.add(m);
      return m;
    },
  };
  return net;
}
