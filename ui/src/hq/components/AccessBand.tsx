// Access to this PC on the desktop (src/hq/pc): the band while it is open ("Pebble has access to your PC · 42 min left ·
// What it did · Close"), a bot's ask with Open and No, Hand back when he has taken the mouse and keyboard, the sheet that
// opens it with his PIN, and "What it did". He opens all of it or nothing: the sheet asks only which bot (when more than
// one could have it), for how long, and his PIN.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import "./access.css";
import { useStore, set } from "../store";
import { Icon } from "./Icon";
import { Modal } from "./Modal";
import type { HqAccess, HqAccessRecord } from "../../../../src/shared/protocol";
import { accessWarning, askWords, backgroundNote, bandWords, LONGER_PIN, timeName, TIMES, type Minutes } from "../../../../src/hq/pc/words";

/** These calls show the PC's own words when something is refused ("The PIN was refused."). */
async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try { response = await fetch(`/api/hq${path}`, { method, credentials: "same-origin", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new Error("Couldn't reach Tavi. Try again."); }
  const data = await response.json().catch(() => ({})) as T & { error?: unknown };
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "That didn't go through. Try again.");
  return data;
}
const accepted = (value: unknown) => { if (value && typeof value === "object" && "grant" in value) set({ access: value as HqAccess }); };
/** "42 min left" is drawn again every second while access is timed. */
function useNow(running: boolean) {
  const [, tick] = useState(0);
  useEffect(() => { if (!running) return; const timer = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(timer); }, [running]);
}

export function AccessBand() {
  const access = useStore(s => s.access), bots = useStore(s => s.bots), sheet = useStore(s => s.accessSheet), record = useStore(s => s.accessRecord);
  // Counted from what the PC says is left, not this window's own clock.
  const until = useMemo(() => access?.grant && access.left !== null ? Date.now() + access.left : null, [access]);
  useNow(until !== null);
  const now = Date.now();
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const name = (id: string) => bots.find(b => b.id === id)?.name ?? "A bot";
  const act = async (path: string, method: string) => {
    setBusy(true); setError(null);
    try { accepted(await call(path, method, method === "POST" ? {} : undefined)); }
    catch (err) { setError(err instanceof Error ? err.message : "That didn't go through. Try again."); }
    finally { setBusy(false); }
  };
  const grant = access?.grant, asked = access?.asked;
  // Cua Driver's hands work in the background: moving the mouse does not stop everything, so the band says what does.
  const note = grant && access?.cuaReady ? backgroundNote(access.handsMode) : "";
  return <>
    {(grant || asked) && <div className="access-bands">
      {asked && <div className="access-band is-ask" role="status"><Icon name="monitor" /><span className="access-band__words">{askWords(name(asked.bot), asked)}</span>
        <button className="btn btn--primary btn--sm" onClick={() => set({ accessSheet: { bot: asked.bot, minutes: asked.minutes } })}>Open</button>
        <button className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void act("/pc-access/decline", "POST")}>No</button></div>}
      {grant && <div className="access-band is-open" role="status" aria-label="Access to this PC"><Icon name="monitor" /><span className="access-band__words">{bandWords(name(grant.bot), { until, finishing: grant.finishing }, now)}</span>
        {note && <span className="access-band__note">{note}</span>}
        {access?.hands.ownerHasControl && <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => void act("/pc-access/hand-back", "POST")}>Hand back</button>}
        <button className="link-btn" onClick={() => set({ accessRecord: grant.id })}>What it did</button>
        <button className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void act("/pc-access", "DELETE")}>Close</button></div>}
      {error && <p className="access-band__error error" role="alert">{error}</p>}
    </div>}
    {sheet && <AccessSheet start={sheet} />}
    {record && <AccessRecord which={record} />}
  </>;
}

