// bring_in_drawing: a bot found a drawing on a site in its own browser, and the owner wants it on his phone on site. The
// tool reads no file itself. It gives the bot a one-time address on this listener (the one place on the PC a bot can
// reach) and the line to send the PDF from its own terminal, so only a file the bot's own Linux user can read can come.
// The address carries a random key, works once, for ten minutes, for that bot and that request, and only here: the
// app's own port has no such route. What arrives is held outside the library until the owner taps Approve
// (drawings/bringIn.ts). The key is never written to the log.
//
// The same tool takes the newest PDF that one of the bot's own finished website jobs downloaded (browser_task, Tavi's
// own browser on this PC), from that job's own folder only, with the same checks and the same approval.
//
// send_file_to_owner (ownComputer.ts, 11 December 2026) takes a file the bot made on its own computer the same way: the
// same addresses, key, lifetime and line, through offerBringIn, with its own checks of what arrives (a Taker).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, lstatSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { KEEP_OUT } from "../../brain/keepOut.js";
import { jobBot } from "../../brain/tasks.js";
import { JOBS_DIR } from "../../browser/worker.js";
import { db } from "../../store/db.js";
import { audit } from "../../store/log.js";
import { askOwner, BRING_IN_LIMIT, checkHeld, cleanFileName, findSet, heldFor, PER_BOT, receive, Refused, sourceOf, TOO_BIG, type Received, type SetChoice, type Source } from "../../drawings/bringIn.js";
import { getBot } from "../bots.js";
import { whereNow } from "../needs.js";
import { botTurn, ownersOwnRequest } from "./turns.js";
import type { TurnLane } from "./lanes.js";
import type { SafetyLevel } from "./calls.js";

/** How long an address stays open. */
export const SLOT_LIFETIME = 10 * 60_000;
/** Tests move this clock; nothing else does. */
export const bringInClock = { now: () => Date.now() };

type Plan = { name: string; set: SetChoice; source: Source };
/** What another tool does with a file that arrives: its own checks and where it goes, or Refused. The held part is
 *  removed afterwards whatever happens. */
export type Taker = { limit: number; tooBig: string; take(got: Received, still: () => boolean): Promise<string> };
type Slot = { hash: Buffer; bot: string; ctx: TurnCtx; jobId: string | null; expires: number; timer: NodeJS.Timeout; plan: Plan | Taker; ref: string };
const isTaker = (plan: Plan | Taker): plan is Taker => "take" in plan;
const slots: Slot[] = [];
let address: string | null = null;

/** The listener says where bots can reach it once it has opened. When it closes, every open address closes with it. */
export function bringInAddress(base: string): () => void {
  const mine = base.replace(/\/+$/, "");
  address = mine;
  return () => {
    if (address !== mine) return;
    address = null;
    for (const s of [...slots]) forget(s);
  };
}

const hashOf = (key: string) => createHash("sha256").update(key).digest();
function forget(slot: Slot) {
  clearTimeout(slot.timer);
  const i = slots.indexOf(slot);
  if (i >= 0) slots.splice(i, 1);
}
function expire() { for (const s of [...slots]) if (s.expires <= bringInClock.now()) forget(s); }
/** The slot for this key, taken away so it can never be used again. Every slot is compared, in constant time. */
function take(key: string): Slot | undefined {
  expire();
  const hash = hashOf(key);
  let found: Slot | undefined;
  for (const s of slots) if (timingSafeEqual(hash, s.hash)) found = s;
  if (found) forget(found);
  return found;
}
/** Files still arriving or being checked, by bot: they count as waiting too. */
const arriving = new Map<string, number>();
async function whileArriving<T>(bot: string, work: () => Promise<T>): Promise<T> {
  arriving.set(bot, (arriving.get(bot) ?? 0) + 1);
  try { return await work(); }
  finally {
    const left = (arriving.get(bot) ?? 1) - 1;
    if (left > 0) arriving.set(bot, left); else arriving.delete(bot);
  }
}
/** Everything of this bot's waiting: open addresses, files arriving, and files waiting for the owner. */
const waitingFor = (bot: string) => { expire(); return slots.filter((s) => s.bot === bot).length + (arriving.get(bot) ?? 0) + heldFor(bot); };

