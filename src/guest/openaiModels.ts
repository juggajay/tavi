// The one home for which OpenAI model Tavi uses (11 December 2026).
//
// OpenAI renames the models a ChatGPT plan offers through Codex, and has done so at least twice: from about 9 December
// gpt-6.1-sol, gpt-6.1-terra and gpt-6-astra were refused with "The '<name>' model is not supported when using Codex
// with a ChatGPT account." (code model_not_found), and every look for finds failed in four seconds for days with
// nothing said. So no model name is trusted for long:
// - The defaults are here, once. Everything else (the bots' OpenAI choice, the round table's guest and its reviews, web
//   look-ups, page pictures) takes them from here.
// - What the plan offers is asked of the Codex program itself (`codex debug models`: the plan's own model catalog as
//   JSON), kept for six hours, in memory and in the settings table so a restart has it, and asked again in the
//   background: a turn never waits for the look-up, and a look-up that fails or cannot be read changes nothing.
// - A name the service refused is remembered for 30 days, whatever the catalog says (the program can fall back to the
//   catalog it was shipped with, which still lists retired names).
// - A configured name that was refused, or that the plan's catalog does not list, is replaced at the moment of use
//   (nothing stored is rewritten, so the owner's own choice comes back if OpenAI offers it again): by the default here
//   when the plan offers it, otherwise by the first model the catalog lists for picking, in the catalog's own order.
// - When a model is refused the owner is told once for that name, in plain words, what happened and what Tavi uses now.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { DEV } from "../dev.js";
import { db } from "../store/db.js";
import { childEnv, codexPath } from "./codex.js";
import { MODEL_NAME as MODEL, OPENAI_MODEL, readCatalog, refusedWords } from "./openaiNames.js";
export { OPENAI_DEEP_MODEL, OPENAI_MODEL, readCatalog, refusedModel, refusedWords } from "./openaiNames.js";

const FRESH_MS = 6 * 3_600_000;
/** A look-up that failed is not tried again in the background for this long. */
const RETRY_MS = 10 * 60_000;
const REFUSED_MS = 30 * 86_400_000;
const LOOKUP_MS = 30_000;

type Catalog = { at: number; listed: string[]; hidden: string[] };
type Refusal = { at: number; told?: boolean };

let catalog: Catalog | null | undefined;
let refusals: Map<string, Refusal> | undefined;
let looking: Promise<boolean> | undefined;
let lastTry = -Infinity;
type Heard = { model: string; instead: string | null; bot: string | null; where: string };
const listeners = new Set<(heard: Heard) => void>();

const readKey = (key: string): string | undefined => {
  try { return (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value; } catch { return undefined; }
};
const writeKey = (key: string, value: string) => {
  try { db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value); } catch { /* kept in memory only */ }
};
function load(now: number) {
  if (catalog === undefined) {
    try {
      const saved = JSON.parse(readKey("openai:catalog") ?? "null") as Catalog | null;
      catalog = saved && Number.isFinite(saved.at) && Array.isArray(saved.listed) && Array.isArray(saved.hidden)
        ? { at: saved.at, listed: saved.listed.filter((m) => MODEL.test(m)), hidden: saved.hidden.filter((m) => MODEL.test(m)) } : null;
    } catch { catalog = null; }
  }
  if (!refusals) {
    refusals = new Map();
    try {
      for (const [model, r] of Object.entries(JSON.parse(readKey("openai:refused") ?? "{}") as Record<string, Refusal>))
        if (MODEL.test(model) && Number.isFinite(r?.at)) refusals.set(model, { at: r.at, ...(r.told ? { told: true } : {}) });
    } catch { /* none kept */ }
  }
  for (const [model, r] of refusals) if (now - r.at > REFUSED_MS) refusals.delete(model);
}
const saveRefusals = () => writeKey("openai:refused", JSON.stringify(Object.fromEntries(refusals ?? [])));
const isRefused = (model: string) => refusals?.has(model) === true;
const offered = (model: string) => !catalog || catalog.listed.includes(model) || catalog.hidden.includes(model);

/** What to use instead of a name that will not work: the default when the plan offers it, otherwise the first model the
 *  plan lists for picking; never a refused one. Null when nothing better is known. */
function instead(): string | null {
  if (!isRefused(OPENAI_MODEL) && (!catalog || catalog.listed.includes(OPENAI_MODEL))) return OPENAI_MODEL;
  return catalog?.listed.find((m) => !isRefused(m)) ?? null;
}

