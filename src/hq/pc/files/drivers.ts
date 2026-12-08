// What the file tools touch on his PC, behind small parts a test can replace. Three real parts reach Windows: the file
// system (Node's own calls), the Windows Search index (search.ps1) and the Recycle Bin (recycle.ps1). The readers (Word,
// Excel, emails, PDF pages, photos, the Windows picture reader) only ever see Tavi's own copy of a file, made in its data
// folder from a handle that was checked, so they never open anything of his themselves.
//
// There is no way here to delete anything of his: the only removal is `discard`, for a file the same call created and
// could not finish. Deleting goes to the Recycle Bin through `recycle`.
import { spawn } from "node:child_process";
import { link, lstat, mkdir, open, opendir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { extract, imageCrop, imageForScreen, pdfCheck, type Extracted, type PdfCheck } from "../../../drawings/engine.js";
import { filePython } from "../../../files/python.js";
import { windowsReader, type Line } from "../../../files/reader.js";

export type Kind = "file" | "folder" | "link" | "other";
/** id: the volume and file number, the same for every name of one file; links: how many names the file has. */
export type Stat = { kind: Kind; size: number; modified: number; links: number; id: string };
export type Opened = { stat: Stat; stream: Readable };

export interface PcFs {
  /** Windows' own resolution of a path: junctions, links, 8.3 short names and capitals. */
  realpath(p: string): Promise<string>;
  /** The name itself, not followed: a junction or link is "link". */
  lstat(p: string): Promise<Stat>;
  /** A folder's entries, one at a time, with their kinds (a junction or link is "link"). */
  names(dir: string): AsyncIterable<{ name: string; kind: Kind }>;
  /** Opens a file for reading, sharing it with other programs; stat is of the open handle. range: only bytes start..end (end included). */
  openRead(file: string, range?: { start: number; end: number }): Promise<Opened>;
  /** A new file, never over anything already there. */
  createNew(file: string): Promise<Writable>;
  /** Adds to the end of a file that is already there (never makes one). */
  append(file: string, data: Buffer): Promise<void>;
  /** One new folder, never over anything already there. */
  makeFolder(dir: string): Promise<void>;
  /** Moves or renames, never over anything already there. */
  move(from: string, to: string): Promise<void>;
  /** Only for a file this same call created and could not finish. */
  discard(file: string): Promise<void>;
}

export type IndexQuery = { words: string[]; by: "name" | "inside" | "both"; scope: string; limit: number };
export type Found = { path: string; size: number; modified: number; folder: boolean };
export interface PcSearch {
  /** The Windows Search index, or why it could not be asked. */
  index(q: IndexQuery, signal: AbortSignal): Promise<{ found: Found[] } | { unavailable: string }>;
}

export type Recycled = { ok: true } | { ok: false; why: string };
export interface PcRecycle {
  /** Each path to the Recycle Bin, or why Windows could not recycle it (then it is left alone). */
  recycle(paths: string[], signal: AbortSignal): Promise<Recycled[]>;
}

export type PdfPage = { text: string; scan: boolean; picture?: string };
export interface PcReaders {
  extract(file: string, kind: "docx" | "xlsx" | "eml"): Promise<Extracted>;
  pdfPages(file: string): Promise<PdfCheck>;
  /** One page's text; a scanned page has no text and a picture of it instead (in work). page from 1. */
  pdfPage(file: string, page: number, work: string, signal: AbortSignal): Promise<PdfPage>;
  /** A PNG of a page or part of it (box in 0..1 fractions). page from 1. */
  pdfPicture(file: string, page: number, box: number[], out: string, work: string, signal: AbortSignal): Promise<void>;
  /** A photo upright, at most width wide, as JPEG without its EXIF details. */
  photo(file: string, out: string, width: number): Promise<void>;
  /** Part of a photo at full sharpness (box in 0..1 fractions), as JPEG. */
  photoPart(file: string, out: string, box: number[]): Promise<void>;
  /** The words in a picture, by the Windows picture reader. */
  ocr(picture: string, signal: AbortSignal): Promise<{ lines?: Line[]; unavailable?: string }>;
}

export type Env = Record<string, string | undefined>;
export type PcDrivers = { fs: PcFs; search: PcSearch; recycle: PcRecycle; readers: PcReaders; env: Env; home: string };

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const powershellExe = (env: Env = process.env) => path.join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const kindOf = (s: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }): Kind =>
  s.isSymbolicLink() ? "link" : s.isDirectory() ? "folder" : s.isFile() ? "file" : "other";

