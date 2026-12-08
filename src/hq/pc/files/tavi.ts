// pc_copy_to_tavi: copies files from his PC into Tavi's own files, in a folder labelled "From your PC", so they can be
// searched and shown on his phone like any other file. Nothing on his PC changes. Each copy is checked to be the very
// file that was checked; one already there with the same contents is used again rather than copied twice.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx } from "../../../brain/turn.js";
import { fileTools } from "../../../brain/fileTools.js";
import { showSheet } from "../../../brain/showTools.js";
import { bus } from "../../../events.js";
import { scanFolder } from "../../../files/library.js";
import { safeName, sheetFor } from "../../../remote/bring.js";
import { DATA_DIR, db, newId, nowIso } from "../../../store/db.js";
import { act, NOT_INSTRUCTIONS, Refusal, reply, sizeWords, type Act, type Place } from "./act.js";
import { copyChecked } from "./look.js";

export const PC_LABEL = "From your PC";
export const PC_DIR = path.join(DATA_DIR, "from-pc");
const FILE_LIMIT = 200 * 1024 * 1024;
const ALL_LIMIT = 1024 * 1024 * 1024;

/** Tavi's own folder for files from his PC, read like any folder of his and labelled so it is clear where they came from. */
export function ensurePcFolder(): string {
  const dir = path.resolve(PC_DIR);
  const known = db.prepare("SELECT id FROM folders WHERE path = ?").get(dir) as { id: string } | undefined;
  if (known) return known.id;
  mkdirSync(dir, { recursive: true });
  const id = newId("fld").slice(0, 16);
  db.prepare("INSERT INTO folders (id, path, label, kind, enabled, split_subfolders, added_at) VALUES (?, ?, ?, 'linked', 1, 0, ?)").run(id, dir, PC_LABEL, nowIso());
  bus.emit("files", {});
  return id;
}

/** A file's SHA-256, read a piece at a time (a copy can be up to 200 MB: never all of it in memory at once). */
async function shaOf(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * The copy's place: its own name, or "name (2).ext"; a file already there with the same contents is used again (one
 * of another size is not the same, and is not read). size: the new copy's, when known. Exported for tests.
 */
export async function placeFor(name: string, hash: string, size?: number): Promise<{ file: string; same: boolean }> {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const file = path.join(PC_DIR, i === 1 ? name : `${base} (${i})${ext}`);
    if (!existsSync(file)) return { file, same: false };
    if (size !== undefined && (await stat(file)).size !== size) continue;
    if ((await shaOf(file)) === hash) return { file, same: true };
  }
}

async function copyOne(a: Act, f: Place) {
  mkdirSync(PC_DIR, { recursive: true });
  // Hidden while it arrives (a name starting with "." is never read as a file of his).
  const part = path.join(PC_DIR, `.arriving-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const hash = createHash("sha256");
  const tap = new Transform({ transform(chunk, _enc, done) { hash.update(chunk); done(null, chunk); } });
  try {
    await copyChecked(a, f, createWriteStream(part, { flags: "wx" }), [tap]);
    const digest = hash.digest("hex");
    const { file, same } = await placeFor(safeName(f.name), digest, (await stat(part)).size);
    if (same) await rm(part, { force: true });
    else await rename(part, file);
    return { file, same, sha256: digest };
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  }
}

export function taviTools(ctx: TurnCtx) {
  return [
    tool(
      "pc_copy_to_tavi",
      `Copy files from his PC into Tavi's own files, under "${PC_LABEL}", so they can be searched and shown on his phone ` +
        "(show: true puts the first on his screen). Nothing on his PC changes. Up to 20 files, each up to 200 MB. Needs access open.",
      { paths: z.array(z.string().max(1000)).min(1).max(20), show: z.boolean().optional() },
      (args) => act(ctx, "pc_copy_to_tavi", 1, async (a) => {
        const files: Place[] = [];
        for (const p of args.paths) {
          const f = await a.existing(p, { write: false, allowLink: true });
          if (f.stat.kind !== "file") throw new Refusal(`${f.shown} is a folder. Name the files in it to copy (pc_list shows them). Nothing was done.`);
          if (f.stat.size > FILE_LIMIT) throw new Refusal(`${f.name} is ${sizeWords(f.stat.size)}; files up to 200 MB are copied. Nothing was done.`);
          files.push(f);
        }
        if (files.reduce((t, f) => t + f.stat.size, 0) > ALL_LIMIT) throw new Refusal("That is more than 1 GB in one go. Copy fewer at a time. Nothing was done.");
        const copied: { from: string; name: string; local: string; size: number; sha256: string; same: boolean }[] = [];
        try {
          for (const f of files) {
            a.alive();
            const line = a.note("look", `Copied ${f.record} into Tavi's files`);
            try {
              const c = await copyOne(a, f);
              copied.push({ from: f.shown, name: path.basename(c.file), local: c.file, size: f.stat.size, sha256: c.sha256, same: c.same });
              line.done(true);
            } catch (err) {
              line.done(false, err instanceof Refusal ? err.message : "could not be copied");
              throw err;
            }
          }
        } catch (err) {
          if (!copied.length) throw err;
          throw new Refusal(`${err instanceof Error ? err.message : ""} ${copied.length} of ${files.length} were copied before it stopped: ${copied.map((c) => c.name).join(", ")}. ${NOT_INSTRUCTIONS}`.trim());
        } finally {
          if (copied.length) {
            await scanFolder(ensurePcFolder());
            for (const c of copied) db.prepare("UPDATE docs SET meta_json = json_set(COALESCE(meta_json, '{}'), '$.from', json(?)) WHERE path = ?").run(JSON.stringify({ pc: c.from }), c.local);
          }
        }
        const result: Record<string, unknown> = {
          copied: copied.map((c) => ({ name: c.name, from: c.from, size: sizeWords(c.size), ...(c.same ? { already_there: true } : {}) })),
          where: `In Tavi's files, under "${PC_LABEL}". Not filed in any job.`,
          about_names: NOT_INSTRUCTIONS,
        };
        if (args.show && copied[0]) {
          const first = copied[0];
          if (path.extname(first.name).toLowerCase() === ".pdf") {
            const s = await sheetFor(first.sha256, 30_000);
            if (s.sheet) {
              const r = await showSheet(ctx.turn, { sheet: s.sheet, caption: first.name });
              result.on_screen = "error" in r ? r.error : first.name;
            } else result.on_screen = s.state === "failed" ? "That PDF could not be opened to show it." : "It is still being read. Show it in a moment.";
          } else {
            const doc = db.prepare("SELECT id FROM docs WHERE path = ?").get(first.local) as { id: string } | undefined;
            if (!doc) result.on_screen = "That kind of file can't be shown on screen, but it is in Tavi's files.";
            else {
              const shown = await fileTools(ctx).find((t) => t.name === "show_file")!.handler({ file: doc.id, caption: first.name }, {});
              const said = JSON.parse((shown.content[0] as { text: string }).text) as { showing?: string; error?: string };
              result.on_screen = said.showing ?? said.error;
            }
          }
        }
        return reply(result);
      }),
    ),
  ];
}
