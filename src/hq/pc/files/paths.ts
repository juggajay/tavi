// A path as the bot gives it, made into a full Windows path and then resolved by Windows itself (junctions, links,
// 8.3 short names, capitals) before anything is checked. Network places (\\server\share), device and long forms
// (\\?\, \\.\, CON, NUL, COM1), hidden streams (file.txt:more) and names Windows would quietly change are refused as
// asked, before anything is touched.
import path from "node:path";
import type { PcFs, Stat } from "./drivers.js";
import { plainName, plainReal } from "./protect.js";

export class Refusal extends Error {}

export const NOT_PLAIN =
  "That is not a plain path on this PC. Give a full path like C:\\Users\\...\\Documents\\Quote.docx, or one inside his " +
  "user folder like Documents\\Quote.docx. Network places, devices and hidden streams are not used. Nothing was done.";

/** The full path asked for: absolute (C:\...), inside his user folder (~\..., or plain Documents\...), or why not. */
export function askedPath(input: string, home: string): { full: string } | { why: string } {
  let p = String(input ?? "").trim();
  if (/^"(.*)"$/.test(p)) p = p.slice(1, -1).trim();
  if (p.length > 1000) return { why: "That path is too long. Nothing was done." };
  if (!p || p === "~") return { full: path.win32.resolve(home) };
  if (/^[\\/]{2}/.test(p)) return { why: NOT_PLAIN }; // \\server\share, \\?\C:\..., \\.\device, //?/
  if (/^~[\\/]/.test(p)) p = path.win32.join(home, p.slice(2));
  else if (/^[a-zA-Z]:/.test(p)) {
    if (!/^[a-zA-Z]:[\\/]/.test(p)) return { why: NOT_PLAIN }; // C:file, relative to that drive's current folder
  } else if (/^[\\/]/.test(p)) return { why: NOT_PLAIN }; // \file: the top of whichever drive is current
  else p = path.win32.join(home, p);
  // A short name as asked is fine: Windows resolves it, and the long name is what gets checked.
  for (const s of p.slice(3).split(/[\\/]+/).filter(Boolean)) if (s !== "." && s !== ".." && !plainName(s, true)) return { why: NOT_PLAIN };
  return { full: path.win32.resolve(p) };
}

const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/** Where a path that is there really is, by Windows' own resolution. Refusals say what happened. */
export async function realOf(fs: PcFs, full: string, shown: string): Promise<string> {
  let real: string;
  try {
    real = await fs.realpath(full);
  } catch (err) {
    const c = code(err);
    if (c === "ENOENT" || c === "ENOTDIR") throw new Refusal(`Nothing is at ${shown}. Nothing was done.`);
    if (c === "ELOOP") throw new Refusal(`${shown} goes round in a loop of links, so it can't be reached. Nothing was done.`);
    if (c === "EACCES" || c === "EPERM") throw new Refusal(`Windows would not let ${shown} be opened (no permission). Nothing was done.`);
    throw new Refusal(`${shown} could not be reached. Nothing was done.`);
  }
  const plain = plainReal(real);
  if (!plain) throw new Refusal(NOT_PLAIN);
  return plain;
}

/**
 * Where something new would go: the real place of the deepest folder that is there, with the missing names after it.
 * missing counts the names that are not there yet (0: it is already there).
 */
export async function newPlace(fs: PcFs, full: string, shown: string): Promise<{ real: string; missing: string[] }> {
  const missing: string[] = [];
  let cur = full;
  for (;;) {
    try {
      const real = plainReal(await fs.realpath(cur));
      if (!real) throw new Refusal(NOT_PLAIN);
      if (missing.length && (await fs.lstat(real)).kind !== "folder") throw new Refusal(`${path.win32.basename(cur)} is a file, not a folder, so nothing can go inside it. Nothing was done.`);
      return { real: missing.length ? path.win32.join(real, ...missing) : real, missing };
    } catch (err) {
      if (err instanceof Refusal) throw err;
      const c = code(err);
      if (c !== "ENOENT") {
        if (c === "ELOOP") throw new Refusal(`${shown} goes through a loop of links. Nothing was done.`);
        if (c === "ENOTDIR") throw new Refusal(`Part of ${shown} is a file, not a folder. Nothing was done.`);
        throw new Refusal(`${shown} could not be reached. Nothing was done.`);
      }
      // Not there: but a link that leads nowhere is "there" as a name, and nothing goes through it.
      const st = await fs.lstat(cur).catch(() => null);
      if (st) throw new Refusal(`${path.win32.basename(cur)} is a link that leads nowhere, so nothing goes through it. Nothing was done.`);
      const parent = path.win32.dirname(cur);
      if (parent === cur || missing.length >= 10) throw new Refusal(`${shown} could not be reached. Nothing was done.`);
      missing.unshift(path.win32.basename(cur));
      cur = parent;
    }
  }
}

/** How a place is named back: inside his user folder, from there ("Documents\\Quotes"); otherwise in full. */
export function shownPath(real: string, homeReal: string): string {
  const rel = path.win32.relative(homeReal, real);
  if (!rel) return "his user folder";
  if (rel.startsWith("..") || path.win32.isAbsolute(rel)) return real;
  return rel;
}

/** "Quote v2.docx (Documents\\Quotes)": a record line's way of naming a file or folder. */
export function recordName(real: string, homeReal: string): string {
  const parent = path.win32.dirname(real);
  return `${path.win32.basename(real) || real} (${shownPath(parent, homeReal)})`;
}

/** A refusal when a file has more than one name on the disk: where it really lives can't be told. */
export function oneName(st: Stat, shown: string) {
  if (st.kind === "file" && st.links > 1) throw new Refusal(`${shown} has more than one name on the disk, so where it really lives can't be told. It is left alone. Nothing was done.`);
}
