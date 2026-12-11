// pc_send_to_computer: a file from his PC into the bot's own computer (~/work), the way bring_in_drawing works the other
// way round. The tool gives the bot a one-time address on the toolbox listener and the line to fetch it with from its own
// terminal. The address carries a random key, works once, for ten minutes, for that bot, that request and that opening
// of access, and only on that listener. When the file is fetched, everything is checked again (access, the request, the
// safety switch, the path, the protected places, and that it is still the same file) before a byte is sent. The key is
// never written anywhere.
//
// send_drawing_to_computer (toolbox/sendDrawing.ts) hands a drawing he loaded in Tavi to the bot's computer the same way:
// the same addresses, limits, lifetime, names and fetch line, through offerTakeOut. Its own checks run again when the
// file is fetched (offer.open), in place of the PC's.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Readable } from "node:stream";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx } from "../../../brain/turn.js";
import { getBot } from "../../bots.js";
import { botTurn } from "../../toolbox/turns.js";
import type { SafetyLevel } from "../../toolbox/calls.js";
import type { TurnLane } from "../../toolbox/lanes.js";
import { pcAccess, pcProtect } from "../contract.js";
import { act, Refusal, reply, sizeWords, watch } from "./act.js";
import { pcDrivers } from "./drivers.js";
import { plainReal } from "./protect.js";
import { recordName } from "./paths.js";

export const TAKE_OUT_LIFETIME = 10 * 60_000;
export const TAKE_OUT_LIMIT = 200 * 1024 * 1024;
const PER_BOT = 5;
/** Tests move this clock; nothing else does. */
export const takeOutClock = { now: () => Date.now() };

type Base = { hash: Buffer; bot: string; ctx: TurnCtx; name: string; expires: number; timer: NodeJS.Timeout };
type PcSlot = Base & { kind: "pc"; grantId: string; asked: string; real: string; id: string };
type OfferSlot = Base & { kind: "offer"; offer: Offer };
type Slot = PcSlot | OfferSlot;
/**
 * A file another tool offers the bot's computer. open runs when the bot fetches it, after the address, the safety switch
 * and the request are checked here: the file to send, or plain words saying why not. sent says how it went.
 */
export type Offer = { name: string; open(): Promise<{ stream: Readable; size: number } | string>; sent(ok: boolean, why?: string): void };
const slots: Slot[] = [];
let address: string | null = null;

/** The listener says where bots reach it; when it closes, every open address closes with it. */
export function takeOutAddress(base: string): () => void {
  const mine = base.replace(/\/+$/, "");
  address = mine;
  return () => {
    if (address !== mine) return;
    address = null;
    for (const s of [...slots]) forget(s);
  };
}

const hashOf = (key: string) => createHash("sha256").update(key).digest();
function forget(s: Slot) {
  clearTimeout(s.timer);
  const i = slots.indexOf(s);
  if (i >= 0) slots.splice(i, 1);
}
const expire = () => { for (const s of [...slots]) if (s.expires <= takeOutClock.now()) forget(s); };
function take(key: string): Slot | undefined {
  expire();
  const hash = hashOf(key);
  let found: Slot | undefined;
  for (const s of slots) if (timingSafeEqual(hash, s.hash)) found = s;
  if (found) forget(found);
  return found;
}

/** The line part that fetches one file into ~/work, by its cleaned name. */
const fetchPart = (name: string, bot: string, key: string) => `curl --fail-with-body --silent --show-error --max-time 600 -o "$HOME/work/${name}" "${address}/take-out/${bot}/${key}"`;
/** Addresses this bot may still be given now (there are at most five waiting at once). */
export function freeTakeOuts(bot: string) { expire(); return PER_BOT - slots.filter((s) => s.bot === bot).length; }
export const takeOutReady = () => address !== null;
/**
 * One address per offer, for this bot and this request, with the line that fetches them all into ~/work. The caller has
 * checked the request and made each name with shellName; it counts the free addresses first (freeTakeOuts).
 */