/** His yes for the whole task already covers it (broker.ts TaskWide). */
const COVERED = "He already said yes for this whole task, so no tap is needed: it is being added now. You will be told the result.";
const reply = (value: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const sizeWords = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);
const pageWords = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;

/** The newest PDF a finished website job of this bot's own downloaded, from that job's own folder only. */
async function fromWebsiteJob(job: string, plan: Plan, bot: { id: string; name: string }, ctx: TurnCtx) {
  if (!/^job_[a-f0-9]{16}$/.test(job)) throw new Refused(400, "That is not a website job's id.");
  const row = db.prepare("SELECT kind, status FROM jobs WHERE id = ?").get(job) as { kind: string; status: string } | undefined;
  if (row?.kind !== "browser") throw new Refused(404, "No website job has that id.");
  if (jobBot(job) !== bot.id) throw new Refused(403, "That website job is not one you started, so nothing was taken from it.");
  if (row.status === "queued" || row.status === "running") throw new Refused(409, "That website job is still running. Wait until it has finished, then try again.");
  const dir = path.join(JOBS_DIR, job);
  let newest: { file: string; at: number; size: number } | undefined;
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("not a plain folder");
    // Only files at the top of the job's own folder: its downloads sit there. Never a link, never a folder inside it.
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !/\.pdf$/i.test(e.name)) continue;
      const file = path.join(dir, e.name), s = lstatSync(file);
      if (s.isFile() && (!newest || s.mtimeMs > newest.at)) newest = { file, at: s.mtimeMs, size: s.size };
    }
  } catch { throw new Refused(404, "That website job's folder could not be read."); }
  if (!newest) throw new Refused(404, "That website job saved no PDF.");
  if (newest.size > BRING_IN_LIMIT) throw new Refused(413, TOO_BIG);
  const got = await receive(createReadStream(newest.file));
  const sameRequest = () => (["chat", "work", "finds"] as const).some((lane) => botTurn(bot.id, lane) === ctx);
  const { pages } = await checkHeld(got, sameRequest);
  const view = askOwner({ ...got, pages }, { ...plan, bot, jobId: ctx.turn.job_id, fromJob: job, own: ownersOwnRequest(ctx) });
  return {
    status: view.allowed ? "being_added" : "waiting_for_owner",
    will_be_added_as: { name: plan.name, drawing_set: plan.set.name, ...(plan.set.isNew ? { new_set: true } : {}) },
    size: sizeWords(got.size), pages,
    // (where the card is: a bot never says it is in front of him when no app of his has it up)
    note: view.allowed ? COVERED : `It waits for his OK; nothing is added until he approves. ${(await whereNow(view.id)).words} Then wait: you will be told the result.`,
  };
}

const SHAPE = {
  name: z.string().min(1).max(200).describe("The name it gets in his drawings, e.g. 'A-101 Ground floor plan Rev C.pdf'. It is cleaned."),
  drawing_set: z.string().min(1).max(120).describe("The job it belongs to: a set from list_drawing_sets, or a new set's name"),
  page: z.string().min(1).max(2000).describe("The web address of the page you found it on"),
  site: z.string().min(1).max(80).describe("The site's name, as the owner would say it"),
  sheet: z.string().max(40).optional().describe("The sheet number, if the site says"),
  title: z.string().max(160).optional().describe("The sheet's title, if the site says"),
  revision: z.string().max(20).optional().describe("The revision, if the site says"),
  browser_job: z.string().max(40).optional().describe("Only for a PDF that one of your finished website jobs (browser_task) downloaded: that job's id. Nothing needs sending then."),
};

/**
 * One address for this bot and this request that takes one file for another tool (send_file_to_owner), on the same
 * terms as bring_in_drawing's: the caller has checked the request. Returns the address to send it to.
 */
