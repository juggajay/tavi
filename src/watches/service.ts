import { db, newId } from "../store/db.js";
import { inQuietHours } from "../store/proactive.js";
import { addDays, atLocal, localDay, formatLocal, partsIn } from "../time.js";
import { privateWords, type PrivateWords } from "../web/privacy.js";
import { WATCH_INPUT, type Watch, type WatchInput, type WatchConfig, type Value } from "./shape.js";
import { checkPrivacy, fetchWatch } from "./fetch.js";
import { isNews, pickValue } from "./pick.js";
import { allWatches, getWatch, saveWatch, atomic } from "./store.js";

const DAY = 86400000, HOUR = 3600000;
export type WatchesDeps = {
  now?: () => Date; quiet?: (at: Date) => boolean; known?: () => PrivateWords; level: () => string;
  fetch?: (url: string, signal: AbortSignal, known: PrivateWords) => Promise<string>;
  send: (watch: Watch, text: string, id: string) => void;
  judge?: (watch: Watch, old: Value, value: Value, signal: AbortSignal) => Promise<string>;
};
export function createWatches(d: WatchesDeps) {
  const now = d.now ?? (() => new Date()), quiet = d.quiet ?? inQuietHours;
  const controllers = new Set<AbortController>(), running = new Map<string, Promise<unknown>>();
  let closed = false;
  const bounded = async <T>(promise: Promise<T>, signal: AbortSignal) => {
    let abort!: () => void;
    try { signal.throwIfAborted(); return await Promise.race([promise, new Promise<never>((_, reject) => { abort = () => reject(new Error("The watch job stopped or took too long.")); signal.addEventListener("abort", abort, { once: true }); })]); }
    finally { if (abort) signal.removeEventListener("abort", abort); }
  };
  const open = () => { if (closed || d.level() !== "open") throw new Error("The safety switch has stopped watches."); };
  const read = async (w: Parameters<typeof checkPrivacy>[0]) => {
    open(); const known = (d.known ?? privateWords)(); checkPrivacy(w, known);
    const controller = new AbortController(); controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 60000);
    const safety = setInterval(() => { if (closed || d.level() !== "open") controller.abort(); }, 100);
    let abort!: () => void;
    try {
      return await Promise.race([(d.fetch ?? fetchWatch)(w.url, controller.signal, known), new Promise<never>((_, reject) => {
        abort = () => reject(new Error("The page read stopped or took too long.")); controller.signal.addEventListener("abort", abort, { once: true });
      })]);
    } finally { clearTimeout(timer); clearInterval(safety); controller.signal.removeEventListener("abort", abort); controller.abort(); controllers.delete(controller); }
  };
  const count = (bot: string, except?: string) => {
    const active = allWatches().filter(w => w.id !== except && Date.parse(w.ends_at) > +now() && (w.status === "active" || w.status === "paused"));
    if (active.length >= 30 || active.filter(w => w.bot === bot).length >= 10) throw new Error("There can be 30 watches in all and 10 for one bot. Stop one first.");
  };
  const end = (input: WatchInput, at: Date) => {
    // Ninety local days, ending at the same local time, including a clock change.
    const p = partsIn(at);
    const ninety = new Date(+atLocal(addDays(p.ymd, 90), p.h, p.mi) + at.getUTCSeconds() * 1000 + at.getUTCMilliseconds());
    let until = ninety;
    if (input.end_day) {
      if (addDays(input.end_day, 0) !== input.end_day || input.end_day < localDay(at)) throw new Error("Choose an end day from today onward.");
      until = new Date(Math.min(+ninety, +atLocal(addDays(input.end_day, 1), 0, 0)));
    }
    return until.toISOString();
  };
  const notice = (w: Watch, text: string, values?: { old: Value; value: Value }) => {
    db.prepare("INSERT INTO watch_notices(id,watch,text,values_json) VALUES(?,?,?,?)").run(newId("wn"), w.id,
      `${w.name}\n${text}\n${formatLocal(now(), { dateStyle: "medium", timeStyle: "short" })}\n${w.url}`, values ? JSON.stringify(values) : null);
    w.last_news_at = now().toISOString();
  };
  const firstRecord = (bot: string, config: WatchConfig, value: Value, at: Date, id = newId("watch")): Watch => ({
    ...config, id, bot, status: "active", created_at: at.toISOString(), ends_at: end(config, at), ended_at: null,
    next_at: new Date(+at + config.minutes * 60000).toISOString(), last_at: at.toISOString(), last_news_at: null, value, reported: value,
    failures: 0, failure_told: false, phrase_gone: false, pending: null,
  });
  const drain = async (w: Watch) => {
    const rows = db.prepare("SELECT * FROM watch_notices WHERE watch=? AND sent=0 ORDER BY rowid").all(w.id) as { id: string; text: string; values_json: string | null; judgement_started: number }[];
    for (const row of rows) {
      open();
      if (row.values_json && w.instruction && !row.judgement_started) {
        db.prepare("UPDATE watch_notices SET judgement_started=1 WHERE id=?").run(row.id);
        const controller = new AbortController(); controllers.add(controller);
        const timer = setTimeout(() => controller.abort(), 60000);
        const safety = setInterval(() => { if (closed || d.level() !== "open") controller.abort(); }, 100);
        let answer = "The bot could not add its judgement just now.";
        try {
          const v = JSON.parse(row.values_json) as { old: Value; value: Value };
          if (d.judge) answer = (await bounded(d.judge(w, v.old, v.value, controller.signal), controller.signal)).slice(0, 1500) || answer;
        } catch { /* The plain news still gets through. Never repeat a model job. */ }
        finally { clearTimeout(timer); clearInterval(safety); controller.abort(); controllers.delete(controller); }
        row.text += `\n\n${answer}`;
        db.prepare("UPDATE watch_notices SET text=? WHERE id=?").run(row.text, row.id);
      }
      open();
      atomic(() => { d.send(w, row.text, row.id); db.prepare("UPDATE watch_notices SET sent=1 WHERE id=?").run(row.id); });
    }
  };
  const locked = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    const previous = running.get(id) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(fn); running.set(id, task);
    void task.finally(() => { if (running.get(id) === task) running.delete(id); }).catch(() => undefined);
    return task;
  };
  const required = (id: string) => { const w = getWatch(id); if (!w) throw new Error("That watch could not be found."); return w; };
  const check = async (id: string, manual = false) => {
    open(); const w = required(id), at = now();
    if (["ended", "stopped"].includes(w.status)) return { watch: w, message: "This watch has ended. Start it again to look." };
    if (+at >= Date.parse(w.ends_at)) {
      atomic(() => { w.status = "ended"; w.ended_at = at.toISOString(); notice(w, "This watch has ended. Start it again if you still want it."); saveWatch(w); });
      await drain(w); return { watch: w, message: "This watch has ended." };
    }
    if (!manual && (w.status !== "active" || Date.parse(w.next_at) > +at || !w.ignore_quiet && quiet(at))) return { watch: w, message: "Waiting for its next look." };
    w.next_at = new Date(+at + w.minutes * 60000).toISOString(); w.last_at = at.toISOString();
    let value: Value | null;
    try { value = pickValue(await read(w), w.pick, w.news); open(); }
    catch {
      if (closed || d.level() !== "open") throw new Error("The safety switch has stopped watches.");
      atomic(() => { w.failures++; if (w.failures >= 3 && !w.failure_told) { w.failure_told = true; notice(w, "This watch is not getting through. It will keep trying at its usual pace."); } saveWatch(w); });
      await drain(w); return { watch: w, message: "The page could not be read. It will try again." };
    }
    let news = false;
    atomic(() => {
      w.failures = 0; w.failure_told = false;
      if (!value) {
        w.phrase_gone = true; w.pending = null;
        if (!w.phrase_told && (!w.last_news_at || +at - Date.parse(w.last_news_at) >= HOUR)) { w.phrase_told = true; notice(w, `The page no longer mentions “${w.pick.kind === "page" ? "" : w.pick.phrase}”.`); news = true; }
      } else {
        w.phrase_gone = false; w.phrase_told = false;
        if (isNews(w.value, value, w.news)) w.pending = { old: w.value, value };
        if (w.pending) {
          w.pending.value = value;
          if (w.news.kind === "change" ? value.hash === w.reported.hash : !isNews(w.pending.old, value, w.news)) w.pending = null;
        }
        w.value = value;
        if (w.pending && (!w.last_news_at || +at - Date.parse(w.last_news_at) >= HOUR)) {
          notice(w, `Was: ${w.pending.old.text}\nNow: ${value.text}${w.pending.old.text === value.text ? "\nThe change is beyond the kept opening of this page." : ""}`, w.pending);
          w.reported = value; w.pending = null; news = true;
        }
      }
      saveWatch(w);
    });
    await drain(w);
    return { watch: w, message: value ? `${news ? "News" : "No news"}. Saw: ${value.text}` : "The phrase is missing from the page." };
  };
  const service = {
    async create(bot: string, input: WatchInput) {
      open(); const parsed = WATCH_INPUT.safeParse(input); if (!parsed.success) throw new Error("Check the watch's name, public address, part, news rule and interval.");
      const config = parsed.data;
      if (["above", "below"].includes(config.news.kind) && config.pick.kind !== "number") throw new Error("Choose a number near a phrase for a number rule.");
      end(config, now()); count(bot);
      const value = pickValue(await read(config), config.pick, config.news);
      if (!value) throw new Error("The page does not mention that phrase. Choose a phrase on the page before starting a watch.");
      open(); count(bot);
      const w = firstRecord(bot, config, value, now());
      saveWatch(w); return w;
    },
    list() { return allWatches().filter(w => !w.ended_at || +now() - Date.parse(w.ended_at) <= 7 * DAY); },
    look(id: string) { return locked(id, () => check(id, true)); },
    action(id: string, action: "pause" | "resume" | "stop" | "restart") {
      return locked(id, async () => {
        open(); let w = required(id);
        if (action === "restart") {
          if (w.status !== "ended" && w.status !== "stopped") throw new Error("Only an ended watch can start again.");
          const { end_day: _end, ...input } = w;
          // A new first read establishes a fresh baseline and a new ninety-day term.
          const config = WATCH_INPUT.parse({ name: input.name, url: input.url, pick: input.pick, news: input.news, minutes: input.minutes, ignore_quiet: input.ignore_quiet, instruction: input.instruction });
          count(w.bot, w.id);
          const value = pickValue(await read(config), config.pick, config.news);
          if (!value) throw new Error("The page does not mention that phrase. The watch was not started again.");
          open(); count(w.bot, w.id);
          w = firstRecord(w.bot, config, value, now(), w.id);
          atomic(() => { db.prepare("DELETE FROM watch_notices WHERE watch=?").run(w.id); saveWatch(w); });
        } else {
          if (["ended", "stopped"].includes(w.status)) return w;
          w.status = action === "pause" ? "paused" : action === "stop" ? "stopped" : "active";
          if (action === "stop") { w.ended_at = now().toISOString(); w.pending = null; }
          if (action === "resume") w.next_at = now().toISOString();
          atomic(() => { if (action === "stop") db.prepare("UPDATE watch_notices SET sent=1 WHERE watch=?").run(w.id); saveWatch(w); });
        }
        return w;
      });
    },
    async tick() {
      if (closed || d.level() !== "open") return;
      for (const w of service.list()) {
        if (closed || d.level() !== "open") break;
        if (!w.ignore_quiet && quiet(now())) continue;
        await locked(w.id, async () => { await drain(required(w.id)); return check(w.id); }).catch(() => undefined);
      }
    },
    async close() { closed = true; for (const c of controllers) c.abort(); await Promise.allSettled([...running.values()]); },
  };
  return service;
}
export type Watches = ReturnType<typeof createWatches>;
let installed: Watches | undefined;
export function installWatches(service: Watches) { const old = installed; installed = service; return () => { if (installed === service) installed = old; }; }
export function watchesService(): Watches { if (!installed) throw new Error("Watches are not ready. Try again when the team is ready."); return installed; }
export async function tickWatches() { await installed?.tick(); }