/**
 * Ask the Codex program what the plan offers, unless the answer kept is still fresh (`force`: ask anyway; otherwise a
 * failed look-up is not repeated for ten minutes). Never throws; resolves true when a new answer was kept. Only one
 * look-up runs at a time; a second caller shares it. In dev mode and tests (LH_DEV=1) the plan is never asked unless
 * LH_CODEX names a stand-in for the program: a copy being built must not reach his account.
 */
export function lookUpOffered(o: { force?: boolean; now?: number } = {}): Promise<boolean> {
  const now = o.now ?? Date.now();
  load(now);
  if (!o.force && catalog && now - catalog.at < FRESH_MS) return Promise.resolve(false);
  if (!o.force && !looking && now - lastTry < RETRY_MS) return Promise.resolve(false);
  if (DEV && !process.env.LH_CODEX) return Promise.resolve(false);
  return (looking ??= new Promise<boolean>((resolve) => {
    lastTry = now;
    const file = codexPath();
    if (!existsSync(file)) return resolve(false);
    const node = /\.m?js$/i.test(file);
    let out = "", done = false;
    const finish = (ok: boolean) => { if (!done) { done = true; clearTimeout(timer); resolve(ok); } };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(node ? process.execPath : file, node ? [file, "debug", "models"] : ["debug", "models"], { env: childEnv(), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch { return resolve(false); }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish(false); }, LOOKUP_MS);
    child.stdout!.on("data", (d: Buffer) => { out += d; if (out.length > 8_000_000) { try { child.kill(); } catch { /* gone */ } finish(false); } });
    child.on("error", () => finish(false));
    child.on("close", (code) => {
      const read = code === 0 ? readCatalog(out) : null;
      if (!read) return finish(false);
      catalog = { at: Date.now(), ...read };
      writeKey("openai:catalog", JSON.stringify(catalog));
      finish(true);
    });
  }).finally(() => { looking = undefined; }));
}

/**
 * The model to use for a configured OpenAI (Codex sign-in) model name, now, without waiting: the name itself unless it
 * was refused or the plan's catalog does not list it. A stale or missing catalog is asked for in the background.
 */
export function openaiModel(configured: string | null | undefined, now = Date.now()): string {
  load(now);
  if (!catalog || now - catalog.at >= FRESH_MS) void lookUpOffered({ now });
  const name = configured && MODEL.test(configured) ? configured : OPENAI_MODEL;
  if (!isRefused(name) && offered(name)) return name;
  return instead() ?? name;
}

/** A bot's engine choice with its OpenAI model resolved as above; any other company's choice is left as it is. */
export function openaiChoice<T extends { provider: string; model: string }>(choice: T, now = Date.now()): T {
  if (choice.provider !== "openai-codex") return choice;
  const model = openaiModel(choice.model, now);
  return model === choice.model ? choice : { ...choice, model };
}

/** Called when anything of Tavi's heard OpenAI refuse a model. */
export function onModelRefused(listener: (heard: Heard) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * OpenAI refused `model` (refusedModel found it in a failure). Remember it, ask the plan again what it offers (at most
 * about half a minute; a failed look-up changes nothing), and return what to use instead, or null when nothing better
 * is known. The owner is told once for each model name: a line in the problem list (the bot named, or the lead), and
 * whatever listens here (HQ puts one line in the lead's conversation and rewrites the engine's settings at a quiet
 * moment). `test`: a trial turn, which remembers nothing and tells nobody.
 */
export async function modelRefused(model: string, o: { bot?: string | null; where: string; test?: boolean; now?: number }): Promise<string | null> {
  const now = o.now ?? Date.now();
  load(now);
  if (!MODEL.test(model)) return null;
  if (o.test) {
    const other = instead();
    return other && other !== model ? other : null;
  }
  const first = !refusals!.get(model)?.told;
  refusals!.set(model, { at: now, ...(refusals!.get(model)?.told ? { told: true } : {}) });
  saveRefusals();
  await lookUpOffered({ force: true, now });
  const other = instead();
  const use = other && other !== model ? other : null;
  if (first) {
    refusals!.set(model, { at: now, told: true });
    saveRefusals();
    const heard: Heard = { model, instead: use, bot: o.bot ?? null, where: o.where };
    try {
      const { reportModelRefused } = await import("../store/problems.js");
      reportModelRefused({ bot: o.bot ?? null, model, detail: refusedWords(model, use) });
    } catch { /* the list is a courtesy: the switch has happened either way */ }
    for (const listener of listeners) { try { listener(heard); } catch { /* one listener never stops the others */ } }
  }
  return use;
}

/** For tests: forget what was kept in memory (the settings table is the test's own). */
export function forgetOpenaiModels() { catalog = undefined; refusals = undefined; looking = undefined; lastTry = -Infinity; }
