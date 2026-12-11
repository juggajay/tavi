// send_drawing_to_computer (11 December 2026): the original file of a drawing set he loaded in Tavi, copied to the bot's
// own computer (~/work), so the bot can build a new file from it there. Before this, a bot that needed the original PDF
// had no way to it, and he opened his whole PC so it could hunt for a copy. That is never needed for a loaded drawing.
//
// It goes the one way files already go to a bot's computer: a one-time address on the toolbox listener and the line to
// fetch it with (pc/files/takeOut.ts offerTakeOut: the same lifetime, limits, names and line as pc_send_to_computer). It
// needs no PC access: it reads only a file Tavi already keeps as a drawing, in the drawings folder or one of the folders
// he gave Tavi, and checks that again (the request, the place, a plain file, the same file) when the bot fetches it.
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { db } from "../../store/db.js";
import { audit } from "../../store/log.js";
import { DRAWINGS_DIR } from "../../drawings/library.js";
import { noteForOwner } from "../../drawings/bringIn.js";
import { getFolder } from "../../files/library.js";
import { getBot } from "../bots.js";
import { freeTakeOuts, offerTakeOut, shellName, TAKE_OUT_LIMIT, takeOutReady, type Offer } from "../pc/files/takeOut.js";
import { botTurn, ownersOwnRequest } from "./turns.js";

type Row = { hash: string; path: string; name: string; project: string; page_count: number | null; folder_id: string | null };
class Refusal extends Error {}
const reply = (value: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const sizeWords = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);
const NOTHING = "Nothing was copied.";

/** The set he means: its exact name, or the one set whose name holds his words (as the drawings tools match it). */
function findSet(name: string): string {
  const sets = (db.prepare("SELECT DISTINCT project FROM drawing_files ORDER BY project").all() as { project: string }[]).map((r) => r.project);
  const want = name.trim().toLowerCase().replace(/\s+drawings?$/, "").replace(/^the\s+/, "");
  const part = sets.filter((p) => p.toLowerCase().includes(want));
  const set = sets.find((p) => p.toLowerCase() === want) ?? (want && part.length === 1 ? part[0] : undefined);
  if (!set) throw new Refusal(`There is no drawing set called "${name}" in Tavi. The sets are: ${sets.join(", ") || "none yet"}. ${NOTHING}`);
  return set;
}

/** The files he named in the set (a file's name, with or without its ending, or a sheet number), else its current ones. */
function pick(set: string, wanted: string[] | undefined): Row[] {
  const all = db.prepare("SELECT hash, path, name, project, page_count, folder_id FROM drawing_files WHERE project = ? ORDER BY name").all(set) as Row[];
  if (!wanted?.length) {
    // Its current files: none whose every sheet has been replaced by a newer revision (the rule The Brain's jobs use).
    const current = db.prepare(`SELECT f.hash FROM drawing_files f WHERE f.project = ? AND (EXISTS (SELECT 1 FROM sheets s WHERE s.file_hash = f.hash AND s.status != 'superseded')
      OR NOT EXISTS (SELECT 1 FROM sheets s WHERE s.file_hash = f.hash))`).all(set) as { hash: string }[];
    const keep = new Set(current.map((r) => r.hash));
    return all.some((r) => keep.has(r.hash)) ? all.filter((r) => keep.has(r.hash)) : all;
  }
  const out: Row[] = [];
  for (const words of wanted) {
    const w = words.trim().toLowerCase();
    const bySheet = db.prepare("SELECT file_hash FROM sheets WHERE project = ? AND (lower(sheet_no) = ? OR id = ?) ORDER BY status = 'superseded'").get(set, w, words.trim()) as { file_hash: string } | undefined;
    const row = all.find((r) => r.name.toLowerCase() === w || r.name.toLowerCase().replace(/\.[a-z0-9]{1,5}$/, "") === w) ?? all.find((r) => r.hash === bySheet?.file_hash);
    if (!row) throw new Refusal(`"${words}" is not a file or sheet number in the ${set} set. Its files are: ${all.map((r) => r.name).join(", ")}. ${NOTHING}`);
    if (!out.includes(row)) out.push(row);
  }
  return out;
}

const insideOf = (child: string, parent: string) => {
  const rel = path.relative(parent.toLowerCase(), child.toLowerCase());
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};
/**
 * The file as it is on the disk now, or why it cannot be copied: a plain file (never a link) where Tavi keeps its
 * drawings, or in a folder he gave Tavi that is still switched on and on this PC.
 */
async function onDisk(row: Row): Promise<{ real: string; size: number; ino: number } | string> {
  const gone = `${row.name} is no longer where Tavi keeps it, so it cannot be copied. ${NOTHING}`;
  let real: string, st: Awaited<ReturnType<typeof lstat>>;
  try { st = await lstat(row.path); real = await realpath(row.path); } catch { return gone; }
  if (!st.isFile() || st.isSymbolicLink() || real.toLowerCase() !== path.resolve(row.path).toLowerCase()) return `${row.name} is not a plain file where Tavi keeps it, so it cannot be copied. ${NOTHING}`;
  const roots = [await realpath(DRAWINGS_DIR).catch(() => null)];
  const folder = row.folder_id ? getFolder(row.folder_id) : undefined;
  if (folder?.enabled && folder.kind !== "remote") roots.push(await realpath(folder.path).catch(() => null));
  if (!roots.some((root) => root && insideOf(real, root)))
    return `${row.name} is not kept in Tavi's drawings or in a folder he gave Tavi that is switched on here, so it cannot be copied this way. ${NOTHING}`;
  if (st.size > TAKE_OUT_LIMIT) return `${row.name} is ${sizeWords(st.size)}; files up to 200 MB are copied. ${NOTHING}`;
  return { real, size: st.size, ino: st.ino };
}

