// A made-up sync program for tests (src/spaces): managers in one process whose "sync" copies files between their
// folders, both ways, newest copy winning, but only between two managers that share that folder with each other (as the
// real program does). A manager can be off, or its PC "away". Nothing here opens Tavi's data or the network.
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { SyncMissing, MISSING_WORDS, type DiskEvent, type SyncFolder, type SyncManager } from "./manager.js";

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
/** Copies what is newer from one folder to another; each file put in place, by its path inside the folder. */
function copyNewer(from: string, to: string, put: (rel: string, added: boolean) => void = () => undefined) {
  for (const rel of files(from)) {
    const a = path.join(from, rel), b = path.join(to, rel);
    const sa = statSync(a);
    const had = existsSync(b);
    // (a copy's time is set from the original's, which can lose a fraction of a millisecond: within one is the same)
    if (had && statSync(b).mtimeMs >= sa.mtimeMs - 1) continue;
    mkdirSync(path.dirname(b), { recursive: true });
    const temp = `${b}.${randomBytes(3).toString("hex")}.tavi-tmp`;
    copyFileSync(a, temp);
    utimesSync(temp, sa.atime, sa.mtime);
    renameSync(temp, b);
    put(rel, !had);
  }
}
/** The short id the real program gives a PC in its change feed: the first group of its device id. */
export const shortId = (device: string) => device.slice(0, 7);

/** run: a new one each start (its feed's ids start again); disk: its change feed; settled: whether each folder's first
 *  look is done (the real program's idle). logDisk puts a change in its feed, as the real program does. */
export type FakeSync = SyncManager & {
  readonly id: string; starts: number; away: boolean; missing: boolean; folders: SyncFolder[];
  disk: DiskEvent[]; settled: boolean; logDisk(type: "LocalChangeDetected" | "RemoteChangeDetected", data: DiskEvent["data"]): void;
  /** Drops what the feed holds before an id (the real program keeps only so many). */
  lose(upTo: number): void;
};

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
          if (existsSync(fa.path)) {
            mkdirSync(fb.path, { recursive: true });
            // (the real program's word is "modified" for a new file as well: 2.2.0, seen 21 December 2026)
            copyNewer(fa.path, fb.path, (rel) => b.logDisk("RemoteChangeDetected", { folder: fb.id, path: rel, action: "modified", type: "file", modifiedBy: shortId(a.id) }));
          }
        }
      }
    },
    /** A file deleted on one PC: gone from every PC sharing that folder with it now, each told by its feed. */
    deleted(from: FakeSync, folder: string, rel: string) {
      const fa = from.folders.find((f) => f.id === folder);
      if (!fa) return;
      try { unlinkSync(path.join(fa.path, rel)); } catch { /* already gone */ }
      for (const b of all) {
        if (b === from || !b.on || b.away || from.away) continue;
        const fb = b.folders.find((f) => f.id === folder);
        if (!fb || !fa.devices.some((d) => d.id === b.id) || !fb.devices.some((d) => d.id === from.id)) continue;
        if (!existsSync(path.join(fb.path, rel))) continue;
        unlinkSync(path.join(fb.path, rel));
        b.logDisk("RemoteChangeDetected", { folder, path: rel, action: "deleted", type: "file", modifiedBy: shortId(from.id) });
      }
    },
    manager(o: { missing?: boolean } = {}): FakeSync {
      let on = false, run: string | null = null, next = 1, dropped = 0;
      const id = deviceIdOf();
      const m: FakeSync = {
        id, starts: 0, away: false, missing: !!o.missing, folders: [], disk: [], settled: true,
        get on() { return on; },
        get problem() { return m.missing ? MISSING_WORDS : null; },
        get run() { return on ? run : null; },
        async start() { if (m.missing) throw new SyncMissing(MISSING_WORDS); if (!on) { m.starts++; on = true; run = `run-${m.starts}-${randomBytes(3).toString("hex")}`; m.disk = []; next = 1; dropped = 0; } },
        async stop() { on = false; run = null; },
        logDisk(type, data) { if (on) m.disk.push({ id: next++, type, time: new Date().toISOString(), data }); },
        lose(upTo) { dropped = Math.max(dropped, upTo); m.disk = m.disk.filter((e) => e.id > upTo); },
        async diskEvents(since) { if (!on || !run) throw new Error("The sync program is not running."); void dropped; return { run, events: m.disk.filter((e) => e.id > since) }; },
        async folderSettled() { return on && m.settled; },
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
