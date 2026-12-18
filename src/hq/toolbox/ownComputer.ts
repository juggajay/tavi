// A bot's own computer, for him (11 December 2026): a file the bot made there, given to him (send_file_to_owner), and a
// picture of its screen (send_screenshot). Before this a bot finished a PDF on its computer and had no way to give it to
// him, and "send me a screenshot" reached only his PC (pc_send_screenshot, while he has opened access).
//
// send_file_to_owner takes the file the one way files already come from a bot's computer: a one-time address on the
// toolbox listener and the line to send it with from the bot's own terminal (toolbox/bringIn.ts offerBringIn), so only a
// file the bot's own Linux user can read can come. What arrives is checked here (its kind by its first bytes, its size)
// and kept in Tavi's made-things folder like a made Word file, shown to him as the same kind of card.
//
// send_screenshot takes the picture on this PC's side, through the screen relay that shows him the bot's screen
// (screens/relay.ts), and keeps it with the same rules as a picture of his PC (pc/pictures.ts). Neither needs his PC.
//
// open_own_page (18 December 2026) opens a page that lives on the bot's own computer (a server it started there, or a
// file under ~/projects) in its own browser, in front, which the engine's browser tool refuses for any loopback address
// (screens/own-page.ts says why, and what counts as its own). A picture of its screen comes back for its own checking.
//
// put_in_tavi (18 December 2026) puts a page or small tool a bot built under ~/projects into Tavi, to open and use inside
// his apps, where before it could only send him a ZIP (on his iPhone, a system file screen with no way back). The folder
// comes the same one-time way as a file, as a tar stream from the bot's own terminal; Tavi reads it itself and keeps
// only plain files of a page's kinds (hq/built/store.ts), and serves them with none of its own authority (route.ts).
import { constants, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { db } from "../../store/db.js";
import { audit } from "../../store/log.js";
import { createItem, getItem, publishItem, touchItem, updateItem } from "../../store/items.js";
import { deliverDue, queueNotification } from "../../proactive/notify.js";
import { formatLocal } from "../../time.js";
import { MODELS_DIR, registerMadeFile } from "../../files/library.js";
import { Refused, type Received } from "../../drawings/bringIn.js";
import { keepPicture } from "../pc/pictures.js";
import { screenshot } from "../screens/relay.js";
import { getBot } from "../bots.js";
import { offerBringIn } from "./bringIn.js";
import { botTurn, ownersOwnRequest } from "./turns.js";
import { browserPort, openOnOwnBrowser, ownPage, OWN_PAGE_WORDS } from "../screens/own-page.js";
import { readTar } from "../built/tar.js";
import { BUILT_LIMITS, chooseFiles, keepBuilt, kindOf, leftOutWords, scanWarnings, setBuiltItem, warningWords } from "../built/store.js";

/** Where the files bots send him are kept: in Tavi's made-things folder, beside the Word files it makes. */
export const SENT_DIR = path.join(MODELS_DIR, "From computers");
/** The largest file a bot can send him this way. */
export const SEND_LIMIT = 100 * 1024 * 1024;
const TOO_BIG = "That file is over 100 MB, so it was not taken. Make it smaller, or split it, and send it again with a new address.";

/** The picture of a bot's screen, taken fresh through the screen relay. Tests put a made-up picture here; nothing else does. */
export const ownScreen = { take: (bot: string): Promise<Buffer> => screenshot(bot, true) };
/** The bot's own browser, reached by its control port on this PC's loopback. Tests point it at a made-up browser. */
export const ownBrowser = { port: browserPort, open: openOnOwnBrowser, settleMs: 1000 };
/** The largest picture of its screen handed back to the bot with an opened page. */
const LOOK_LIMIT = 3 * 1024 * 1024;

/** The kinds of file that can be sent, by their ending: what he sees, and how the first bytes must start. */
const KINDS: Record<string, { label: string; ok(head: Buffer): boolean; text?: true }> = {
  pdf: { label: "PDF", ok: (h) => h.subarray(0, 5).toString("latin1") === "%PDF-" },
  png: { label: "Picture (PNG)", ok: (h) => h.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { label: "Picture (JPG)", ok: (h) => h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff },
  jpeg: { label: "Picture (JPG)", ok: (h) => h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff },
  docx: { label: "Word file", ok: (h) => h.subarray(0, 4).toString("latin1") === "PK\x03\x04" },
  xlsx: { label: "Workbook", ok: (h) => h.subarray(0, 4).toString("latin1") === "PK\x03\x04" },
  zip: { label: "ZIP file", ok: (h) => h.subarray(0, 4).toString("latin1") === "PK\x03\x04" },
  csv: { label: "Spreadsheet (CSV)", ok: () => true, text: true },
  txt: { label: "Text", ok: () => true, text: true },
};
const KIND_LIST = "PDF, PNG, JPG, Word (.docx), Excel (.xlsx), CSV, TXT or ZIP";

const reply = (value: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const sizeWords = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);
/** A plain name for the kept copy: letters, numbers, spaces, dots and dashes, never a hidden or empty one. */
export const keptName = (s: string) => s.normalize("NFC").replace(/[^\p{L}\p{N} .()-]/gu, " ").replace(/\s+/g, " ").replace(/^[ .-]+|[ .-]+$/g, "").slice(0, 80) || "From the computer";

/**
 * The file's place in the bot's own home, as the shell line names it ("$HOME/..."), or why not: never outside its home,
 * never a hidden file or folder, and nothing the line's quotes could not hold.
 */
export function homePath(asked: string, user: string | null): { rel: string; ext: string } | string {
  let p = asked.trim();
  // (control characters, a double quote \u0022, a backtick \u0060, $, a backslash or !)
  if (/[\u0000-\u001f\u007f\u0022\u0060$\\!]/.test(p.replace(/^\$HOME\//, ""))) return "That path has characters the sending line cannot hold (quotes, $, backticks, backslashes or !). Rename the file with plain letters and numbers and try again.";
  if (p.startsWith("~/")) p = p.slice(2);
  else if (p.startsWith("$HOME/")) p = p.slice(6);
  else if (user && p.startsWith(`/home/${user}/`)) p = p.slice(`/home/${user}/`.length);
  else if (p.startsWith("/")) return "That file is outside your own home folder, so it cannot be sent. Copy it into your home first (for example ~/work) and send that.";
  const rel = path.posix.normalize(p);
  if (!rel || rel === "." || rel === ".." || rel.startsWith("../") || rel.endsWith("/")) return "That is not a file in your own home folder. Name the file, for example ~/work/poster.pdf.";
  if (rel.split("/").some((part) => part.startsWith("."))) return "Files in hidden folders, or hidden files (a name starting with a dot), are not sent. Copy it to ~/work under a plain name and send that.";
  const ext = path.posix.extname(rel).slice(1).toLowerCase();
  if (!KINDS[ext]) return `Only a ${KIND_LIST} file can be sent this way, by its ending. Save it as one of those and send that.`;
  return { rel, ext };
}

/** What put_in_tavi takes: a folder under ~/projects, or one page there, and how the sending line names it. */
export type BuiltSource = { dir: string; page: string | null; source: string };
/**
 * A folder or page under the bot's own ~/projects (open_own_page's own checks), or why not. source: where it lives,
 * from its home ("projects/score-tracker"), which with the bot is what makes it the same thing when put in again.
 */
export function builtSource(asked: string, user: string): BuiltSource | string {
  const s = asked.trim().replace(/\/+$/, "");
  const server = "put_in_tavi takes a folder or a page under ~/projects, not a server's address. Give its folder, for example ~/projects/score-tracker.";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^file:/i.test(s))
    return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(s) ? server : "put_in_tavi takes a folder or a page under ~/projects, not a web address. Give its folder, for example ~/projects/score-tracker.";
  const page = ownPage(s, user);
  if (page === OWN_PAGE_WORDS.notProjects) return "That is not under ~/projects. Keep what you build in ~/projects/<name> and put that folder in, for example ~/projects/score-tracker.";
  if (typeof page === "string") return page;
  if (page.kind !== "file") return server;
  let parts: string[];
  try { parts = new URL(page.url).pathname.split("/").filter(Boolean).map(decodeURIComponent).slice(3); } catch { return OWN_PAGE_WORDS.notProjects; }
  // (the line holds it in double quotes: nothing those could not hold)
  if (parts.some((p) => /[\u0000-\u001f\u007f\u0022\u0060$\\!]/.test(p))) return "That path has characters the sending line cannot hold (quotes, $, backticks, backslashes or !). Rename the folder with plain letters and numbers and try again.";
  if (parts.some((p) => p.startsWith("."))) return "That is in a hidden folder, or is a hidden file (a name starting with a dot). Keep what you build in ~/projects/<name> under plain names.";
  const last = parts.at(-1)!;
  if (/\.html?$/i.test(last)) return { dir: ["projects", ...parts.slice(0, -1)].join("/"), page: last, source: ["projects", ...parts].join("/") };
  // (a page's other file, such as its script or a picture, is not something to open)
  if (kindOf(last)) return "That is one of a page's files, not the page. Give the page's folder, for example ~/projects/score-tracker, or the page itself (an .html file).";
  return { dir: ["projects", ...parts].join("/"), page: null, source: ["projects", ...parts].join("/") };
}

/** A text file must be text: no zero bytes, and good UTF-8 throughout. */
async function plainText(file: string): Promise<boolean> {
  const bytes = await readFile(file);
  if (bytes.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return true; } catch { return false; }
}

/** The checks every tool here makes first: a real request of his, a bot with a computer of its own. */
function ownRequest(ctx: TurnCtx, nothing: string, practice: string) {
  if (ctx.test || !ctx.turn.persist) throw new Refused(400, `This is a practice turn, so ${practice}`);
  const bot = getBot(ctx.bot ?? "");
  if (!bot) throw new Refused(403, `Only a bot on the team can do this. ${nothing}`);
  if (!bot.computer) throw new Refused(403, `You have no computer of your own. ${nothing}`);
  if (ctx.unasked || !ownersOwnRequest(ctx))
    throw new Refused(403, `This is done only in his own request or work he asked for; this turn is not (a routine, a quiet look, another bot or the system). ${nothing} Say it in your answer, and he can ask.`);
  return bot;
}

export function ownComputerTools(ctx: TurnCtx) {
  return testSafe(ctx, [
    tool("send_file_to_owner",
      "Give him a file you made on YOUR OWN computer (a PDF, picture, Word file, workbook, CSV, text or ZIP): it is kept in Tavi " +
        "with the things made for him and shown to him on his phone and desktop, to open, share or save. path: the file in your " +
        "home, e.g. ~/work/poster.pdf; title: a few words he sees with it. It gives you a one-time line to run in your own terminal, " +
        "in this request, within 10 minutes. Up to 100 MB. Use it whenever you finish a file he asked for; never leave it on your " +
        "computer, and never ask him to open his PC to fetch it.",
      {
        path: z.string().trim().min(1).max(500).describe("The file on your own computer, in your home: ~/work/poster.pdf"),
        title: z.string().trim().min(1).max(120).describe("A few words he sees with it"),
      },
      async (a) => {
        try {
          const nothing = "Nothing was sent.";
          const bot = ownRequest(ctx, nothing, "nothing was sent. In his own request it gives him the file from your computer.");
          if (botTurn(bot.id, "chat") !== ctx) throw new Refused(409, `Your computer is busy with a running job, so nothing can be sent from it here. Send it from that job, or once it has finished. ${nothing}`);
          const where = homePath(a.path, bot.box.user);
          if (typeof where === "string") throw new Refused(400, `${where} ${nothing}`);
          const kind = KINDS[where.ext];
          const title = a.title.replace(/\s+/g, " ").slice(0, 120);
          const job = ctx.turn.job_id ?? "";
          const ref = `${bot.id}:${job}`;
          const address = offerBringIn(bot.id, ctx, {
            limit: SEND_LIMIT, tooBig: TOO_BIG,
            async take(got: Received, still: () => boolean) {
              if (!got.size) throw new Refused(400, "Nothing arrived: the file was empty. Check the path and send it again with a new address.");
              if (!kind.ok(got.head) || (kind.text && !(await plainText(got.part))))
                throw new Refused(415, `That file is not a real ${kind.label} inside, so it was not taken. Send a ${KIND_LIST} file whose ending matches what it is.`);
              if (!still()) throw new Refused(409, "The request that asked for it ended while it was arriving, so nothing was kept.");
              await mkdir(SENT_DIR, { recursive: true });
              if ((await realpath(SENT_DIR)).toLowerCase() !== path.resolve(SENT_DIR).toLowerCase()) throw new Refused(500, "Tavi's made-things folder is not a plain folder, so nothing was kept.");
              // A plain name from his title; a file already there with it is never replaced: the new one gets a number.
              const stem = keptName(title.replace(new RegExp(`\\.${where.ext}$`, "i"), ""));
              let name = `${stem}.${where.ext}`;
              for (let n = 2; existsSync(path.join(SENT_DIR, name)); n++) name = `${stem} ${n}.${where.ext}`;
              const out = path.join(SENT_DIR, name);
              await copyFile(got.part, out, constants.COPYFILE_EXCL);
              const doc = await registerMadeFile(out, { kind: "from-computer", format: where.ext === "jpeg" ? "jpg" : where.ext, made_by_bot: bot.id, from: `~/${where.rel}` });
              const item = createItem(ctx.turn, { kind: "doc", title, source: `${bot.name}'s computer`,
                payload: { file_id: doc.id, name, part_label: kind.label, text: `${bot.name} made this on its own computer. Save a copy below.`, more: false } });
              db.prepare("UPDATE docs SET meta_json=json_set(meta_json, '$.item', ?) WHERE id=?").run(item.id, doc.id);
              publishItem(item, ctx.turn);
              audit("system", "computer.file_to_owner", ref, { bot: bot.id, item: item.id, file: doc.id, as: name, from: `~/${where.rel}`, size: got.size, kind: where.ext });
              // He may not be looking: a notice (a push, and said on a call). A job's own finished notice covers a job's.
              if (!ctx.background && !ctx.turn.background) {
                try {
                  queueNotification({ title: `${bot.name} sent you a file`, spoken: `"${title}" is ready from ${bot.name}'s computer. It's on your screen and in Made.`, priority: "normal", source: `file:${item.id}` });
                  void deliverDue(new Date()).catch(() => undefined);
                } catch { /* the card is on his screen either way */ }
              }
              return `Received "${name}" (${sizeWords(got.size)}). It is on his screen now and kept in Made, to open, share or save. Tell him in a sentence; do not send it again.`;
            },
          }, ref);
          audit("system", "computer.file_to_owner_ready", ref, { bot: bot.id, from: `~/${where.rel}`, kind: where.ext });
          return reply({
            status: "ready_to_send",
            file: `~/${where.rel}`,
            shown_as: title,
            run_once: `curl --fail-with-body --silent --show-error --max-time 300 --data-binary @"$HOME/${where.rel}" "${address}"`,
            how: "Run it once in your own terminal, in this request, and read its answer. The address works once, for 10 minutes. Up to 100 MB. " +
              "When it says received, the file is on his screen and kept in Made: tell him in a sentence.",
          });
        } catch (err) {
          if (err instanceof Refused) return reply({ error: err.message }, true);
          throw err;
        }
      }),
    tool("put_in_tavi",
      "Put a page or small tool you built on YOUR OWN computer into Tavi, so he opens and uses it inside his apps, on his phone " +
        "and PC, and can keep talking to you while it is open. path: its folder under ~/projects, with index.html at the top " +
        "(~/projects/score-tracker), or one page (~/projects/score-tracker/index.html); title: a few words he sees. It gives you a " +
        "one-time line to run in your own terminal, in this request, within 10 minutes; its answer says what was kept, what was " +
        "left out and anything that will not work in Tavi. Putting the same folder in again replaces it where he has it open and " +
        "keeps what the page saved. A page in Tavi has no internet, saves only with localStorage and shows no alert, confirm or " +
        "prompt boxes. Send a ZIP with send_file_to_owner only when he asks for the files themselves.",
      {
        path: z.string().trim().min(1).max(500).describe("Its folder, ~/projects/score-tracker, or one page, ~/projects/score-tracker/index.html"),
        title: z.string().trim().min(1).max(120).describe("A few words he sees with it"),
      },
      async (a) => {
        try {
          const nothing = "Nothing was put in Tavi.";
          const bot = ownRequest(ctx, nothing, "nothing was put in Tavi. In his own request it puts a page you built into Tavi for him.");
          if (botTurn(bot.id, "chat") !== ctx) throw new Refused(409, `Your computer is busy with a running job, so nothing can be sent from it here. Put it in from that job, or once it has finished. ${nothing}`);
          if (!bot.box.user) throw new Refused(503, `Your computer is not up just now. ${nothing}`);
          const where = builtSource(a.path, bot.box.user);
          if (typeof where === "string") throw new Refused(400, `${where} ${nothing}`);
          const title = a.title.replace(/\s+/g, " ").slice(0, 120);
          const source = `${bot.name}'s computer`;
          const ref = `${bot.id}:${ctx.turn.job_id ?? ""}`;
          const tooBig = `That is over ${BUILT_LIMITS.send / (1024 * 1024)} MB, so nothing was kept. Put in only what the page needs (if it has a build step, its built folder, such as dist; large videos stay out), then call put_in_tavi again.`;
          const address = offerBringIn(bot.id, ctx, {
            limit: BUILT_LIMITS.send, tooBig,
            async take(got: Received, still: () => boolean) {
              if (!got.size) throw new Refused(400, "Nothing arrived. Check the folder is there (ls ~/projects) and call put_in_tavi again for a new line.");
              const chosen = chooseFiles(readTar(await readFile(got.part), { files: BUILT_LIMITS.files }), where.page);
              const warnings = scanWarnings(chosen.files);
              if (!still()) throw new Refused(409, "The request that asked for it ended while it was arriving, so nothing was kept.");
              const { row, created } = await keepBuilt({ bot: bot.id, source: where.source, title, chosen });
              // its card: the same one each time it is put in again, brought back up with the new copy (an open page reloads)
              const payload = { built_id: row.id, rev: row.rev, entry: row.entry, files: row.files, bytes: row.bytes, from: `~/${where.source}` };
              const before = row.item ? getItem(row.item) : null;
              let item = before?.kind === "built" && updateItem(before.id, { title, source, payload }) ? touchItem(before.id) : null;
              if (!item) {
                item = createItem(ctx.turn, { kind: "built", title, source, payload });
                setBuiltItem(row.id, item.id);
              }
              publishItem(item, ctx.turn);
              audit("system", "computer.put_in_tavi", ref, { bot: bot.id, built: row.id, rev: row.rev, item: item.id, from: `~/${where.source}`, files: row.files, bytes: row.bytes, left_out: chosen.skipped.length, warnings: warnings.length });
              if (!ctx.background && !ctx.turn.background) {
                try {
                  queueNotification({ title: `${bot.name} put "${title}" in Tavi`, spoken: `"${title}" is ready in Tavi from ${bot.name}. It's on your screen and in Made.`, priority: "normal", source: `built:${row.id}:r${row.rev}` });
                  void deliverDue(new Date()).catch(() => undefined);
                } catch { /* the card is on his screen either way */ }
              }
              const said = `Put "${title}" in Tavi (${row.files} ${row.files === 1 ? "file" : "files"}, ${sizeWords(row.bytes)}, opening at ${row.entry}). ` +
                (created ? "It is on his screen now and kept in Made." : "It replaced the copy he had, which reloads where he has it open, and what the page saved is kept.");
              return said + leftOutWords(chosen.skipped) + (warnings.length ? warningWords(warnings) : " Tell him in a sentence; do not send it again.");
            },
          }, ref);
          audit("system", "computer.put_in_tavi_ready", ref, { bot: bot.id, from: `~/${where.source}` });
          const tar = where.page
            ? `tar -C "$HOME/${where.dir}" -cf - "${where.page}"`
            : `tar -C "$HOME/${where.dir}" --exclude=.git --exclude=node_modules -cf - .`;
          return reply({
            status: "ready_to_send",
            from: `~/${where.source}`,
            shown_as: title,
            run_once: `${tar} | curl --fail-with-body --silent --show-error --max-time 300 -H "Content-Type: application/x-tar" --data-binary @- "${address}"`,
            how: "Run it once in your own terminal, in this request, and read its answer: what was kept, what was left out (hidden files, links, " +
              "other kinds) and anything that will not work in Tavi. The address works once, for 10 minutes. Up to 20 MB, 300 files and 10 MB a file. " +
              "When it says it was put in Tavi, it is on his screen and kept in Made.",
          });
        } catch (err) {
          if (err instanceof Refused) return reply({ error: err.message }, true);
          throw err;
        }
      }),
    tool("send_screenshot",
      "Send him a screenshot of YOUR OWN computer's screen, shown to him in the conversation (his phone too, and on a call). " +
        "Use it when he asks for a screenshot while you work on your own computer, or to see what you did there. It needs no access " +
        "to his PC. For a screenshot of HIS PC use pc_send_screenshot, only while he has opened access. If it is unclear which, " +
        "send your own. caption: a few words he sees with it. The picture goes to him only, not back to you.",
      { caption: z.string().trim().min(1).max(120).describe("A few words he sees with the picture") },
      async (a) => {
        try {
          const nothing = "No picture was sent.";
          const bot = ownRequest(ctx, nothing, "no picture was sent. In his own request it sends him a picture of your screen.");
          let bytes: Buffer;
          try { bytes = await ownScreen.take(bot.id); }
          catch { throw new Refused(503, `Your screen is not up just now, so no picture was taken. Say so; he can look at your computer in the panel once it is running again.`); }
          const kept = keepPicture(bytes);
          if (typeof kept === "string") throw new Refused(500, kept);
          const at = formatLocal(new Date(), { hour: "numeric", minute: "2-digit" });
          const item = createItem(ctx.turn, { kind: "image", title: a.caption, source: `${bot.name}'s computer, ${at}`,
            payload: { src: kept.src, w: kept.w, h: kept.h, alt: `A picture of ${bot.name}'s own computer screen` } });
          publishItem(item, ctx.turn);
          audit("system", "computer.screenshot", item.id, { bot: bot.id, w: kept.w, h: kept.h });
          return reply({ status: "shown", shown: `"${a.caption}", a ${kept.w}×${kept.h} picture of your own screen.`, note: "The picture went to him only." });
        } catch (err) {
          if (err instanceof Refused) return reply({ error: err.message }, true);
          throw err;
        }
      }),
    tool("open_own_page",
      "Open a page that lives on YOUR OWN computer in your own browser, as a new tab in front, so he can watch it and " +
        "send_screenshot shows it: a server you started there (http://localhost:8000/, or 127.0.0.1 or [::1], always with its port) " +
        "or a file under ~/projects (~/projects/booking-page/index.html). Your browser tools cannot open these; use this. A picture " +
        "of your screen comes back for your own checking. Any other address: use your browser tools as usual.",
      { address: z.string().trim().min(1).max(2000).describe("http://localhost:8000/ or ~/projects/<name>/index.html") },
      async (a) => {
        try {
          const nothing = "Nothing was opened.";
          const bot = ownRequest(ctx, nothing, "nothing was opened. In his own request it opens a page on your computer in your browser.");
          if (botTurn(bot.id, "chat") !== ctx) throw new Refused(409, `Your computer is busy with a running job, so nothing can be opened on it here. Open it from that job, or once it has finished. ${nothing}`);
          if (!bot.box.user) throw new Refused(503, OWN_PAGE_WORDS.browser);
          const page = ownPage(a.address, bot.box.user);
          if (typeof page === "string") throw new Refused(400, page);
          const opened = await ownBrowser.open(ownBrowser.port(bot), page, bot.box.user);
          audit("system", "computer.own_page", bot.id, { bot: bot.id, kind: page.kind, opened: opened.ok });
          if (!opened.ok) throw new Refused(409, opened.words);
          // A moment for it to draw, then a picture of the screen for the bot's own checking (never sent to him).
          await new Promise((resolve) => setTimeout(resolve, ownBrowser.settleMs));
          let look: Buffer | undefined;
          try { const shot = await ownScreen.take(bot.id); if (shot.length <= LOOK_LIMIT && shot.subarray(1, 4).toString("latin1") === "PNG") look = shot; } catch { /* words only */ }
          const said = {
            status: "opened", address: opened.url,
            how: `It is the front tab on your screen now. ${look ? "The picture is your screen a moment after opening, for your own checking; never put it or a file path in your answer. " : "No picture of your screen could be taken just now. "}` +
              "To show him, call send_screenshot next, before any other browser step: calling activate_tab or another browser tool first brings your other tab back in front. Tell him he can watch it in the panel.",
          };
          return look ? { isError: false, content: [{ type: "text" as const, text: JSON.stringify(said) }, { type: "image" as const, data: look.toString("base64"), mimeType: "image/png" }] } : reply(said);
        } catch (err) {
          if (err instanceof Refused) return reply({ error: err.message }, true);
          throw err;
        }
      }),
  ], ["send_file_to_owner", "put_in_tavi", "send_screenshot", "open_own_page"]);
}