export function sendDrawingTools(ctx: TurnCtx) {
  return testSafe(ctx, [tool(
    "send_drawing_to_computer",
    "Copy a drawing set's original file (the PDF he loaded in Tavi) to your own computer, into ~/work, to build a new file from " +
      "it there. project: the set as list_drawing_sets names it; files: which of its files (names or sheet numbers), else its current " +
      "files. It gives you a one-time line to run in your own terminal, in this request, within 10 minutes. Up to 200 MB a file, five " +
      "files at a time. Only in his own request or work he asked for. Never ask him to open his PC for a drawing he has loaded.",
    {
      project: z.string().min(1).max(120).describe("The drawing set, as list_drawing_sets names it"),
      files: z.array(z.string().min(1).max(200)).min(1).max(5).optional().describe("Which files: their names, or sheet numbers in the set. Left out: the set's current files"),
    },
    async (a) => {
      try {
        if (ctx.test || !ctx.turn.persist) throw new Refusal(`This is a practice turn, so nothing was copied. In his own request it copies the drawing's original to your computer's ~/work.`);
        const bot = getBot(ctx.bot ?? "");
        if (!bot) throw new Refusal(`Only a bot on the team can be sent a drawing. ${NOTHING}`);
        if (!bot.computer) throw new Refusal(`You have no computer of your own to copy it to. read_sheet and view_drawing read the drawing here. ${NOTHING}`);
        if (ctx.unasked || !ownersOwnRequest(ctx))
          throw new Refusal(`A drawing is copied to your computer only in his own request or work he asked for; this turn is not (a routine, a quiet look, another bot or the system). ${NOTHING} Say what you would copy, and he can ask.`);
        if (botTurn(bot.id, "chat") !== ctx) throw new Refusal(`Your computer is busy with a running job, so nothing can be copied to it from here. Copy it in that job, or once it has finished. ${NOTHING}`);
        if (!takeOutReady()) throw new Refusal(`The bots' toolbox is not ready, so nothing can be copied just now. ${NOTHING}`);
        const set = findSet(a.project);
        const rows = pick(set, a.files);
        const found: { row: Row; real: string; size: number; ino: number; name: string }[] = [];
        const names = new Set<string>();
        for (const row of rows) {
          const now = await onDisk(row);
          if (typeof now === "string") throw new Refusal(now);
          // A safe name for the shell line and the disk; the same name twice in one call gets a number.
          let name = shellName(row.name);
          const dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
          for (let n = 2; names.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`;
          names.add(name.toLowerCase());
          found.push({ row, ...now, name });
        }
        const free = freeTakeOuts(bot.id);
        if (found.length > free) throw new Refusal(`That is ${found.length} ${found.length === 1 ? "file" : "files"}; ${free === 0 ? "you have five addresses waiting already, so use those first" : `${free} can be sent now`}. Name the files you need with files. ${NOTHING}`);
        const ref = `${bot.id}:${ctx.turn.job_id ?? ""}`;
        const offers: Offer[] = found.map((f) => ({
          name: f.name,
          // When the bot fetches it: his request still, the same file in the same place, a plain file.
          async open() {
            if (!ownersOwnRequest(ctx)) return "The request that asked for it is no longer his own request, so nothing was sent.";
            const row = db.prepare("SELECT hash, path, name, project, page_count, folder_id FROM drawing_files WHERE hash = ?").get(f.row.hash) as Row | undefined;
            if (!row || row.path !== f.row.path) return "That drawing is no longer in Tavi where it was, so nothing was sent.";
            const now = await onDisk(row);
            if (typeof now === "string") return now.replace(NOTHING, "Nothing was sent.");
            const handle = await open(now.real, "r");
            const st = await handle.stat();
            if (!st.isFile() || st.ino !== f.ino || st.size !== f.size) { await handle.close(); return "The file changed after this address was given, so nothing was sent. Ask for it again."; }
            return { stream: handle.createReadStream(), size: st.size };
          },
          sent(ok, why) {
            audit("system", "drawings.to_computer_sent", ref, { bot: bot.id, set, file: f.row.name, as: f.name, ok, ...(why ? { why } : {}), size: f.size });
            if (ok) noteForOwner(bot.id, `Copied ${set}'s ${/\.pdf$/i.test(f.row.name) ? "PDF" : "file"} "${f.row.name}" to ${bot.name}'s computer.`);
          },
        }));
        const run = offerTakeOut(bot.id, ctx, offers);
        audit("system", "drawings.to_computer", ref, { bot: bot.id, set, files: found.map((f) => f.row.name) });
        return reply({
          status: "ready_to_fetch",
          drawing_set: set,
          files: found.map((f) => ({ file: f.row.name, lands_at: `~/work/${f.name}`, size: sizeWords(f.size), ...(f.row.page_count ? { pages: f.row.page_count } : {}) })),
          run_once: run,
          how: `Run it once in your own terminal, in this request. It works once, for 10 minutes. ${found.length === 1 ? "The file lands" : "The files land"} in ~/work as listed; a file sent again with the same name replaces the copy there. Work on the copy; the original in Tavi is not changed.`,
        });
      } catch (err) {
        if (err instanceof Refusal) return reply({ error: err.message }, true);
        throw err;
      }
    },
  )], ["send_drawing_to_computer"]);
}