/** The sheet from the shield (or a bot's ask): which bot (only when more than one could have it), for how long, his PIN. */
function AccessSheet({ start }: { start: NonNullable<ReturnType<typeof useStore.getState>["accessSheet"]> }) {
  const talkingTo = useStore(s => s.selected);
  const [state, setState] = useState<(HqAccess & { bots: { id: string; name: string }[] }) | null>(null);
  const [bot, setBot] = useState(start.bot ?? ""), [minutes, setMinutes] = useState<Minutes>(start.minutes === undefined ? 15 : start.minutes);
  const [pin, setPin] = useState(""), [again, setAgain] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const close = () => set({ accessSheet: null });
  useEffect(() => {
    call<HqAccess & { bots: { id: string; name: string }[] }>("/pc-access").then(value => {
      setState(value);
      // The bot that asked; else the one he is talking to; else the first that can have it.
      const can = (id: string | null) => !!id && value.bots.some(b => b.id === id);
      setBot(current => can(current) ? current : can(talkingTo) ? talkingTo! : value.bots[0]?.id ?? "");
    }, err => setError(err instanceof Error ? err.message : "Couldn't read access to this PC."));
  }, []);
  const digits = (value: string) => /^\d{4,12}$/.test(value);
  const choosing = state !== null && !state.pinSet;
  const chosen = state?.bots.find(b => b.id === bot);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      // No PIN yet: he chooses it here first (saved on this PC only, as the safety switch's own form does).
      if (choosing) { await call("/safety/pin", "POST", { pin }); setState(value => value && { ...value, pinSet: true }); }
      // All of it: files, commands, his screen, mouse and keyboard, with every set of hands that is set up.
      accepted(await call("/pc-access", "POST", { bot, level: 3, minutes, pin }));
      setPin(""); setAgain(""); close();
    } catch (err) { setError(err instanceof Error ? err.message : "Access didn't open. Try again."); setPin(""); setAgain(""); }
    finally { setBusy(false); }
  };
  return <Modal label="Open access to this PC" onClose={close}>
    {!state ? <p role="status">{error ?? "Checking…"}</p> : !state.bots.length
      ? <p>No bot has the PC tools yet. Ask the main bot to add This PC to a bot's job card.</p>
      : <form className="access-sheet" onSubmit={e => void submit(e)}>
        {state.bots.length > 1 && <fieldset><legend>Which bot</legend><div className="access-options">{state.bots.map(b => <label key={b.id} className={`access-option${bot === b.id ? " is-on" : ""}`}><input type="radio" name="access-bot" value={b.id} checked={bot === b.id} onChange={() => setBot(b.id)} /><b>{b.name}</b></label>)}</div></fieldset>}
        <p className="access-warning" role="note">{accessWarning(chosen?.name ?? "The bot")}</p>
        <fieldset><legend>For how long</legend><div className="access-options">{TIMES.map(m => <label key={String(m)} className={`access-option${minutes === m ? " is-on" : ""}`}><input type="radio" name="access-time" value={String(m)} checked={minutes === m} onChange={() => setMinutes(m)} /><b>{timeName(m)}</b></label>)}</div></fieldset>
        {choosing
          ? <><p>You haven't chosen a PIN yet, and access to this PC opens only with one. Choose it now: four to twelve digits. You'll be asked for it each time, here and to switch the team back on.</p>
            <label>New PIN<input className="text-input" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={e => setPin(e.target.value)} /></label>
            <label>The same PIN again<input className="text-input" type="password" inputMode="numeric" autoComplete="off" value={again} onChange={e => setAgain(e.target.value)} /></label></>
          : <label>PIN<input className="text-input" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={e => setPin(e.target.value)} /></label>}
        {digits(pin) && pin.length < 8 && <p className="access-hint">{LONGER_PIN}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn btn--primary" disabled={busy || !bot || !digits(pin) || (choosing && pin !== again)}>{choosing ? "Save PIN and open access" : "Open access"}</button>
      </form>}
  </Modal>;
}

/** "What it did": the record of one time access was open, or the last few. Read again as new lines are written. */
function AccessRecord({ which }: { which: string }) {
  const recorded = useStore(s => s.access?.recorded ?? 0), live = useStore(s => s.access?.grant?.id);
  const [records, setRecords] = useState<HqAccessRecord[] | null>(null), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const path = which === "recent" ? "/pc-access/record" : `/pc-access/record?access=${encodeURIComponent(which)}`;
    call<{ access?: HqAccessRecord; accesses?: HqAccessRecord[] }>(path).then(value => { setRecords(value.access ? [value.access] : value.accesses ?? []); setError(null); },
      err => setError(err instanceof Error ? err.message : "Couldn't read what it did."));
  }, [which, which === live ? recorded : 0]);
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
  return <Modal label="What it did" onClose={() => set({ accessRecord: null })}>
    {error && <p className="error" role="alert">{error}</p>}
    {!records ? !error && <p role="status">Reading…</p> : !records.length ? <p>No bot has used this PC yet.</p> : <div className="access-record">{records.map(r => <section key={r.id}>
      <h3>{r.botName} · opened {time(r.openedAt)} from {r.from === "phone" ? "the phone" : "this PC"}{r.closedAt ? ` · closed ${time(r.closedAt)}${r.closedWords ? `: ${r.closedWords.toLowerCase()}` : ""}` : " · open now"}</h3>
      {r.lines.length ? <ol>{r.lines.map(l => <li key={l.id} className={`is-${l.state}${l.kind === "refused" ? " is-refused" : ""}`}><time>{time(l.ts)}</time><span>{l.words}{l.state === "failed" ? " (didn't finish)" : l.state === "running" ? " (doing it now)" : ""}</span></li>)}</ol> : <p className="access-record__none">Nothing done on this PC yet.</p>}
    </section>)}</div>}
  </Modal>;
}
