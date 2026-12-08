// Level 2, Look and change files: write a text file, make a folder, move, copy, and delete to the Recycle Bin. Nothing is
// ever written over: a new file, folder, move or copy refuses when something is already at its place (and Windows
// itself is asked in a way that refuses too, not only checked beforehand). Replacing a file's text sends the old copy to
// the Recycle Bin first. Deleting only ever goes to the Recycle Bin; what Windows cannot recycle is refused and left.
// A folder is moved or deleted only when nothing inside it is protected and nothing inside it is a link. A file moved
// or copied keeps its ending (text files may change between text endings), and nothing is written, moved or copied
// into a place that runs code by itself (git's hooks and settings, start-up files, a Startup folder).
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx } from "../../../brain/turn.js";
import { pcProtect } from "../contract.js";
import { act, NOT_INSTRUCTIONS, Refusal, reply, sizeWords, type Act, type Place } from "./act.js";
import { copyChecked } from "./look.js";
import { askedPath } from "./paths.js";
import { plainReal, runsCode } from "./protect.js";

/** Text files only: a written file never becomes a program, a shortcut or a script. */
export const WRITE_TYPES = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".yaml", ".yml", ".log", ".ini"]);
/** A folder copied in one go: at most this many files and bytes. */
export const COPY = { files: 2000, bytes: 2 * 1024 * 1024 * 1024 };
/** A folder looked through before it is moved or deleted: at most this many entries and this long. */
export const INSIDE = { entries: 20_000, ms: 10_000 };

const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code;
const inUse = (err: unknown, name: string) => {
  const c = code(err);
  if (c === "EEXIST") return new Refusal(`Something appeared at that place just now, and nothing is ever written over. Nothing was changed.`);
  if (c === "EXDEV") return new Refusal(`${name} can't be moved to another drive. Copy it with pc_copy, then delete the original. Nothing was changed.`);
  if (c === "EBUSY" || c === "EPERM" || c === "EACCES") return new Refusal(`Windows would not allow it: ${name} may be open in another program, or need permission he has not given. Nothing was changed.`);
  if (c === "ENOENT") return new Refusal(`${name} is no longer there. Nothing was changed.`);
  return null;
};

function textOnly(name: string) {
  const ext = path.extname(name).toLowerCase();
  if (!WRITE_TYPES.has(ext)) throw new Refusal(`Only text files can be written (${[...WRITE_TYPES].join(", ")}), so ${name} was not. Nothing was done. ${NOT_INSTRUCTIONS}`);
}

/**
 * A file moved or copied keeps its ending, unless both endings are text ones: otherwise text written as a .txt could be
 * given any ending (a script, a shortcut, a git hook with none) and so become something that runs.
 */
function sameKind(from: Place, dest: string) {
  if (from.stat.kind !== "file") return;
  const name = path.win32.basename(dest);
  const was = path.extname(from.name).toLowerCase(), now = path.extname(name).toLowerCase();
  if (was === now || (WRITE_TYPES.has(was) && WRITE_TYPES.has(now))) return;
  throw new Refusal(`Moving or copying can't change ${from.name} into ${name}: a file given a new ending can become a program or script that ` +
    `runs code by itself; he can do that himself. ${was ? `Keep the ending ${was}` : "Keep it without an ending"} (text files may change between ` +
    `${[...WRITE_TYPES].join(", ")}). Nothing was done. ${NOT_INSTRUCTIONS}`);
}

/**
 * Refuses a folder with anything protected or any link inside it (a link's far end would go with it). to: where a moved
 * folder goes; what inside it would land in a place that runs code by itself (and was not in one already) is refused.
 * A place that runs code by itself already inside it (a repository's own hooks) moves or goes with the folder.
 */
async function nothingProtectedInside(a: Act, top: Place, write: boolean, to?: string) {
  const deadline = Date.now() + INSIDE.ms;
  let seen = 0;
  const queue = [top.real];
  for (let i = 0; i < queue.length; i++) {
    for await (const e of a.drivers.fs.names(queue[i])) {
      a.alive();
      if (++seen > INSIDE.entries || Date.now() > deadline) throw new Refusal(`${top.shown} holds too much to check through first. Name the folders inside it instead. Nothing was done.`);
      const child = path.win32.join(queue[i], e.name);
      const why = pcProtect()(child, write);
      if (why) {
        a.note("refused", `Refused: ${why}`).done(false);
        throw new Refusal(`${top.shown} holds something protected: ${why} Nothing was done.`);
      }
      const lands = to ? runsCode(to + child.slice(top.real.length)) : null;
      if (lands && !runsCode(child)) {
        a.note("refused", `Refused: ${lands}`).done(false);
        throw new Refusal(`${top.shown} holds something that would land where it runs code by itself: ${lands} Nothing was done.`);
      }
      if (e.kind === "link") throw new Refusal(`${top.shown} holds a link to another place (${a.shown(child)}), so it is left as it is. Nothing was done.`);
      if (e.kind === "folder") queue.push(child);
    }
  }
}