export function offerBringIn(bot: string, ctx: TurnCtx, taker: Taker, ref: string): string {
  if (!address) throw new Refused(503, "The bots' toolbox is not ready, so nothing can be sent just now.");
  if (waitingFor(bot) >= PER_BOT) throw new Refused(429, `You already have ${PER_BOT} files waiting to be sent or approved. Send those first, or wait for the owner to answer.`);
  const key = randomBytes(32).toString("base64url");
  const slot: Slot = { hash: hashOf(key), bot, ctx, jobId: ctx.turn.job_id, expires: bringInClock.now() + SLOT_LIFETIME, plan: taker, ref,
    timer: setTimeout(() => forget(slot), SLOT_LIFETIME) };
  slot.timer.unref();
  slots.push(slot);
  return `${address}/bring-in/${bot}/${key}`;
}

export function bringInTools(ctx: TurnCtx) {
  return testSafe(ctx, [tool(
    "bring_in_drawing",
    "Bring a PDF drawing you downloaded on a site into the owner's drawings, so he can open it on his phone. It reads no " +
      "file itself: it gives you a one-time address and the line to send the PDF from your own terminal. Only when he " +
      "asked to see it. He must tap Approve before anything is added; you are told the result. For a PDF one of your " +
      "website jobs downloaded, give browser_job instead.",
    SHAPE,
    async (a) => {
      try {
        const bot = getBot(ctx.bot ?? "");
        if (!bot) throw new Refused(403, "Only a bot on the team can bring a drawing in.");
        // Only on a request the owner made himself (toolbox/turns.ts ownersOwnRequest).
        if (!ownersOwnRequest(ctx)) throw new Refused(403, "Bring a drawing in only when the owner has asked for it, on his own request.");
        const source = sourceOf(a);
        const kept = KEEP_OUT.find((k) => k.host.test(source.host));
        if (kept) throw new Refused(403, `${kept.who} asks robots and AI tools not to fetch from it (${kept.why}), so nothing from it is brought in; the owner can download it himself.`);
        const plan: Plan = { name: cleanFileName(a.name), set: findSet(a.drawing_set), source };
        if (waitingFor(bot.id) >= PER_BOT) throw new Refused(429, `You already have ${PER_BOT} drawings waiting to be sent or approved. Wait for the owner to answer those first.`);
        const job = a.browser_job;
        if (job !== undefined) return reply(await whileArriving(bot.id, () => fromWebsiteJob(job, plan, { id: bot.id, name: bot.name }, ctx)));
        if (!bot.computer) throw new Refused(403, "You have no computer of your own, so there is nothing to send from. A PDF one of your website jobs downloaded can be brought in with browser_job.");
        if (botTurn(bot.id, "chat") !== ctx) throw new Refused(403, "Your computer is busy with a running job, so nothing can be sent from it here. Bring it in from that job, or once it has finished.");
        if (!address) throw new Refused(503, "The bots' toolbox is not ready, so nothing can be sent just now.");
        const key = randomBytes(32).toString("base64url"), ref = randomBytes(6).toString("hex");
        const slot: Slot = { hash: hashOf(key), bot: bot.id, ctx, jobId: ctx.turn.job_id, expires: bringInClock.now() + SLOT_LIFETIME, plan, ref,
          timer: setTimeout(() => forget(slot), SLOT_LIFETIME) };
        slot.timer.unref();
        slots.push(slot);
        audit("system", "drawings.bring_in_ready", ref, { bot: bot.id, set: plan.set.name, host: source.host });
        return reply({
          status: "ready_to_send",
          will_be_added_as: { name: plan.name, drawing_set: plan.set.name, ...(plan.set.isNew ? { new_set: true } : {}) },
          run_once: `curl --fail-with-body --silent --show-error --max-time 300 --data-binary @"$HOME/Downloads/FILE.pdf" "${address}/bring-in/${bot.id}/${key}"`,
          how: "In your own terminal, put the full path of the PDF you downloaded in place of $HOME/Downloads/FILE.pdf, keeping the quotes. " +
            "Your browser usually saves to $HOME/Downloads; ls -t \"$HOME/Downloads\" | head shows the newest. Run it once, in this same request, " +
            "and read its answer. The address works once, for 10 minutes. Nothing is added until the owner taps Approve; you will be told the result.",
        });
      } catch (err) {
        if (err instanceof Refused) return reply({ error: err.message }, true);
        throw err;
      }
    },
  )], []);
}