type BigStat = Awaited<ReturnType<typeof lstat>> & { dev: bigint; ino: bigint; size: bigint; nlink: bigint; mtimeMs: bigint };
const statOf = (s: BigStat): Stat => ({ kind: kindOf(s), size: Number(s.size), modified: Number(s.mtimeMs), links: Number(s.nlink), id: `${s.dev}:${s.ino}` });

type Entry = { name: string; isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean };
type OpenDir = (dir: string, o: { bufferSize: number }) => Promise<AsyncIterable<Entry>>;
/**
 * A folder's entries with their kinds. A folder listing calls every reparse point a link, OneDrive's cloud files and
 * folders among them; so when it says "link", the entry itself is asked (lstat, which calls only a symbolic link or a
 * junction a link) and it stays a link only then, or when it can't be asked. open: tests pass a made-up listing.
 */
export async function* namesIn(dir: string, openDir: OpenDir = opendir): AsyncIterable<{ name: string; kind: Kind }> {
  for await (const e of await openDir(dir, { bufferSize: 64 })) {
    let kind = kindOf(e);
    if (kind === "link") kind = await lstat(path.win32.join(dir, e.name)).then(kindOf, () => "link" as const);
    yield { name: e.name, kind };
  }
}

export const realFs: PcFs = {
  realpath: (p) => realpath(p),
  lstat: async (p) => statOf((await lstat(p, { bigint: true })) as unknown as BigStat),
  names: (dir) => namesIn(dir),
  async openRead(file, range) {
    const handle = await open(file, "r");
    try {
      const stat = statOf((await handle.stat({ bigint: true })) as unknown as BigStat);
      return { stat, stream: handle.createReadStream(range ? { start: range.start, end: range.end } : undefined) };
    } catch (err) {
      await handle.close();
      throw err;
    }
  },
  async createNew(file) {
    const handle = await open(file, "wx");
    return handle.createWriteStream();
  },
  async append(file, data) {
    const handle = await open(file, "r+");
    try {
      const { size } = await handle.stat();
      await handle.write(data, 0, data.length, size);
    } finally {
      await handle.close();
    }
  },
  makeFolder: async (dir) => { await mkdir(dir); },
  async move(from, to) {
    const st = await lstat(from);
    if (st.isFile()) {
      // A second name first (Windows refuses it if anything is there), then the old name goes. A plain rename would
      // quietly replace a file that appeared at the new name in the meantime.
      try {
        await link(from, to);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "EEXIST" || code === "EXDEV" || code === "ENOENT" || code === "EBUSY" || code === "EACCES") throw err;
        // A drive without second names (FAT, some network or card drives): check, then rename.
        if (await lstat(to).then(() => true, () => false)) throw Object.assign(new Error("Something is already there."), { code: "EEXIST" });
        await rename(from, to);
        return;
      }
      try {
        await unlink(from);
      } catch (err) {
        await unlink(to).catch(() => {});
        throw err;
      }
      return;
    }
    // A folder: Windows will not rename one over another folder, and nothing else is there (checked just now).
    if (await lstat(to).then(() => true, () => false)) throw Object.assign(new Error("Something is already there."), { code: "EEXIST" });
    await rename(from, to);
  },
  discard: (file) => unlink(file),
};

/** Runs one of the helpers beside this file with a JSON spec on standard input (never on the command line). */
function helperScript<T>(script: string, spec: unknown, o: { ms: number; signal: AbortSignal; env?: Env }): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const child = spawn(powershellExe(o.env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(HERE, script)], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    let size = 0;
    const stop = () => child.kill();
    const timer = setTimeout(stop, o.ms);
    o.signal.addEventListener("abort", stop, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      size += d.length;
      if (size > 4 * 1024 * 1024) stop();
      else out += d;
    });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", () => {
      clearTimeout(timer);
      o.signal.removeEventListener("abort", stop);
      try {
        resolve(JSON.parse(out.replace(/^\uFEFF/, "").trim()) as T);
      } catch {
        reject(new Error(o.signal.aborted ? "stopped" : "The helper gave no answer."));
      }
    });
    child.stdin.end(JSON.stringify(spec));
  });
}