/** Where a move or copy lands: into a folder that is there (keeping the name), or at a new path whose folder is there. */
async function destination(a: Act, to: string, from: Place): Promise<string> {
  const asked = askedPath(to, a.drivers.home);
  if ("why" in asked) throw new Refusal(asked.why);
  a.checkAsked(asked.full);
  const real = await a.drivers.fs.realpath(asked.full).then(plainReal, (err) => (code(err) === "ENOENT" ? null : undefined));
  if (real === undefined) {
    await a.checkNearest(asked.full);
    throw new Refusal(`${a.shown(asked.full)} could not be reached. Nothing was done.`);
  }
  let dest: string;
  if (real) {
    // The folder it goes into is only looked at (Documents itself may not change as a whole, but a file may go into it);
    // where it lands is checked as a change just below.
    a.check(real, false);
    if ((await a.drivers.fs.lstat(real)).kind !== "folder") throw new Refusal(`Something is already at ${a.shown(real)}, and nothing is ever written over. Choose a new name. Nothing was done.`);
    dest = path.win32.join(real, from.name);
    if (await a.drivers.fs.lstat(dest).then(() => true, () => false)) throw new Refusal(`${a.shown(real)} already has a ${from.name}, and nothing is ever written over. Choose a new name. Nothing was done.`);
    a.check(dest, true);
  } else dest = (await a.fresh(to)).real;
  const low = dest.toLowerCase(), src = from.real.toLowerCase();
  if (low === src || low.startsWith(src + "\\")) throw new Refusal(`${from.shown} can't go inside itself. Nothing was done.`);
  sameKind(from, dest);
  return dest;
}

async function copyTree(a: Act, src: string, dst: string, n: { files: number; bytes: number; skipped: string[] }) {
  await a.drivers.fs.makeFolder(dst);
  for await (const e of a.drivers.fs.names(src)) {
    a.alive();
    const s = path.win32.join(src, e.name), d = path.win32.join(dst, e.name);
    // Left out too: what would land in a place that runs code by itself when it was not in one already.
    if (e.kind === "link" || e.kind === "other" || pcProtect()(s, false) || pcProtect()(d, true) || (runsCode(d) && !runsCode(s))) { n.skipped.push(a.shown(s)); continue; }
    if (e.kind === "folder") { await copyTree(a, s, d, n); continue; }
    const stat = await a.drivers.fs.lstat(s);
    if (stat.links > 1) { n.skipped.push(a.shown(s)); continue; }
    if (n.files + 1 > COPY.files || n.bytes + stat.size > COPY.bytes) throw new Refusal(`That folder is too big to copy in one go (over ${COPY.files} files or ${sizeWords(COPY.bytes)}).`);
    const out = await a.drivers.fs.createNew(d);
    try {
      await copyChecked(a, { asked: s, real: s, stat, name: e.name, shown: a.shown(s), record: a.record(s) }, out);
    } catch (err) {
      await a.drivers.fs.discard(d).catch(() => {});
      throw err;
    }
    n.files++;
    n.bytes += stat.size;
  }
}