const PATH = /^\/bring-in\/([a-z0-9][a-z0-9-]{0,24})\/([A-Za-z0-9_-]{43})$/;
type RouteOptions = { level(): SafetyLevel; resolveAddress?(address: string): { bot: string; lane: TurnLane } | null };

/**
 * POST /bring-in/<bot>/<key> on the toolbox listener: the raw bytes of one PDF. Answers in a few plain words, the way a
 * terminal shows them: received and waiting for the owner's OK, or why nothing was kept.
 */
export async function receiveBringIn(req: IncomingMessage, res: ServerResponse, pathname: string, o: RouteOptions): Promise<void> {
  const say = (status: number, words: string) => {
    if (res.headersSent) return;
    // The connection closes after the answer, so an upload that was refused part-way is not read to its end.
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" });
    res.end(words + "\n");
  };
  const closed = "That address is not open. Ask for a new one with the tool that gave it.";
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return say(405, "Send the file with POST."); }
  const m = PATH.exec(pathname);
  // A key is spent the moment it is shown, whatever happens next.
  const slot = m ? take(m[2]) : undefined;
  if (!m || !slot) return say(404, closed);
  const target = o.resolveAddress ? o.resolveAddress(m[1]) : { bot: m[1], lane: "chat" as const };
  if (!target || target.bot !== slot.bot || target.lane !== "chat") return say(404, closed);
  if (o.level() !== "open") return say(503, "The safety switch is on, so nothing was taken.");
  const plan = slot.plan;
  const still = () => o.level() === "open" && botTurn(slot.bot, "chat") === slot.ctx && !!getBot(slot.bot)?.computer && (!isTaker(plan) || ownersOwnRequest(slot.ctx));
  if (!still()) return say(409, "The request that asked for this address has ended, so nothing was taken. Ask again in a new request.");
  const length = req.headers["content-length"];
  const limit = isTaker(plan) ? plan.limit : BRING_IN_LIMIT, tooBig = isTaker(plan) ? plan.tooBig : TOO_BIG;
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > limit)) return say(413, tooBig);
  if (isTaker(plan)) {
    try {
      await whileArriving(slot.bot, async () => {
        let got: Received | undefined;
        try {
          got = await receive(req, limit).catch((err) => { throw err instanceof Refused && err.status === 413 ? new Refused(413, tooBig) : err; });
          say(200, await plan.take(got, still));
        } finally { if (got) await rm(got.part, { force: true }).catch(() => undefined); }
      });
    } catch (err) {
      if (err instanceof Refused) return say(err.status, err.message);
      return say(500, "Something went wrong taking it, so nothing was kept. Ask for a new address and try once more.");
    }
    return;
  }
  try {
    await whileArriving(slot.bot, async () => {
      const got: Received = await receive(req);
      const { pages } = await checkHeld(got, still);
      const bot = getBot(slot.bot)!;
      const approval = askOwner({ ...got, pages }, { ...plan, bot: { id: bot.id, name: bot.name }, jobId: slot.jobId, own: ownersOwnRequest(slot.ctx) });
      audit("system", "drawings.bring_in_received", slot.ref, { approval: approval.id, size: got.size, pages });
      say(200, `Received "${plan.name}" (${sizeWords(got.size)}, ${pageWords(pages)}). ${approval.allowed ? COVERED : `It waits for his OK; nothing is added until he approves. ${(await whereNow(approval.id)).words} Then wait: you will be told the result.`}`);
    });
  } catch (err) {
    if (err instanceof Refused) return say(err.status, err.message);
    return say(500, "Something went wrong taking it, so nothing was kept. Ask for a new address and try once more.");
  }
}
