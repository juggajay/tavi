// The sync program as a helper of Tavi (src/spaces, 21 December 2026): Syncthing 2.2.0, run unmodified, with its own
// home (never shared, never synced), started only while there is a shared workspace and stopped with Tavi. Driven only
// through its API on 127.0.0.1. It is given a plain environment (none of Tavi's keys). If it dies it is started again a
// few times with a growing wait, then left off with a plain notice. Nothing here opens Tavi's data: the home, the key
// and his first name are passed in.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, closeSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { lockConfig, settingsProblems, type Network } from "./config.js";

export type SyncDevice = { id: string; name: string; addresses?: string[] };
/** One change the program saw in a folder (its disk feed, GET /rest/events/disk): LocalChangeDetected when this PC
 *  changed it, RemoteChangeDetected when a change from another PC has been put in place here. id: its number in this run
 *  of the program (one more each time; a jump means some were lost); modifiedBy: the short id of the PC that changed it. */
export type DiskEvent = { id: number; type: "LocalChangeDetected" | "RemoteChangeDetected" | string; time?: string; data: { folder: string; path: string; action: string; type: string; modifiedBy?: string } };
export type SyncFolder = { id: string; label: string; path: string; kept: string; devices: SyncDevice[] };
export interface SyncManager {
  /** Starts it (once: a second call while it runs does nothing). Throws SyncMissing or SyncFault. */
  start(): Promise<void>;
  /** Stops it and waits until it has gone. */
  stop(): Promise<void>;
  readonly on: boolean;
  /** Why it is not running when it should be, in plain words, or null. */
  readonly problem: string | null;
  deviceId(): Promise<string>;
  /** Makes its folders and the devices they are shared with exactly these (it is Tavi's own: nothing else is kept). */
  apply(folders: SyncFolder[]): Promise<void>;
  /** Asks it to look at a folder (or part of it) now, so a new message does not wait for its own look. */
  scan(folder: string, sub?: string): Promise<void>;
  /** The devices it is connected to right now. */
  connected(): Promise<Set<string>>;
  /** This run of the program (its start time), or null when it is not running: its event ids start again each run. */
  readonly run: string | null;
  /** The changes it has seen since an event id, in this run (asked without waiting). */
  diskEvents(since: number): Promise<{ run: string; events: DiskEvent[] }>;
  /** Whether a folder has had its first look in this run and is not busy (scanned and nothing being fetched). */
  folderSettled(folder: string): Promise<boolean>;
}
/** The program is not on this PC. */
export class SyncMissing extends Error {}
/** It would not start, or its settings did not check (it has been stopped). */
export class SyncFault extends Error {}
export const MISSING_WORDS = "The program that keeps shared workspaces in step (Syncthing) is not on this PC yet. On the PC, run once: node scripts/tavi-spaces.mjs install";

/** Only these of Tavi's environment reach it (Windows needs them); never a key. */
const KEEP = ["SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "PATH", "Path", "PATHEXT", "ComSpec", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];
export function syncEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of KEEP) if (base[k] !== undefined) env[k] = base[k]!;
  return { ...env, STNOUPGRADE: "1", DO_NOT_TRACK: "1", STNODEFAULTFOLDER: "1", STNORESTART: "1" };
}
export const SERVE_ARGS = (home: string) => ["serve", "--home", home, "--no-browser", "--no-restart", "--no-upgrade", "--no-port-probing"];

export const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A time as the program writes it (nanoseconds and a zone), in milliseconds. */
export const when = (t: string) => Date.parse(t.replace(/(\.\d{3})\d+/, "$1"));
/** Ends a process and everything it started (the program runs a second process of its own). */
export function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform !== "win32") { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } resolve(); return; }
    execFile(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, () => resolve());
  });
}