export function changeTools(ctx: TurnCtx) {
  return [
    tool(
      "pc_write",
      "Write a text file on his PC. how: new (a new file; never over one that is there), replace (new text for a file that " +
        "is there; the old copy goes to the Recycle Bin first) or add_to_end. Text files only (.txt, .md, .csv, .json, " +
        ".html and the like). Needs access open.",
      { path: z.string().max(1000), text: z.string().max(1_000_000), how: z.enum(["new", "replace", "add_to_end"]) },
      (args) => act(ctx, "pc_write", 2, async (a) => {
        const data = Buffer.from(args.text, "utf8");
        if (args.how === "new") {
          const place = await a.fresh(args.path);
          textOnly(path.win32.basename(place.real));
          const line = a.note("change", `Wrote ${a.record(place.real)}`);
          let made = false;
          try {
            const out = await a.drivers.fs.createNew(place.real);
            made = true;
            await pipeline(Readable.from([data]), out, { signal: a.signal });
          } catch (err) {
            if (made) await a.drivers.fs.discard(place.real).catch(() => {});
            line.done(false, "not written");
            throw inUse(err, path.win32.basename(place.real)) ?? err;
          }
          line.done(true, sizeWords(data.length));
          return reply({ wrote: place.shown, size: sizeWords(data.length) });
        }
        const f = await a.existing(args.path, { write: true });
        if (f.stat.kind !== "file") throw new Refusal(`${f.shown} is a folder. Nothing was done.`);
        textOnly(f.name);
        if (args.how === "add_to_end") {
          const opened = await a.drivers.fs.openRead(f.real);
          const head: Buffer = await new Promise((resolve, reject) => {
            opened.stream.once("data", (b: Buffer | string) => { opened.stream.destroy(); resolve(Buffer.from(b)); });
            opened.stream.once("end", () => resolve(Buffer.alloc(0)));
            opened.stream.once("error", reject);
          });
          if (opened.stat.id !== f.stat.id) throw new Refusal(`${f.name} changed while it was being opened. Try again. Nothing was done.`);
          // A file kept in UTF-16 (it starts FF FE) gets its addition in UTF-16 too.
          const more = head[0] === 0xff && head[1] === 0xfe ? Buffer.from(args.text, "utf16le") : data;
          const line = a.note("change", `Added to the end of ${f.record}`);
          try {
            await a.drivers.fs.append(f.real, more);
          } catch (err) {
            line.done(false, "not added");
            throw inUse(err, f.name) ?? err;
          }
          line.done(true, sizeWords(more.length));
          return reply({ added_to: f.shown, added: sizeWords(more.length) });
        }
        const line = a.note("change", `Replaced the text of ${f.record}; the old copy went to the Recycle Bin`);
        let old;
        try {
          [old] = await a.drivers.recycle.recycle([f.real], a.signal);
        } catch {
          // The helper may have moved the old copy before it stopped: say so, and where to look.
          line.done(false, "stopped; check the Recycle Bin");
          throw new Refusal(`${a.signal.aborted ? "It stopped" : "Windows' Recycle Bin did not answer"} while the old copy of ${f.name} was going to the Recycle Bin, ` +
            `so it is not known whether it went. The new text was not written. Check the Recycle Bin and ${a.shown(path.win32.dirname(f.real))}: if ${f.name} ` +
            "is no longer there, he can put the old copy back from the Recycle Bin.");
        }
        if (!old.ok) {
          line.done(false, old.why);
          throw new Refusal(`${old.why} So ${f.name} was not changed. Writing a new file (how: new) works instead.`);
        }
        try {
          const out = await a.drivers.fs.createNew(f.real);
          await pipeline(Readable.from([data]), out, { signal: a.signal });
        } catch (err) {
          line.done(false, "the new text was not written");
          throw new Refusal(`The old copy of ${f.name} is in the Recycle Bin, but the new text could not be written. He can put the old one back from the Recycle Bin.`);
        }
        line.done(true, sizeWords(data.length));
        return reply({ replaced: f.shown, size: sizeWords(data.length), old_copy: "In the Recycle Bin." });
      }),
    ),
    tool(
      "pc_make_folder",
      "Make a folder on his PC (and any missing folders above it, up to ten). Never over anything that is there. Needs access open.",
      { path: z.string().max(1000) },
      (args) => act(ctx, "pc_make_folder", 2, async (a) => {
        const place = await a.fresh(args.path, { parents: true });
        let cur = place.real;
        for (let i = 0; i < place.missing.length; i++) cur = path.win32.dirname(cur);
        const line = a.note("change", `Made the folder ${a.record(place.real)}`);
        try {
          for (const name of place.missing) {
            a.alive();
            cur = path.win32.join(cur, name);
            await a.drivers.fs.makeFolder(cur);
          }
        } catch (err) {
          line.done(false, "not made");
          throw inUse(err, path.win32.basename(cur)) ?? err;
        }
        line.done(true);
        return reply({ made: place.shown });
      }),
    ),
    tool(
      "pc_move",
      "Move or rename a file or folder on his PC. to: a folder that is there (it goes inside, keeping its name) or a new " +
        "path. Never over anything that is there; not to another drive. Needs access open.",
      { from: z.string().max(1000), to: z.string().max(1000) },
      (args) => act(ctx, "pc_move", 2, async (a) => {
        const from = await a.existing(args.from, { write: true });
        const dest = await destination(a, args.to, from);
        if (dest.slice(0, 2).toLowerCase() !== from.real.slice(0, 2).toLowerCase()) throw new Refusal(`${from.name} can't be moved to another drive. Copy it with pc_copy, then delete the original. Nothing was done.`);
        if (from.stat.kind === "folder") await nothingProtectedInside(a, from, true, dest);
        const line = a.note("change", `Moved ${from.record} to ${a.shown(dest)}`);
        try {
          await a.drivers.fs.move(from.real, dest);
        } catch (err) {
          line.done(false, "not moved");
          throw inUse(err, from.name) ?? err;
        }
        line.done(true);
        return reply({ moved: from.shown, to: a.shown(dest), about_names: NOT_INSTRUCTIONS });
      }),
    ),
    tool(
      "pc_copy",
      "Copy a file or folder on his PC. to: a folder that is there (the copy goes inside, keeping its name) or a new path. " +
        `Never over anything that is there. A folder: up to ${COPY.files} files; links and protected places inside are left out. Needs access open.`,
      { from: z.string().max(1000), to: z.string().max(1000) },
      (args) => act(ctx, "pc_copy", 2, async (a) => {
        const from = await a.existing(args.from, { write: false, allowLink: true });
        const dest = await destination(a, args.to, from);
        if (from.stat.kind === "file") {
          const line = a.note("change", `Copied ${from.record} to ${a.shown(dest)}`);
          let made = false;
          try {
            const out = await a.drivers.fs.createNew(dest);
            made = true;
            await copyChecked(a, from, out);
          } catch (err) {
            if (made) await a.drivers.fs.discard(dest).catch(() => {});
            line.done(false, "not copied");
            throw inUse(err, from.name) ?? err;
          }
          line.done(true, sizeWords(from.stat.size));
          return reply({ copied: from.shown, to: a.shown(dest), size: sizeWords(from.stat.size), about_names: NOT_INSTRUCTIONS });
        }
        if (from.stat.kind !== "folder") throw new Refusal(`${from.shown} is not a file or folder that can be copied. Nothing was done.`);
        const line = a.note("change", `Copied the folder ${from.record} to ${a.shown(dest)}`);
        const n = { files: 0, bytes: 0, skipped: [] as string[] };
        try {
          await copyTree(a, from.real, dest, n);
        } catch (err) {
          line.done(false, `stopped after ${n.files} files`);
          const why = a.signal.aborted ? String((a.signal.reason as Error)?.message ?? "") : err instanceof Refusal ? err.message : inUse(err, from.name)?.message ?? "It could not finish.";
          throw new Refusal(`${why} ${n.files} ${n.files === 1 ? "file was" : "files were"} copied into ${a.shown(dest)} before it stopped.`);
        }
        line.done(true, `${n.files} files, ${sizeWords(n.bytes)}`);
        return reply({ copied: from.shown, to: a.shown(dest), files: n.files, size: sizeWords(n.bytes), ...(n.skipped.length ? { left_out: n.skipped.slice(0, 20), left_out_count: n.skipped.length, why_left_out: "Links, protected places and what would land where code runs by itself are never copied." } : {}), about_names: NOT_INSTRUCTIONS });
      }),
    ),
    tool(
      "pc_delete",
      "Delete files or folders on his PC: they go to the Recycle Bin, never deleted for good; anything Windows cannot " +
        "recycle is refused and left where it is. Up to 20 at once. Ask him first when he did not ask for this delete himself. " +
        "Needs access open.",
      { paths: z.array(z.string().max(1000)).min(1).max(20) },
      (args) => act(ctx, "pc_delete", 2, async (a) => {
        const items: Place[] = [];
        const refused: { path: string; why: string }[] = [];
        for (const p of args.paths) {
          try {
            const f = await a.existing(p, { write: true });
            if (f.stat.kind === "folder") await nothingProtectedInside(a, f, true);
            if (items.some((i) => i.real.toLowerCase() === f.real.toLowerCase())) continue;
            items.push(f);
          } catch (err) {
            if (!(err instanceof Refusal) || a.signal.aborted) throw err;
            refused.push({ path: p, why: err.message });
          }
        }
        if (!items.length) throw new Refusal(refused.map((r) => r.why).join(" "));
        const lines = items.map((f) => a.note("change", `Moved ${f.record} to the Recycle Bin`));
        let results;
        try {
          results = await a.drivers.recycle.recycle(items.map((f) => f.real), a.signal);
        } catch (err) {
          for (const l of lines) l.done(false, "stopped; check the Recycle Bin");
          throw a.signal.aborted ? err : new Refusal("Windows' Recycle Bin did not answer, so it is not known what moved. Check the Recycle Bin and the folder.");
        }
        results.forEach((r, i) => lines[i].done(r.ok, r.ok ? undefined : r.why));
        const recycled = items.filter((_, i) => results[i].ok).map((f) => f.shown);
        const notRecycled = [...items.flatMap((f, i) => (results[i].ok ? [] : [{ path: f.shown, why: (results[i] as { why: string }).why }])), ...refused];
        return { ...reply({ recycled, ...(notRecycled.length ? { not_deleted: notRecycled } : {}), note: "Things in the Recycle Bin can be put back from there.", about_names: NOT_INSTRUCTIONS }), ...(recycled.length ? {} : { isError: true }) };
      }),
    ),
  ];
}