export const realSearch: PcSearch = {
  async index(q, signal) {
    try {
      const r = await helperScript<{ found?: { path: string; size: number; modified: string; folder: boolean }[]; unavailable?: string }>("search.ps1", q, { ms: 12_000, signal });
      if (!r.found) return { unavailable: r.unavailable ?? "The Windows search index could not be asked." };
      return { found: r.found.filter((f) => typeof f.path === "string").map((f) => ({ path: f.path, size: Number(f.size) || 0, modified: Date.parse(f.modified) || 0, folder: !!f.folder })) };
    } catch {
      return { unavailable: "The Windows search index did not answer in time." };
    }
  },
};

export const realRecycle: PcRecycle = {
  async recycle(paths, signal) {
    const r = await helperScript<{ results?: { ok: boolean; why?: string | null }[] }>("recycle.ps1", { paths }, { ms: 60_000 + paths.length * 15_000, signal });
    return paths.map((_, i) => {
      const one = r.results?.[i];
      return one?.ok ? { ok: true as const } : { ok: false as const, why: one?.why || "Windows could not move it to the Recycle Bin, so it was left where it is." };
    });
  },
};

/** read.py (the files tools' own page reader) with a spec written into Tavi's work folder for this call. */
async function readPy<T>(spec: Record<string, unknown>, work: string, signal: AbortSignal) {
  const file = path.join(work, `spec-${Math.random().toString(36).slice(2)}.json`);
  await writeFile(file, JSON.stringify(spec));
  return filePython<T>("read.py", file, signal);
}

export const realReaders: PcReaders = {
  extract: (file, kind) => extract(file, kind),
  pdfPages: (file) => pdfCheck(file),
  async pdfPage(file, page, work, signal) {
    const out = path.join(work, `page-${page}.png`);
    const r = await readPy<{ text: string; scan: boolean; picture?: string }>({ op: "page", path: file, kind: "pdf", page, out }, work, signal);
    return { text: r.text ?? "", scan: !!r.scan, ...(r.scan ? { picture: out } : {}) };
  },
  async pdfPicture(file, page, box, out, work, signal) {
    await readPy({ op: "region", path: file, kind: "pdf", page, box, out }, work, signal);
  },
  photo: async (file, out, width) => { await imageForScreen(file, out, width); },
  photoPart: async (file, out, box) => { await imageCrop(file, out, box); },
  ocr: (picture, signal) => windowsReader(picture, signal),
};

const realDrivers = (): PcDrivers => ({ fs: realFs, search: realSearch, recycle: realRecycle, readers: realReaders, env: process.env, home: process.env.USERPROFILE || homedir() });
let drivers: PcDrivers = realDrivers();
export const pcDrivers = () => drivers;
/** Tests replace parts; the answer puts back what was there. null puts the real ones back. */
export function setPcDrivers(d: Partial<PcDrivers> | null): () => void {
  const before = drivers;
  drivers = d ? { ...drivers, ...d } : realDrivers();
  return () => { drivers = before; };
}

/**
 * For tests: the real file system, fenced to one folder. Any call naming a path outside it throws before anything is
 * touched, and a path that resolves outside it throws too.
 */
export function fencedFs(inner: PcFs, root: string, log?: (op: string, p: string) => void): PcFs {
  const top = path.win32.resolve(root).toLowerCase();
  const inside = (p: string) => {
    const c = path.win32.resolve(p).toLowerCase();
    return c === top || c.startsWith(top + "\\");
  };
  const fence = (op: string, ...ps: string[]) => {
    for (const p of ps) if (typeof p !== "string" || !/^[a-zA-Z]:[\\/]/.test(p) || !inside(p)) throw new Error(`The test fence stopped ${op} outside the test folder.`);
    log?.(op, ps.join(" -> "));
  };
  return {
    async realpath(p) {
      fence("realpath", p);
      const real = await inner.realpath(p);
      if (!inside(real)) throw new Error("The test fence stopped realpath: it led outside the test folder.");
      return real;
    },
    lstat: async (p) => (fence("lstat", p), inner.lstat(p)),
    names(dir) { fence("names", dir); return inner.names(dir); },
    openRead: async (f, r) => (fence("openRead", f), inner.openRead(f, r)),
    createNew: async (f) => (fence("createNew", f), inner.createNew(f)),
    append: async (f, d) => (fence("append", f), inner.append(f, d)),
    makeFolder: async (d) => (fence("makeFolder", d), inner.makeFolder(d)),
    move: async (a, b) => (fence("move", a, b), inner.move(a, b)),
    discard: async (f) => (fence("discard", f), inner.discard(f)),
  };
}