export type SyncOptions = {
  exe: string;
  /** The sha256 the program file must have (install.ts SYNC_EXE_SHA256). Checked before every start. */
  exeSha256?: string;
  homeDir: string;
  /** His first name: the only name the other PCs see. */
  name: () => string;
  apiKey: () => string;
  network: Network;
  log?: (line: string) => void;
  /** Said once when it has died and will not stay up. */
  onGiveUp?: (words: string) => void;
  /** The waits before each new start after it died (milliseconds). */
  retries?: number[];
};

export function syncManager(o: SyncOptions): SyncManager {
  const log = o.log ?? ((line: string) => console.warn(`[spaces] ${line}`));
  const retries = o.retries ?? [2_000, 10_000, 30_000];
  let child: ChildProcess | null = null, gui = 0, me = "", wanted = false, running = false, problem: string | null = null, run: string | null = null;
  let starting: Promise<void> | null = null, tries = 0, upSince = 0, restartTimer: NodeJS.Timeout | undefined;
  const config = () => path.join(o.homeDir, "config.xml");
  const selfFile = () => path.join(o.homeDir, "tavi-device.txt");
  const pidFile = () => path.join(o.homeDir, "tavi-sync.pid");

  async function api<T>(method: string, route: string, body?: unknown, key: string | null = o.apiKey()): Promise<T> {
    const res = await fetch(`http://127.0.0.1:${gui}${route}`, { method, signal: AbortSignal.timeout(10_000), headers: { ...(key ? { "X-API-Key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    if (!res.ok) throw new Error(`The sync program refused ${method} ${route.split("?")[0]} (${res.status}).`);
    try { return JSON.parse(text) as T; } catch { return text as T; }
  }
  const status = async (key: string | null) => { try { const r = await fetch(`http://127.0.0.1:${gui}/rest/system/status`, { headers: key ? { "X-API-Key": key } : {}, signal: AbortSignal.timeout(3000) }); return r.status; } catch { return 0; } };

  async function launch() {
    if (!existsSync(o.exe)) throw new SyncMissing(MISSING_WORDS);
    // The file about to be run is exactly the release Tavi expects: a changed or swapped program is never started.
    if (o.exeSha256 && createHash("sha256").update(readFileSync(o.exe)).digest("hex") !== o.exeSha256) throw new SyncFault("The sync program on this PC is not the Syncthing release Tavi expects (its checksum does not match), so it was not started. On the PC, run: node scripts/tavi-spaces.mjs install");
    mkdirSync(o.homeDir, { recursive: true });
    await endLeftover();
    const env = syncEnv();
    if (!existsSync(config())) await new Promise<void>((resolve, reject) => execFile(o.exe, ["generate", "--home", o.homeDir], { env, windowsHide: true, timeout: 60_000 }, (e) => e ? reject(new SyncFault("The sync program could not set up its own folder.")) : resolve()));
    gui = await freePort();
    const selfId = existsSync(selfFile()) ? readFileSync(selfFile(), "utf8").trim() : undefined;
    writeFileSync(config(), lockConfig(readFileSync(config(), "utf8"), { guiPort: gui, apiKey: o.apiKey(), name: o.name(), selfId, network: o.network }));
    const out = openSync(path.join(o.homeDir, "syncthing.log"), "w");
    try {
      child = spawn(o.exe, SERVE_ARGS(o.homeDir), { env, stdio: ["ignore", out, out], windowsHide: true });
    } finally { closeSync(out); }
    const mine = child;
    if (mine.pid) writeFileSync(pidFile(), String(mine.pid));
    mine.once("exit", () => { if (child === mine) { child = null; void died(); } });
    let up = false;
    for (let i = 0; i < 120 && !up && child === mine; i++) { up = (await status(o.apiKey())) === 200; if (!up) await sleep(250); }
    if (!up) { await halt(); throw new SyncFault("The sync program did not start."); }
    const up1 = await api<{ myID: string; startTime?: string }>("GET", "/rest/system/status");
    me = up1.myID;
    writeFileSync(selfFile(), me);
    // The settings, read back from the running program and checked.
    const cfg = await api<{ devices: { deviceID: string; name: string }[]; defaults: { folder: { path: unknown } } }>("GET", "/rest/config");
    const problems = settingsProblems({
      options: await api("GET", "/rest/config/options"),
      gui: await api("GET", "/rest/config/gui"),
      selfName: cfg.devices.find((d) => d.deviceID === me)?.name,
      defaultFolderPath: cfg.defaults?.folder?.path,
      noKey: await status(null),
    }, { guiPort: gui, name: o.name(), network: o.network });
    if (problems.length) { await halt(); throw new SyncFault(`The sync program was stopped: its settings did not check (${problems.join("; ")}).`); }
    running = true; problem = null; upSince = Date.now(); run = up1.startTime ?? new Date().toISOString();
  }

  /** A copy of the program this home started earlier and never stopped (Tavi ended without its stop) would hold the
   *  home's lock and keep sharing with settings nobody checked: it is ended before a new start. Only a process that is
   *  still the sync program is touched (a pid Windows has since given to something else is left alone). */
  async function endLeftover() {
    const file = pidFile();
    if (!existsSync(file)) return;
    const pid = Number(readFileSync(file, "utf8").trim());
    if (Number.isSafeInteger(pid) && pid > 0 && process.platform === "win32") {
      const image = await new Promise<string>((resolve) => execFile(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tasklist.exe"), ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true, timeout: 5000 }, (_e, out) => resolve(String(out ?? ""))));
      if (/^"syncthing\.exe"/im.test(image)) { log("A copy of the sync program left running earlier was ended."); await killTree(pid); await sleep(500); }
    }
    try { writeFileSync(file, ""); } catch { /* next time */ }
  }

  /** Stops the running program: asked first, then ended with everything it started. */
  async function halt() {
    const c = child;
    if (!c) return;
    const gone = new Promise<void>((resolve) => { if (c.exitCode !== null || c.signalCode !== null) resolve(); else c.once("exit", () => resolve()); });
    try { await api("POST", "/rest/system/shutdown"); } catch { /* not answering: ended below */ }
    await Promise.race([gone, sleep(8000)]);
    if (c.exitCode === null && c.signalCode === null && c.pid) { await killTree(c.pid); await Promise.race([gone, sleep(3000)]); }
    if (child === c) child = null;
    try { writeFileSync(pidFile(), ""); } catch { /* cleared at the next start */ }
  }

  async function died() {
    if (!running || !wanted) return;
    running = false; run = null;
    if (Date.now() - upSince > 10 * 60_000) tries = 0; // it had been up a good while: a fresh set of tries
    again();
  }
  function again() {
    if (!wanted) return;
    if (tries >= retries.length) {
      problem = "The sync program stopped and would not stay running, so shared workspaces are not being kept in step. It starts again with Tavi.";
      log(problem); o.onGiveUp?.(problem);
      return;
    }
    const wait = retries[tries++];
    log(`The sync program stopped; starting it again in ${Math.round(wait / 1000)} s.`);
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      if (wanted) void manager.start().catch((e: unknown) => { log(e instanceof Error ? e.message : String(e)); again(); });
    }, wait);
    restartTimer.unref();
  }

  const manager: SyncManager = {
    get on() { return running; },
    get problem() { return problem; },
    async start() {
      wanted = true;
      if (running) return;
      starting ??= launch().catch((e: unknown) => { problem = e instanceof Error ? e.message : String(e); throw e; }).finally(() => { starting = null; });
      return starting;
    },
    async stop() {
      wanted = false; running = false; run = null;
      clearTimeout(restartTimer);
      await starting?.catch(() => undefined);
      await halt();
    },
    async deviceId() { if (!running) await manager.start(); return me; },
    async apply(folders) {
      if (!running) return;
      const cfg = await api<{ devices: { deviceID: string; name: string; addresses: string[] }[]; folders: { id: string; label: string; path: string; devices: { deviceID: string }[]; versioning: { fsPath: string; type: string } }[] }>("GET", "/rest/config");
      const want = new Map<string, SyncDevice>();
      for (const f of folders) for (const d of f.devices) if (d.id !== me) want.set(d.id, d);
      for (const d of want.values()) {
        const addresses = d.addresses?.length ? d.addresses : ["dynamic"];
        const had = cfg.devices.find((x) => x.deviceID === d.id);
        if (!had) await api("POST", "/rest/config/devices", { deviceID: d.id, name: d.name, addresses, autoAcceptFolders: false, introducer: false });
        else if (had.name !== d.name || JSON.stringify(had.addresses) !== JSON.stringify(addresses)) await api("PATCH", `/rest/config/devices/${d.id}`, { name: d.name, addresses });
      }
      for (const f of folders) {
        mkdirSync(f.kept, { recursive: true });
        const devices = [{ deviceID: me }, ...f.devices.filter((d) => d.id !== me).map((d) => ({ deviceID: d.id }))];
        const versioning = { type: "trashcan", params: { cleanoutDays: "30" }, cleanupIntervalS: 3600, fsPath: f.kept, fsType: "basic" };
        const body = { id: f.id, label: f.label, path: f.path, type: "sendreceive", fsWatcherEnabled: true, fsWatcherDelayS: 1, rescanIntervalS: 60, devices, versioning };
        const had = cfg.folders.find((x) => x.id === f.id);
        const same = had && had.label === f.label && had.path === f.path && had.versioning?.fsPath === f.kept && JSON.stringify(had.devices.map((d) => d.deviceID).sort()) === JSON.stringify(devices.map((d) => d.deviceID).sort());
        if (!had) await api("POST", "/rest/config/folders", body);
        else if (!same) await api("PATCH", `/rest/config/folders/${encodeURIComponent(f.id)}`, { label: f.label, path: f.path, devices, versioning, fsWatcherDelayS: 1 });
      }
      for (const f of cfg.folders) if (!folders.some((x) => x.id === f.id)) await api("DELETE", `/rest/config/folders/${encodeURIComponent(f.id)}`);
      for (const d of cfg.devices) if (d.deviceID !== me && !want.has(d.deviceID)) await api("DELETE", `/rest/config/devices/${d.deviceID}`);
    },
    async scan(folder, sub) {
      if (!running) return;
      await api("POST", `/rest/db/scan?folder=${encodeURIComponent(folder)}${sub ? `&sub=${encodeURIComponent(sub)}` : ""}`).catch((e: unknown) => log(e instanceof Error ? e.message : String(e)));
    },
    async connected() {
      if (!running) return new Set();
      const c = await api<{ connections: Record<string, { connected: boolean }> }>("GET", "/rest/system/connections");
      return new Set(Object.entries(c.connections ?? {}).filter(([, v]) => v.connected).map(([k]) => k));
    },
    get run() { return running ? run : null; },
    async diskEvents(since) {
      const at = run;
      if (!running || !at) throw new Error("The sync program is not running.");
      const events = await api<DiskEvent[]>("GET", `/rest/events/disk?since=${Math.max(0, Math.floor(since))}&timeout=0`);
      return { run: at, events: Array.isArray(events) ? events : [] };
    },
    async folderSettled(folder) {
      if (!running || !run) return false;
      const s = await api<{ state?: string; stateChanged?: string }>("GET", `/rest/db/status?folder=${encodeURIComponent(folder)}`);
      // idle, and idle since after this run began (before its first look a folder can read idle for a moment)...
      if (s.state !== "idle" || (s.stateChanged && when(s.stateChanged) < when(run) - 1000)) return false;
      // ...and a whole look at it finished in this run, by the folder's own record of its last one
      const stats = await api<Record<string, { lastScan?: string }>>("GET", "/rest/stats/folder");
      const last = stats?.[folder]?.lastScan;
      return !!last && when(last) >= when(run) - 1000;
    },
  };
  return manager;
}