export function offerTakeOut(bot: string, ctx: TurnCtx, offers: Offer[]): string {
  if (!address) throw new Error("The bots' toolbox is not ready.");
  if (offers.length > freeTakeOuts(bot)) throw new Error("Too many addresses waiting.");
  const parts = offers.map((offer) => {
    const key = randomBytes(32).toString("base64url");
    const slot: OfferSlot = { kind: "offer", hash: hashOf(key), bot, ctx, name: offer.name, offer, expires: takeOutClock.now() + TAKE_OUT_LIFETIME,
      timer: setTimeout(() => forget(slot), TAKE_OUT_LIFETIME) };
    slot.timer.unref();
    slots.push(slot);
    return fetchPart(offer.name, bot, key);
  });
  return [`mkdir -p "$HOME/work"`, ...parts].join(" && ");
}

/** A name that is safe inside the shell line: letters, numbers and a few plain marks. */
export const shellName = (name: string) => name.replace(/[^\p{L}\p{N} ._()+,&@#=~[\]-]/gu, " ").replace(/\s+/g, " ").replace(/^[ .-]+|[ .]+$/g, "").slice(0, 120) || "file";

export function takeOutTools(ctx: TurnCtx) {
  return [
    tool(
      "pc_send_to_computer",
      "Send one file from his PC to your own computer, into ~/work, to work on it there. It gives you a one-time line to " +
        "run in your own terminal, in this request, within 10 minutes. Up to 200 MB. Needs access open.",
      { path: z.string().max(1000) },
      (args) => act(ctx, "pc_send_to_computer", 1, async (a) => {
        const bot = getBot(ctx.bot ?? "");
        if (!bot) throw new Refusal("Only a bot on the team can be sent a file. Nothing was done.");
        if (!bot.computer) throw new Refusal("You have no computer of your own to send it to. pc_read reads it, or pc_copy_to_tavi brings it into Tavi's files. Nothing was done.");
        if (botTurn(bot.id, "chat") !== ctx) throw new Refusal("Your computer is busy with a running job, so nothing can be sent to it from here. Try again in your main conversation. Nothing was done.");
        if (!address) throw new Refusal("The bots' toolbox is not ready, so nothing can be sent just now. Nothing was done.");
        const f = await a.existing(args.path, { write: false, allowLink: true });
        if (f.stat.kind !== "file") throw new Refusal(`${f.shown} is a folder. Name one file in it. Nothing was done.`);
        if (f.stat.size > TAKE_OUT_LIMIT) throw new Refusal(`${f.name} is ${sizeWords(f.stat.size)}; files up to 200 MB are sent. Nothing was done.`);
        expire();
        if (slots.filter((s) => s.bot === bot.id).length >= PER_BOT) throw new Refusal(`You already have ${PER_BOT} addresses waiting. Use those first. Nothing was done.`);
        a.note("look", `Gave ${bot.name} a one-time address for ${f.record}`).done(true);
        const key = randomBytes(32).toString("base64url");
        const name = shellName(f.name);
        const slot: PcSlot = { kind: "pc", hash: hashOf(key), bot: bot.id, ctx, grantId: a.grant.id, asked: f.asked, real: f.real, id: f.stat.id, name: f.name, expires: takeOutClock.now() + TAKE_OUT_LIFETIME,
          timer: setTimeout(() => forget(slot), TAKE_OUT_LIFETIME) };
        slot.timer.unref();
        slots.push(slot);
        return reply({
          status: "ready_to_fetch",
          file: f.shown,
          size: sizeWords(f.stat.size),
          run_once: `mkdir -p "$HOME/work" && ${fetchPart(name, bot.id, key)}`,
          how: `Run it once in your own terminal, in this request. It works once, for 10 minutes. The file lands in ~/work/${name}.`,
        });
      }),
    ),
  ];
}

const PATH = /^\/take-out\/([a-z0-9][a-z0-9-]{0,24})\/([A-Za-z0-9_-]{43})$/;
type RouteOptions = { level(): SafetyLevel; resolveAddress?(address: string): { bot: string; lane: TurnLane } | null };

/** GET /take-out/<bot>/<key> on the toolbox listener: the file's bytes, or a few plain words saying why not. */
export async function serveTakeOut(req: IncomingMessage, res: ServerResponse, pathname: string, o: RouteOptions): Promise<void> {
  const say = (status: number, words: string) => {
    if (res.headersSent) return void res.destroy();
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" });
    res.end(words + "\n");
  };
  const closed = "That address is not open. Ask for a new one with the tool that gave it.";
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return say(405, "Fetch the file with GET."); }
  const m = PATH.exec(pathname);
  // A key is spent the moment it is shown, whatever happens next.
  const slot = m ? take(m[2]) : undefined;
  if (!m || !slot) return say(404, closed);
  const target = o.resolveAddress ? o.resolveAddress(m[1]) : { bot: m[1], lane: "chat" as const };
  if (!target || target.bot !== slot.bot || target.lane !== "chat") return say(404, closed);
  if (o.level() !== "open") return say(503, "The safety switch is on, so nothing was sent.");
  if (botTurn(slot.bot, "chat") !== slot.ctx) {
    if (slot.kind === "offer") slot.offer.sent(false, "the request had ended");
    return say(409, "The request that asked for this address has ended, so nothing was sent. Ask again in a new request.");
  }
  if (slot.kind === "offer") return serveOffer(res, slot.offer, o, say);
  const gate = pcAccess().gate(slot.ctx, 1);
  if (!gate.ok || gate.grant.id !== slot.grantId) return say(403, "Access to his PC has closed since this address was given, so nothing was sent.");
  const { fs, home } = pcDrivers();
  const homeReal = await fs.realpath(home).catch(() => path.win32.resolve(home));
  const real = await fs.realpath(slot.asked).then(plainReal, () => null);
  if (!real || real.toLowerCase() !== slot.real.toLowerCase()) return say(409, "The file is no longer where it was, so nothing was sent.");
  const why = pcProtect()(real, false);
  if (why) {
    pcAccess().note(gate.grant, slot.ctx, "pc_send_to_computer", "refused", `Refused: ${why}`).done(false);
    return say(403, `${why} Nothing was sent.`);
  }
  const line = pcAccess().note(gate.grant, slot.ctx, "pc_send_to_computer", "look", `Sent ${recordName(real, homeReal)} to ${getBot(slot.bot)?.name ?? slot.bot}'s computer`);
  const w = watch(slot.ctx, gate.grant);
  try {
    const opened = await fs.openRead(real);
    if (opened.stat.id !== slot.id || opened.stat.kind !== "file" || opened.stat.links > 1 || opened.stat.size > TAKE_OUT_LIMIT) {
      opened.stream.destroy();
      line.done(false, "it had changed");
      return say(409, "The file changed after this address was given, so nothing was sent. Ask for a new address.");
    }
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(opened.stat.size), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" });
    await new Promise<void>((resolve, reject) => {
      const stop = () => { opened.stream.destroy(); res.destroy(); reject(new Error("stopped")); };
      if (w.signal.aborted) return stop();
      w.signal.addEventListener("abort", stop, { once: true });
      opened.stream.on("error", reject);
      res.on("error", reject);
      res.on("finish", resolve);
      opened.stream.pipe(res);
    });
    line.done(true, sizeWords(opened.stat.size));
  } catch {
    line.done(false, w.why() ?? "it could not be sent");
    say(500, `${w.why() ?? "Something went wrong sending it."} Ask for a new address and try once more.`);
  } finally {
    w.end();
  }
}

/** Another tool's file: its own checks again (open), then the bytes, the way a PC file goes. */
async function serveOffer(res: ServerResponse, offer: Offer, o: RouteOptions, say: (status: number, words: string) => void) {
  let opened: Awaited<ReturnType<Offer["open"]>>;
  try { opened = await offer.open(); } catch { opened = "Something went wrong reading it, so nothing was sent. Ask again and try once more."; }
  if (typeof opened === "string") { offer.sent(false, opened); return say(409, opened); }
  const { stream, size } = opened;
  if (size > TAKE_OUT_LIMIT || o.level() !== "open") {
    stream.destroy(); offer.sent(false, "it could not be sent");
    return say(o.level() !== "open" ? 503 : 409, o.level() !== "open" ? "The safety switch is on, so nothing was sent." : "The file is over 200 MB now, so nothing was sent.");
  }
  try {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(size), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" });
    await new Promise<void>((resolve, reject) => {
      stream.on("error", reject);
      res.on("error", reject);
      res.on("finish", resolve);
      stream.pipe(res);
    });
    offer.sent(true);
  } catch {
    stream.destroy();
    offer.sent(false, "it could not be sent");
    say(500, "Something went wrong sending it. Ask again and try once more.");
  }
}
